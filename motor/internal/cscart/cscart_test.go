package cscart

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"xepreco/motor/internal/apoio"
	"xepreco/motor/internal/loja"
)

func nova(s *apoio.Servidor) loja.Loja {
	l := Nova(s.Cliente, s.Base)
	l.seccoes = l.seccoes[:1]
	return l
}

func TestPaginaReal(t *testing.T) {
	html := apoio.Ler(t, "itec-categoria.html")
	ofertas, seguinte, err := lerPagina([]byte(html), "x", 2)
	if err != nil || !seguinte || len(ofertas) != 2 {
		t.Fatalf("%d ofertas, %v, %v", len(ofertas), seguinte, err)
	}
	normal, promocao := ofertas[0], ofertas[1]
	if normal.Nome != "SMARTPHONE HOTWAV NOTE 18 PRO 6GB 128GB VERDE" || apoio.Preco(normal) != "140676.00" || normal.Marca != "HOTWAV" ||
		!normal.EmStock || normal.Quantidade != nil || normal.Categoria != "smartphones e tablets/smartphone" || normal.IDExterno != "23427" ||
		!strings.HasPrefix(normal.Imagem, "https://itec.co.ao/images/thumbnails/480/580/") {
		t.Errorf("%+v", normal)
	}
	// Antes 244,416.00; sem IVA 107,200.00
	if apoio.Preco(promocao) != "122208.00" || strings.TrimSpace(promocao.Referencia) != "QJ4-00009" {
		t.Errorf("%+v", promocao)
	}
	if _, seguinte, _ := lerPagina([]byte(html), "x", 3); seguinte {
		t.Error("não há página 4")
	}

	ofertas, _, err = lerPagina([]byte(strings.Replace(html, "ty-qty-in-stock", "ty-qty-out-of-stock", 1)), "x", 2)
	if err != nil || ofertas[0].EmStock || !ofertas[1].EmStock {
		t.Errorf("esgotado: %+v, %v", ofertas, err)
	}
}

func TestMudancasNaPagina(t *testing.T) {
	html := apoio.Ler(t, "itec-categoria.html")
	for _, troca := range [][2]string{{"sec_discounted_price_", "preco_"}, {"ty-qty-in-stock", "disponivel"}, {"122,208.00", "122.208,00"}} {
		if _, _, err := lerPagina([]byte(strings.ReplaceAll(html, troca[0], troca[1])), "x", 2); !errors.Is(err, loja.ErrInesperado) {
			t.Errorf("%v: %v", troca, err)
		}
	}
}

func TestEnderecosEFimDoCatalogo(t *testing.T) {
	// A loja repete a mesma página: não ficamos em ciclo.
	s := apoio.Servir(t, apoio.Texto(strings.ReplaceAll(apoio.Ler(t, "itec-categoria.html"), "/page-3/", "/page-2/")))
	if _, r, err := apoio.Recolher(t, nova(s)); err != nil || !r.Completo {
		t.Errorf("%+v, %v", r, err)
	}
	if p := s.Pedidos(); !slices.Equal(p, []string{"/smartphones-e-tablets/", "/smartphones-e-tablets/page-2/"}) {
		t.Errorf("pedidos %v", p)
	}
}

func TestFalhas(t *testing.T) { apoio.ExigirFalhas(t, nova, `[]`) }
