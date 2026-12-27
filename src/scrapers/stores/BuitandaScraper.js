/**
 * @file BuitandaScraper.js
 * @description Scraper para Buitanda via API JSON oficial (api-production.buitanda.com).
 * A loja é um frontend Next.js; os dados vêm da API REST interna descoberta via Chrome headless.
 */

const BaseScraper = require('../base/BaseScraper');

const BUITANDA_API = 'https://api-production.buitanda.com/api';

class BuitandaScraper extends BaseScraper {
  constructor() {
    super(
      'Buitanda',
      'buitanda',
      'https://www.buitanda.com',
      {
        'Accept': 'application/json',
        'Accept-Language': 'pt-PT,pt;q=0.9,en-US;q=0.8',
      }
    );
  }

  /**
   * Busca produtos na API da Buitanda.
   * GET /api/products?search={query}&limit=N
   * @param {string} query
   * @returns {Promise<Array>}
   */
  async searchProduct(query) {
    if (!query?.trim()) { this.log('warn', 'Query vazia'); return []; }

    const url = `${BUITANDA_API}/products?search=${encodeURIComponent(query)}&limit=40&page=1`;
    this.log('info', `Buscando: "${query}"`, { url });

    const data = await this.fetchWithRetry(url);
    const items = this.exigirArray(data?.data?.data, 'data.data');
    const products = [];
    const seen = new Set();

    for (const p of items) {
      const oferta = this.converterProduto(p);
      // Evitar duplicados por URL
      if (!oferta || seen.has(oferta.url)) continue;
      seen.add(oferta.url);
      products.push(oferta);
    }

    this.log('info', 'Busca completa', { query, total: products.length });
    return products;
  }

  /** Converte um produto da API numa oferta (esgotados incluídos, com quantidade 0). */
  converterProduto(p) {
    const slug = p.slug || p.SEOUrl;
    if (!slug) return null;

    // Preço: variante default → finalPrice (com imposto e desconto aplicados)
    const variant = Array.isArray(p.ProductVariant)
      ? (p.ProductVariant.find(v => v.isDefault) || p.ProductVariant[0])
      : null;

    return this.criarOferta({
      name: p.name,
      marca: p.brand?.name,
      referencia: referenciaDoFabricante(variant?.SKU),
      idExterno: p.id,
      price: variant?.finalPrice
        ?? variant?.priceWithTaxWithDiscount
        ?? variant?.priceWithTaxWithoutDiscount,
      url: `${this.storeUrl}/product/${slug}`,
      image: p.mainImage || variant?.images?.[0]?.url,
      categoria: (p.productCategories || []).map((c) => c.name).join('/'),
      quantidade: Number(variant?.quantity ?? 0),
      source: 'Buitanda API',
    });
  }
}

/**
 * O SKU da Buitanda é quase sempre a referência do fabricante, por vezes com um
 * prefixo do fornecedor ("ST-CZ130A" → "CZ130A"). Os SKU "SC-27", "HL-410" ou
 * "EM-8708" são numeração interna e não identificam o modelo.
 */
function referenciaDoFabricante(sku) {
  const limpo = String(sku || '').trim().replace(/^(?:ST|COT|SILV|ICC|ON)-/i, '').replace(/-buitanda$/i, '');
  return /^(?:SC|HL|EM)-/i.test(limpo) ? null : limpo || null;
}

module.exports = BuitandaScraper;
