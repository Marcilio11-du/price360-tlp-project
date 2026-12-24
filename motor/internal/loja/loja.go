// Package loja define o que é comum a todas as lojas: a oferta recolhida, a
// interface de recolha e os erros que distinguem bloqueio, falha temporária e
// resposta inesperada.
package loja

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Oferta é um artigo tal como a loja o publica. Corresponde a uma linha de
// Oferta_Bruta; o matching e as categorias são decididos no Node.
type Oferta struct {
	IDExterno   string
	Nome        string
	Marca       string
	Referencia  string // part number do fabricante; códigos internos não servem
	Cor         string
	Categoria   string
	Preco       *Centimos // nil quando a loja não o mostra
	EmStock     bool
	Quantidade  *int64 // nil quando a loja só diz se há ou não
	URL         string
	Imagem      string
	Origem      string
	RecolhidaEm time.Time
}

// Resumo descreve o que uma recolha cobriu.
type Resumo struct {
	// Completo indica que o catálogo da loja foi visto por inteiro. Só então o
	// importador pode dar como esgotado o que não apareceu.
	Completo bool
	// Avisos são problemas que não impediram a recolha (ex.: secções falhadas).
	Avisos []string
}

// Loja é uma loja que sabemos recolher.
type Loja interface {
	Codigo() string
	// Recolher envia cada oferta por emitir. Devolve erro se a recolha não
	// terminar; "sem resultados" não é erro. As ofertas já emitidas são válidas
	// mesmo quando há erro.
	Recolher(ctx context.Context, emitir func(Oferta) error) (Resumo, error)
}

// Tipos de falha. Usar com errors.Is.
var (
	// ErrBloqueada: 401, 403 ou página de verificação. Não se repete nem se contorna.
	ErrBloqueada = errors.New("loja bloqueada")
	// ErrTemporario: rede, timeout, 429 ou 5xx, depois de esgotadas as tentativas.
	ErrTemporario = errors.New("falha temporária")
	// ErrInesperado: a loja respondeu, mas não com o que esperávamos.
	ErrInesperado = errors.New("resposta inesperada")
)

// Erro é uma falha de recolha com o seu tipo.
type Erro struct {
	Tipo     error
	Status   int
	Mensagem string
	Causa    error
}

func (e *Erro) Error() string {
	if e.Causa != nil {
		return fmt.Sprintf("%s: %s: %v", e.Tipo, e.Mensagem, e.Causa)
	}
	return fmt.Sprintf("%s: %s", e.Tipo, e.Mensagem)
}

// Unwrap permite errors.Is tanto para o tipo como para a causa.
func (e *Erro) Unwrap() []error {
	if e.Causa != nil {
		return []error{e.Tipo, e.Causa}
	}
	return []error{e.Tipo}
}

// Inesperado cria um erro de resposta inesperada.
func Inesperado(formato string, args ...any) error {
	return &Erro{Tipo: ErrInesperado, Mensagem: fmt.Sprintf(formato, args...)}
}

// Normalizar limpa os textos e aplica as regras comuns a todas as lojas. O
// segundo valor é false quando a oferta não é aproveitável.
//
// Uma oferta esgotada ou sem preço é aproveitável: serve para marcar como
// indisponível um artigo que o site já conhece.
func Normalizar(o Oferta) (Oferta, bool) {
	o.Nome = LimparTexto(o.Nome)
	o.Marca = LimparTexto(o.Marca)
	o.Referencia = LimparTexto(o.Referencia)
	o.IDExterno = LimparTexto(o.IDExterno)
	o.Cor = LimparTexto(o.Cor)
	o.Categoria = LimparTexto(o.Categoria)
	o.URL = strings.TrimSpace(o.URL)
	o.Imagem = strings.TrimSpace(o.Imagem)
	if o.Preco != nil && *o.Preco <= 0 {
		o.Preco = nil
	}
	if o.Quantidade != nil && *o.Quantidade <= 0 {
		zero := int64(0)
		o.Quantidade, o.EmStock = &zero, false
	}
	if o.Preco == nil {
		o.EmStock = false
	}
	if !o.EmStock {
		zero := int64(0)
		o.Quantidade = &zero
	}
	if o.RecolhidaEm.IsZero() {
		o.RecolhidaEm = time.Now()
	}
	return o, utf8.RuneCountInString(o.Nome) >= 3 && o.IDExterno != ""
}

var kwanza = regexp.MustCompile(`(?i)^\s*(?:AOA|AKZ|AOZ|KZS?)?\s*$`)

// EmKwanzas diz se a moeda indicada pela loja é o kwanza (vazio conta como tal).
func EmKwanzas(moeda string) bool { return kwanza.MatchString(moeda) }

// maxFalhasSeguidas é o número de secções seguidas a falhar que param a loja.
const maxFalhasSeguidas = 3

// PercorrerSeccoes recolhe cada secção (categoria ou pesquisa) por ordem. Uma
// secção isolada que falha fica nos avisos; um bloqueio ou três falhas seguidas
// param a loja. O resumo sai com Completo=true só se nenhuma secção falhou.
func PercorrerSeccoes(ctx context.Context, nomes []string, recolher func(ctx context.Context, i int) error) (Resumo, error) {
	var (
		resumo   = Resumo{Completo: true}
		seguidas int
		boas     int
		ultimo   error
	)
	for i, nome := range nomes {
		err := recolher(ctx, i)
		if err == nil {
			boas++
			seguidas = 0
			continue
		}
		resumo.Completo = false
		// Cancelamento e falhas a gravar não são problemas da loja.
		if ctx.Err() != nil || !DaLoja(err) || errors.Is(err, ErrBloqueada) {
			return resumo, err
		}
		ultimo = err
		slog.Warn("secção falhou", "seccao", nome, "erro", err)
		resumo.Avisos = append(resumo.Avisos, fmt.Sprintf("%s: %v", nome, err))
		if seguidas++; seguidas >= maxFalhasSeguidas {
			return resumo, fmt.Errorf("%d secções seguidas falharam: %w", seguidas, err)
		}
	}
	if boas == 0 && ultimo != nil {
		return resumo, ultimo
	}
	return resumo, nil
}

// DaLoja diz se o erro veio da loja, e não de nós (BD, cancelamento).
func DaLoja(err error) bool {
	return errors.Is(err, ErrBloqueada) || errors.Is(err, ErrTemporario) || errors.Is(err, ErrInesperado)
}

// Orcamento é o tecto de pedidos de uma execução.
type Orcamento struct {
	Restantes int
	Esgotado  bool
}

// Gastar reserva um pedido; false quando o tecto foi atingido.
func (o *Orcamento) Gastar() bool {
	if o.Restantes <= 0 {
		o.Esgotado = true
		return false
	}
	o.Restantes--
	return true
}

// Avaliar junta ao resumo o facto de o tecto ter sido atingido.
func (o *Orcamento) Avaliar(r Resumo) Resumo {
	if o.Esgotado {
		r.Completo = false
		r.Avisos = append(r.Avisos, "tecto de pedidos atingido: catálogo incompleto")
	}
	return r
}
