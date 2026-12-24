// Package woocommerce recolhe a BestMarket pela Store API pública do WooCommerce.
package woocommerce

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

const (
	// tamanhoPagina é o máximo aceite pela Store API.
	tamanhoPagina = 100
	// campos que usamos: a resposta fica com menos de metade do tamanho.
	campos = "id,name,sku,permalink,prices,is_in_stock,low_stock_remaining,images,brands,categories"
	// MaxPedidos por execução.
	MaxPedidos = 40
)

type seccao struct {
	nome       string
	categorias []string // slugs da loja
}

// seccoesBestMarket deixa de fora mobiliário, loiça e decoração.
var seccoesBestMarket = []seccao{
	{"Telemóveis e informática", []string{"iphone", "ipad", "mac", "apple-watch", "airpods", "informatica-telemoveis"}},
	{"TV e som", []string{"tv-entretenimento", "som-e-imagem", "audio"}},
	{"Grandes electrodomésticos", []string{"frigorificos-arcas", "maquinas-de-lavar", "fogoes-fornos", "encastre", "grandes-electrodomesticos"}},
	{"Pequenos electrodomésticos", []string{"pequenos-eletrodomesticos"}},
	{"Climatização", []string{"ar-condicionado-climatizacao", "ar-condicionado-split"}},
	{"Acessórios", []string{"acessorios-apple", "acessorios-tecnologia"}},
}

// BestMarket é a loja.
type BestMarket struct {
	cliente    *cliente.Cliente
	base       string
	seccoes    []seccao
	maxPedidos int
}

// Nova cria a loja; base é o endereço do site.
func Nova(c *cliente.Cliente, base string) *BestMarket {
	return &BestMarket{cliente: c, base: base, seccoes: seccoesBestMarket, maxPedidos: MaxPedidos}
}

// Codigo implementa loja.Loja.
func (*BestMarket) Codigo() string { return "bestmarket" }

type produto struct {
	ID        loja.Numero `json:"id"`
	Nome      string      `json:"name"`
	SKU       string      `json:"sku"`
	Link      string      `json:"permalink"`
	EmStock   *bool       `json:"is_in_stock"`
	Restantes loja.Numero `json:"low_stock_remaining"`
	Precos    *struct {
		Preco  loja.Numero `json:"price"`
		Normal loja.Numero `json:"regular_price"`
		Moeda  string      `json:"currency_code"`
		Casas  loja.Numero `json:"currency_minor_unit"`
	} `json:"prices"`
	Imagens []struct {
		URL string `json:"src"`
	} `json:"images"`
	Marcas     []nomeado `json:"brands"`
	Categorias []nomeado `json:"categories"`
}

type nomeado struct {
	Nome string `json:"name"`
}

// Recolher implementa loja.Loja. Completo refere-se às secções acima, que são
// tudo o que o site alguma vez mostra desta loja.
func (b *BestMarket) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	orcamento := &loja.Orcamento{Restantes: b.maxPedidos}
	nomes := make([]string, len(b.seccoes))
	for i, s := range b.seccoes {
		nomes[i] = s.nome
	}
	ilegiveis := 0
	resumo, err := loja.PercorrerSeccoes(ctx, nomes, func(ctx context.Context, i int) error {
		maus, err := b.recolherSeccao(ctx, b.seccoes[i], orcamento, emitir)
		ilegiveis += maus
		return err
	})
	if ilegiveis > 0 {
		resumo.Completo = false
		resumo.Avisos = append(resumo.Avisos, fmt.Sprintf("%d artigos ilegíveis", ilegiveis))
	}
	return orcamento.Avaliar(resumo), err
}

func (b *BestMarket) recolherSeccao(ctx context.Context, s seccao, orcamento *loja.Orcamento, emitir func(loja.Oferta) error) (ilegiveis int, err error) {
	slugs := make([]string, len(s.categorias))
	for i, c := range s.categorias {
		slugs[i] = url.QueryEscape(c)
	}
	for pagina := 1; orcamento.Gastar(); pagina++ {
		// Ordem fixa por id: um produto novo a meio não baralha as páginas.
		endereco := fmt.Sprintf("%s/wp-json/wc/store/v1/products?category=%s&per_page=%d&page=%d&orderby=id&order=asc&_fields=%s",
			b.base, strings.Join(slugs, ","), tamanhoPagina, pagina, campos)
		r, err := b.cliente.Obter(ctx, endereco, map[string]string{"Accept": "application/json"})
		if err != nil {
			return ilegiveis, err
		}
		produtos, maus, err := loja.Lista[produto](r.Corpo, "a página do catálogo")
		if err != nil {
			return ilegiveis, err
		}
		ilegiveis += maus
		if pagina == 1 && len(produtos) == 0 {
			return ilegiveis, loja.Inesperado("a secção %q veio vazia: as categorias da loja mudaram?", s.nome)
		}
		for _, p := range produtos {
			oferta, ok, err := b.converter(p)
			if err != nil {
				return ilegiveis, err
			}
			if !ok {
				continue
			}
			if err := emitir(oferta); err != nil {
				return ilegiveis, err
			}
		}
		if len(produtos)+maus < tamanhoPagina {
			break
		}
	}
	return ilegiveis, nil
}

func (b *BestMarket) converter(p produto) (loja.Oferta, bool, error) {
	o := loja.Oferta{
		IDExterno: string(p.ID), Nome: p.Nome, Referencia: lerReferencia(p.SKU),
		URL: p.Link, EmStock: p.EmStock == nil || *p.EmStock, Origem: "WooCommerce REST",
	}
	if o.URL == "" {
		o.URL = b.base
	}
	if len(p.Marcas) > 0 {
		o.Marca = p.Marcas[0].Nome
	}
	if len(p.Imagens) > 0 {
		o.Imagem = p.Imagens[0].URL
	}
	nomes := make([]string, len(p.Categorias))
	for i, c := range p.Categorias {
		nomes[i] = c.Nome
	}
	o.Categoria = strings.Join(nomes, "/")
	// A loja só diz a quantidade quando restam poucas.
	if q := p.Restantes.Inteiro(); q > 0 {
		o.Quantidade = &q
	}

	if p.Precos != nil {
		if !loja.EmKwanzas(p.Precos.Moeda) {
			return o, false, nil // o preço não é comparável
		}
		valor := p.Precos.Preco
		if valor == "" {
			valor = p.Precos.Normal
		}
		if valor != "" {
			casas := 2
			if n, err := strconv.Atoi(string(p.Precos.Casas)); err == nil {
				casas = n
			}
			preco, err := loja.LerUnidadesMenores(string(valor), casas)
			if err != nil {
				return o, false, fmt.Errorf("%s: %w", p.Link, err)
			}
			o.Preco = &preco
		}
	}
	return o, true, nil
}

var (
	reCodigoFinal = regexp.MustCompile(`-\d{9,}(?:AO)?$`)
	reNumerico    = regexp.MustCompile(`^\d+(?:AO)?$`)
	reXiaomi      = regexp.MustCompile(`(?i)^XM\d{6}$`)
)

// lerReferencia: o SKU é quase sempre o part number, por vezes com um código
// interno atrás ("MHFJ4-125002000107"). Os numéricos e os "XM100569" da Xiaomi
// são numeração da loja e não identificam o modelo.
func lerReferencia(sku string) string {
	limpo := reCodigoFinal.ReplaceAllString(strings.TrimSpace(sku), "")
	if reNumerico.MatchString(limpo) || reXiaomi.MatchString(limpo) {
		return ""
	}
	return limpo
}
