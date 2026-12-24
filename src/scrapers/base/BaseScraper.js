/**
 * @file BaseScraper.js
 * @description Classe abstrata para todos os scrapers de lojas.
 * Define interface padrão e métodos utilitários comuns.
 *
 * ── Contrato de uma oferta ──────────────────────────────────────────────────
 * `searchProduct(termo)` devolve um array de ofertas criadas com
 * `this.criarOferta({...})`, com esta forma:
 *
 *   store        string   Nome da loja (preenchido por criarOferta)
 *   storeCode    string   Código da loja, ex.: "ncr" (preenchido por criarOferta)
 *   name         string   Nome tal como a loja o publica, sem entidades HTML
 *   marca        string?  Marca indicada pela loja
 *   referencia   string?  Part number do FABRICANTE (ou EAN). É a melhor prova
 *                         para juntar produtos entre lojas; códigos internos da
 *                         loja não servem aqui, só em `idExterno`
 *   idExterno    string?  SKU ou ID do artigo na loja
 *   cor          string?  Cor, se a loja a indicar à parte (senão sai do nome)
 *   price        number?  Preço final em kwanzas; `null` quando a loja não o mostra
 *   currency     string   Sempre "AOA"
 *   url, image   string?
 *   categoria    string?  Categoria da loja, sem mapear (ver utils/categorias.js).
 *                         Pode ser um caminho: "/Informática/Portáteis/"
 *   quantidade   number   Stock real. 0 = esgotado. Se a loja só diz "em stock",
 *                         sem quantidade, usa-se 1 (= "há pelo menos uma")
 *   source       string   Origem dos dados, ex.: "VTEX API"
 *   fetchedAt    string   ISO 8601 (preenchido por criarOferta)
 *
 * Regras:
 *   - Ofertas esgotadas ou sem preço TÊM de ser devolvidas, com quantidade 0.
 *     Se forem omitidas, o site continua a mostrá-las como disponíveis.
 *   - Uma oferta sem preço conta sempre como quantidade 0.
 *   - `[]` significa "a loja respondeu e não tem resultados". Qualquer falha é
 *     lançada: LojaBloqueadaError (401/403/challenge) ou FalhaLojaError.
 *
 * ── Modos de recolha ────────────────────────────────────────────────────────
 * `modo = 'pesquisa'` (por defeito): o pipeline chama `searchProduct(termo)`.
 *
 * `modo = 'catalogo'`: para lojas que não têm (ou proíbem) pesquisa. O scraper
 * declara `seccoes = [{ nome, ... }]` e implementa `async *recolherSeccao(s)`,
 * que devolve lotes (arrays) de ofertas. O pipeline ignora os termos e percorre
 * as secções com as mesmas regras: uma secção que falha não perde os lotes já
 * devolvidos, e três falhas seguidas ou um bloqueio param a loja.
 *   - Antes de cada pedido, `podePedir()` respeita o tecto `maxPaginas`.
 *   - Se algo ficou por ver, `catalogoIncompleto = true`: só com o catálogo
 *     inteiro é que uma oferta que desapareceu da loja passa a esgotada.
 */

const https = require('https');
const axios = require('axios');
const { FalhaLojaError, LojaBloqueadaError } = require('./erros');
const { limparTexto } = require('../../utils/texto');
const { normalizarMoeda } = require('../../utils/moeda');

/**
 * Páginas de verificação do Cloudflare e semelhantes. O script
 * "challenge-platform/scripts/jsd" não conta: o Cloudflare junta-o a páginas
 * normais, servidas por inteiro (é o caso da iTec).
 */
const RE_CHALLENGE = /<title>\s*(?:just a moment|um momento|attention required)|cf-browser-verification|challenge-platform\/(?!scripts\/jsd)|_cf_chl_/i;

/**
 * Por defeito o Node desiste de cada endereço IP ao fim de 250 ms. Com lojas
 * alojadas longe isso falha ligações que só demoram um pouco mais.
 */
const AGENTE_HTTPS = new https.Agent({ keepAlive: true, autoSelectFamilyAttemptTimeout: 5000 });

class BaseScraper {
  /**
   * Construtor da classe base.
   * @param {string} storeName - Nome da loja (ex: "NCR Angola")
   * @param {string} storeCode - Código único da loja (ex: "ncr")
   * @param {string} storeUrl - URL base da loja
   * @param {object} headers - Headers HTTP customizados
   */
  constructor(storeName, storeCode, storeUrl, headers = {}) {
    this.storeName = storeName;
    this.storeCode = storeCode;
    this.storeUrl = storeUrl;
    this.headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Accept': 'application/json',
      ...headers
    };
    this.timeout = 35000; // 35 segundos
    this.maxRetries = 3;
    this.retryDelay = 2000; // 2 segundos entre tentativas
    this.intervaloMinimo = 1000; // entre o fim de um pedido e o início do seguinte
    this.ultimoPedido = 0;

    this.modo = 'pesquisa';
    this.seccoes = [];
    this.maxPaginas = 60; // pedidos por execução no modo catálogo
    this.paginasPedidas = 0;
    this.catalogoIncompleto = false;
  }

  /**
   * Método abstrato que deve ser implementado por cada scraper.
   * @param {string} query - Termo de busca
   * @returns {Promise<Array>} Ofertas encontradas (ver contrato no topo do ficheiro)
   */
  async searchProduct(query) {
    throw new Error(`searchProduct() não implementado em ${this.constructor.name}`);
  }

  /**
   * Só no modo catálogo: percorre uma secção e devolve lotes de ofertas.
   * @param {{ nome: string }} seccao - Um elemento de `this.seccoes`
   * @yields {Array<object>} Ofertas (ver contrato no topo do ficheiro)
   */
  async *recolherSeccao(seccao) { // eslint-disable-line require-yield
    throw new Error(`recolherSeccao() não implementado em ${this.constructor.name}`);
  }

  /** Conta mais uma página; false quando se atinge `maxPaginas`. */
  podePedir() {
    if (this.paginasPedidas < this.maxPaginas) {
      this.paginasPedidas++;
      return true;
    }
    if (!this.catalogoIncompleto) {
      this.log('warn', 'Tecto de páginas atingido: o catálogo fica incompleto', { maximo: this.maxPaginas });
    }
    this.catalogoIncompleto = true;
    return false;
  }

  /** Garante o intervalo mínimo entre pedidos à mesma loja. */
  async aguardarVez() {
    const falta = this.ultimoPedido + this.intervaloMinimo - Date.now();
    if (falta > 0) await this.delay(falta);
  }

  /**
   * Faz uma requisição HTTP com retry automático.
   * Só repete o que pode passar sozinho: erros de rede, 5xx e 429.
   * @param {string} url - URL da requisição
   * @param {object} options - Opções adicionais (método, data, etc)
   * @returns {Promise<object>} Resposta do servidor
   * @throws {LojaBloqueadaError} 401, 403 ou página de challenge
   * @throws {FalhaLojaError} qualquer outra falha
   */
  async fetchWithRetry(url, options = {}) {
    let lastError;
    let tentativas = 0;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      tentativas = attempt;
      await this.aguardarVez();
      try {
        const response = await axios.get(url, {
          headers: this.headers,
          timeout: this.timeout,
          httpsAgent: AGENTE_HTTPS,
          ...options
        });
        if (this.eChallenge(response)) {
          throw new LojaBloqueadaError(this.storeName, 'A loja devolveu uma página de verificação (challenge).', { status: response.status });
        }
        return response.data;
      } catch (error) {
        if (error instanceof LojaBloqueadaError) throw error;
        const status = error.response?.status ?? null;
        if (status === 401 || status === 403 || this.eChallenge(error.response)) {
          throw new LojaBloqueadaError(this.storeName, `Acesso recusado pela loja (HTTP ${status}).`, { status, causa: error });
        }

        lastError = error;
        console.warn(
          `[${this.storeName}] Tentativa ${attempt}/${this.maxRetries} falhou: ${error.message || error.code}`
        );

        // Um 4xx não muda por insistir; o 429 pede apenas mais tempo.
        if (status >= 400 && status < 500 && status !== 429) break;

        // Se for última tentativa, não aguardar
        if (attempt < this.maxRetries) {
          await this.delay(this.tempoDeEspera(error, attempt));
        }
      } finally {
        this.ultimoPedido = Date.now();
      }
    }

    throw new FalhaLojaError(
      this.storeName,
      `Falha após ${tentativas} tentativa(s): ${lastError.message || lastError.code}`,
      { status: lastError.response?.status ?? null, causa: lastError }
    );
  }

  /** Espera crescente, ou o Retry-After da loja (máx. 60 s). */
  tempoDeEspera(error, attempt) {
    const pedido = Number(error.response?.headers?.['retry-after']);
    if (Number.isFinite(pedido) && pedido > 0) return Math.min(pedido * 1000, 60000);
    return this.retryDelay * attempt;
  }

  /** A resposta é uma página de verificação em vez dos dados pedidos? */
  eChallenge(response) {
    if (!response) return false;
    if (response.headers?.['cf-mitigated'] === 'challenge') return true;
    return typeof response.data === 'string' && RE_CHALLENGE.test(response.data);
  }

  /** Lança FalhaLojaError quando a resposta não tem o formato esperado. */
  exigirArray(valor, descricao) {
    if (Array.isArray(valor)) return valor;
    throw new FalhaLojaError(this.storeName, `Resposta inesperada: ${descricao} não é uma lista (${typeof valor}).`);
  }

  /**
   * Cria uma oferta segundo o contrato descrito no topo do ficheiro.
   * @param {object} dados
   * @returns {object|null} Oferta, ou null se não for aproveitável
   */
  criarOferta(dados) {
    const texto = (v) => limparTexto(v) || null;
    const moeda = normalizarMoeda(dados.currency);
    if (!moeda) {
      this.log('warn', 'Oferta ignorada: preço noutra moeda', { nome: dados.name, moeda: dados.currency });
      return null;
    }

    const preco = this.normalizePrice(dados.price);
    const quantidade = Math.floor(Number(dados.quantidade));
    const oferta = {
      store: this.storeName,
      storeCode: this.storeCode,
      name: texto(dados.name),
      marca: texto(dados.marca),
      referencia: texto(dados.referencia),
      idExterno: texto(dados.idExterno),
      cor: texto(dados.cor),
      price: preco > 0 ? preco : null,
      currency: moeda,
      url: dados.url || null,
      image: dados.image || null,
      categoria: texto(dados.categoria),
      quantidade: preco > 0 && quantidade > 0 ? quantidade : 0,
      source: dados.source || this.constructor.name,
      fetchedAt: new Date().toISOString(),
    };
    return this.isValidProduct(oferta) ? oferta : null;
  }

  /**
   * Utilitário para aguardar um período.
   * @param {number} ms - Milissegundos
   * @returns {Promise<void>}
   */
  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Normaliza um preço para número (remove caracteres especiais).
   * @param {string|number} price - Preço em qualquer formato
   * @returns {number} Preço como número
   */
  normalizePrice(price) {
    if (typeof price === 'number') return price;
    if (!price) return 0;

    // "48420.50" vindo de uma API: o ponto é decimal e não separador de milhares
    if (/^\s*\d+\.\d{1,2}\s*$/.test(price)) return parseFloat(price);

    // Remove espaços, pontos de separador de milhares, e converte vírgula em ponto
    const normalized = String(price)
      .trim()
      .replace(/\s/g, '')
      .replace(/\./g, '')
      .replace(',', '.');

    return parseFloat(normalized) || 0;
  }

  /**
   * Formata um preço para string com 2 casas decimais.
   * @param {number} price - Preço como número
   * @returns {string} Preço formatado
   */
  formatPrice(price) {
    return Number(price).toLocaleString('pt-PT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  /**
   * Extrai número de uma string (ex: "Avaliação: 4.5 de 5" → 4.5).
   * @param {string} text - Texto contendo número
   * @param {number} defaultValue - Valor padrão se não encontrar
   * @returns {number} Número encontrado ou padrão
   */
  extractNumber(text, defaultValue = 0) {
    if (!text) return defaultValue;
    const match = String(text).match(/[\d.]+/);
    return match ? parseFloat(match[0]) : defaultValue;
  }

  /**
   * Validação básica de produto. Sem preço só é válido se estiver esgotado:
   * serve para marcar como indisponível uma oferta que já conhecemos.
   * @param {object} product - Objeto produto
   * @returns {boolean} True se válido
   */
  isValidProduct(product) {
    return (
      product &&
      typeof product === 'object' &&
      product.name &&
      String(product.name).trim().length >= 3 &&
      ((typeof product.price === 'number' && product.price > 0) || product.quantidade === 0)
    );
  }

  /**
   * Log estruturado com timestamp.
   * @param {string} level - Nível (info, warn, error)
   * @param {string} message - Mensagem
   * @param {object} metadata - Dados adicionais
   */
  log(level, message, metadata = {}) {
    const timestamp = new Date().toISOString();
    const logEntry = {
      timestamp,
      store: this.storeName,
      level,
      message,
      ...metadata
    };

    if (level === 'error') {
      console.error(`[${timestamp}] [${this.storeName}] [ERRO] ${message}`, metadata);
    } else if (level === 'warn') {
      console.warn(`[${timestamp}] [${this.storeName}] [AVISO] ${message}`, metadata);
    } else {
      console.log(`[${timestamp}] [${this.storeName}] [INFO] ${message}`, metadata);
    }

    return logEntry;
  }
}

module.exports = BaseScraper;
