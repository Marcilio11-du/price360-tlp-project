package cliente

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"xepreco/motor/internal/loja"
)

// preparar cria uma loja local; o contador não inclui o robots.txt.
func preparar(t *testing.T, o Opcoes, robots string, responder http.HandlerFunc) (*Cliente, string, *atomic.Int32) {
	t.Helper()
	var n atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/robots.txt" {
			if robots == "" {
				http.NotFound(w, r)
				return
			}
			fmt.Fprint(w, robots)
			return
		}
		n.Add(1)
		responder(w, r)
	}))
	t.Cleanup(s.Close)
	o.Base = s.URL
	if o.Intervalo == 0 {
		o.Intervalo = time.Microsecond
	}
	if o.Espera == 0 {
		o.Espera = time.Millisecond
	}
	c, err := Novo(o)
	if err != nil {
		t.Fatal(err)
	}
	return c, s.URL, &n
}

func TestRepeteSoOQuePassaSozinho(t *testing.T) {
	const desafio = `<title>Just a moment...</title>`
	for _, c := range []struct {
		nome    string
		status  int
		corpo   string
		tipo    error
		pedidos int32
	}{
		{"429", 429, "", loja.ErrTemporario, 3},
		{"500", 500, "", loja.ErrTemporario, 3},
		{"503", 503, "", loja.ErrTemporario, 3},
		{"404", 404, "", loja.ErrInesperado, 1},
		{"401", 401, "", loja.ErrBloqueada, 1},
		{"403", 403, "", loja.ErrBloqueada, 1},
		{"challenge com 200", 200, desafio, loja.ErrBloqueada, 1},
		{"challenge com 503", 503, desafio, loja.ErrBloqueada, 1},
		{"página do challenge", 200, `<script src='/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1'></script>`, loja.ErrBloqueada, 1},
		{"demasiado grande", 200, strings.Repeat("a", 2000), loja.ErrInesperado, 1},
	} {
		t.Run(c.nome, func(t *testing.T) {
			cl, base, n := preparar(t, Opcoes{MaxBytes: 1000}, "", func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(c.status)
				fmt.Fprint(w, c.corpo)
			})
			_, err := cl.Obter(context.Background(), base+"/x", nil)
			var falha *loja.Erro
			if !errors.Is(err, c.tipo) || !errors.As(err, &falha) || falha.Status != c.status || n.Load() != c.pedidos {
				t.Errorf("erro %v, %d pedidos", err, n.Load())
			}
		})
	}
}

func TestRecuperaDeFalhasPassageiras(t *testing.T) {
	for _, status := range []int{429, 500} {
		var n atomic.Int32
		cl, base, _ := preparar(t, Opcoes{}, "", func(w http.ResponseWriter, _ *http.Request) {
			if n.Add(1) < 3 {
				w.WriteHeader(status)
				return
			}
			fmt.Fprint(w, "ok")
		})
		if r, err := cl.Obter(context.Background(), base, nil); err != nil || string(r.Corpo) != "ok" {
			t.Errorf("%d: %v", status, err)
		}
	}
}

func TestOScriptDeAnaliseNaoEChallenge(t *testing.T) {
	for _, corpo := range []string{
		`<html>loja<script>a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'</script></html>`,
		`[{"name": "Livro _cf_chl_ <title>Just a moment"}]`,
	} {
		cl, base, _ := preparar(t, Opcoes{}, "", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, corpo) })
		if _, err := cl.Obter(context.Background(), base, nil); err != nil {
			t.Errorf("%s: %v", corpo, err)
		}
	}
}

func TestRetryAfter(t *testing.T) {
	agora := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for valor, esperado := range map[string]time.Duration{
		"": 0, "5": 5 * time.Second, "-3": 0, "abc": 0,
		"Thu, 01 Jan 2026 00:00:30 GMT": 30 * time.Second, "Wed, 31 Dec 2025 00:00:00 GMT": 0,
	} {
		if d := esperaPedida(valor, agora); d != esperado {
			t.Errorf("%q = %v; esperava %v", valor, d, esperado)
		}
	}

	var n atomic.Int32
	cl, base, _ := preparar(t, Opcoes{}, "", func(w http.ResponseWriter, _ *http.Request) {
		if n.Add(1) == 1 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(429)
		}
	})
	inicio := time.Now()
	if _, err := cl.Obter(context.Background(), base, nil); err != nil || time.Since(inicio) < time.Second {
		t.Errorf("não respeitou o Retry-After: %v em %v", err, time.Since(inicio))
	}

	// Uma espera longa não se encurta: desiste-se.
	cl, base, pedidos := preparar(t, Opcoes{}, "", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "3600")
		w.WriteHeader(429)
	})
	if _, err := cl.Obter(context.Background(), base, nil); !errors.Is(err, loja.ErrTemporario) || pedidos.Load() != 1 {
		t.Errorf("%v, %d pedidos", err, pedidos.Load())
	}
}

func TestTimeoutECancelamento(t *testing.T) {
	parado := func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}
	cl, base, n := preparar(t, Opcoes{Timeout: 50 * time.Millisecond, Tentativas: 2}, "", parado)
	if _, err := cl.Obter(context.Background(), base, nil); !errors.Is(err, loja.ErrTemporario) || n.Load() != 2 {
		t.Errorf("timeout: %v, %d pedidos", err, n.Load())
	}

	motivo := errors.New("motivo")
	cl, base, n = preparar(t, Opcoes{}, "", parado)
	ctx, cancelar := context.WithCancelCause(context.Background())
	time.AfterFunc(100*time.Millisecond, func() { cancelar(motivo) })
	inicio := time.Now()
	_, err := cl.Obter(ctx, base, nil)
	if !errors.Is(err, motivo) || loja.DaLoja(err) || n.Load() != 1 || time.Since(inicio) > 2*time.Second {
		t.Errorf("cancelamento: %v, %d pedidos, %v", err, n.Load(), time.Since(inicio))
	}

	// Também durante a espera entre tentativas.
	cl, base, _ = preparar(t, Opcoes{Espera: time.Hour}, "", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) })
	ctx, cancelar = context.WithCancelCause(context.Background())
	time.AfterFunc(100*time.Millisecond, func() { cancelar(motivo) })
	if _, err := cl.Obter(ctx, base, nil); !errors.Is(err, motivo) {
		t.Errorf("cancelamento na espera: %v", err)
	}
}

func TestRitmo(t *testing.T) {
	cl, base, _ := preparar(t, Opcoes{Intervalo: 100 * time.Millisecond}, "", func(http.ResponseWriter, *http.Request) {})
	inicio := time.Now()
	for range 3 { // mais o robots.txt: quatro pedidos, três intervalos
		if _, err := cl.Obter(context.Background(), base, nil); err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(inicio); d < 290*time.Millisecond {
		t.Errorf("quatro pedidos em %v", d)
	}
}

func TestSoPedeALoja(t *testing.T) {
	cl, base, n := preparar(t, Opcoes{}, "", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data", http.StatusFound)
	})
	for _, endereco := range []string{"http://localhost.invalido/x", "file:///etc/passwd", base + "/redirecciona"} {
		if _, err := cl.Obter(context.Background(), endereco, nil); !errors.Is(err, loja.ErrInesperado) {
			t.Errorf("%s: %v", endereco, err)
		}
	}
	if n.Load() != 1 {
		t.Errorf("%d pedidos", n.Load())
	}
}

func TestRobots(t *testing.T) {
	cl, base, n := preparar(t, Opcoes{}, "User-agent: *\nDisallow: /busca/", func(http.ResponseWriter, *http.Request) {})
	if _, err := cl.Obter(context.Background(), base+"/busca/x", nil); !errors.Is(err, loja.ErrInesperado) || n.Load() != 0 {
		t.Errorf("%v, %d pedidos", err, n.Load())
	}
	if _, err := cl.Obter(context.Background(), base+"/loja", nil); err != nil {
		t.Error(err)
	}

	const ficheiro = `
User-agent: OutroBot
Disallow: /

User-agent: *
User-agent: MaisUm
Allow: /
Disallow: /*?*sort_by=   # filtros
Disallow: /*?order=
Disallow: /privado
Allow: /privado/publico
Disallow: /*.pdf$
`
	r := lerRegras([]byte(ficheiro), AgentePorDefeito)
	for caminho, permitido := range map[string]bool{
		"/": true, "/categoria/page-2/": true, "/x?a=1&sort_by=preco": false, "/x?order=asc": false,
		"/privado/a": false, "/privado/publico/a": true, "/a.pdf": false, "/a.pdf?x": true, "/4-iphone?page=1&from-xhr": true,
	} {
		u, _ := url.Parse("https://loja.ao" + caminho)
		if r.permite(u) != permitido {
			t.Errorf("%s: permitido=%v", caminho, !permitido)
		}
	}
	if u, _ := url.Parse("https://loja.ao/"); lerRegras([]byte(ficheiro), "OutroBot/2.0").permite(u) {
		t.Error("as regras do próprio agente têm precedência")
	}
}
