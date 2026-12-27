// Package cliente faz os pedidos HTTP às lojas com as regras de recolha:
// ritmo limitado, repetição só do que passa sozinho, paragem imediata em
// bloqueios e respeito pelo robots.txt.
package cliente

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/time/rate"

	"xepreco/motor/internal/loja"
)

// AgentePorDefeito identifica o motor. Em produção deve ser substituído por um
// com contacto (MOTOR_USER_AGENT).
const AgentePorDefeito = "ComparadorPrecosBot/1.0"

const (
	maxRedireccoes    = 5
	maxEsperaPedida   = 2 * time.Minute // Retry-After maior do que isto: desiste-se
	tamanhoPorDefeito = 20 << 20
)

// Opcoes de um Cliente. Os valores a zero usam os valores por defeito.
type Opcoes struct {
	// Base é o endereço da loja. Só se fazem pedidos a este servidor.
	Base       string
	Agente     string
	Intervalo  time.Duration // entre pedidos; por defeito 1 s
	Timeout    time.Duration // por tentativa; por defeito 35 s
	Tentativas int           // por defeito 3
	Espera     time.Duration // antes da 2.ª tentativa, crescente; por defeito 2 s
	MaxBytes   int64         // tamanho máximo de uma resposta; por defeito 20 MiB
}

// Cliente serve uma só loja. O limite de pedidos é partilhado por tudo o que o usar.
type Cliente struct {
	opcoes Opcoes
	host   string
	http   *http.Client
	limite *rate.Limiter
	robots *regras // nil até ao primeiro pedido
}

// Resposta de um pedido bem sucedido.
type Resposta struct {
	Corpo     []byte
	Cabecalho http.Header
}

// Novo cria o cliente de uma loja.
func Novo(o Opcoes) (*Cliente, error) {
	base, err := url.Parse(o.Base)
	if err != nil || base.Host == "" {
		return nil, fmt.Errorf("endereço de loja inválido: %q", o.Base)
	}
	porDefeito(&o.Agente, AgentePorDefeito)
	porDefeito(&o.Intervalo, time.Second)
	porDefeito(&o.Timeout, 35*time.Second)
	porDefeito(&o.Tentativas, 3)
	porDefeito(&o.Espera, 2*time.Second)
	porDefeito(&o.MaxBytes, tamanhoPorDefeito)

	c := &Cliente{opcoes: o, host: semWWW(base.Host), limite: rate.NewLimiter(rate.Every(o.Intervalo), 1)}
	transporte := http.DefaultTransport.(*http.Transport).Clone()
	transporte.MaxConnsPerHost = 2
	transporte.TLSHandshakeTimeout = 30 * time.Second // há lojas com servidores lentos
	c.http = &http.Client{Transport: transporte, CheckRedirect: c.verificarRedireccao}
	return c, nil
}

func porDefeito[T comparable](campo *T, valor T) {
	var zero T
	if *campo == zero {
		*campo = valor
	}
}

func semWWW(host string) string { return strings.TrimPrefix(strings.ToLower(host), "www.") }

// verificarRedireccao aplica a cada redirecção as mesmas regras de um pedido.
func (c *Cliente) verificarRedireccao(req *http.Request, anteriores []*http.Request) error {
	if len(anteriores) >= maxRedireccoes {
		return loja.Inesperado("demasiadas redirecções em %s", anteriores[0].URL)
	}
	if err := c.verificarEndereco(req.URL); err != nil {
		return err
	}
	return c.limite.Wait(req.Context())
}

// verificarEndereco recusa outros servidores: há endereços que vêm nos dados da loja.
func (c *Cliente) verificarEndereco(u *url.URL) error {
	if (u.Scheme != "http" && u.Scheme != "https") || semWWW(u.Host) != c.host {
		return loja.Inesperado("endereço fora da loja: %s", u)
	}
	if c.robots != nil && !c.robots.permite(u) {
		return loja.Inesperado("o robots.txt da loja não permite %s", u)
	}
	return nil
}

// Obter faz um GET. Os erros são do tipo *loja.Erro, excepto quando o contexto
// é cancelado, caso em que devolve o erro do contexto.
func (c *Cliente) Obter(ctx context.Context, endereco string, cabecalhos map[string]string) (*Resposta, error) {
	u, err := url.Parse(endereco)
	if err != nil {
		return nil, loja.Inesperado("endereço inválido: %q", endereco)
	}
	u.Fragment = ""
	if err := c.verificarEndereco(u); err != nil {
		return nil, err
	}
	if c.robots == nil {
		if c.robots, err = c.lerRobots(ctx, u); err != nil {
			return nil, err
		}
		if err := c.verificarEndereco(u); err != nil {
			return nil, err
		}
	}
	return c.pedir(ctx, u, cabecalhos)
}

// lerRobots obtém as regras do servidor. Um 4xx significa que não há regras;
// se o ficheiro não puder ser lido, não se recolhe.
func (c *Cliente) lerRobots(ctx context.Context, u *url.URL) (*regras, error) {
	r, err := c.pedir(ctx, &url.URL{Scheme: u.Scheme, Host: u.Host, Path: "/robots.txt"}, nil)
	var falha *loja.Erro
	if errors.As(err, &falha) && falha.Status >= 400 && falha.Status < 500 && falha.Status != http.StatusTooManyRequests &&
		!errors.Is(err, loja.ErrBloqueada) {
		return &regras{}, nil
	}
	if err != nil {
		return nil, err
	}
	return lerRegras(r.Corpo, c.opcoes.Agente), nil
}

func (c *Cliente) pedir(ctx context.Context, u *url.URL, cabecalhos map[string]string) (*Resposta, error) {
	for tentativa := 1; ; tentativa++ {
		if err := c.limite.Wait(ctx); err != nil {
			return nil, contexto(ctx, err)
		}
		resposta, espera, err := c.tentar(ctx, u, cabecalhos)
		if err == nil {
			return resposta, nil
		}
		if ctx.Err() != nil {
			return nil, contexto(ctx, err)
		}
		if !errors.Is(err, loja.ErrTemporario) || tentativa >= c.opcoes.Tentativas || espera > maxEsperaPedida {
			return nil, err
		}
		if espera <= 0 {
			espera = c.opcoes.Espera * time.Duration(tentativa)
		}
		slog.Warn("pedido repetido", "url", u.String(), "tentativa", tentativa, "espera", espera, "erro", err)
		if err := dormir(ctx, espera); err != nil {
			return nil, err
		}
	}
}

// contexto devolve a razão do cancelamento, se foi essa a causa.
func contexto(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	return &loja.Erro{Tipo: loja.ErrTemporario, Mensagem: "à espera de vez", Causa: err}
}

func dormir(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-t.C:
		return nil
	}
}

// tentar faz um único pedido. A duração é a espera pedida pela loja (Retry-After).
func (c *Cliente) tentar(ctx context.Context, u *url.URL, cabecalhos map[string]string) (*Resposta, time.Duration, error) {
	ctx, cancelar := context.WithTimeout(ctx, c.opcoes.Timeout)
	defer cancelar()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, 0, loja.Inesperado("pedido inválido: %v", err)
	}
	req.Header.Set("User-Agent", c.opcoes.Agente)
	req.Header.Set("Accept-Language", "pt-PT,pt;q=0.9")
	for nome, valor := range cabecalhos {
		req.Header.Set(nome, valor)
	}

	res, err := c.http.Do(req)
	if err != nil {
		var nosso *loja.Erro // recusado por verificarRedireccao
		if errors.As(err, &nosso) {
			return nil, 0, nosso
		}
		return nil, 0, &loja.Erro{Tipo: loja.ErrTemporario, Mensagem: "sem resposta da loja", Causa: err}
	}
	defer res.Body.Close()

	corpo, err := io.ReadAll(io.LimitReader(res.Body, c.opcoes.MaxBytes+1))
	falha := func(tipo error, formato string, args ...any) error {
		return &loja.Erro{Tipo: tipo, Status: res.StatusCode, Mensagem: fmt.Sprintf(formato, args...)}
	}
	switch status := res.StatusCode; {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return nil, 0, falha(loja.ErrBloqueada, "acesso recusado pela loja (HTTP %d) em %s", status, u)
	case eChallenge(res.Header, corpo):
		return nil, 0, falha(loja.ErrBloqueada, "a loja devolveu uma página de verificação (HTTP %d) em %s", status, u)
	case status == http.StatusTooManyRequests || status >= 500:
		return nil, esperaPedida(res.Header.Get("Retry-After"), time.Now()), falha(loja.ErrTemporario, "HTTP %d em %s", status, u)
	case status < 200 || status > 299:
		return nil, 0, falha(loja.ErrInesperado, "HTTP %d em %s", status, u)
	case err != nil:
		return nil, 0, &loja.Erro{Tipo: loja.ErrTemporario, Status: status, Mensagem: "resposta interrompida em " + u.String(), Causa: err}
	case int64(len(corpo)) > c.opcoes.MaxBytes:
		return nil, 0, falha(loja.ErrInesperado, "resposta com mais de %d bytes em %s", c.opcoes.MaxBytes, u)
	}
	return &Resposta{Corpo: corpo, Cabecalho: res.Header}, 0, nil
}

// esperaPedida lê o Retry-After, em segundos ou como data HTTP.
func esperaPedida(valor string, agora time.Time) time.Duration {
	if segundos, err := strconv.Atoi(strings.TrimSpace(valor)); err == nil {
		return time.Duration(max(0, min(segundos, 86400))) * time.Second
	}
	if data, err := http.ParseTime(valor); err == nil {
		return max(0, data.Sub(agora))
	}
	return 0
}

var reChallenge = regexp.MustCompile(`(?i)<title>\s*(?:just a moment|um momento|attention required)|cf-browser-verification|_cf_chl_`)

// eChallenge reconhece as páginas de verificação do Cloudflare e semelhantes.
func eChallenge(cabecalho http.Header, corpo []byte) bool {
	if cabecalho.Get("Cf-Mitigated") == "challenge" {
		return true
	}
	if limpo := bytes.TrimSpace(corpo); len(limpo) > 0 && (limpo[0] == '{' || limpo[0] == '[') {
		return false // JSON: o nome de um artigo não é um challenge
	}
	if reChallenge.Match(corpo) {
		return true
	}
	// O script "scripts/jsd" vem também em páginas normais, servidas por
	// inteiro (é o caso da iTec), e por isso não conta.
	const caminho = "challenge-platform/"
	for resto := bytes.ToLower(corpo); ; {
		i := bytes.Index(resto, []byte(caminho))
		if i < 0 {
			return false
		}
		resto = resto[i+len(caminho):]
		if !bytes.HasPrefix(resto, []byte("scripts/jsd")) {
			return true
		}
	}
}
