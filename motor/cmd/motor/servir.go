package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"

	"xepreco/motor/internal/armazenamento"
	"xepreco/motor/internal/execucao"
)

// servir apanha pedidos até receber ordem para parar. Uma falha da base de
// dados não termina o processo: tenta de novo no ciclo seguinte.
func servir(ctx context.Context, args []string) error {
	f := flag.NewFlagSet("servir", flag.ContinueOnError)
	intervalo := f.Duration("intervalo", 5*time.Second, "tempo entre consultas à fila")
	paralelo := f.Int("paralelo", 5, "lojas em simultâneo")
	if err := f.Parse(args); err != nil {
		return err
	}
	if *intervalo < 100*time.Millisecond || *paralelo < 1 {
		return fmt.Errorf("--intervalo ou --paralelo inválido")
	}
	opcoes, err := opcoesDoAmbiente()
	if err != nil {
		return err
	}
	opcoes.Devolver = true
	armazem, err := armazenamento.Abrir(ctx)
	if err != nil {
		return err
	}
	defer armazem.Fechar()

	slog.Info("motor à espera de pedidos", "lojas", codigos(), "paralelo", *paralelo)
	var (
		espera          sync.WaitGroup
		vagas           = make(chan struct{}, *paralelo)
		ultimaRecuperar time.Time
	)
	defer espera.Wait() // as recolhas em curso devolvem o trabalho antes de sair

	for {
		if time.Since(ultimaRecuperar) >= intervaloRecuperar {
			if n, err := armazem.RecuperarAbandonadas(ctx); err != nil {
				avisar(ctx, err)
			} else {
				ultimaRecuperar = time.Now()
				if n > 0 {
					slog.Warn("execuções abandonadas tratadas", "total", n)
				}
			}
		}
		apanharTudo(ctx, armazem, opcoes, vagas, &espera)

		select {
		case <-ctx.Done():
			slog.Info("a parar: à espera das recolhas em curso")
			return nil
		case <-time.After(*intervalo):
		}
	}
}

// apanharTudo inicia recolhas enquanto houver vagas e pedidos.
func apanharTudo(ctx context.Context, armazem *armazenamento.Armazem, opcoes execucao.Opcoes, vagas chan struct{}, espera *sync.WaitGroup) {
	for ctx.Err() == nil {
		select {
		case vagas <- struct{}{}:
		default:
			return
		}
		e, err := armazem.Apanhar(ctx, codigos())
		if err != nil || e == nil {
			<-vagas
			avisar(ctx, err)
			return
		}
		espera.Go(func() {
			defer func() { <-vagas }()
			l, err := fabricas[e.Loja](os.Getenv("MOTOR_USER_AGENT"))
			if err == nil {
				_, err = execucao.Correr(ctx, armazem, e, l, opcoes)
			}
			if err != nil && !errors.Is(err, execucao.ErrParagem) {
				slog.Error("execução com erro", "execucao", e.ID, "loja", e.Loja, "erro", err)
			}
		})
	}
}

func avisar(ctx context.Context, err error) {
	if err != nil && ctx.Err() == nil {
		slog.Error("base de dados indisponível; nova tentativa a seguir", "erro", err)
	}
}
