package cliente

import (
	"net/url"
	"regexp"
	"strings"
)

// regra de um robots.txt; vence a de padrão mais longo.
type regra struct {
	permite bool
	tamanho int
	padrao  *regexp.Regexp
}

// regras que se aplicam a este motor. Sem regras, tudo é permitido.
type regras struct{ lista []regra }

// lerRegras interpreta o robots.txt (RFC 9309): usa os grupos com o nome do
// agente ou, se não houver, os de "*".
func lerRegras(corpo []byte, agente string) *regras {
	nome, _, _ := strings.Cut(strings.ToLower(agente), "/")
	var doAgente, gerais regras
	var temAgente, noAgente, noGeral, aLerNomes bool

	for linha := range strings.Lines(string(corpo)) {
		linha, _, _ = strings.Cut(linha, "#")
		campo, valor, ok := strings.Cut(linha, ":")
		if !ok {
			continue
		}
		campo, valor = strings.ToLower(strings.TrimSpace(campo)), strings.TrimSpace(valor)
		switch campo {
		case "user-agent":
			if !aLerNomes {
				noAgente, noGeral, aLerNomes = false, false, true
			}
			switch strings.ToLower(valor) {
			case "*":
				noGeral = true
			case nome:
				noAgente, temAgente = true, true
			}
		case "allow", "disallow":
			aLerNomes = false
			if valor == "" {
				continue
			}
			r := regra{permite: campo == "allow", tamanho: len(valor), padrao: compilar(valor)}
			if noAgente {
				doAgente.lista = append(doAgente.lista, r)
			}
			if noGeral {
				gerais.lista = append(gerais.lista, r)
			}
		}
	}
	if temAgente {
		return &doAgente
	}
	return &gerais
}

// compilar converte um padrão com "*" e "$" final numa expressão regular.
func compilar(padrao string) *regexp.Regexp {
	padrao, fim := strings.CutSuffix(padrao, "$")
	texto := "^" + strings.ReplaceAll(regexp.QuoteMeta(padrao), `\*`, ".*")
	if fim {
		texto += "$"
	}
	return regexp.MustCompile(texto)
}

func (r *regras) permite(u *url.URL) bool {
	caminho := u.EscapedPath()
	if caminho == "" {
		caminho = "/"
	}
	if u.RawQuery != "" {
		caminho += "?" + u.RawQuery
	}
	permitido, tamanho := true, -1
	for _, regra := range r.lista {
		if regra.tamanho < tamanho || !regra.padrao.MatchString(caminho) {
			continue
		}
		// Em caso de empate, vence o Allow.
		permitido = regra.permite || (regra.tamanho == tamanho && permitido)
		tamanho = regra.tamanho
	}
	return permitido
}
