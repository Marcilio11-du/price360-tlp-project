package main

import (
	"testing"
	"time"
)

func TestFabricas(t *testing.T) {
	for codigo, fabrica := range fabricas {
		l, err := fabrica("")
		if err != nil || l.Codigo() != codigo {
			t.Errorf("%s: %v, %v", codigo, l, err)
		}
	}
}

func TestCodigosDeSaida(t *testing.T) {
	t.Setenv("DB_HOST", "")
	for _, c := range []struct {
		args  []string
		saida int
	}{
		{nil, 2}, {[]string{"outro"}, 2}, {[]string{"uma-vez"}, 1}, {[]string{"uma-vez", "--loja", "sistec"}, 1},
		{[]string{"uma-vez", "--loja", "ncr"}, 1}, {[]string{"servir", "--paralelo", "0"}, 1}, {[]string{"servir"}, 1},
	} {
		if saida := correr(c.args); saida != c.saida {
			t.Errorf("%v: saída %d; esperava %d", c.args, saida, c.saida)
		}
	}
}

func TestTempoMaximo(t *testing.T) {
	t.Setenv("MOTOR_TEMPO_MAX_MIN", "7")
	if o, err := opcoesDoAmbiente(); err != nil || o.TempoMaximo != 7*time.Minute {
		t.Errorf("%v, %v", o, err)
	}
	t.Setenv("MOTOR_TEMPO_MAX_MIN", "0")
	if _, err := opcoesDoAmbiente(); err == nil {
		t.Error("0 minutos devia ser recusado")
	}
}
