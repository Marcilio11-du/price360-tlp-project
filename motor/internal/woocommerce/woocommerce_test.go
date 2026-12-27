package woocommerce

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"xepreco/motor/internal/apoio"
	"xepreco/motor/internal/loja"
)

func nova(s *apoio.Servidor) loja.Loja {
	b := Nova(s.Cliente, s.Base)
	b.seccoes = b.seccoes[:1]
	return b
}

func TestRespostaReal(t *testing.T) {
	s := apoio.Servir(t, apoio.Texto(apoio.Ler(t, "bestmarket-catalogo.json")))
	ofertas, r, err := apoio.Recolher(t, nova(s))
	if err != nil || !r.Completo || len(ofertas) != 3 {
		t.Fatalf("%d ofertas, %+v, %v", len(ofertas), r, err)
	}
	tv := ofertas[0]
	if tv.Nome != "Smart TV Samsung 85″ Crystal UHD 4K U8000H Preto" || apoio.Preco(tv) != "1536400.00" || tv.Marca != "Samsung" ||
		tv.Referencia != "UA85U8000HUMIC-SKD" || !tv.EmStock || tv.Quantidade != nil || tv.Categoria != "Natal/Televisores/TV & Entretenimento" {
		t.Errorf("%+v", tv)
	}
	if apoio.Preco(ofertas[1]) != "779900.00" { // antes 859.900
		t.Errorf("promoção: %s", apoio.Preco(ofertas[1]))
	}
	if ofertas[2].Referencia != "" {
		t.Errorf("referência numérica: %q", ofertas[2].Referencia)
	}
	if p := s.Pedidos()[0]; !strings.HasPrefix(p, "/wp-json/wc/store/v1/products?category=iphone,ipad,mac,") {
		t.Error(p)
	}
}

func TestStockEMoeda(t *testing.T) {
	artigo := func(extra string) string {
		return `{"id":9,"name":"Smart TV","sku":"UA85","permalink":"u","prices":{"price":"1050","currency_minor_unit":1,"currency_code":"AOA"},"is_in_stock":true` + extra + `}`
	}
	corpo := "[" + strings.Join([]string{artigo(""), artigo(`,"is_in_stock":false`), artigo(`,"low_stock_remaining":2`),
		artigo(`,"prices":{"price":"10","currency_code":"USD"}`)}, ",") + "]"
	ofertas, _, err := apoio.Recolher(t, nova(apoio.Servir(t, apoio.Texto(corpo))))
	if err != nil || len(ofertas) != 3 {
		t.Fatalf("%+v, %v", ofertas, err)
	}
	if apoio.Preco(ofertas[0]) != "105.00" || ofertas[0].Quantidade != nil || !ofertas[0].EmStock {
		t.Errorf("só diz que há: %+v", ofertas[0])
	}
	if ofertas[1].EmStock || *ofertas[1].Quantidade != 0 || *ofertas[2].Quantidade != 2 {
		t.Errorf("%+v / %+v", ofertas[1], ofertas[2])
	}
}

func TestReferencia(t *testing.T) {
	for sku, esperada := range map[string]string{
		"MHFJ4-125002000107": "MHFJ4", "BHD-TW14-120010169AO": "BHD-TW14", "9259": "", "120010129AO": "", "XM100569": "", "": "",
	} {
		if r := lerReferencia(sku); r != esperada {
			t.Errorf("%q = %q; esperava %q", sku, r, esperada)
		}
	}
}

func TestPaginasETecto(t *testing.T) {
	responder := func(w http.ResponseWriter, r *http.Request) {
		n := tamanhoPagina
		if r.URL.Query().Get("page") == "3" {
			n = 5
		}
		itens := make([]json.RawMessage, n)
		for i := range itens {
			itens[i] = json.RawMessage(fmt.Sprintf(`{"id":%s%03d,"name":"Artigo"}`, r.URL.Query().Get("page"), i))
		}
		_ = json.NewEncoder(w).Encode(itens)
	}
	ofertas, r, err := apoio.Recolher(t, nova(apoio.Servir(t, responder)))
	if err != nil || len(ofertas) != 205 || !r.Completo {
		t.Errorf("%d ofertas, %+v, %v", len(ofertas), r, err)
	}
	curta := nova(apoio.Servir(t, responder)).(*BestMarket)
	curta.maxPedidos = 2
	ofertas, r, err = apoio.Recolher(t, curta)
	if err != nil || len(ofertas) != 200 || r.Completo || len(r.Avisos) != 1 {
		t.Errorf("com tecto: %d ofertas, %+v, %v", len(ofertas), r, err)
	}
}

func TestFalhas(t *testing.T) { apoio.ExigirFalhas(t, nova, `[]`, `{"products":[]}`) }
