# Motor de recolha em Go

Recolhe os preços das lojas num processo separado da API. O Go **recolhe**; o Node
**decide e serve**: o matching, as categorias, o histórico de preços e os alertas
continuam todos em `src/scrapers/`.

```
Lojas → motor Go → Oferta_Bruta → importador Node → Produto_Loja → API
              └──→ Execucao_Scraping ←── pipeline e painel de administração
```

O motor só lê e escreve em `Execucao_Scraping` e `Oferta_Bruta`, criadas pela API
ao arrancar (`src/config/initDatabase.js`).

**Por defeito não é usado.** Sem `MOTOR_GO_LOJAS`, o Node recolhe tudo como antes.

## Compilar e testar

Precisa de Go 1.26 ou mais recente.

```bash
cd motor
go build -o motor ./cmd/motor     # o binário está no .gitignore
go vet ./... && go test -race ./...
```

Os testes da base de dados só correm com um MySQL descartável. Apagam e recriam
`<TEST_DB_NAME>_motor_go`:

```bash
TEST_DB_PORT=3307 TEST_DB_PASS=... TEST_DB_NAME=teste go test -race ./...
```

## Correr

As variáveis `DB_*` são as mesmas da API, mas o motor **não lê o `.env`**: têm de
estar no ambiente (`set -a; . ./.env; set +a` ou `EnvironmentFile` no systemd).

```bash
./motor uma-vez --loja ncr              # recolhe já; o resultado só serve para comparar
./motor uma-vez --loja ncr --importar   # o Node pode importar o resultado
./motor servir                          # espera por pedidos da API; parar com SIGTERM
```

`uma-vez` sai com código 0 se a recolha ficou concluída e 1 em qualquer outro caso.
Lojas: `ncr`, `buitanda`, `bestmarket`, `itec`, `ishop`.

### Variáveis do motor

| Variável | Defeito | |
|---|---|---|
| `DB_HOST`, `DB_USER`, `DB_NAME` | | obrigatórias |
| `DB_PASS`, `DB_PORT` | vazia, `3306` | a palavra-passe nunca é escrita nos registos |
| `MOTOR_USER_AGENT` | `ComparadorPrecosBot/1.0` | em produção, indicar um com contacto |
| `MOTOR_TEMPO_MAX_MIN` | `30` | duração máxima de uma recolha |

### Variáveis da API

| Variável | Defeito | |
|---|---|---|
| `MOTOR_GO_LOJAS` | vazia | lojas recolhidas pelo Go, ex.: `ncr,itec` |
| `MOTOR_GO_SOMBRA` | vazia | lojas que o Go recolhe só para comparar com o Node |
| `MOTOR_GO_ESPERA_INICIO_S` | `120` | espera até o motor apanhar um pedido |
| `MOTOR_GO_ESPERA_MAX_MIN` | `40` | espera total; deve ser maior do que `MOTOR_TEMPO_MAX_MIN` |

### systemd

```ini
# /etc/systemd/system/xepreco-motor.service
[Unit]
Description=Motor de recolha de preços do Xé Preço
After=network-online.target mysql.service
Wants=network-online.target

[Service]
ExecStart=/opt/xepreco/motor/motor servir
EnvironmentFile=/opt/xepreco/.env
User=xepreco
Restart=always
RestartSec=5
TimeoutStopSec=30
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

O `EnvironmentFile` não aceita tudo o que o `dotenv` aceita (ex.: `export X=1`).
Em caso de dúvida, usar um ficheiro próprio só com as variáveis `DB_*`.

## Trocar uma loja para o Go

Critério: durante 7 dias, o Go encontra pelo menos 98 % das ofertas do Node, com
preços iguais em 99 % das comuns.

1. Pôr `motor servir` a correr.
2. Pôr a loja em `MOTOR_GO_SOMBRA` e reiniciar a API. A cada execução do pipeline, o
   Node recolhe e grava como sempre; depois o Go recolhe a mesma loja, só para comparar.
3. Ao fim de 7 dias:
   ```bash
   node scripts/compararMotores.js --loja ncr --dias 7
   ```
   Sai com 0 se cumpre, 1 se não cumpre e 2 se faltam dados. Confirmar também que
   houve uma comparação em cada um dos 7 dias: o script não verifica dias em falta.
4. Passar a loja de `MOTOR_GO_SOMBRA` para `MOTOR_GO_LOJAS` e reiniciar a API.

**Voltar atrás:** retirar a loja de `MOTOR_GO_LOJAS` e reiniciar a API. Não há
dados a desfazer, e o que o Go tiver por importar deixa de entrar.

**NCR:** o Go percorre o catálogo inteiro e o Node só pesquisa alguns termos. A troca
traz para o site muito mais artigos da NCR (1595 em vez de 271 a 24/12/2026).

## O que acontece quando algo falha

| Situação | Resultado |
|---|---|
| Motor parado | ao fim de `MOTOR_GO_ESPERA_INICIO_S` a loja fica `falhou`, com o motivo; os preços no site não mudam |
| Motor morre a meio | outro `motor servir` retoma após 2 min sem sinal; à segunda vez, `falhou` |
| `SIGTERM` | a recolha volta à fila e recomeça quando o motor arrancar |
| API reinicia a meio | o Go continua; a API importa o resultado ao arrancar (até 24 h depois) |
| 401, 403 ou challenge | `bloqueada`: pára logo, não se contorna |
| 429, 5xx, rede | até 3 tentativas, com `Retry-After`; se a loja pedir mais de 2 min, desiste |
| Uma secção falha | as outras continuam, mas o catálogo conta como incompleto |

O que foi recolhido antes de uma falha é importado. Só uma execução `concluida` com
`catalogo_completo` marca como esgotado o que deixou de aparecer.

O estado vê-se em `GET /api/v1/admin/scraping/config` e `/status`: motor de cada loja e
última execução do Go (`semResposta: true` indica que o motor não está a correr).

`node scripts/importarOfertas.js` importa à mão, sem esperar pelo pipeline. As
recolhas em bruto são apagadas ao fim de 14 dias.

## Regras de recolha

- Um pedido por segundo e por loja, incluindo repetições e redirecções.
- O `robots.txt` é lido no início; se não puder ser lido, a loja não é recolhida.
- Só se pedem endereços do próprio site da loja.
- Respostas com mais de 20 MiB são recusadas.
- Preços em cêntimos inteiros, nunca em vírgula flutuante.

## Estrutura

```
cmd/motor/                modos uma-vez e servir, lista de lojas
internal/loja/            oferta, erros, leitura de preços e textos
internal/cliente/         HTTP: ritmo, repetições, bloqueios, robots.txt
internal/execucao/        uma recolha do princípio ao fim
internal/armazenamento/   MySQL
internal/vtex/            NCR Angola      internal/buitanda/     Buitanda
internal/woocommerce/     BestMarket      internal/cscart/       iTec
internal/prestashop/      iShop
testdata/                 respostas reais recortadas
```

Uma loja nova é um tipo com `Codigo()` e `Recolher()`, registado em
`cmd/motor/main.go`, e tem de existir também em `src/scrapers/base/ScraperConfig.js`.
Enquanto os dois motores existirem, uma mudança numa loja faz-se nos dois.
