// Package apoio tem o que os testes das lojas partilham: respostas gravadas e
// um servidor local que faz de loja.
package apoio

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

// Desafio é uma página de verificação.
const Desafio = `<html><head><title>Just a moment...</title></head></html>`

// Ler devolve um ficheiro de testdata.
func Ler(t *testing.T, nome string) string {
	t.Helper()
	_, este, _, _ := runtime.Caller(0)
	dados, err := os.ReadFile(filepath.Join(filepath.Dir(este), "../../testdata", nome))
	if err != nil {
		t.Fatal(err)
	}
	return string(dados)
}

// Servidor é uma loja local. Responde 404 a /robots.txt e regista os outros pedidos.
type Servidor struct {
	Base    string
	Cliente *cliente.Cliente
	mu      sync.Mutex
	pedidos []string
}

// Pedidos devolve os endereços pedidos até agora.
func (s *Servidor) Pedidos() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.pedidos...)
}

// Servir arranca uma loja local com as respostas indicadas e um cliente sem esperas.
func Servir(t *testing.T, responder http.HandlerFunc) *Servidor {
	t.Helper()
	s := &Servidor{}
	http := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/robots.txt" {
			http.NotFound(w, r)
			return
		}
		s.mu.Lock()
		s.pedidos = append(s.pedidos, r.URL.RequestURI())
		s.mu.Unlock()
		responder(w, r)
	}))
	t.Cleanup(http.Close)
	s.Base = http.URL
	c, err := cliente.Novo(cliente.Opcoes{Base: http.URL, Intervalo: time.Microsecond, Espera: time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	s.Cliente = c
	return s
}

// Texto responde sempre o mesmo corpo.
func Texto(corpo string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { escrever(w, corpo) }
}

func escrever(w http.ResponseWriter, corpo string) {
	if limpo := strings.TrimSpace(corpo); strings.HasPrefix(limpo, "{") || strings.HasPrefix(limpo, "[") {
		w.Header().Set("Content-Type", "application/json")
	}
	_, _ = w.Write([]byte(corpo))
}

// Recolher corre a loja e devolve as ofertas já normalizadas.
func Recolher(t *testing.T, l loja.Loja) ([]loja.Oferta, loja.Resumo, error) {
	t.Helper()
	var ofertas []loja.Oferta
	resumo, err := l.Recolher(context.Background(), func(o loja.Oferta) error {
		if o, ok := loja.Normalizar(o); ok {
			ofertas = append(ofertas, o)
		}
		return nil
	})
	return ofertas, resumo, err
}

// Preco devolve o preço em texto, ou "" se não houver.
func Preco(o loja.Oferta) string {
	if o.Preco == nil {
		return ""
	}
	return o.Preco.String()
}

// ExigirFalhas verifica que um challenge é bloqueio, sem insistir, e que uma
// página sem os dados esperados é falha e nunca "sem resultados".
func ExigirFalhas(t *testing.T, nova func(*Servidor) loja.Loja, vazios ...string) {
	t.Helper()
	s := Servir(t, Texto(Desafio))
	_, r, err := Recolher(t, nova(s))
	if !errors.Is(err, loja.ErrBloqueada) || r.Completo || len(s.Pedidos()) != 1 {
		t.Errorf("challenge: erro %v, completo %v, %d pedidos", err, r.Completo, len(s.Pedidos()))
	}
	for _, corpo := range append(vazios, `<html><body><h1>Nova loja</h1></body></html>`) {
		_, r, err := Recolher(t, nova(Servir(t, Texto(corpo))))
		if !errors.Is(err, loja.ErrInesperado) || r.Completo {
			t.Errorf("%q: erro %v, completo %v", corpo, err, r.Completo)
		}
	}
}
