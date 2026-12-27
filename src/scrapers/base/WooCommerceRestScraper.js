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

  async searchProduct(query) {
    if (!query?.trim()) { this.log('warn', 'Query vazia'); return []; }

    const url = `${this.storeUrl}/wp-json/wc/store/v1/products?search=${encodeURIComponent(query)}&per_page=40`;
    this.log('info', `Buscando (WooCommerce REST): "${query}"`, { url });

    const data = this.exigirArray(await this.fetchWithRetry(url), 'a lista de produtos');
    const products = data.map((p) => this.criarOferta({
      name: p.name,
      marca: p.brands?.[0]?.name,
      referencia: p.sku,
      idExterno: p.id,
      price: this.parseApiPrice(p.prices),
      currency: p.prices?.currency_code,
      url: p.permalink || this.storeUrl,
      image: p.images?.[0]?.src,
      categoria: (p.categories || []).map((c) => c.name).join('/'),
      quantidade: this.lerQuantidade(p),
      source: 'WooCommerce REST',
    })).filter(Boolean);

    this.log('info', 'Busca completa', { query, total: products.length });
    return products;
  }
}

module.exports = WooCommerceRestScraper;
