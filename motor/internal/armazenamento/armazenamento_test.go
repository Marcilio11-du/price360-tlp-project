package armazenamento

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"

	"xepreco/motor/internal/loja"
)

// ligar APAGA e recria uma base própria (<TEST_DB_NAME>_motor_go), com as
// tabelas tal como o Node as cria. Salta se TEST_DB_PORT não estiver definido.
func ligar(t *testing.T) *Armazem {
	t.Helper()
	if os.Getenv("TEST_DB_PORT") == "" {
		t.Skip("TEST_DB_PORT não definido")
	}
	cfg := mysql.NewConfig()
	cfg.Net, cfg.Addr = "tcp", ou("TEST_DB_HOST", "127.0.0.1")+":"+os.Getenv("TEST_DB_PORT")
	cfg.User, cfg.Passwd = ou("TEST_DB_USER", "root"), ou("TEST_DB_PASS", "teste")
	nome := ou("TEST_DB_NAME", "xe_preco_teste") + "_motor_go"

	servidor, err := sql.Open("mysql", cfg.FormatDSN())
	if err != nil {
		t.Fatal(err)
	}
	defer servidor.Close()
	for _, comando := range []string{"DROP DATABASE IF EXISTS `" + nome + "`", "CREATE DATABASE `" + nome + "` CHARACTER SET utf8mb4"} {
		if _, err := servidor.Exec(comando); err != nil {
			t.Fatal(err)
		}
	}
	cfg.DBName = nome
	a, err := abrir(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Fechar() })

	esquema, err := os.ReadFile("../../../src/config/initDatabase.js")
	if err != nil {
		t.Fatal(err)
	}
	tabelas := regexp.MustCompile("(?s)CREATE TABLE IF NOT EXISTS (?:Execucao_Scraping|Oferta_Bruta) [^`]*").FindAllString(string(esquema), -1)
	if len(tabelas) != 2 {
		t.Fatalf("esperava 2 tabelas em initDatabase.js, encontrei %d", len(tabelas))
	}
	for _, tabela := range tabelas {
		if _, err := a.db.Exec(tabela); err != nil {
			t.Fatal(err)
		}
	}
	return a
}

func ou(nome, omissao string) string {
	if v, ok := os.LookupEnv(nome); ok {
		return v
	}
	return omissao
}

func (a *Armazem) ler(t *testing.T, sqlTexto string, args ...any) string {
	t.Helper()
	var v sql.NullString
	if err := a.db.QueryRow(sqlTexto, args...).Scan(&v); err != nil {
		t.Fatalf("%s: %v", sqlTexto, err)
	}
	return v.String
}

func (a *Armazem) fazer(t *testing.T, sqlTexto string, args ...any) {
	t.Helper()
	if _, err := a.db.Exec(sqlTexto, args...); err != nil {
		t.Fatal(err)
	}
}

func pedir(t *testing.T, a *Armazem, codigos ...string) {
	for _, c := range codigos {
		a.fazer(t, `INSERT INTO Execucao_Scraping (loja_codigo, motor) VALUES (?, 'go')`, c)
	}
}

func oferta(id string, preco loja.Centimos) loja.Oferta {
	o, _ := loja.Normalizar(loja.Oferta{IDExterno: id, Nome: "Artigo " + id, Preco: &preco, EmStock: true, URL: "https://l/" + id})
	return o
}

var ctx = context.Background()

func TestGuardarETerminar(t *testing.T) {
	a := ligar(t)
	e, err := a.Criar(ctx, "ncr", true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Criar(ctx, "ncr", true); !errors.Is(err, ErrOcupada) {
		t.Errorf("duas execuções da mesma loja: %v", err)
	}

	cinco, grande := int64(5), loja.Centimos(999_999_999_999)
	completa := loja.Oferta{IDExterno: "b", Nome: strings.Repeat("ã", 600), Marca: "HP", Referencia: "R", Cor: "Preto", Categoria: "C",
		Preco: &grande, EmStock: true, Quantidade: &cinco, URL: "u", Imagem: "i", Origem: "o", RecolhidaEm: time.Now().Add(-time.Hour)}
	semPreco, _ := loja.Normalizar(loja.Oferta{IDExterno: "B", Nome: "Sem preço 4″"})
	lote := []loja.Oferta{oferta("a", 31128712), completa, semPreco, oferta("a", 100)}
	for i := range 250 {
		lote = append(lote, oferta(fmt.Sprint("n", i), 100))
	}
	if err := a.Guardar(ctx, e, lote); err != nil {
		t.Fatal(err)
	}
	if err := a.Guardar(ctx, e, lote[:1]); err != nil {
		t.Errorf("repetida: %v", err)
	}
	for consulta, esperado := range map[string]string{
		"SELECT COUNT(*) FROM Oferta_Bruta": "253",
		"SELECT CONCAT_WS('|', preco, moeda, em_stock, IFNULL(quantidade, 'nulo')) FROM Oferta_Bruta WHERE id_externo = 'a'": "311287.12|AOA|1|nulo",
		"SELECT CONCAT_WS('|', preco, quantidade, CHAR_LENGTH(nome), marca, cor) FROM Oferta_Bruta WHERE id_externo = 'b'":   "9999999999.99|5|500|HP|Preto",
		"SELECT CONCAT_WS('|', IFNULL(preco, 'nulo'), quantidade, em_stock, nome) FROM Oferta_Bruta WHERE id_externo = 'B'":  "nulo|0|0|Sem preço 4″",
		"SELECT TIMESTAMPDIFF(MINUTE, recolhida_em, NOW()) BETWEEN 59 AND 61 FROM Oferta_Bruta WHERE id_externo = 'b'":       "1",
		"SELECT COUNT(*) FROM Oferta_Bruta WHERE processada_em IS NOT NULL OR loja_codigo <> 'ncr'":                          "0",
	} {
		if v := a.ler(t, consulta); v != esperado {
			t.Errorf("%s = %q; esperava %q", consulta, v, esperado)
		}
	}

	if err := a.Terminar(ctx, e, Concluida, true, ""); err != nil {
		t.Fatal(err)
	}
	if v := a.ler(t, "SELECT CONCAT_WS('|', estado, catalogo_completo, total_ofertas, sombra, terminada_em IS NOT NULL, erro IS NULL) FROM Execucao_Scraping"); v != "concluida|1|253|1|1|1" {
		t.Errorf("execução: %s", v)
	}
	// Depois de terminada já não se lhe toca.
	for nome, err := range map[string]error{"Guardar": a.Guardar(ctx, e, lote[:1]), "Bater": a.Bater(ctx, e), "Terminar": a.Terminar(ctx, e, Falhou, false, "")} {
		if !errors.Is(err, ErrPerdida) {
			t.Errorf("%s: %v", nome, err)
		}
	}
}

func TestSoUmaExecucaoConcluidaEstaCompleta(t *testing.T) {
	a := ligar(t)
	e, _ := a.Criar(ctx, "ncr", false)
	if err := a.Terminar(ctx, e, Falhou, true, strings.Repeat("é", 2000)); err != nil {
		t.Fatal(err)
	}
	if v := a.ler(t, "SELECT CONCAT(catalogo_completo, CHAR_LENGTH(erro)) FROM Execucao_Scraping"); v != "01000" {
		t.Error(v)
	}
}

func TestApanharSemRepetir(t *testing.T) {
	a := ligar(t)
	lojas := []string{"ncr", "itec", "ishop", "buitanda"}
	pedir(t, a, "ncr", "ncr", "itec", "ishop", "buitanda", "desconhecida")

	var (
		mu        sync.Mutex
		apanhadas = map[string]int{}
		espera    sync.WaitGroup
	)
	for range 12 {
		espera.Go(func() {
			for range 5 {
				e, err := a.Apanhar(ctx, lojas)
				if err != nil {
					t.Error(err)
				}
				if e != nil {
					mu.Lock()
					apanhadas[e.Loja]++
					mu.Unlock()
				}
			}
		})
	}
	espera.Wait()
	for _, l := range lojas {
		if apanhadas[l] != 1 {
			t.Errorf("%s apanhada %d vezes", l, apanhadas[l])
		}
	}
	// O segundo pedido da NCR espera pelo fim do primeiro; a loja desconhecida fica na fila.
	if v := a.ler(t, "SELECT GROUP_CONCAT(loja_codigo ORDER BY id) FROM Execucao_Scraping WHERE estado = 'pendente'"); v != "ncr,desconhecida" {
		t.Error(v)
	}
}

func TestRecuperarAbandonadas(t *testing.T) {
	a := ligar(t)
	pedir(t, a, "ncr")
	envelhecer := func() { a.fazer(t, "UPDATE Execucao_Scraping SET batimento_em = NOW() - INTERVAL 10 MINUTE") }

	e, _ := a.Apanhar(ctx, []string{"ncr"})
	if err := a.Guardar(ctx, e, []loja.Oferta{oferta("a", 100)}); err != nil {
		t.Fatal(err)
	}
	if n, err := a.RecuperarAbandonadas(ctx); n != 0 || err != nil {
		t.Errorf("com sinal recente: %d, %v", n, err)
	}
	envelhecer()
	if n, err := a.RecuperarAbandonadas(ctx); n != 1 || err != nil {
		t.Errorf("sem sinal: %d, %v", n, err)
	}
	if err := a.Bater(ctx, e); !errors.Is(err, ErrPerdida) {
		t.Errorf("o motor antigo tem de saber que a perdeu: %v", err)
	}

	e, err := a.Apanhar(ctx, []string{"ncr"})
	if e == nil || err != nil {
		t.Fatalf("devia voltar à fila: %v", err)
	}
	if v := a.ler(t, "SELECT COUNT(*) FROM Oferta_Bruta"); v != "0" {
		t.Errorf("ficaram %s ofertas da tentativa anterior", v)
	}
	envelhecer()
	if _, err := a.RecuperarAbandonadas(ctx); err != nil {
		t.Fatal(err)
	}
	if v := a.ler(t, "SELECT CONCAT_WS('|', estado, tentativas, terminada_em IS NOT NULL) FROM Execucao_Scraping"); v != "falhou|2|1" {
		t.Errorf("à segunda desiste-se: %s", v)
	}
}

func TestDevolver(t *testing.T) {
	a := ligar(t)
	pedir(t, a, "ncr")
	for range 5 { // reiniciar o motor não esgota as tentativas
		e, err := a.Apanhar(ctx, []string{"ncr"})
		if e == nil || err != nil {
			t.Fatal(err)
		}
		if err := a.Devolver(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	if v := a.ler(t, "SELECT CONCAT(estado, tentativas) FROM Execucao_Scraping"); v != "pendente0" {
		t.Error(v)
	}
}

func TestOsErrosNaoMostramAPalavraPasse(t *testing.T) {
	t.Setenv("DB_HOST", "127.0.0.1")
	t.Setenv("DB_PORT", "1")
	t.Setenv("DB_USER", "u")
	t.Setenv("DB_NAME", "n")
	t.Setenv("DB_PASS", "segredo-que-nao-pode-sair")
	_, err := Abrir(ctx)
	if err == nil || strings.Contains(err.Error(), "segredo") {
		t.Errorf("%v", err)
	}
	t.Setenv("DB_NAME", "")
	if _, err := Abrir(ctx); err == nil || !strings.Contains(err.Error(), "DB_NAME") {
		t.Errorf("%v", err)
	}
}
