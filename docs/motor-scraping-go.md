# Motor de scraping: migração para Go

Estado: **implementado no ramo `feat/motor-go`, com o motor Node activo por defeito**.
Falta a execução em sombra de 7 dias. O código ficou em `motor/`, e não em `scraper/`
como se propõe abaixo; o uso está em `motor/README.md`, nesse ramo. Corresponde à
fase 6 do [plano de melhorias](PLANO_MELHORIAS.md).

## Como funciona hoje

O motor vive em `src/scrapers/` e corre dentro do processo da API Express.

1. `scheduler.js` dispara às 03:00, no arranque se houver menos de 60 ofertas, ou
   por `POST /api/v1/admin/scraping/run`.
2. `ScraperPipeline.js` corre 2 lojas em paralelo e 15 termos de pesquisa em série.
3. Cada classe em `stores/` devolve produtos num formato comum.
4. `DatabaseUpsert.js` faz o matching e grava, uma linha de cada vez.
5. `PriceAlertChecker.js` envia os alertas de preço.

Limitações:

- API e scraping partilham processo: reiniciar a API interrompe a recolha.
- O estado da execução vive em memória e perde-se ao reiniciar.
- Não há limite de pedidos por loja, só pausas fixas de 500 ms.
- Todos os erros são repetidos, incluindo 403 e 404, que não vão mudar.
- Um bloqueio aparece como lista vazia, sem se distinguir de "sem resultados".

## O que o Go resolve, e o que não resolve

**Ganhamos:** um processo separado da API, um único binário para instalar,
concorrência com limites e cancelamento por `context`, e contratos com tipos.

**Não ganhamos:**

- Velocidade automática. O tempo é quase todo espera pelas lojas, e o limite de
  pedidos por loja continua a mandar.
- Acesso a lojas bloqueadas. O challenge da Cloudflare e a API assinada da SISTEC
  bloqueiam o Go da mesma forma.
- Matching melhor. Esse problema corrige-se na fase 1, antes da migração.

## Divisão de responsabilidades

O Go **recolhe**. O Node **decide e serve**.

| Go | Node |
|---|---|
| Pedidos HTTP, limites, repetições | API e autenticação |
| Leitura de cada loja | Matching e categorias |
| Validação e normalização da oferta | `Produto`, `Produto_Loja`, `Historico_Preco` |
| Registo da execução e dos erros | Alertas, recomendação e painel de administração |

O matching fica só no Node para não existirem duas versões das mesmas regras.

```
Lojas -> Motor Go -> Oferta_Bruta -> Importador Node -> Produto_Loja -> API
                \-> Execucao_Scraping <- painel de administração
```

## Contrato

O motor escreve apenas em duas tabelas novas. Nunca altera as existentes.

**`Execucao_Scraping`**: `id`, `loja_codigo`, `estado` (`pendente`, `em_curso`,
`concluida`, `falhou`, `bloqueada`), `pedida_em`, `iniciada_em`, `terminada_em`,
`total_ofertas`, `erro`.

**`Oferta_Bruta`**:

| Campo | Notas |
|---|---|
| `id_execucao` | Liga à execução |
| `loja_codigo`, `id_externo` | Únicos por execução; `id_externo` é o SKU ou ID na loja |
| `nome`, `marca`, `referencia` | Tal como a loja os publica, com entidades HTML descodificadas |
| `categoria_origem` | Categoria da loja, sem mapear |
| `preco` | `DECIMAL(12,2)`, nunca vírgula flutuante |
| `moeda` | `AOA`. Hoje há `AKZ`, `AOA` e `AOZ` misturados no código |
| `em_stock`, `quantidade` | `quantidade` é nula quando a loja não a revela |
| `url`, `imagem`, `recolhida_em` | |
| `processada_em` | Preenchida pelo importador Node |

O painel pede uma execução criando uma linha `pendente`; o motor vai buscá-la.
Assim não é preciso expor mais um serviço HTTP.

O importador só marca ofertas como esgotadas por ausência quando a execução
terminou como `concluida` e cobriu o catálogo completo da loja. Uma execução
falhada nunca retira produtos do site.

## Estrutura proposta

```
scraper/
  cmd/motor/main.go        arranque, agendamento e modo de execução única
  internal/loja/           interface comum e tipo Oferta
  internal/vtex/           NCR Angola
  internal/buitanda/
  internal/woocommerce/    BestMarket
  internal/cscart/         iTec
  internal/prestashop/     iShop
  internal/cliente/        HTTP, limites, repetições, robots.txt
  internal/armazenamento/  escrita em MySQL
  testdata/                respostas gravadas das lojas
```

```go
type Loja interface {
	Codigo() string
	// Recolher envia cada oferta por emitir e devolve erro se a recolha
	// não terminar. "Sem resultados" não é erro.
	Recolher(ctx context.Context, emitir func(Oferta) error) error
}
```

Erros distintos para bloqueio, falha temporária e resposta inesperada permitem
gravar o estado certo em vez de uma lista vazia.

O repositório tem uma entrada `scraper/scraping` que aponta para um commit de
outro repositório, sem `.gitmodules`. É preciso esclarecer a origem antes de usar
a pasta `scraper/`.

## Regras de recolha

- Respeitar o `robots.txt` e identificar o motor num User-Agent próprio.
- Um limite por loja, com valor inicial de 1 pedido por segundo.
- Repetir só timeouts, 429 e 5xx, com espera crescente e respeito por `Retry-After`.
- Em 401, 403 ou challenge: parar a loja e marcar `bloqueada`. Não contornar.
- Preferir catálogo ou sitemap completo à pesquisa por termos.

## Migração

1. **Contrato.** Criar as duas tabelas e o importador Node. O motor actual passa a
   escrever em `Oferta_Bruta`. O contrato fica provado antes de haver Go.
2. **Primeira loja.** Escrever o cliente comum e a NCR em Go.
3. **Execução em sombra.** Os dois motores recolhem a NCR e o importador ignora os
   dados do Go. Comparar durante 7 dias.
4. **Troca por loja.** Uma configuração `motor: node | go` por loja decide que
   dados são importados. Começar pela NCR e depois as restantes, uma a uma.
5. **Remoção.** Apagar o código Node de recolha após 14 dias estáveis com todas
   as lojas em Go.

**Critério para trocar uma loja:** pelo menos 98% das ofertas do motor Node também
encontradas pelo Go, e preços iguais em 99% das ofertas comuns recolhidas com menos
de uma hora de diferença.

**Voltar atrás:** repor `motor: node` nessa loja. Não há alteração de dados a
desfazer, porque o Go só escreve em `Oferta_Bruta`.

## Testes

- Leitura de cada loja contra respostas gravadas em `testdata/`, sem rede.
- Cliente HTTP com `httptest`: 429, 500, timeout, challenge e cancelamento.
- Escrita contra um MySQL de teste.
- Verificação diária: alertar se uma loja recolher menos de metade da média dos
  últimos 7 dias.

## Decisões em aberto

1. Onde vai correr em produção? Hoje o projecto só corre localmente.
2. Agendamento dentro do motor, ou por `cron`/systemd?
3. Durante quanto tempo guardar `Oferta_Bruta`? Proposta: 14 dias.
4. Qual a origem de `scraper/scraping`?
