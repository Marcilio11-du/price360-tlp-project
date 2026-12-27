// O comando motor recolhe os preços das lojas para Oferta_Bruta. O Node importa-os.
//
//	motor uma-vez --loja ncr   recolhe uma loja e termina
//	motor servir               espera por pedidos (linhas "pendente") e recolhe-os
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"xepreco/motor/internal/armazenamento"
	"xepreco/motor/internal/buitanda"
	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/cscart"
	"xepreco/motor/internal/execucao"
	"xepreco/motor/internal/loja"
	"xepreco/motor/internal/prestashop"
	"xepreco/motor/internal/vtex"
	"xepreco/motor/internal/woocommerce"
)

const (
	batimento          = 20 * time.Second
	intervaloRecuperar = 30 * time.Second
)

const ajuda = `Uso:
  motor uma-vez --loja CODIGO [--importar]
  motor servir [--intervalo 5s] [--paralelo 5]

Lojas: %s
Base de dados: variáveis DB_HOST, DB_PORT, DB_USER, DB_PASS e DB_NAME.
`

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	os.Exit(correr(os.Args[1:]))
}

func correr(args []string) int {
	comando := ""
	if len(args) > 0 {
		comando, args = args[0], args[1:]
	}
	var err error
	ctx, parar := contextoComSinais()
	defer parar()
	switch comando {
	case "uma-vez":
		err = umaVez(ctx, args)
	case "servir":
		err = servir(ctx, args)
	default:
		fmt.Fprintf(os.Stderr, ajuda, strings.Join(codigos(), ", "))
		return 2
	}
	switch {
	case err == nil, errors.Is(err, flag.ErrHelp):
		return 0
	default:
		slog.Error("o motor terminou com erro", "erro", err)
		return 1
	}
}

// contextoComSinais é cancelado com ErrParagem ao primeiro SIGINT ou SIGTERM. O
// segundo sinal termina o processo de imediato.
func contextoComSinais() (context.Context, func()) {
	ctx, cancelar := context.WithCancelCause(context.Background())
	sinais := make(chan os.Signal, 1)
	signal.Notify(sinais, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		s, ok := <-sinais
		if !ok {
			return
		}
		slog.Info("ordem para parar", "sinal", s.String())
		signal.Stop(sinais)
		cancelar(execucao.ErrParagem)
	}()
	return ctx, func() { signal.Stop(sinais); cancelar(nil) }
}

// fabricas cria cada loja com o seu próprio cliente, e portanto com o seu próprio limite.
var fabricas = map[string]func(agente string) (loja.Loja, error){
	"ncr": func(agente string) (loja.Loja, error) {
		return criar(agente, "https://www.ncrangola.com", 0, vtex.Nova)
	},
	"buitanda": func(agente string) (loja.Loja, error) {
		return criar(agente, "https://api-production.buitanda.com", 0, func(c *cliente.Cliente, base string) *buitanda.Buitanda {
			return buitanda.Nova(c, base+"/api", "https://www.buitanda.com")
		})
	},
	"bestmarket": func(agente string) (loja.Loja, error) {
		// Cada página tem centenas de KB e o servidor é lento.
		return criar(agente, "https://bestmarket.co.ao", 90*time.Second, woocommerce.Nova)
	},
	"itec": func(agente string) (loja.Loja, error) {
		return criar(agente, "https://itec.co.ao", 0, cscart.Nova)
	},
	"ishop": func(agente string) (loja.Loja, error) {
		return criar(agente, "https://ishop.co.ao", 0, prestashop.Nova)
	},
}

func criar[L loja.Loja](agente, base string, timeout time.Duration, nova func(*cliente.Cliente, string) L) (loja.Loja, error) {
	c, err := cliente.Novo(cliente.Opcoes{Base: base, Agente: agente, Timeout: timeout})
	if err != nil {
		return nil, err
	}
	return nova(c, base), nil
}

func codigos() []string { return slices.Sorted(maps.Keys(fabricas)) }

// opcoesDoAmbiente lê MOTOR_TEMPO_MAX_MIN (por defeito 30).
func opcoesDoAmbiente() (execucao.Opcoes, error) {
	minutos := 30
	if texto := os.Getenv("MOTOR_TEMPO_MAX_MIN"); texto != "" {
		n, err := strconv.Atoi(texto)
		if err != nil || n < 1 {
			return execucao.Opcoes{}, fmt.Errorf("MOTOR_TEMPO_MAX_MIN inválido: %q", texto)
		}
		minutos = n
	}
	return execucao.Opcoes{TempoMaximo: time.Duration(minutos) * time.Minute, Batimento: batimento}, nil
}

// umaVez recolhe uma loja. Por defeito em sombra: o importador ignora-a.
func umaVez(ctx context.Context, args []string) error {
	f := flag.NewFlagSet("uma-vez", flag.ContinueOnError)
	codigo := f.String("loja", "", "código da loja: "+strings.Join(codigos(), ", "))
	importar := f.Bool("importar", false, "deixar o Node importar o resultado (se a loja estiver em MOTOR_GO_LOJAS)")
	if err := f.Parse(args); err != nil {
		return err
	}
	fabrica, existe := fabricas[*codigo]
	if !existe {
		return fmt.Errorf("loja desconhecida: %q (há: %s)", *codigo, strings.Join(codigos(), ", "))
	}
	opcoes, err := opcoesDoAmbiente()
	if err != nil {
		return err
	}
	l, err := fabrica(os.Getenv("MOTOR_USER_AGENT"))
	if err != nil {
		return err
	}
	armazem, err := armazenamento.Abrir(ctx)
	if err != nil {
		return err
	}
	defer armazem.Fechar()
	if _, err := armazem.RecuperarAbandonadas(ctx); err != nil {
		return err
	}
	e, err := armazem.Criar(ctx, *codigo, !*importar)
	if err != nil {
		return err
	}
	r, err := execucao.Correr(ctx, armazem, e, l, opcoes)
	if err != nil {
		return err
	}
	fmt.Printf("execucao=%d loja=%s estado=%s ofertas=%d catalogo_completo=%t\n", e.ID, *codigo, r.Estado, r.Ofertas, r.Completo)
	if r.Estado != armazenamento.Concluida {
		return fmt.Errorf("recolha %s: %s", r.Estado, r.Mensagem)
	}
	return nil
}
