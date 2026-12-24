// Package execucao leva uma recolha do princípio ao fim: recolhe a loja, grava
// as ofertas em lotes, dá sinal de vida e regista o estado final.
package execucao

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"xepreco/motor/internal/armazenamento"
	"xepreco/motor/internal/loja"
)

const (
	tamanhoLote = 50
	// tempoDeFecho para gravar o que falta depois de cancelada a recolha.
	tempoDeFecho = 15 * time.Second
)

// ErrParagem é a causa do cancelamento quando o motor recebe ordem para parar.
var ErrParagem = errors.New("motor parado")

// errTempo é a causa do cancelamento quando a recolha demora demais.
var errTempo = errors.New("tempo máximo da recolha ultrapassado")

// Armazem é o que uma execução precisa da base de dados.
type Armazem interface {
	Guardar(context.Context, *armazenamento.Execucao, []loja.Oferta) error
	Bater(context.Context, *armazenamento.Execucao) error
	Terminar(ctx context.Context, e *armazenamento.Execucao, estado armazenamento.Estado, completo bool, erro string) error
	Devolver(context.Context, *armazenamento.Execucao) error
}

// Opcoes de uma execução.
type Opcoes struct {
	TempoMaximo time.Duration
	Batimento   time.Duration // intervalo entre sinais de vida
	// Devolver: ao parar o motor, a execução volta à fila em vez de falhar.
	Devolver bool
}

// Resultado de uma execução, para os registos.
type Resultado struct {
	Estado   armazenamento.Estado
	Ofertas  int
	Completo bool
	Mensagem string
}

// Correr recolhe a loja e regista o resultado. O erro devolvido é sempre nosso
// (base de dados, execução perdida, paragem); os problemas da loja ficam no estado.
func Correr(ctx context.Context, a Armazem, e *armazenamento.Execucao, l loja.Loja, o Opcoes) (Resultado, error) {
	registo := slog.With("loja", l.Codigo(), "execucao", e.ID)
	registo.Info("recolha iniciada")
	inicio := time.Now()

	recolha, cancelar := context.WithCancelCause(ctx)
	defer cancelar(nil)
	recolha, cancelarTempo := context.WithTimeoutCause(recolha, o.TempoMaximo, errTempo)
	defer cancelarTempo()

	var espera sync.WaitGroup
	espera.Go(func() { darSinal(recolha, a, e, o.Batimento, cancelar) })

	var (
		vistos      = map[string]bool{}
		lote        []loja.Oferta
		descartadas int
	)
	emitir := func(oferta loja.Oferta) error {
		if recolha.Err() != nil {
			return context.Cause(recolha)
		}
		oferta, ok := loja.Normalizar(oferta)
		if !ok {
			descartadas++
			registo.Warn("oferta descartada: sem nome ou identificador", "nome", oferta.Nome, "url", oferta.URL)
			return nil
		}
		// O mesmo artigo sai em várias secções: fica a primeira.
		if vistos[oferta.IDExterno] {
			return nil
		}
		vistos[oferta.IDExterno] = true
		lote = append(lote, oferta)
		if len(lote) < tamanhoLote {
			return nil
		}
		err := a.Guardar(recolha, e, lote)
		if err == nil {
			lote = lote[:0]
		}
		return err
	}

	resumo, err := recolher(recolha, l, emitir)
	causa := context.Cause(recolha)
	cancelar(nil)
	espera.Wait()

	resultado := Resultado{Ofertas: len(vistos), Completo: resumo.Completo && descartadas == 0}
	if descartadas > 0 {
		resumo.Avisos = append(resumo.Avisos, fmt.Sprintf("%d ofertas sem nome ou identificador", descartadas))
	}
	if errors.Is(causa, armazenamento.ErrPerdida) || errors.Is(err, armazenamento.ErrPerdida) {
		return resultado, armazenamento.ErrPerdida
	}

	// Daqui para a frente grava-se mesmo que o motor esteja a parar.
	fecho, terminar := context.WithTimeout(context.WithoutCancel(ctx), tempoDeFecho)
	defer terminar()

	if err != nil && errors.Is(causa, ErrParagem) && o.Devolver {
		registo.Info("recolha interrompida: volta à fila")
		return resultado, errors.Join(ErrParagem, a.Devolver(fecho, e))
	}
	if errGravar := a.Guardar(fecho, e, lote); errGravar != nil {
		err = errors.Join(err, errGravar)
	}

	resultado.Mensagem = strings.Join(resumo.Avisos, "; ")
	switch {
	case err == nil:
		resultado.Estado = armazenamento.Concluida
	case errors.Is(err, loja.ErrBloqueada):
		resultado.Estado, resultado.Mensagem = armazenamento.Bloqueada, err.Error()
	default:
		resultado.Estado, resultado.Mensagem = armazenamento.Falhou, err.Error()
		if causa != nil {
			resultado.Mensagem = causa.Error()
		}
	}
	resultado.Completo = resultado.Completo && err == nil

	if errFim := a.Terminar(fecho, e, resultado.Estado, resultado.Completo, resultado.Mensagem); errFim != nil {
		return resultado, errFim
	}
	registo.Info("recolha terminada", "estado", resultado.Estado, "ofertas", resultado.Ofertas,
		"catalogo_completo", resultado.Completo, "duracao", time.Since(inicio).Round(time.Second), "mensagem", resultado.Mensagem)
	if err != nil && !loja.DaLoja(err) {
		return resultado, err
	}
	return resultado, nil
}

// recolher protege o motor de um erro de programação numa loja.
func recolher(ctx context.Context, l loja.Loja, emitir func(loja.Oferta) error) (r loja.Resumo, err error) {
	defer func() {
		if p := recover(); p != nil {
			r.Completo = false
			err = loja.Inesperado("erro interno ao ler %s: %v", l.Codigo(), p)
		}
	}()
	return l.Recolher(ctx, emitir)
}

// darSinal actualiza o sinal de vida até a recolha acabar, e cancela-a se a
// execução deixou de ser nossa.
func darSinal(ctx context.Context, a Armazem, e *armazenamento.Execucao, intervalo time.Duration, cancelar context.CancelCauseFunc) {
	relogio := time.NewTicker(intervalo)
	defer relogio.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-relogio.C:
			if err := a.Bater(ctx, e); errors.Is(err, armazenamento.ErrPerdida) {
				cancelar(armazenamento.ErrPerdida)
				return
			} else if err != nil && ctx.Err() == nil {
				slog.Warn("sinal de vida falhou", "execucao", e.ID, "erro", err)
			}
		}
	}
}
