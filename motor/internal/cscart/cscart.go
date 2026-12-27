// Package cscart recolhe a iTec (CS-Cart) por páginas de categoria.
//
// O robots.txt da loja proíbe a pesquisa e os parâmetros de ordenação e filtro.
// Só se usam os endereços limpos: /categoria/ e /categoria/page-N/.
package cscart

import (
	"bytes"
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"github.com/PuerkitoBio/goquery"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

// MaxPedidos por execução.
const MaxPedidos = 60

// seccoesITec são as categorias de topo: cada uma inclui as subcategorias.
var seccoesITec = []string{"smartphones-e-tablets", "apple", "informatica", "monitores", "multimidia",
	"impressoras-e-scanners", "energia", "rede-e-infraestrutura", "consumiveis"}

// ITec é a loja.
type ITec struct {
	cliente    *cliente.Cliente
	base       string
	seccoes    []string
	maxPedidos int
}

// Nova cria a loja; base é o endereço do site.
func Nova(c *cliente.Cliente, base string) *ITec {
	return &ITec{cliente: c, base: base, seccoes: seccoesITec, maxPedidos: MaxPedidos}
}

// Codigo implementa loja.Loja.
func (*ITec) Codigo() string { return "itec" }

// Recolher implementa loja.Loja.
func (t *ITec) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	orcamento := &loja.Orcamento{Restantes: t.maxPedidos}
	resumo, err := loja.PercorrerSeccoes(ctx, t.seccoes, func(ctx context.Context, i int) error {
		return t.recolherSeccao(ctx, t.seccoes[i], orcamento, emitir)
	})
	return orcamento.Avaliar(resumo), err
}

func (t *ITec) recolherSeccao(ctx context.Context, caminho string, orcamento *loja.Orcamento, emitir func(loja.Oferta) error) error {
	vistos := map[string]bool{}
	for pagina := 1; orcamento.Gastar(); pagina++ {
		endereco := fmt.Sprintf("%s/%s/", t.base, caminho)
		if pagina > 1 {
			endereco += fmt.Sprintf("page-%d/", pagina)
		}
		r, err := t.cliente.Obter(ctx, endereco, map[string]string{"Accept": "text/html"})
		if err != nil {
			return err
		}
		ofertas, temSeguinte, err := lerPagina(r.Corpo, endereco, pagina)
		if err != nil {
			return err
		}
		novos := 0
		for _, o := range ofertas {
			if !vistos[o.IDExterno] {
				vistos[o.IDExterno] = true
				novos++
			}
			if err := emitir(o); err != nil {
				return err
			}
		}
		// Se a loja repetir a última página em vez de acabar, não ficamos em ciclo.
		if !temSeguinte || novos == 0 {
			return nil
		}
	}
	return nil
}

// lerPagina lê uma página de categoria. Falha se a estrutura mudou: uma página
// mal lida nunca pode passar por uma categoria vazia.
func lerPagina(corpo []byte, endereco string, pagina int) (ofertas []loja.Oferta, temSeguinte bool, err error) {
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(corpo))
	if err != nil {
		return nil, false, loja.Inesperado("HTML ilegível em %s: %v", endereco, err)
	}
	comPreco, comStock := false, false
	for _, no := range doc.Find(".ut2-gl__item").EachIter() {
		titulo := no.Find("a.product-title").First()
		if titulo.Length() == 0 {
			continue
		}
		o, stockLido, err := lerCartao(no, titulo)
		if err != nil {
			return nil, false, fmt.Errorf("%s: %w", endereco, err)
		}
		comPreco = comPreco || o.Preco != nil
		comStock = comStock || stockLido
		ofertas = append(ofertas, o)
	}
	switch {
	case len(ofertas) == 0:
		return nil, false, loja.Inesperado("nenhum produto em %s: a página mudou?", endereco)
	case !comPreco:
		return nil, false, loja.Inesperado("nenhum produto com preço em %s: a página mudou?", endereco)
	case !comStock:
		return nil, false, loja.Inesperado("nenhum produto com stock em %s: a página mudou?", endereco)
	}
	return ofertas, doc.Find(fmt.Sprintf(`a[href$="/page-%d/"]`, pagina+1)).Length() > 0, nil
}

func lerCartao(cartao, titulo *goquery.Selection) (o loja.Oferta, stockLido bool, err error) {
	o.Origem = "CS-Cart HTML"
	o.URL = titulo.AttrOr("href", "")
	o.Nome = titulo.AttrOr("title", "")
	if o.Nome == "" {
		o.Nome = titulo.Text()
	}
	o.Marca = cartao.Find(".brand-img img").AttrOr("alt", "")
	o.Referencia = cartao.Find(`[id^="product_code_"]`).First().Text()
	o.IDExterno = cartao.Find(`input[name$="[product_id]"]`).AttrOr("value", o.URL)

	imagem := cartao.Find(".ut2-gl__image img").First()
	if o.Imagem, _, _ = strings.Cut(imagem.AttrOr("srcset", ""), " "); o.Imagem == "" {
		o.Imagem = imagem.AttrOr("src", "")
	}

	// O caminho do produto é a árvore de categorias da loja.
	if u, err := url.Parse(o.URL); err == nil {
		partes := strings.FieldsFunc(u.EscapedPath(), func(r rune) bool { return r == '/' })
		if len(partes) > 1 {
			o.Categoria = strings.ReplaceAll(strings.Join(partes[:len(partes)-1], "/"), "-", " ")
		}
	}

	if o.Preco, err = lerPreco(cartao); err != nil {
		return o, false, err
	}
	// A loja só diz se há ou não: a quantidade fica por saber.
	o.EmStock = cartao.Find(".ty-qty-in-stock").Length() > 0
	return o, o.EmStock || cartao.Find(".ty-qty-out-of-stock").Length() > 0, nil
}

// rePreco é o formato inglês: "1,384,929.00".
var rePreco = regexp.MustCompile(`^\d{1,3}(?:,\d{3})*\.\d{2}$`)

// lerPreco devolve o preço a pagar, com IVA. Ao lado há o preço antigo e o
// "Without VAT", que não servem.
func lerPreco(cartao *goquery.Selection) (*loja.Centimos, error) {
	texto := strings.TrimSpace(cartao.Find(`[id^="sec_discounted_price_"]`).First().Text())
	if texto == "" {
		return nil, nil
	}
	if !rePreco.MatchString(texto) {
		return nil, loja.Inesperado("formato de preço desconhecido: %q", texto)
	}
	preco, err := loja.LerCentimos(strings.ReplaceAll(texto, ",", ""))
	return &preco, err
}
