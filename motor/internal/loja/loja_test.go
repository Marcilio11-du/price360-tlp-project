package loja

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
)

func TestLerCentimos(t *testing.T) {
	casos := map[string]string{
		"295990": "295990.00", "295990.0": "295990.00", "311287.12": "311287.12", "0.1": "0.10",
		"1.005": "1.01", "2.004999": "2.00", "1.5e3": "1500.00", " 7 ": "7.00",
		"9999999999.99": "9999999999.99", "0.29": "0.29",
	}
	for texto, esperado := range casos {
		if c, err := LerCentimos(texto); err != nil || c.String() != esperado {
			t.Errorf("LerCentimos(%q) = %v, %v; esperava %s", texto, c, err, esperado)
		}
	}
	for _, mau := range []string{"", "abc", "1,5", "1.234.567", "-3", "99999999999", "1e99", "1e999999999", "NaN"} {
		if c, err := LerCentimos(mau); !errors.Is(err, ErrInesperado) {
			t.Errorf("LerCentimos(%q) = %v, %v; esperava erro", mau, c, err)
		}
	}
}

func TestLerUnidadesMenores(t *testing.T) {
	for _, c := range []struct {
		texto    string
		casas    int
		esperado string
	}{{"1536400", 0, "1536400.00"}, {"153640050", 2, "1536400.50"}, {"12345", 3, "12.35"}} {
		if v, err := LerUnidadesMenores(c.texto, c.casas); err != nil || v.String() != c.esperado {
			t.Errorf("%q com %d casas = %v, %v; esperava %s", c.texto, c.casas, v, err, c.esperado)
		}
	}
}

func TestNumero(t *testing.T) {
	var v struct{ A, B, C, D, E Numero }
	if err := json.Unmarshal([]byte(`{"A": 12.5, "B": "7", "C": null, "D": true}`), &v); err != nil {
		t.Fatal(err)
	}
	if v.A != "12.5" || v.B != "7" || v.C != "" || v.D != "1" || v.E != "" {
		t.Errorf("lido %+v", v)
	}
	if v.A.Inteiro() != 12 || v.C.Inteiro() != 0 || Numero("99999999999").Inteiro() != 1<<31-1 {
		t.Error("Inteiro errado")
	}
	if json.Unmarshal([]byte(`{"A": {}}`), &v) == nil {
		t.Error("um objecto não é um número")
	}
	for _, sem := range []Numero{"", "0", "0.00", "-1"} {
		if p, err := sem.Preco(); p != nil || err != nil {
			t.Errorf("Preco(%q) = %v, %v; esperava nil", sem, p, err)
		}
	}
}

func TestLista(t *testing.T) {
	type artigo struct{ Nome string }
	itens, maus, err := Lista[artigo](json.RawMessage(`[{"Nome":"a"},{"Nome":3},{"Nome":"b"}]`), "x")
	if len(itens) != 2 || maus != 1 || err != nil {
		t.Errorf("%v, %d, %v", itens, maus, err)
	}
	for _, mau := range []string{``, `{}`, `null`, `<html>`, `[{"Nome":3}]`} {
		if _, _, err := Lista[artigo](json.RawMessage(mau), "x"); !errors.Is(err, ErrInesperado) {
			t.Errorf("%q: %v", mau, err)
		}
	}
}

func TestLimparTexto(t *testing.T) {
	for entrada, esperado := range map[string]string{
		"Smart TV 85&#8243; TV &amp; Som": "Smart TV 85″ TV & Som",
		"85&amp;#8243;":                   "85″",
		" a\u00a0 b\u200b\n<b>c</b> ":     "a b c",
		"Cabo < 2m > 1m":                  "Cabo < 2m > 1m",
		"mau\xff":                         "mau",
	} {
		if r := LimparTexto(entrada); r != esperado {
			t.Errorf("LimparTexto(%q) = %q; esperava %q", entrada, r, esperado)
		}
	}
}

func TestNormalizar(t *testing.T) {
	preco, zero, cinco := Centimos(100), Centimos(0), int64(5)
	base := Oferta{IDExterno: "1", Nome: "Rato USB"}

	o := base
	o.Preco, o.EmStock = &preco, true
	if o, ok := Normalizar(o); !ok || !o.EmStock || o.Quantidade != nil || o.RecolhidaEm.IsZero() {
		t.Errorf("em stock sem quantidade: %+v", o)
	}
	o.Preco, o.Quantidade = &zero, &cinco
	if o, ok := Normalizar(o); !ok || o.Preco != nil || o.EmStock || *o.Quantidade != 0 {
		t.Errorf("sem preço conta como esgotado: %+v", o)
	}
	for _, mau := range []Oferta{{IDExterno: "1", Nome: "ab"}, {Nome: "Rato USB"}} {
		if _, ok := Normalizar(mau); ok {
			t.Errorf("%+v devia ser recusada", mau)
		}
	}
}

func TestPercorrerSeccoes(t *testing.T) {
	falha, bloqueio, bd := Inesperado("x"), &Erro{Tipo: ErrBloqueada}, errors.New("base de dados")
	nomes := []string{"a", "b", "c", "d", "e"}
	for _, c := range []struct {
		nome       string
		erros      []error
		percorrida int
		completo   bool
		avisos     int
		erro       error
	}{
		{"tudo bem", nil, 5, true, 0, nil},
		{"falhas isoladas", []error{falha, nil, falha, falha, nil}, 5, false, 3, nil},
		{"três seguidas", []error{nil, falha, falha, falha}, 4, false, 3, ErrInesperado},
		{"bloqueio", []error{nil, bloqueio}, 2, false, 0, ErrBloqueada},
		{"erro nosso", []error{bd}, 1, false, 0, bd},
	} {
		n := 0
		r, err := PercorrerSeccoes(context.Background(), nomes, func(_ context.Context, i int) error {
			n++
			if i < len(c.erros) {
				return c.erros[i]
			}
			return nil
		})
		if n != c.percorrida || r.Completo != c.completo || len(r.Avisos) != c.avisos || !errors.Is(err, c.erro) {
			t.Errorf("%s: %d secções, %+v, %v", c.nome, n, r, err)
		}
	}
	if _, err := PercorrerSeccoes(context.Background(), nomes[:2], func(context.Context, int) error { return falha }); err == nil {
		t.Error("se nenhuma secção respondeu, a loja falhou")
	}
}
