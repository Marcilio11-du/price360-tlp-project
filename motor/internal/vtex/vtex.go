// Package vtex recolhe a NCR Angola pela API pública de catálogo da VTEX.
//
// O motor Node pesquisa termo a termo; aqui percorre-se o catálogo inteiro
// (cerca de 1600 artigos, 33 pedidos), que inclui tudo o que os termos encontram.
package vtex

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

const (
	// tamanhoPagina é o máximo aceite pela API.
	tamanhoPagina = 50
	// maxArtigos é o limite da VTEX para _from numa mesma listagem.
	maxArtigos = 2500
)

// NCR é a loja NCR Angola.
type NCR struct {
	cliente *cliente.Cliente
	base    string
}

// Nova cria a loja; base é o endereço do site.
func Nova(c *cliente.Cliente, base string) *NCR { return &NCR{cliente: c, base: base} }

// Codigo implementa loja.Loja.
func (*NCR) Codigo() string { return "ncr" }

type produto struct {
	ID         loja.Numero `json:"productId"`
	Nome       string      `json:"productName"`
	Marca      string      `json:"brand"`
	Referencia string      `json:"productReference"`
	Link       string      `json:"link"`
	Categorias []string    `json:"categories"`
	Cor        []string    `json:"Cor"`
	Itens      []item      `json:"items"`
}

type item struct {
	Imagens []struct {
		URL string `json:"imageUrl"`
	} `json:"images"`
	Vendedores []struct {
		PorDefeito bool `json:"sellerDefault"`
		Oferta     struct {
			Preco      loja.Numero `json:"Price"`
			Quantidade loja.Numero `json:"AvailableQuantity"`
			Disponivel *bool       `json:"IsAvailable"`
		} `json:"commertialOffer"`
	} `json:"sellers"`
}

// Recolher implementa loja.Loja. A ordem por nome é fixa: sem ela a VTEX pode
// repetir e saltar artigos entre páginas.
func (n *NCR) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	var resumo loja.Resumo
	vistos := map[loja.Numero]bool{}
	ilegiveis := 0

	for de := 0; ; de += tamanhoPagina {
		url := fmt.Sprintf("%s/api/catalog_system/pub/products/search?O=OrderByNameASC&_from=%d&_to=%d", n.base, de, de+tamanhoPagina-1)
		r, err := n.cliente.Obter(ctx, url, map[string]string{"Accept": "application/json"})
		if err != nil {
			return resumo, err
		}
		produtos, maus, err := loja.Lista[produto](r.Corpo, "a página de produtos")
		if err != nil {
			return resumo, err
		}
		ilegiveis += maus
		total, conhecido := lerTotal(r.Cabecalho.Get("Resources"))
		if de == 0 && len(produtos) == 0 {
			return resumo, loja.Inesperado("o catálogo veio vazio: a API mudou?")
		}
		for _, p := range produtos {
			vistos[p.ID] = true
			oferta, err := converter(p)
			if err != nil {
				return resumo, err
			}
			if err := emitir(oferta); err != nil {
				return resumo, err
			}
		}

		seguinte := de + tamanhoPagina
		acabou := len(produtos)+maus < tamanhoPagina
		if conhecido {
			acabou = seguinte >= total
		}
		if acabou || seguinte >= maxArtigos {
			// Só é completo se vimos tantos artigos quantos a loja diz ter.
			resumo.Completo = conhecido && len(vistos) >= total && ilegiveis == 0
			if !resumo.Completo {
				resumo.Avisos = append(resumo.Avisos,
					fmt.Sprintf("catálogo incompleto: %d artigos lidos de %d, %d ilegíveis", len(vistos), total, ilegiveis))
			}
			return resumo, nil
		}
	}
}

// lerTotal extrai o total do cabeçalho "resources: 0-49/1595".
func lerTotal(cabecalho string) (int, bool) {
	_, texto, _ := strings.Cut(cabecalho, "/")
	total, err := strconv.Atoi(strings.TrimSpace(texto))
	return total, err == nil
}

// converter escolhe, entre as variantes, a mais barata em stock; se não houver
// nenhuma, a primeira.
//
// A NCR arredonda AvailableQuantity para 1, 10, 100 ou 99999: serve para saber
// se há, não para contar.
func converter(p produto) (loja.Oferta, error) {
	o := loja.Oferta{
		IDExterno: string(p.ID), Nome: p.Nome, Marca: p.Marca, Referencia: p.Referencia,
		URL: p.Link, Origem: "VTEX API",
	}
	if len(p.Categorias) > 0 {
		o.Categoria = p.Categorias[0]
	}
	if len(p.Cor) > 0 {
		o.Cor = p.Cor[0]
	}
	for i, it := range p.Itens {
		var preco *loja.Centimos
		var quantidade int64
		if len(it.Vendedores) > 0 {
			v := it.Vendedores[0]
			for _, outro := range it.Vendedores {
				if outro.PorDefeito {
					v = outro
					break
				}
			}
			var err error
			if preco, err = v.Oferta.Preco.Preco(); err != nil {
				return o, fmt.Errorf("%s: %w", p.Link, err)
			}
			if v.Oferta.Disponivel == nil || *v.Oferta.Disponivel {
				quantidade = v.Oferta.Quantidade.Inteiro()
			}
		}
		emStock := quantidade > 0 && preco != nil
		if i > 0 && (!emStock || (o.EmStock && *preco >= *o.Preco)) {
			continue
		}
		o.Preco, o.Quantidade, o.EmStock, o.Imagem = preco, &quantidade, emStock, ""
		if len(it.Imagens) > 0 {
			o.Imagem = it.Imagens[0].URL
		}
	}
	return o, nil
}
