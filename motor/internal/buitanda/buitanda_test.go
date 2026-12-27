package buitanda

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"xepreco/motor/internal/apoio"
	"xepreco/motor/internal/loja"
)

func nova(s *apoio.Servidor) loja.Loja {
	b := Nova(s.Cliente, s.Base+"/api", "https://www.buitanda.com")
	b.termos = b.termos[:1]
	return b
}

func TestRespostaReal(t *testing.T) {
	s := apoio.Servir(t, apoio.Texto(apoio.Ler(t, "buitanda-pesquisa.json")))
	ofertas, r, err := apoio.Recolher(t, nova(s))
	if err != nil || r.Completo || len(ofertas) != 2 {
		t.Fatalf("%d ofertas, %+v, %v", len(ofertas), r, err)
	}
	o := ofertas[0]
	if apoio.Preco(o) != "2280.00" || *o.Quantidade != 5 || o.Referencia != "" ||
		o.URL != "https://www.buitanda.com/product/cortina-para-box-de-banho-naonao-em-peva-180-x-180-cm-com-ganchos-verde-militar" {
		t.Errorf("%+v", o)
	}
	if p := s.Pedidos(); len(p) != 1 || p[0] != "/api/products?search=Laptop&limit=40&offset=0" {
		t.Errorf("pedidos %v", p)
	}
}

func artigo(extra string) string {
	return `{"id":"u1","name":"Tinteiro HP 711 Azul","slug":"t","ProductVariant":[{"isDefault":false,"SKU":"NAO","finalPrice":1,"quantity":9},{"isDefault":true,` + extra + `}]}`
}

func TestPrecoEStock(t *testing.T) {
	for _, c := range []struct {
		extra, preco string
		emStock      bool
	}{
		{`"SKU":"ST-CZ130A","quantity":3,"finalPrice":100.5`, "100.50", true},
		{`"SKU":"X","quantity":0,"finalPrice":311287.1249`, "311287.12", false},
		{`"SKU":"X","quantity":3,"finalPrice":null,"priceWithTaxWithDiscount":20,"priceWithTaxWithoutDiscount":30`, "20.00", true},
		{`"SKU":"X","quantity":3`, "", false},
	} {
		ofertas, _, err := apoio.Recolher(t, nova(apoio.Servir(t, apoio.Texto(`{"data":{"data":[`+artigo(c.extra)+`]}}`))))
		if err != nil || len(ofertas) != 1 || apoio.Preco(ofertas[0]) != c.preco || ofertas[0].EmStock != c.emStock {
			t.Errorf("%s: %+v, %v", c.extra, ofertas, err)
		}
	}
}

func TestReferenciaDoFabricante(t *testing.T) {
	for sku, esperada := range map[string]string{
		"ST-CZ130A": "CZ130A", "SM-A175-buitanda": "SM-A175", "SC-27": "", "HL-A6032007/6": "", "TPL-1130": "", "TPL-X20": "TPL-X20", "": "",
	} {
		if r := referenciaDoFabricante(sku); r != esperada {
			t.Errorf("%q = %q; esperava %q", sku, r, esperada)
		}
	}
}

func TestPaginacaoPorOffset(t *testing.T) {
	servir := func(total int) *apoio.Servidor {
		return apoio.Servir(t, func(w http.ResponseWriter, r *http.Request) {
			var de int
			fmt.Sscan(r.URL.Query().Get("offset"), &de)
			var itens []string
			for i := de; i < min(de+tamanhoPagina, total); i++ {
				itens = append(itens, fmt.Sprintf(`{"id":"u%d","name":"Artigo número %d","slug":"a%d"}`, i, i, i))
			}
			fmt.Fprintf(w, `{"data":{"data":[%s]}}`, strings.Join(itens, ","))
		})
	}
	for total, pedidos := range map[int]int{43: 2, 1000: maxPaginas, 0: 1} {
		s := servir(total)
		ofertas, _, err := apoio.Recolher(t, nova(s))
		if err != nil || len(s.Pedidos()) != pedidos || len(ofertas) != min(total, maxPaginas*tamanhoPagina) {
			t.Errorf("%d artigos: %d ofertas, %d pedidos, %v", total, len(ofertas), len(s.Pedidos()), err)
		}
	}
}

func TestFalhas(t *testing.T) {
	apoio.ExigirFalhas(t, nova, `[]`, `{"data":{}}`, `{"data":{"data":{}}}`)
}

func TestTermosComEspacosEAcentos(t *testing.T) {
	s := apoio.Servir(t, apoio.Texto(`{"data":{"data":[]}}`))
	b := Nova(s.Cliente, s.Base+"/api", "")
	b.termos = []string{"Água Mineral"}
	if _, _, err := apoio.Recolher(t, b); err != nil {
		t.Fatal(err)
	}
	if p := s.Pedidos()[0]; !strings.Contains(p, "search=%C3%81gua%20Mineral&") {
		t.Error(p)
	}
}
