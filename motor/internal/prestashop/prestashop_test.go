package prestashop

import (
	"errors"
	"fmt"
	"net/http"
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

// servir responde com a listagem indicada e, às páginas de produto, com produto(caminho).
func servir(t *testing.T, listagem string, produto func(caminho string) string) *apoio.Servidor {
	return apoio.Servir(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.RawQuery, "from-xhr") {
			fmt.Fprint(w, strings.ReplaceAll(listagem, "https://ishop.co.ao", "http://"+r.Host))
			return
		}
		fmt.Fprint(w, produto(r.URL.Path))
	})
}

func listar(n int) string {
	itens := make([]string, n)
	for i := range itens {
		itens[i] = fmt.Sprintf(`{"id_product":%d,"name":"x","url":"https://ishop.co.ao/p%d"}`, i+1, i+1)
	}
	return `{"pagination":{"pages_count":1},"products":[` + strings.Join(itens, ",") + `]}`
}

func TestPaginasReais(t *testing.T) {
	s := servir(t, listar(1), func(string) string { return apoio.Ler(t, "ishop-em-stock.html") })
	ofertas, r, err := apoio.Recolher(t, nova(s))
	if err != nil || !r.Completo || len(ofertas) != 1 {
		t.Fatalf("%+v, %+v, %v", ofertas, r, err)
	}
	if o := ofertas[0]; o.Nome != "IPHONE 17E 256GB BLACK" || apoio.Preco(o) != "1120000.00" || *o.Quantidade != 10 ||
		o.Referencia != "MHRV4" || o.Marca != "Apple" || o.IDExterno != "1186-0" {
		t.Errorf("%+v", o)
	}
	if p := s.Pedidos(); !slices.Equal(p, []string{"/4-iphone?page=1&from-xhr", "/p1"}) {
		t.Errorf("pedidos %v", p)
	}

	o, stockTotal, err := lerPagina([]byte(apoio.Ler(t, "ishop-esgotado.html")), "u", true)
	if err != nil || o.Nome != "iPhone 13 mini 512GB" || o.EmStock || o.Cor != "Azul" || o.Referencia != "MLKF3" || o.IDExterno != "59-132" || stockTotal != 2 {
		t.Errorf("%+v, %d, %v", o, stockTotal, err)
	}
}

func TestAbreOutrasCombinacoes(t *testing.T) {
	listagem := strings.Replace(apoio.Ler(t, "ishop-listagem.json"), `"pages_count": 2`, `"pages_count": 1`, 1)
	s := servir(t, listagem, func(string) string { return apoio.Ler(t, "ishop-esgotado.html") })
	ofertas, _, err := apoio.Recolher(t, nova(s))
	if err != nil || len(ofertas) != 5 || len(s.Pedidos()) != 6 {
		t.Errorf("%d ofertas, pedidos %v, %v", len(ofertas), s.Pedidos(), err)
	}
}

func TestStockSemPrecoNaoResolveACapacidade(t *testing.T) {
	// Caso real: iPhone 13 mini 128GB, com 2 unidades e preço 0.
	listagem := strings.Replace(apoio.Ler(t, "ishop-listagem.json"), `"pages_count": 2`, `"pages_count": 1`, 1)
	semPreco := strings.NewReplacer("&quot;price_amount&quot;:1174000", "&quot;price_amount&quot;:0", "&quot;quantity&quot;:0", "&quot;quantity&quot;:2").
		Replace(apoio.Ler(t, "ishop-esgotado.html"))
	s := servir(t, listagem, func(string) string { return semPreco })
	if _, _, err := apoio.Recolher(t, nova(s)); err != nil || len(s.Pedidos()) != 6 {
		t.Errorf("%d pedidos, %v", len(s.Pedidos()), err)
	}
}

func TestProdutosIlegiveis(t *testing.T) {
	bom := apoio.Ler(t, "ishop-em-stock.html")
	s := servir(t, listar(2), func(caminho string) string {
		if caminho == "/p1" {
			return "<html></html>"
		}
		return bom
	})
	if ofertas, r, err := apoio.Recolher(t, nova(s)); err != nil || len(ofertas) != 1 || r.Completo {
		t.Errorf("um ilegível: %d ofertas, %+v, %v", len(ofertas), r, err)
	}
	s = servir(t, listar(9), func(string) string { return "<html></html>" })
	if _, _, err := apoio.Recolher(t, nova(s)); !errors.Is(err, loja.ErrInesperado) || len(s.Pedidos()) != 4 {
		t.Errorf("três seguidos: %v, %d pedidos", err, len(s.Pedidos()))
	}
}

func TestCapacidadesContraditorias(t *testing.T) {
	atributos := []atributo{{Grupo: "Armazenamento", Nome: "256GB"}}
	for nome, aceite := range map[string]bool{"iPhone 16": true, "iPhone 16 256 GB": true, "iPhone 16 128GB": false} {
		o, err := converter(dados{ID: "1", Nome: nome, Preco: "5", Quantidade: "1"}, atributos, "u", "", true)
		if err != nil || (o != nil) != aceite {
			t.Errorf("%s: %+v, %v", nome, o, err)
		}
	}
}

func TestFalhas(t *testing.T) {
	apoio.ExigirFalhas(t, nova, `[]`, `{"products":[]}`, `{"pagination":{"pages_count":1},"products":[{"name":"x"}]}`)
}
