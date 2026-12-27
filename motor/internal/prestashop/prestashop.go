// Package prestashop recolhe a iShop Angola.
//
// O robots.txt proíbe a pesquisa. Usa-se a listagem de categoria em JSON, a
// mesma que o site pede ao mudar de página. A listagem não diz se há stock, por
// isso abre-se a página de cada produto, que traz a quantidade e o part number:
// são cerca de 250 pedidos.
package prestashop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/PuerkitoBio/goquery"

	"xepreco/motor/internal/cliente"
	"xepreco/motor/internal/loja"
)

const (
	// MaxPedidos por execução.
	MaxPedidos = 400
	// maxVariantes extra (cor/armazenamento) a abrir por produto.
	maxVariantes = 6
	// maxFalhasSeguidas em páginas de produto que já indicam uma mudança no site.
	maxFalhasSeguidas = 3
)

// seccao é uma categoria do menu. Nas que só têm aparelhos Apple a loja não
// preenche a marca nem a põe sempre no nome.
type seccao struct {
	caminho string
	soApple bool
}

// seccoesIShop deixa de fora os 290 acessórios (quase só capas e películas).
var seccoesIShop = []seccao{
	{"4-iphone", true}, {"3-mac", true}, {"5-ipad", true}, {"7-airpods", false},
	{"115-som", false}, {"9-apple-tv", true}, {"6-apple-watch", true},
}

// IShop é a loja.
type IShop struct {
	cliente    *cliente.Cliente
	base       string
	seccoes    []seccao
	maxPedidos int
}

// Nova cria a loja; base é o endereço do site.
func Nova(c *cliente.Cliente, base string) *IShop {
	return &IShop{cliente: c, base: base, seccoes: seccoesIShop, maxPedidos: MaxPedidos}
}

// Codigo implementa loja.Loja.
func (*IShop) Codigo() string { return "ishop" }

// recolha é o estado de uma execução.
type recolha struct {
	*IShop
	orcamento *loja.Orcamento
	vistos    map[loja.Numero]bool
	emitir    func(loja.Oferta) error
	falhados  int
}

// Recolher implementa loja.Loja.
func (s *IShop) Recolher(ctx context.Context, emitir func(loja.Oferta) error) (loja.Resumo, error) {
	r := &recolha{IShop: s, orcamento: &loja.Orcamento{Restantes: s.maxPedidos}, vistos: map[loja.Numero]bool{}, emitir: emitir}
	nomes := make([]string, len(s.seccoes))
	for i, sec := range s.seccoes {
		nomes[i] = sec.caminho
	}
	resumo, err := loja.PercorrerSeccoes(ctx, nomes, func(ctx context.Context, i int) error {
		return r.recolherSeccao(ctx, s.seccoes[i])
	})
	if r.falhados > 0 {
		resumo.Completo = false
		resumo.Avisos = append(resumo.Avisos, fmt.Sprintf("%d produtos por ler", r.falhados))
	}
	return r.orcamento.Avaliar(resumo), err
}

type produtoListado struct {
	ID        loja.Numero `json:"id_product"`
	Nome      string      `json:"name"`
	URL       string      `json:"url"`
	Variantes []struct {
		URL string `json:"url"`
	} `json:"main_variants"`
}

func (r *recolha) recolherSeccao(ctx context.Context, s seccao) error {
	seguidas := 0
	for pagina := 1; r.orcamento.Gastar(); pagina++ {
		produtos, paginas, err := r.listar(ctx, s.caminho, pagina)
		if err != nil {
			return err
		}
		for _, p := range produtos {
			if r.vistos[p.ID] {
				continue
			}
			r.vistos[p.ID] = true
			ofertas, err := r.recolherProduto(ctx, p, s.soApple)
			if err != nil {
				// Um produto que falha fica como estava na BD; vários seguidos são outra coisa.
				if ctx.Err() != nil || errors.Is(err, loja.ErrBloqueada) || !loja.DaLoja(err) {
					return err
				}
				r.falhados++
				if seguidas++; seguidas >= maxFalhasSeguidas {
					return err
				}
				slog.Warn("produto ignorado", "loja", "ishop", "nome", p.Nome, "erro", err)
				continue
			}
			seguidas = 0
			for _, o := range ofertas {
				if err := r.emitir(o); err != nil {
					return err
				}
			}
		}
		if pagina >= paginas {
			return nil
		}
	}
	return nil
}

func (r *recolha) listar(ctx context.Context, caminho string, pagina int) ([]produtoListado, int, error) {
	endereco := fmt.Sprintf("%s/%s?page=%d&from-xhr", r.base, caminho, pagina)
	res, err := r.cliente.Obter(ctx, endereco, map[string]string{"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"})
	if err != nil {
		return nil, 0, err
	}
	var listagem struct {
		Paginacao struct {
			Paginas loja.Numero `json:"pages_count"`
		} `json:"pagination"`
		Produtos []produtoListado `json:"products"`
	}
	if err := json.Unmarshal(res.Corpo, &listagem); err != nil {
		return nil, 0, loja.Inesperado("listagem ilegível em %s: %v", endereco, err)
	}
	paginas := int(listagem.Paginacao.Paginas.Inteiro())
	semDados := slices.ContainsFunc(listagem.Produtos, func(p produtoListado) bool { return p.ID == "" || p.URL == "" })
	if len(listagem.Produtos) == 0 || paginas == 0 || semDados {
		return nil, 0, loja.Inesperado("listagem inesperada em %s: a loja mudou?", endereco)
	}
	return listagem.Produtos, paginas, nil
}

var reArmazenamento = regexp.MustCompile(`-armazenamento-([^/]+)`)

func capacidadeDoEndereco(endereco string) string {
	if m := reArmazenamento.FindStringSubmatch(endereco); m != nil {
		return m[1]
	}
	return ""
}

// recolherProduto devolve as ofertas de um produto. Nos que juntam várias
// capacidades ("iPhone 16", 128/256/512 GB) abre também uma combinação em stock
// de cada capacidade que a loja anuncia na listagem, porque o preço muda.
func (r *recolha) recolherProduto(ctx context.Context, p produtoListado, soApple bool) ([]loja.Oferta, error) {
	var ofertas []loja.Oferta
	resolvidas := map[string]bool{}
	visitar := func(endereco string) (stockTotal int64, err error) {
		if !r.orcamento.Gastar() {
			return 0, nil
		}
		oferta, stockTotal, err := r.lerProduto(ctx, endereco, soApple)
		if err != nil {
			return 0, err
		}
		if oferta != nil {
			ofertas = append(ofertas, *oferta)
			if oferta.EmStock {
				resolvidas[capacidadeDoEndereco(endereco)] = true
			}
		}
		return stockTotal, nil
	}

	stockTotal, err := visitar(p.URL)
	if err != nil || stockTotal == 0 {
		return ofertas, err // esgotado em todas as combinações
	}
	abertas := 0
	for _, v := range p.Variantes {
		if v.URL == "" || v.URL == p.URL || resolvidas[capacidadeDoEndereco(v.URL)] {
			continue
		}
		if abertas++; abertas > maxVariantes {
			break
		}
		if _, err := visitar(v.URL); err != nil {
			return ofertas, err
		}
	}
	return ofertas, nil
}

// dados que o próprio site usa na página de produto (atributo data-product).
type dados struct {
	ID           loja.Numero     `json:"id_product"`
	IDCombinacao loja.Numero     `json:"id_product_attribute"`
	Nome         string          `json:"name"`
	Preco        loja.Numero     `json:"price_amount"` // com IVA e já com desconto
	Quantidade   loja.Numero     `json:"quantity"`
	StockTotal   loja.Numero     `json:"quantity_all_versions"`
	Encomendavel loja.Numero     `json:"available_for_order"`
	Marca        string          `json:"manufacturer_name"`
	Categoria    string          `json:"category_name"`
	Atributos    json.RawMessage `json:"attributes"` // objecto ou, sem combinações, lista vazia
	Capa         struct {
		Grande struct {
			URL string `json:"url"`
		} `json:"large"`
		Tamanhos struct {
			Grande struct {
				URL string `json:"url"`
			} `json:"large_default"`
		} `json:"bySize"`
	} `json:"cover"`
}

type atributo struct {
	Nome  string `json:"name"`
	Grupo string `json:"group"`
	MPN   string `json:"mpn"`
}

// lerProduto abre a página de uma combinação. A oferta é nil se os dados da
// loja se contradisserem.
func (r *recolha) lerProduto(ctx context.Context, endereco string, soApple bool) (*loja.Oferta, int64, error) {
	// Com JSON, a página de produto vem noutro formato.
	res, err := r.cliente.Obter(ctx, endereco, map[string]string{"Accept": "text/html"})
	if err != nil {
		return nil, 0, err
	}
	return lerPagina(res.Corpo, endereco, soApple)
}

func lerPagina(corpo []byte, endereco string, soApple bool) (*loja.Oferta, int64, error) {
	doc, err := goquery.NewDocumentFromReader(bytes.NewReader(corpo))
	if err != nil {
		return nil, 0, loja.Inesperado("HTML ilegível em %s: %v", endereco, err)
	}
	var d dados
	texto := doc.Find("[data-product]").First().AttrOr("data-product", "")
	if json.Unmarshal([]byte(texto), &d) != nil || d.Nome == "" || d.Preco == "" || d.Quantidade == "" || d.ID == "" {
		return nil, 0, loja.Inesperado("página de produto sem dados legíveis: %s", endereco)
	}
	atributos := lerAtributos(d.Atributos)
	oferta, err := converter(d, atributos, endereco, lerMPN(doc, atributos), soApple)
	return oferta, d.StockTotal.Inteiro(), err
}

// lerAtributos devolve os atributos pela ordem numérica das chaves.
func lerAtributos(bruto json.RawMessage) []atributo {
	var porChave map[string]atributo
	if json.Unmarshal(bruto, &porChave) != nil {
		return nil
	}
	chaves := slices.SortedFunc(maps.Keys(porChave), func(a, b string) int {
		x, _ := strconv.Atoi(a)
		y, _ := strconv.Atoi(b)
		return x - y
	})
	lista := make([]atributo, len(chaves))
	for i, c := range chaves {
		lista[i] = porChave[c]
	}
	return lista
}

var (
	reMPN        = regexp.MustCompile(`"mpn":\s*"([^"]+)"`)
	reProduto    = regexp.MustCompile(`"@type":\s*"Product"`)
	reAlgarismos = regexp.MustCompile(`^\d+$`)
	reCapacidade = regexp.MustCompile(`(?i)(\d+) ?(GB|TB)`)
)

// lerMPN devolve o part number: vem na combinação ou, sem combinações, no
// ld+json. Só algarismos é numeração da loja, não do fabricante.
func lerMPN(doc *goquery.Document, atributos []atributo) string {
	mpn := ""
	for _, a := range atributos {
		if a.MPN != "" {
			mpn = a.MPN
			break
		}
	}
	if mpn == "" {
		for _, bloco := range doc.Find(`script[type="application/ld+json"]`).EachIter() {
			if texto := bloco.Text(); reProduto.MatchString(texto) {
				if m := reMPN.FindStringSubmatch(texto); m != nil {
					mpn = m[1]
				}
				break
			}
		}
	}
	if reAlgarismos.MatchString(mpn) {
		return ""
	}
	return mpn
}

func capacidades(texto string) []string {
	var lista []string
	for _, m := range reCapacidade.FindAllStringSubmatch(texto, -1) {
		lista = append(lista, strings.ToUpper(m[1]+m[2]))
	}
	return lista
}

func converter(d dados, atributos []atributo, endereco, mpn string, soApple bool) (*loja.Oferta, error) {
	var cor, armazenamento string
	for _, a := range atributos {
		switch {
		case a.Grupo == "Cor" && cor == "":
			cor = a.Nome
		case a.Grupo == "Armazenamento" && armazenamento == "":
			armazenamento = a.Nome
		}
	}
	nome := d.Nome
	if armazenamento != "" {
		doAtributo, doNome := capacidades(armazenamento), capacidades(nome)
		if len(doNome) == 0 {
			nome += " " + armazenamento
		} else if len(doAtributo) > 0 && !slices.Contains(doNome, doAtributo[0]) {
			slog.Warn("produto ignorado: o nome e a combinação indicam capacidades diferentes",
				"loja", "ishop", "nome", nome, "armazenamento", armazenamento)
			return nil, nil
		}
	}

	preco, err := d.Preco.Preco()
	if err != nil {
		return nil, fmt.Errorf("%s: %w", endereco, err)
	}
	quantidade := d.Quantidade.Inteiro()
	if d.Encomendavel.Inteiro() == 0 {
		quantidade = 0
	}
	// Sem preço não se vende, mesmo que a loja indique stock: é preciso continuar
	// a procurar a mesma capacidade noutra cor.
	emStock := quantidade > 0 && preco != nil
	o := loja.Oferta{
		IDExterno: string(d.ID), Nome: nome, Marca: d.Marca, Referencia: mpn, Cor: cor, Categoria: d.Categoria,
		Preco: preco, EmStock: emStock, Quantidade: &quantidade, URL: endereco, Origem: "PrestaShop",
		Imagem: d.Capa.Grande.URL,
	}
	if d.IDCombinacao != "" {
		o.IDExterno += "-" + string(d.IDCombinacao)
	}
	if o.Imagem == "" {
		o.Imagem = d.Capa.Tamanhos.Grande.URL
	}
	if o.Marca == "" && soApple {
		o.Marca = "Apple"
	}
	return &o, nil
}
