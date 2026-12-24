// Package buitanda recolhe a Buitanda pela API que serve o próprio site.
//
// O catálogo tem cerca de 6000 artigos, na maioria fora do âmbito do site
// (cortinas, decoração). Por isso pesquisam-se os mesmos termos que no motor
// Node, e a recolha nunca conta como catálogo completo.
package buitanda

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

const (
	tamanhoPagina = 40
	// maxPaginas por termo: 160 artigos.
	maxPaginas = 4
)

// termosJSON tem de ser igual à lista de src/scrapers/scheduler.js (há um teste
// no Node que o garante).
//
//go:embed termos.json
var termosJSON []byte

// Buitanda é a loja.
type Buitanda struct {
	cliente *cliente.Cliente
	api     string // raiz da API
	site    string // raiz das páginas de produto
	termos  []string
}

// Nova cria a loja; api é a raiz da API e site a do site público.
func Nova(c *cliente.Cliente, api, site string) *Buitanda {
	b := &Buitanda{cliente: c, api: api, site: site}
	if err := json.Unmarshal(termosJSON, &b.termos); err != nil {
		panic(err) // ficheiro embutido na compilação
	}
	return b
}

// Codigo implementa loja.Loja.
func (*Buitanda) Codigo() string { return "buitanda" }

type produto struct {
	ID     loja.Numero `json:"id"`
	Nome   string      `json:"name"`
	Slug   string      `json:"slug"`
	SEOUrl string      `json:"SEOUrl"`
	Imagem string      `json:"mainImage"`
	Marca  *struct {
		Nome string `json:"name"`
	} `json:"brand"`
	Categorias []struct {
		Nome string `json:"name"`
	} `json:"productCategories"`
	Variantes []variante `json:"ProductVariant"`
}

type variante struct {
	PorDefeito    bool        `json:"isDefault"`
	SKU           string      `json:"SKU"`
	Quantidade    loja.Numero `json:"quantity"`
	PrecoFinal    loja.Numero `json:"finalPrice"`
	PrecoDesconto loja.Numero `json:"priceWithTaxWithDiscount"`
	PrecoSemDesc  loja.Numero `json:"priceWithTaxWithoutDiscount"`
	Imagens       []struct {
		URL string `json:"url"`
	} `json:"images"`
}

// Recolher implementa loja.Loja.
func (b *Buitanda) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	resumo, err := loja.PercorrerSeccoes(ctx, b.termos, func(ctx context.Context, i int) error {
		return b.pesquisar(ctx, b.termos[i], emitir)
	})
	resumo.Completo = false
	return resumo, err
}

func (b *Buitanda) pesquisar(ctx context.Context, termo string, emitir func(loja.Oferta) error) error {
	// A API ignora "page"; a paginação é por offset.
	for pagina := range maxPaginas {
		// Espaços como %20: a API recebe o mesmo que o site envia.
		busca := strings.ReplaceAll(url.QueryEscape(termo), "+", "%20")
		endereco := fmt.Sprintf("%s/products?search=%s&limit=%d&offset=%d", b.api, busca, tamanhoPagina, pagina*tamanhoPagina)
		r, err := b.cliente.Obter(ctx, endereco, map[string]string{"Accept": "application/json"})
		if err != nil {
			return err
		}
		var envelope struct {
			Dados struct {
				Lista json.RawMessage `json:"data"`
			} `json:"data"`
		}
		if err := json.Unmarshal(r.Corpo, &envelope); err != nil {
			return loja.Inesperado("a resposta da API não tem o formato esperado: %v", err)
		}
		produtos, ilegiveis, err := loja.Lista[produto](envelope.Dados.Lista, "data.data")
		if err != nil {
			return err
		}
		for _, p := range produtos {
			oferta, ok, err := b.converter(p)
			if err != nil {
				return err
			}
			if !ok {
				continue
			}
			if err := emitir(oferta); err != nil {
				return err
			}
		}
		if len(produtos)+ilegiveis < tamanhoPagina {
			return nil
		}
	}
	return nil
}

func (b *Buitanda) converter(p produto) (loja.Oferta, bool, error) {
	slug := p.Slug
	if slug == "" {
		slug = p.SEOUrl
	}
	if slug == "" {
		return loja.Oferta{}, false, nil
	}
	o := loja.Oferta{
		IDExterno: string(p.ID), Nome: p.Nome, URL: b.site + "/product/" + slug,
		Imagem: p.Imagem, Origem: "Buitanda API",
	}
	if p.Marca != nil {
		o.Marca = p.Marca.Nome
	}
	nomes := make([]string, len(p.Categorias))
	for i, c := range p.Categorias {
		nomes[i] = c.Nome
	}
	o.Categoria = strings.Join(nomes, "/")

	if len(p.Variantes) > 0 {
		v := p.Variantes[0]
		for _, outra := range p.Variantes {
			if outra.PorDefeito {
				v = outra
				break
			}
		}
		// finalPrice já tem imposto e desconto.
		valor := v.PrecoFinal
		if valor == "" {
			valor = v.PrecoDesconto
		}
		if valor == "" {
			valor = v.PrecoSemDesc
		}
		preco, err := valor.Preco()
		if err != nil {
			return o, false, fmt.Errorf("%s: %w", o.URL, err)
		}
		quantidade := v.Quantidade.Inteiro()
		o.Preco, o.Quantidade, o.EmStock = preco, &quantidade, quantidade > 0
		o.Referencia = referenciaDoFabricante(v.SKU)
		if o.Imagem == "" && len(v.Imagens) > 0 {
			o.Imagem = v.Imagens[0].URL
		}
	}
	return o, true, nil
}

var (
	rePrefixo = regexp.MustCompile(`(?i)^(?:ST|COT|SILV|ICC|ON)-`)
	reSufixo  = regexp.MustCompile(`(?i)-buitanda$`)
	// reInterno é a numeração da própria Buitanda: prefixo do fornecedor ou marca e um número.
	reInterno = regexp.MustCompile(`(?i)^(?:(?:SC|HL|EM)-|(?:AD|CC|EWE|KL|LEN|NED|NI|ORM|SQ|TNB|TPL)-\d+$)`)
)

// referenciaDoFabricante retira o prefixo do fornecedor ("ST-CZ130A" → "CZ130A")
// e recusa a numeração interna ("SC-27").
func referenciaDoFabricante(sku string) string {
	limpo := reSufixo.ReplaceAllString(rePrefixo.ReplaceAllString(strings.TrimSpace(sku), ""), "")
	if reInterno.MatchString(limpo) {
		return ""
	}
	return limpo
}
