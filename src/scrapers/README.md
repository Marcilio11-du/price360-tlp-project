# 🕷️ Sistema de Scrapers - Price360

Pipeline automatizado para coleta e atualização de preços de lojas de e-commerce em Angola.

## 📋 Arquitetura

```
src/scrapers/
├── base/
│   ├── BaseScraper.js       # Classe abstrata e contrato das ofertas
│   ├── WooCommerceRestScraper.js # Base para lojas WooCommerce (Store API)
│   ├── erros.js             # LojaBloqueadaError e FalhaLojaError
│   ├── MotorConfig.js       # Que motor recolhe cada loja (Node ou Go)
│   └── ScraperConfig.js     # Configuração centralizada de lojas
├── stores/
│   ├── NcrScraper.js        # Implementação NCR Angola
│   ├── BuitandaScraper.js   # Implementação Buitanda
│   ├── BestMarketScraper.js # BestMarket (WooCommerce Store API, por catálogo)
│   ├── ItecScraper.js       # iTec (CS-Cart, páginas de categoria)
│   └── IshopScraper.js      # iShop Angola (PrestaShop, listagem + página de produto)
├── pipeline/
│   ├── ScraperPipeline.js   # Orquestra execução de scrapers
│   ├── DatabaseUpsert.js    # Lógica de insert/update em BD
│   ├── ExecucaoScraping.js  # Pedidos ao motor Go (motor/README.md)
│   ├── ImportadorOfertas.js # Importa o que o motor Go recolheu
│   └── Logger.js            # Sistema estruturado de logs
├── scheduler.js             # Agendador com node-cron
└── index.js                 # Ponto de entrada
```

## 🚀 Funcionalidades

### 1. **Scrapers Extensíveis**
- Classe base `BaseScraper` com métodos utilitários comuns
- Cada loja tem sua própria implementação
- Suporte a retry automático com backoff

### 2. **Pipeline Automatizado**
- Executa múltiplos scrapers em paralelo (limite configurável)
- Cada loja grava assim que acaba, sem esperar pelas mais lentas
- Dois modos de recolha, conforme a loja:
  - **pesquisa** (NCR, Buitanda): um pedido por termo, via `searchProduct(termo)`
  - **catálogo** (BestMarket, iTec, iShop): percorre as `seccoes` do scraper, via
    `recolherSeccao(seccao)`. Usa-se quando a pesquisa não existe ou o
    `robots.txt` a proíbe. O tecto de pedidos é `maxPaginas` em `ScraperConfig.js`
- Se o catálogo foi lido por inteiro, o que a loja deixou de listar passa a
  esgotado (quantidade 0). Se faltarem mais de 40 % das ofertas, nada muda:
  é mais provável ser um erro de leitura
- Faz upsert automático em `Produto_Loja`

### 3. **Agendamento Automático**
- **03:00 AM**: Execução principal do pipeline
- **02:00 AM (Domingos)**: Limpeza de logs antigos
- **02:00 AM (1º do mês)**: Limpeza de dados obsoletos

### 4. **Sistema de Logs Estruturado**
- Logs em arquivo com timestamp (um por dia)
- Output colorido no console
- Estrutura JSON para análise

## ⚙️ Configuração

### Ativar/Desativar Scheduler
No `.env`:
```bash
ENABLE_SCRAPERS=true    # Ativa o scheduler
ENABLE_SCRAPERS=false   # Desativa o scheduler (desenvolvimento)
```

### Adicionar Nova Loja

Antes de tudo: ler o `robots.txt`, confirmar que a loja responde sem 401, 403
nem challenge, e comparar alguns preços com a página da loja. Uma loja que não
passe nisto não entra na configuração.

1. **Criar Scraper** (`src/scrapers/stores/NovaLojasScraper.js`):
```javascript
const BaseScraper = require('../base/BaseScraper');

class NovaLojasScraper extends BaseScraper {
  constructor() {
    super(
      'Nome da Loja',
      'codigo_loja',
      'https://www.loja.com',
      { /* headers customizados */ }
    );
  }

  async searchProduct(query) {
    // fetchWithRetry lança LojaBloqueadaError/FalhaLojaError: não as apanhar aqui,
    // para que uma falha nunca pareça "sem resultados".
    const dados = this.exigirArray(await this.fetchWithRetry(url), 'a lista de produtos');
    return dados.map((p) => this.criarOferta({
      name: p.nome,
      referencia: p.partNumber,  // do fabricante; códigos da loja vão em idExterno
      price: p.preco,
      quantidade: p.stock,       // 0 se esgotado: devolver na mesma
      url: p.link,
    })).filter(Boolean);
  }
}

module.exports = NovaLojasScraper;
```

2. **Registar em `ScraperConfig.js`**:
```javascript
const NovaLojasScraper = require('../stores/NovaLojasScraper');

const SCRAPER_CONFIG = {
  // ... outras lojas ...
  novasloja: {
    nome: 'Nova Loja',
    codigo: 'novasloja',
    url: 'https://www.loja.com',
    scraperClass: NovaLojasScraper,
    ativo: true,
    categoria_principal: 'Tecnologia',
    categorias: ['Laptops', 'Telemóveis'],
    // ... rest da config ...
  }
};
```

## 📊 Estrutura de Dados

### Produto retornado por Scraper
```javascript
{
  store: 'NCR Angola',
  storeCode: 'ncr',
  name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Preto',
  marca: 'SAMSUNG',
  referencia: 'SM-A175FZKNAFB', // Do fabricante, ou null
  idExterno: '5041',
  cor: 'PRETO',
  price: 295990,               // null se a loja não o mostra
  currency: 'AOA',
  url: 'https://...',
  image: 'https://...',
  categoria: '/Smartphones e Tablets/Smartphones/Android/',
  quantidade: 100,             // 0 = esgotado; 1 se a loja só diz "em stock"
  source: 'VTEX API',
  fetchedAt: '2026-05-26T03:00:00Z'
}
```
O contrato completo está no topo de `base/BaseScraper.js`.

### Produtos, cores e categorias
- O mesmo artigo em lojas diferentes fica num só `Produto`
  (`src/utils/productMatching.js`). Na dúvida, não se junta.
- Cores diferentes são um só produto. Cada loja tem uma oferta por produto: a
  cor mais barata em stock, guardada em `Produto_Loja.cor`.
- As categorias das lojas são convertidas nas nossas (`src/utils/categorias.js`).
- Para juntar duplicados já gravados: `node scripts/mergeDuplicateProducts.js`
  mostra o que faria; com `--aplicar` altera a base de dados.

### Resultado de Upsert
```javascript
{
  action: 'insert' | 'update' | 'skip' | 'variante' | 'error',
  success: boolean,
  data: {
    id_produto_loja: number,
    id_produto: number,
    id_loja: number
  },
  produto: { id: number, nome: string },
  preco: number,
  moeda: string,
  timestamp: ISO8601
}
```

## 📡 Estatísticas do Pipeline

```javascript
{
  startTime: Date,
  endTime: Date,
  totalDuration: number,        // Milissegundos
  processed: number,             // Lojas concluídas
  failed: number,                // Lojas bloqueadas ou que falharam
  totalInserts: number,
  totalUpdates: number,
  totalErrors: number,
  scrapers: {
    'ncr': { success, estado: 'concluida' | 'bloqueada' | 'falhou', termosFalhados, upsertStats, ... },
    // ... outras lojas ...
  }
}
```

## 🔧 Uso Manual

### Executar Pipeline Manualmente
```javascript
const { getScheduler } = require('./scrapers/scheduler');

const scheduler = getScheduler();
const stats = await scheduler.executeNow(['iPhone', 'Laptop']);
console.log(stats);
```

### Obter Estatísticas de BD
```javascript
const { DatabaseUpsert } = require('./scrapers');

const stats = await DatabaseUpsert.getStats();
// {
//   total_produtos: 150,
//   total_lojas: 4,
//   total_registros: 240,
//   preco_medio: 500000,
//   ...
// }
```

### Limpeza de Dados Antigos
```javascript
const { DatabaseUpsert } = require('./scrapers');

// Esconde (deleted_at) ofertas não vistas há mais de 30 dias; voltam se reaparecerem
await DatabaseUpsert.cleanOldData(30);
```

## 📝 Logs

Logs guardados em `./logs/scrapers/` com nome:
```
scraper_2026-05-26.log
scraper_2026-05-27.log
```

Cada linha é um JSON estruturado:
```json
{
  "timestamp": "2026-05-26T03:00:15.123Z",
  "level": "INFO",
  "message": "[NCR Angola] Busca completa",
  "query": "Laptop",
  "totalFound": 45
}
```

## ⚠️ Tratamento de Erros

- **Retry automático**: 3 tentativas para erros de rede, 5xx e 429; os outros 4xx não se repetem
- **Loja bloqueada** (401, 403 ou challenge): pára logo e fica com estado `bloqueada`
- **Ofertas não vistas**: uma execução falhada nunca as altera
- **Validação de produtos**: Só inserem produtos com nome, preço válido
- **Logs detalhados**: Cada erro é registado com stack trace
- **Graceful degradation**: Falha de 1 loja não afeta outras

## 🔐 Segurança

- User-Agent customizado para evitar bloqueios
- Timeout de 35 segundos por requisição (90 na BestMarket, que é lenta)
- Pelo menos 1 segundo entre pedidos à mesma loja, incluindo repetições
- Limite de 1000 produtos por termo e de `maxPaginas` pedidos por catálogo

## 📈 Próximas Melhorias

- [ ] Novas lojas reais (validar acesso à API antes de adicionar)
- [ ] Scraping de avaliações e disponibilidade
- [ ] Webhook para notificações de mudanças de preço
- [ ] Dashboard de monitoramento
- [ ] Histórico de preços (evolução temporal)

## 🚦 Status Atual

- ✅ Arquitetura base implementada
- ✅ NCR Angola funcional (VTEX API)
- ✅ Pipeline e scheduler funcionais
- ✅ Buitanda (API própria)
- ✅ BestMarket (~1300 ofertas, 2 a 5 min)
- ✅ iTec (~1100 ofertas, 1 a 2 min). Só lista artigos em stock
- ✅ iShop Angola (~260 ofertas, 9 min: a listagem não diz o stock e é preciso
  abrir cada produto). Os acessórios ficam de fora
- ⛔ MultiTek, ELETROPANGA (Cloudflare, 403) e SISTEC (API assinada, 401): não
  permitem a recolha
- ⏳ Dashboard de monitoramento pendente

---

**Mantido por**: Marcilio (2026)
