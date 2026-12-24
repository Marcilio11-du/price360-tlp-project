/**
 * @file BuitandaScraper.js
 * @description Scraper para Buitanda via API JSON oficial (api-production.buitanda.com).
 * A loja é um frontend Next.js; os dados vêm da API REST interna descoberta via Chrome headless.
 */

const BaseScraper = require('../base/BaseScraper');

const BUITANDA_API = 'https://api-production.buitanda.com/api';
/** Numeração da própria Buitanda: prefixo do fornecedor ou marca e um número. */
const RE_SKU_INTERNO = /^(?:(?:SC|HL|EM)-|(?:AD|CC|EWE|KL|LEN|NED|NI|ORM|SQ|TNB|TPL)-\d+$)/i;
const TAMANHO_PAGINA = 40;
/** Limite por termo: 4 páginas = 160 produtos. */
const MAX_PAGINAS = 4;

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
    this.apiUrl = BUITANDA_API;
  }

  /**
   * Busca produtos na API da Buitanda, página a página.
   * GET /api/products?search={query}&limit=N&offset=M (o parâmetro `page` é ignorado pela API)
   * @param {string} query
   * @returns {Promise<Array>}
   */
  async searchProduct(query) {
    if (!query?.trim()) { this.log('warn', 'Query vazia'); return []; }

    this.log('info', `Buscando: "${query}"`);
    const products = [];
    const seen = new Set();

    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      const url = `${this.apiUrl}/products?search=${encodeURIComponent(query)}&limit=${TAMANHO_PAGINA}&offset=${pagina * TAMANHO_PAGINA}`;
      const data = await this.fetchWithRetry(url);
      const items = this.exigirArray(data?.data?.data, 'data.data');

      for (const p of items) {
        const oferta = this.converterProduto(p);
        // Evitar duplicados por URL
        if (!oferta || seen.has(oferta.url)) continue;
        seen.add(oferta.url);
        products.push(oferta);
      }
      if (items.length < TAMANHO_PAGINA) break;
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
 * prefixo do fornecedor ("ST-CZ130A" → "CZ130A"). Os SKU "SC-27", "HL-410",
 * "EM-8708" ou "TPL-1130" são numeração interna e não identificam o modelo.
 */
function referenciaDoFabricante(sku) {
  const limpo = String(sku || '').trim().replace(/^(?:ST|COT|SILV|ICC|ON)-/i, '').replace(/-buitanda$/i, '');
  return RE_SKU_INTERNO.test(limpo) ? null : limpo || null;
}

module.exports = BuitandaScraper;
