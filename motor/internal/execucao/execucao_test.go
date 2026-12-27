package execucao

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"xepreco/motor/internal/armazenamento"
	"xepreco/motor/internal/loja"
)

// lojaFalsa emite n ofertas e termina com o resultado indicado.
type lojaFalsa struct {
	n      int
	resumo loja.Resumo
	fim    func(context.Context) error
}

func (lojaFalsa) Codigo() string { return "falsa" }
func (l lojaFalsa) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	for i := range l.n {
		// Cada artigo sai duas vezes, como nas lojas com várias secções.
		for range 2 {
			if err := emitir(loja.Oferta{IDExterno: fmt.Sprint(i), Nome: "Artigo"}); err != nil {
				return l.resumo, err
			}
		}
	}
	if l.fim != nil {
		return l.resumo, l.fim(ctx)
	}
	return l.resumo, nil
}

type memoria struct {
	mu         sync.Mutex
	guardadas  int
	final      string
	devolvida  bool
	erroBater  error
	erroGravar error
}

func (m *memoria) Guardar(ctx context.Context, _ *armazenamento.Execucao, o []loja.Oferta) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.erroGravar != nil {
		return m.erroGravar
	}
	m.guardadas += len(o)
	return ctx.Err()
}
func (m *memoria) Bater(context.Context, *armazenamento.Execucao) error { return m.erroBater }
func (m *memoria) Terminar(ctx context.Context, _ *armazenamento.Execucao, estado armazenamento.Estado, completo bool, erro string) error {
	m.final = fmt.Sprintf("%s|%t|%s", estado, completo, erro)
	return ctx.Err()
}
func (m *memoria) Devolver(ctx context.Context, _ *armazenamento.Execucao) error {
	m.devolvida = true
	return ctx.Err()
}

func correr(ctx context.Context, m *memoria, l loja.Loja, o Opcoes) error {
	if o.TempoMaximo == 0 {
		o.TempoMaximo = time.Minute
	}
	if o.Batimento == 0 {
		o.Batimento = 10 * time.Millisecond
	}
	_, err := Correr(ctx, m, &armazenamento.Execucao{ID: 1}, l, o)
	return err
}

func esperarFim(ctx context.Context) error { <-ctx.Done(); return context.Cause(ctx) }

func TestEstadosFinais(t *testing.T) {
	devolve := func(err error) func(context.Context) error { return func(context.Context) error { return err } }
	completo := loja.Resumo{Completo: true}
	for _, c := range []struct {
		nome, final string
		loja        lojaFalsa
		o           Opcoes
	}{
		{"concluída", "concluida|true|", lojaFalsa{n: 120, resumo: completo}, Opcoes{}},
		{"com avisos", "concluida|false|s1: x", lojaFalsa{n: 120, resumo: loja.Resumo{Avisos: []string{"s1: x"}}}, Opcoes{}},
		{"bloqueada", "bloqueada|false|loja bloqueada", lojaFalsa{n: 120, resumo: completo, fim: devolve(&loja.Erro{Tipo: loja.ErrBloqueada})}, Opcoes{}},
		{"falhou", "falhou|false|resposta inesperada: x", lojaFalsa{n: 120, resumo: completo, fim: devolve(loja.Inesperado("x"))}, Opcoes{}},
		{"tempo máximo", "falhou|false|tempo máximo", lojaFalsa{n: 120, fim: esperarFim}, Opcoes{TempoMaximo: 30 * time.Millisecond}},
		{"panic", "falhou|false|resposta inesperada: erro interno", lojaFalsa{n: 120, fim: func(context.Context) error { panic("x") }}, Opcoes{}},
	} {
		m := &memoria{}
		err := correr(context.Background(), m, c.loja, c.o)
		if !strings.HasPrefix(m.final, c.final) || m.guardadas != 120 || m.devolvida {
			t.Errorf("%s: %q, %d guardadas, %v", c.nome, m.final, m.guardadas, err)
		}
	}
}

func TestParagem(t *testing.T) {
	for _, devolver := range []bool{true, false} {
		m := &memoria{}
		ctx, cancelar := context.WithCancelCause(context.Background())
		time.AfterFunc(30*time.Millisecond, func() { cancelar(ErrParagem) })
		err := correr(ctx, m, lojaFalsa{n: 10, fim: esperarFim}, Opcoes{Devolver: devolver})
		if !errors.Is(err, ErrParagem) || m.devolvida != devolver {
			t.Errorf("devolver=%v: %v, devolvida=%v", devolver, err, m.devolvida)
		}
		if !devolver && (m.final != "falhou|false|motor parado" || m.guardadas != 10) {
			t.Errorf("%q, %d guardadas", m.final, m.guardadas)
		}
	}
}

func TestExecucaoPerdidaCancelaARecolha(t *testing.T) {
	m := &memoria{erroBater: armazenamento.ErrPerdida}
	if err := correr(context.Background(), m, lojaFalsa{n: 10, fim: esperarFim}, Opcoes{Devolver: true}); !errors.Is(err, armazenamento.ErrPerdida) {
		t.Error(err)
	}
	if m.final != "" || m.devolvida || m.guardadas != 0 {
		t.Errorf("não se escreve numa execução alheia: %+v", m.final)
	}
}

func TestFalhaAGravarNaoEConcluida(t *testing.T) {
	m := &memoria{erroGravar: errors.New("sem espaço")}
	err := correr(context.Background(), m, lojaFalsa{n: 10, resumo: loja.Resumo{Completo: true}}, Opcoes{})
	if err == nil || !strings.HasPrefix(m.final, "falhou|false|") {
		t.Errorf("%v, %q", err, m.final)
	}
}

func TestOfertasSemIdentificador(t *testing.T) {
	m := &memoria{}
	_ = correr(context.Background(), m, semID{}, Opcoes{})
	if m.final != "concluida|false|1 ofertas sem nome ou identificador" {
		t.Error(m.final)
	}
}

type semID struct{}

func (semID) Codigo() string { return "falsa" }
func (semID) Recolher(_ context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	return loja.Resumo{Completo: true}, emitir(loja.Oferta{Nome: "Artigo"})
}
