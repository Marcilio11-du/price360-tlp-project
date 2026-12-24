/**
 * @file WooCommerceRestScraper.js
 * @description Classe base para lojas WooCommerce usando a Store API pública
 * (/wp-json/wc/store/v1/products). Evita parsing frágil de HTML e devolve JSON
 * estruturado com preços, stock e imagens.
 *
 * Se a loja recusar o acesso, `fetchWithRetry` lança LojaBloqueadaError e o
 * pipeline regista a loja como bloqueada.
 */

const BaseScraper = require('./BaseScraper');
const { FalhaLojaError } = require('./erros');

/** Máximo aceite pela Store API. */
const TAMANHO_PAGINA = 100;
/** Só o que usamos: a resposta fica com menos de metade do tamanho. */
const CAMPOS = 'id,name,sku,permalink,prices,is_in_stock,low_stock_remaining,images,brands,categories';

class WooCommerceRestScraper extends BaseScraper {
  /**
   * @param {string} storeName
   * @param {string} storeCode
   * @param {string} storeUrl  URL raiz da loja WordPress
   * @param {object} headers   Headers extra
   */
  constructor(storeName, storeCode, storeUrl, headers = {}) {
    super(storeName, storeCode, storeUrl, {
      'Accept': 'application/json',
      ...headers,
    });
  }

  /**
   * Converte preço da Store API (inteiro em unidades menores) para número.
   * @param {object} prices  Bloco prices do produto
   * @returns {number}
   */
  parseApiPrice(prices) {
    if (!prices) return 0;
    const raw = parseInt(prices.price ?? prices.regular_price ?? '0', 10);
    const minor = Number.isFinite(parseInt(prices.currency_minor_unit, 10))
      ? parseInt(prices.currency_minor_unit, 10)
      : 2;
    return raw / Math.pow(10, minor);
  }

  /**
   * Stock da Store API. A maioria das lojas só diz se há ou não: nesse caso
   * usa-se 1, que significa "há pelo menos uma unidade".
   * @param {object} p  Produto da Store API
   * @returns {number}
   */
  lerQuantidade(p) {
    if (p.is_in_stock === false) return 0;
    const quantidade = Number(p.stock_quantity ?? p.low_stock_remaining);
    return quantidade > 0 ? quantidade : 1;
  }

  /** O SKU é a referência do fabricante? As lojas que misturam códigos internos redefinem isto. */
  lerReferencia(sku) {
    return sku;
  }

  /** Converte um produto da Store API numa oferta. */
  converterProduto(p) {
    return this.criarOferta({
      name: p.name,
      marca: p.brands?.[0]?.name,
      referencia: this.lerReferencia(p.sku),
      idExterno: p.id,
      price: this.parseApiPrice(p.prices),
      currency: p.prices?.currency_code,
      url: p.permalink || this.storeUrl,
      image: p.images?.[0]?.src,
      categoria: (p.categories || []).map((c) => c.name).join('/'),
      quantidade: this.lerQuantidade(p),
      source: 'WooCommerce REST',
    });
  }

  /**
   * Modo catálogo: percorre as categorias da secção, página a página.
   * @param {{ nome: string, categorias: string[] }} seccao - slugs da loja
   * @yields {Array<object>} Uma página de ofertas
   */
  async *recolherSeccao({ nome, categorias }) {
    const filtro = `category=${categorias.map(encodeURIComponent).join(',')}`;
    for (let pagina = 1; this.podePedir(); pagina++) {
      // Ordem fixa por id: um produto novo a meio não baralha as páginas.
      const url = `${this.storeUrl}/wp-json/wc/store/v1/products?${filtro}&per_page=${TAMANHO_PAGINA}&page=${pagina}&orderby=id&order=asc&_fields=${CAMPOS}`;
      const produtos = this.exigirArray(await this.fetchWithRetry(url), 'a página do catálogo');
      if (pagina === 1 && produtos.length === 0) {
        throw new FalhaLojaError(this.storeName, `A secção "${nome}" veio vazia: as categorias da loja mudaram?`);
      }
      yield produtos.map((p) => this.converterProduto(p)).filter(Boolean);
      if (produtos.length < TAMANHO_PAGINA) return;
    }
  }

  async searchProduct(query) {
    if (!query?.trim()) { this.log('warn', 'Query vazia'); return []; }

    const url = `${this.storeUrl}/wp-json/wc/store/v1/products?search=${encodeURIComponent(query)}&per_page=40`;
    this.log('info', `Buscando (WooCommerce REST): "${query}"`, { url });

    const data = this.exigirArray(await this.fetchWithRetry(url), 'a lista de produtos');
    const products = data.map((p) => this.converterProduto(p)).filter(Boolean);

    this.log('info', 'Busca completa', { query, total: products.length });
    return products;
  }
}

module.exports = WooCommerceRestScraper;
