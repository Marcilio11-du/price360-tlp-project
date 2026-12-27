// Package armazenamento é o acesso do motor à base de dados. Só lê e escreve
// em Execucao_Scraping e Oferta_Bruta; o resto pertence ao Node.
//
// As horas são sempre as do servidor MySQL (NOW()), para não depender do
// relógio nem do fuso horário de cada processo.
package armazenamento

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"

	"xepreco/motor/internal/loja"
)

// Estado final de uma execução.
type Estado string

// Estados em que uma execução pode terminar.
const (
	Concluida Estado = "concluida"
	Falhou    Estado = "falhou"
	Bloqueada Estado = "bloqueada"
)

const (
	// Abandono é o tempo sem sinal de vida ao fim do qual uma execução é retomada.
	Abandono = 2 * time.Minute
	// maxTentativas de uma execução abandonada antes de a dar como falhada.
	maxTentativas = 2
	// tamanhoLote de ofertas por INSERT.
	tamanhoLote = 100
)

var (
	// ErrPerdida indica que a execução já não é nossa: foi dada como
	// abandonada ou cancelada pelo Node.
	ErrPerdida = errors.New("a execução já não pertence a este motor")
	// ErrOcupada indica que já há uma execução em curso para a loja.
	ErrOcupada = errors.New("já existe uma execução em curso para esta loja")
)

// Execucao é uma recolha atribuída a este processo.
type Execucao struct {
	ID       int64
	Loja     string
	executor string
}

// Armazem guarda execuções e ofertas.
type Armazem struct {
	db       *sql.DB
	executor string // identifica este processo
}

// Abrir liga à base de dados indicada nas variáveis DB_*, as mesmas da API.
func Abrir(ctx context.Context) (*Armazem, error) {
	cfg := mysql.NewConfig()
	cfg.Net = "tcp"
	cfg.Addr = net.JoinHostPort(os.Getenv("DB_HOST"), valorOu("DB_PORT", "3306"))
	cfg.User = os.Getenv("DB_USER")
	cfg.Passwd = os.Getenv("DB_PASS")
	cfg.DBName = os.Getenv("DB_NAME")
	for _, nome := range []string{"DB_HOST", "DB_USER", "DB_NAME"} {
		if os.Getenv(nome) == "" {
			return nil, fmt.Errorf("falta a variável de ambiente %s", nome)
		}
	}
	return abrir(ctx, cfg)
}

func abrir(ctx context.Context, cfg *mysql.Config) (*Armazem, error) {
	cfg.Timeout = 10 * time.Second
	cfg.ReadTimeout = 30 * time.Second
	cfg.WriteTimeout = 30 * time.Second
	cfg.ClientFoundRows = true // um UPDATE que não muda valores conta na mesma
	conector, err := mysql.NewConnector(cfg)
	if err != nil {
		return nil, fmt.Errorf("configuração da base de dados: %w", err)
	}
	db := sql.OpenDB(conector)
	db.SetMaxOpenConns(10)
	db.SetConnMaxLifetime(5 * time.Minute)
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("ligação a %s/%s: %w", cfg.Addr, cfg.DBName, err)
	}
	maquina, _ := os.Hostname()
	return &Armazem{db: db, executor: cortar(fmt.Sprintf("%s:%d:%d", maquina, os.Getpid(), time.Now().UnixNano()), 100)}, nil
}

func valorOu(nome, omissao string) string {
	if v := os.Getenv(nome); v != "" {
		return v
	}
	return omissao
}

// Fechar termina as ligações.
func (a *Armazem) Fechar() error { return a.db.Close() }

// Criar regista e inicia logo uma execução, para o modo de execução única.
func (a *Armazem) Criar(ctx context.Context, codigo string, sombra bool) (*Execucao, error) {
	r, err := a.db.ExecContext(ctx,
		`INSERT INTO Execucao_Scraping (loja_codigo, motor, sombra, estado, iniciada_em, batimento_em, tentativas, executor)
		 VALUES (?, 'go', ?, 'em_curso', NOW(), NOW(), 1, ?)`, codigo, sombra, a.executor)
	if repetida(err) {
		return nil, ErrOcupada
	}
	if err != nil {
		return nil, fmt.Errorf("criar execução: %w", err)
	}
	id, err := r.LastInsertId()
	return &Execucao{ID: id, Loja: codigo, executor: a.executor}, err
}

// Apanhar reserva a execução pendente mais antiga das lojas indicadas. Devolve
// nil quando não há nada para fazer. Vários motores podem chamá-lo ao mesmo
// tempo: SKIP LOCKED evita que esperem uns pelos outros, e o índice único de
// loja_em_curso impede duas recolhas simultâneas da mesma loja.
func (a *Armazem) Apanhar(ctx context.Context, lojas []string) (*Execucao, error) {
	if len(lojas) == 0 {
		return nil, nil
	}
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, fmt.Errorf("procurar pedidos: %w", err)
	}
	defer tx.Rollback()

	args := make([]any, len(lojas))
	for i, l := range lojas {
		args[i] = l
	}
	e := &Execucao{executor: a.executor}
	err = tx.QueryRowContext(ctx,
		`SELECT e.id, e.loja_codigo FROM Execucao_Scraping e
		  WHERE e.motor = 'go' AND e.estado = 'pendente' AND e.loja_codigo IN (?`+strings.Repeat(", ?", len(lojas)-1)+`)
		    AND NOT EXISTS (SELECT 1 FROM Execucao_Scraping c WHERE c.loja_em_curso = e.loja_codigo)
		  ORDER BY e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED`, args...).Scan(&e.ID, &e.Loja)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("procurar pedidos: %w", err)
	}
	// O que ficou de uma tentativa anterior é recolhido de novo.
	if _, err := tx.ExecContext(ctx, `DELETE FROM Oferta_Bruta WHERE id_execucao = ?`, e.ID); err != nil {
		return nil, fmt.Errorf("limpar tentativa anterior: %w", err)
	}
	_, err = tx.ExecContext(ctx,
		`UPDATE Execucao_Scraping
		    SET estado = 'em_curso', iniciada_em = NOW(), batimento_em = NOW(), terminada_em = NULL,
		        tentativas = tentativas + 1, executor = ?, total_ofertas = 0, erro = NULL
		  WHERE id = ?`, a.executor, e.ID)
	if repetida(err) {
		return nil, nil // outro motor começou entretanto a mesma loja
	}
	if err != nil {
		return nil, fmt.Errorf("reservar execução %d: %w", e.ID, err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("reservar execução %d: %w", e.ID, err)
	}
	return e, nil
}

// RecuperarAbandonadas trata as execuções cujo motor deixou de dar sinal:
// voltam à fila, ou falham se já foram tentadas demasiadas vezes.
func (a *Armazem) RecuperarAbandonadas(ctx context.Context) (int64, error) {
	r, err := a.db.ExecContext(ctx,
		`UPDATE Execucao_Scraping
		    SET erro = CONCAT('Execução abandonada: sem sinal do motor desde ', COALESCE(batimento_em, 'o início')),
		        terminada_em = IF(tentativas >= ?, NOW(), NULL),
		        executor = NULL,
		        estado = IF(tentativas >= ?, 'falhou', 'pendente')
		  WHERE motor = 'go' AND estado = 'em_curso'
		    AND COALESCE(batimento_em, iniciada_em, pedida_em) < NOW() - INTERVAL ? SECOND`,
		maxTentativas, maxTentativas, int(Abandono.Seconds()))
	if err != nil {
		return 0, fmt.Errorf("recuperar execuções abandonadas: %w", err)
	}
	return r.RowsAffected()
}

// Bater dá sinal de vida. Devolve ErrPerdida se a execução já não é nossa.
func (a *Armazem) Bater(ctx context.Context, e *Execucao) error {
	r, err := a.db.ExecContext(ctx,
		`UPDATE Execucao_Scraping SET batimento_em = NOW() WHERE id = ? AND estado = 'em_curso' AND executor = ?`, e.ID, e.executor)
	return exigirLinha(r, err)
}

// Guardar grava ofertas. Uma repetida (mesmo ID na loja) é ignorada: o mesmo
// artigo aparece em várias secções.
func (a *Armazem) Guardar(ctx context.Context, e *Execucao, ofertas []loja.Oferta) error {
	for len(ofertas) > 0 {
		n := min(len(ofertas), tamanhoLote)
		if err := a.guardarLote(ctx, e, ofertas[:n]); err != nil {
			return err
		}
		ofertas = ofertas[n:]
	}
	return nil
}

func (a *Armazem) guardarLote(ctx context.Context, e *Execucao, ofertas []loja.Oferta) error {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("gravar ofertas: %w", err)
	}
	defer tx.Rollback()

	// Prende a linha: enquanto gravamos, ninguém dá a execução por terminada.
	var id int64
	err = tx.QueryRowContext(ctx,
		`SELECT id FROM Execucao_Scraping WHERE id = ? AND estado = 'em_curso' AND executor = ? FOR SHARE`, e.ID, e.executor).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrPerdida
	}
	if err != nil {
		return fmt.Errorf("gravar ofertas: %w", err)
	}

	const linha = "(?, ?, ?, ?, ?, ?, ?, ?, ?, 'AOA', ?, ?, ?, ?, ?, NOW() - INTERVAL ? SECOND)"
	args := make([]any, 0, len(ofertas)*15)
	for _, o := range ofertas {
		var preco, quantidade any
		if o.Preco != nil {
			preco = o.Preco.String()
		}
		if o.Quantidade != nil {
			quantidade = *o.Quantidade
		}
		args = append(args, e.ID, e.Loja, cortar(o.IDExterno, 255), cortar(o.Nome, 500), nulo(o.Marca, 255), nulo(o.Referencia, 255),
			nulo(o.Cor, 120), nulo(o.Categoria, 1000), preco, o.EmStock, quantidade, nulo(o.URL, 1000), nulo(o.Imagem, 1000),
			nulo(o.Origem, 50), max(0, int(time.Since(o.RecolhidaEm).Seconds())))
	}
	_, err = tx.ExecContext(ctx,
		`INSERT INTO Oferta_Bruta
		   (id_execucao, loja_codigo, id_externo, nome, marca, referencia, cor, categoria_origem, preco, moeda,
		    em_stock, quantidade, url, imagem, origem, recolhida_em)
		 VALUES `+linha+strings.Repeat(", "+linha, len(ofertas)-1)+`
		 ON DUPLICATE KEY UPDATE id_externo = Oferta_Bruta.id_externo`, args...)
	if err != nil {
		return fmt.Errorf("gravar ofertas: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("gravar ofertas: %w", err)
	}
	return nil
}

// Terminar fecha a execução. completo só conta numa execução concluída.
func (a *Armazem) Terminar(ctx context.Context, e *Execucao, estado Estado, completo bool, erro string) error {
	r, err := a.db.ExecContext(ctx,
		`UPDATE Execucao_Scraping
		    SET estado = ?, catalogo_completo = ?, erro = ?, terminada_em = NOW(), batimento_em = NOW(),
		        total_ofertas = (SELECT COUNT(*) FROM Oferta_Bruta WHERE id_execucao = ?)
		  WHERE id = ? AND estado = 'em_curso' AND executor = ?`,
		string(estado), completo && estado == Concluida, nulo(erro, 1000), e.ID, e.ID, e.executor)
	return exigirLinha(r, err)
}

// Devolver põe a execução de novo na fila, quando o motor é parado a meio. Não
// conta como tentativa.
func (a *Armazem) Devolver(ctx context.Context, e *Execucao) error {
	r, err := a.db.ExecContext(ctx,
		`UPDATE Execucao_Scraping
		    SET estado = 'pendente', tentativas = GREATEST(tentativas - 1, 0), executor = NULL, erro = 'Motor reiniciado a meio da recolha'
		  WHERE id = ? AND estado = 'em_curso' AND executor = ?`, e.ID, e.executor)
	return exigirLinha(r, err)
}

func exigirLinha(r sql.Result, err error) error {
	if err != nil {
		return fmt.Errorf("actualizar execução: %w", err)
	}
	if n, err := r.RowsAffected(); err != nil || n == 0 {
		return errors.Join(ErrPerdida, err)
	}
	return nil
}

// repetida diz se o erro é de chave única (ER_DUP_ENTRY).
func repetida(err error) bool {
	var m *mysql.MySQLError
	return errors.As(err, &m) && m.Number == 1062
}

// cortar limita o texto ao tamanho da coluna, em caracteres.
func cortar(texto string, maximo int) string {
	n := 0
	for i := range texto {
		if n == maximo {
			return texto[:i]
		}
		n++
	}
	return texto
}

func nulo(texto string, maximo int) any {
	if texto == "" {
		return nil
	}
	return cortar(texto, maximo)
}
