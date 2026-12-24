package loja

import (
	"bytes"
	"encoding/json"
	"fmt"
	"html"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// Centimos é um valor em cêntimos de kwanza. Os preços nunca passam por
// vírgula flutuante.
type Centimos int64

// String devolve o valor em decimal ("1234.50"), pronto para DECIMAL(12,2).
func (c Centimos) String() string {
	sinal := ""
	if c < 0 {
		sinal, c = "-", -c
	}
	return fmt.Sprintf("%s%d.%02d", sinal, c/100, c%100)
}

// maxCentimos é o maior valor que cabe em DECIMAL(12,2).
const maxCentimos = 999_999_999_999

var reDecimal = regexp.MustCompile(`^\d{1,15}(?:\.\d{1,30})?(?:[eE][+-]?\d{1,2})?$`)

// LerCentimos converte um número decimal ("48420.5") em cêntimos, com
// arredondamento à unidade mais próxima (meio para cima).
func LerCentimos(texto string) (Centimos, error) {
	texto = strings.TrimSpace(texto)
	if !reDecimal.MatchString(texto) {
		return 0, Inesperado("preço ilegível: %q", texto)
	}
	return emCentimos(texto, 2)
}

// LerUnidadesMenores converte um inteiro em unidades menores ("1536400" com 0
// casas decimais = 1536400,00) em cêntimos.
func LerUnidadesMenores(texto string, casas int) (Centimos, error) {
	texto = strings.TrimSpace(texto)
	if casas < 0 || casas > 6 || !reDecimal.MatchString(texto) {
		return 0, Inesperado("preço ilegível: %q com %d casas decimais", texto, casas)
	}
	return emCentimos(texto, 2-casas)
}

// emCentimos multiplica o decimal por 10^expoente e arredonda.
func emCentimos(texto string, expoente int) (Centimos, error) {
	valor, ok := new(big.Rat).SetString(texto)
	if !ok {
		return 0, Inesperado("preço ilegível: %q", texto)
	}
	dez := big.NewRat(10, 1)
	for ; expoente > 0; expoente-- {
		valor.Mul(valor, dez)
	}
	for ; expoente < 0; expoente++ {
		valor.Quo(valor, dez)
	}
	valor.Add(valor, big.NewRat(1, 2))
	inteiro := new(big.Int).Quo(valor.Num(), valor.Denom())
	if !inteiro.IsInt64() || inteiro.Int64() > maxCentimos {
		return 0, Inesperado("preço fora do limite: %q", texto)
	}
	return Centimos(inteiro.Int64()), nil
}

// Numero aceita o que as APIs das lojas enviam no lugar de um número ou de um
// ID: 12, 12.5, "12", null ou booleano. Guarda o texto tal como veio.
type Numero string

// UnmarshalJSON implementa json.Unmarshaler.
func (n *Numero) UnmarshalJSON(dados []byte) error {
	dados = bytes.TrimSpace(dados)
	switch {
	case bytes.Equal(dados, []byte("null")), bytes.Equal(dados, []byte("false")):
		*n = ""
	case bytes.Equal(dados, []byte("true")):
		*n = "1"
	case len(dados) > 0 && dados[0] == '"':
		var texto string
		if err := json.Unmarshal(dados, &texto); err != nil {
			return err
		}
		*n = Numero(strings.TrimSpace(texto))
	case len(dados) > 0 && (dados[0] == '-' || dados[0] >= '0' && dados[0] <= '9'):
		*n = Numero(dados)
	default:
		return fmt.Errorf("esperava um número e veio %.20q", dados)
	}
	return nil
}

// Preco devolve o valor em cêntimos, ou nil se a loja não indicou um preço
// positivo. Um valor ilegível é erro: a loja mudou de formato.
func (n Numero) Preco() (*Centimos, error) {
	if n == "" || strings.HasPrefix(string(n), "-") {
		return nil, nil
	}
	c, err := LerCentimos(string(n))
	if err != nil || c == 0 {
		return nil, err
	}
	return &c, nil
}

// Inteiro devolve a parte inteira; 0 quando não há número.
func (n Numero) Inteiro() int64 {
	inteiro, _, _ := strings.Cut(string(n), ".")
	v, err := strconv.ParseInt(inteiro, 10, 64)
	if err != nil {
		return 0
	}
	return min(v, 1<<31-1) // coluna INT
}

// Lista descodifica um array JSON elemento a elemento, para que um artigo
// malformado não perca os outros. ilegiveis é o número de elementos saltados.
func Lista[T any](dados json.RawMessage, descricao string) (itens []T, ilegiveis int, err error) {
	var brutos []json.RawMessage
	limpo := bytes.TrimSpace(dados)
	if len(limpo) == 0 || limpo[0] != '[' || json.Unmarshal(limpo, &brutos) != nil {
		return nil, 0, Inesperado("%s não é uma lista (%.40q)", descricao, limpo)
	}
	for _, bruto := range brutos {
		var item T
		if json.Unmarshal(bruto, &item) != nil {
			ilegiveis++
			continue
		}
		itens = append(itens, item)
	}
	if ilegiveis > 0 && len(itens) == 0 {
		return nil, ilegiveis, Inesperado("nenhum elemento legível em %s: o formato mudou?", descricao)
	}
	return itens, ilegiveis, nil
}

var reEtiqueta = regexp.MustCompile(`(?i)</?[a-z][^>]*>`)

// LimparTexto descodifica entidades HTML, retira etiquetas e junta espaços.
func LimparTexto(texto string) string {
	texto = strings.ToValidUTF8(texto, "")
	if strings.Contains(texto, "&") {
		// Algumas lojas codificam duas vezes ("&amp;#8243;").
		texto = html.UnescapeString(html.UnescapeString(texto))
	}
	texto = reEtiqueta.ReplaceAllString(texto, " ")
	return strings.Join(strings.FieldsFunc(texto, func(r rune) bool {
		return unicode.IsSpace(r) || r == '\u200b' || r == '\ufeff' || r == 0
	}), " ")
}
