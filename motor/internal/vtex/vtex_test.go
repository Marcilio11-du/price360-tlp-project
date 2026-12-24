package vtex

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"xepreco/motor/internal/apoio"
	"xepreco/motor/internal/loja"
)

func nova(s *apoio.Servidor) loja.Loja { return Nova(s.Cliente, s.Base) }

func TestRespostaReal(t *testing.T) {
	corpo := apoio.Ler(t, "ncr-catalogo.json")
	s := apoio.Servir(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("resources", "0-49/3")
		w.WriteHeader(206)
		fmt.Fprint(w, corpo)
	})
	ofertas, r, err := apoio.Recolher(t, nova(s))
	if err != nil || !r.Completo || len(ofertas) != 3 {
		t.Fatalf("%d ofertas, %+v, %v", len(ofertas), r, err)
	}
	o := ofertas[0]
	if o.IDExterno != "783" || apoio.Preco(o) != "65903.00" || o.Referencia != "W1500A" || o.Cor != "PRETO" ||
		o.Categoria != "/Informática/Impressão/Toner/" || *o.Quantidade != 100 || !o.EmStock || o.URL == "" || o.Imagem == "" {
		t.Errorf("%+v", o)
	}
}

func artigo(id int, variantes string) string {
	return fmt.Sprintf(`{"productId":"%d","productName":"Artigo %d","link":"https://l/%d","items":[%s]}`, id, id, id, variantes)
}

func variante(preco string, quantidade int, disponivel bool) string {
	return fmt.Sprintf(`{"images":[],"sellers":[{"sellerDefault":true,"commertialOffer":{"Price":%s,"AvailableQuantity":%d,"IsAvailable":%t}}]}`, preco, quantidade, disponivel)
}

func TestStockEVariantes(t *testing.T) {
	for _, c := range []struct {
		variantes, preco string
		quantidade       int64
	}{
		{variante("1002.0", 0, false), "1002.00", 0},
		{variante("1002.0", 5, false), "1002.00", 0},
		{variante("0.0", 0, false), "", 0},
		{variante("10", 0, true) + "," + variante("30", 1, true) + "," + variante("20", 2, true), "20.00", 2},
		{variante("10", 0, true) + "," + variante("5", 0, true), "10.00", 0},
		{"", "", 0},
	} {
		ofertas, _, err := apoio.Recolher(t, nova(apoio.Servir(t, apoio.Texto("["+artigo(1, c.variantes)+"]"))))
		if err != nil || len(ofertas) != 1 || apoio.Preco(ofertas[0]) != c.preco || *ofertas[0].Quantidade != c.quantidade {
			t.Errorf("%s: %+v, %v", c.variantes, ofertas, err)
		}
	}
}

// catalogo serve n artigos, mas anuncia o total indicado.
func catalogo(n, total int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var de, ate int
		fmt.Sscan(r.URL.Query().Get("_from"), &de)
		fmt.Sscan(r.URL.Query().Get("_to"), &ate)
		itens := []json.RawMessage{}
		for i := de; i <= ate && i < n; i++ {
			itens = append(itens, json.RawMessage(artigo(i, variante("10", 1, true))))
		}
		w.Header().Set("resources", fmt.Sprintf("%d-%d/%d", de, ate, total))
		_ = json.NewEncoder(w).Encode(itens)
	}
}

func TestPaginacaoECatalogoCompleto(t *testing.T) {
	for _, c := range []struct {
		n, total, pedidos int
		completo          bool
	}{{107, 107, 3, true}, {100, 100, 2, true}, {90, 107, 3, false}, {3000, 3000, 50, false}} {
		s := apoio.Servir(t, catalogo(c.n, c.total))
		ofertas, r, err := apoio.Recolher(t, nova(s))
		if err != nil || r.Completo != c.completo || len(s.Pedidos()) != c.pedidos || len(ofertas) != min(c.n, maxArtigos) {
			t.Errorf("%+v: %d ofertas, %d pedidos, %+v, %v", c, len(ofertas), len(s.Pedidos()), r, err)
		}
		if c.completo != (len(r.Avisos) == 0) {
			t.Errorf("%+v: avisos %v", c, r.Avisos)
		}
	}
}

func TestFalhas(t *testing.T) {
	apoio.ExigirFalhas(t, nova, `[]`, `{"mensagem":"mudou"}`, `[{"productId":{}}]`)

	// A primeira página é recolhida mesmo que a seguinte falhe.
	normal := catalogo(107, 107)
	s := apoio.Servir(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.RawQuery, "_from=50") {
			w.WriteHeader(500)
			return
		}
		normal(w, r)
	})
	ofertas, r, err := apoio.Recolher(t, nova(s))
	if !errors.Is(err, loja.ErrTemporario) || len(ofertas) != 50 || r.Completo {
		t.Errorf("%d ofertas, %+v, %v", len(ofertas), r, err)
	}
}
