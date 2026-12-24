/**
 * @file NcrScraper.js
 * @description Scraper para NCR Angola (usando API VTEX).
 */

const BaseScraper = require('../base/BaseScraper');

/** A API VTEX aceita no máximo 50 produtos por pedido. */
const TAMANHO_PAGINA = 50;
/** Limite por termo: 4 páginas = 200 produtos. */
const MAX_PAGINAS = 4;
const PAUSA_ENTRE_PAGINAS_MS = 1000;

class NcrScraper extends BaseScraper {
  constructor() {
    super(
      'NCR Angola',
      'ncr',
      'https://www.ncrangola.com',
      {
        'Accept': 'application/json'
      }
    );
  }

  /**
   * Busca produtos na API VTEX da NCR, página a página.
   * @param {string} query - Termo de busca
   * @returns {Promise<Array>} Ofertas encontradas (ver contrato em BaseScraper)
   */
  async searchProduct(query) {
    if (!query || !String(query).trim()) {
      this.log('warn', 'Query vazia recebida');
      return [];
    }
    return this.percorrerPaginas(`ft=${encodeURIComponent(query)}`, query);
  }

  /**
   * Busca os produtos de uma categoria (para sincronização em massa).
   * @param {number} categoryId - ID da categoria na NCR
   * @returns {Promise<Array>} Ofertas da categoria
   */
  async fetchCategory(categoryId) {
    return this.percorrerPaginas(`fq=C%3A${categoryId}`, `categoria ${categoryId}`);
  }

  /**
   * Pede páginas com _from/_to até a loja não ter mais ou atingir o limite.
   * @param {string} filtro - Parâmetros da pesquisa VTEX, já codificados
   * @param {string} descricao - Para os logs
   */
  async percorrerPaginas(filtro, descricao) {
    const ofertas = [];
    this.log('info', `Buscando: "${descricao}"`);

    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      if (pagina > 0) await this.delay(PAUSA_ENTRE_PAGINAS_MS);
      const de = pagina * TAMANHO_PAGINA;
      const url = `${this.storeUrl}/api/catalog_system/pub/products/search?${filtro}&_from=${de}&_to=${de + TAMANHO_PAGINA - 1}`;
      const produtos = this.exigirArray(await this.fetchWithRetry(url), 'a página de produtos');

      ofertas.push(...produtos.map((p) => this.converterProduto(p)).filter(Boolean));
      if (produtos.length < TAMANHO_PAGINA) break;
      if (pagina === MAX_PAGINAS - 1) {
        this.log('warn', 'Limite de páginas atingido: pode haver mais resultados', { pesquisa: descricao });
      }
    }

    this.log('info', 'Busca completa', { pesquisa: descricao, total: ofertas.length });
    return ofertas;
  }

  /**
   * Converte um produto VTEX numa oferta.
   *
   * `AvailableQuantity` é o stock que a loja publica. A NCR arredonda-o para
   * 1, 10, 100 ou 99999, por isso serve para saber se há, não para contar.
   */
  converterProduto(product) {
    // Entre as variantes, fica a mais barata em stock; se não houver, a primeira.
    const variantes = (product.items || []).map((item) => {
      const seller = item.sellers?.find((s) => s.sellerDefault) || item.sellers?.[0];
      const oferta = seller?.commertialOffer || {};
      return {
        item,
        preco: oferta.Price,
        quantidade: oferta.IsAvailable === false ? 0 : Number(oferta.AvailableQuantity) || 0,
      };
    });
    const [melhor] = variantes
      .filter((v) => v.quantidade > 0 && v.preco > 0)
      .sort((a, b) => a.preco - b.preco);
    const escolhida = melhor || variantes[0];

    return this.criarOferta({
      name: product.productName,
      marca: product.brand,
      referencia: product.productReference,
      idExterno: product.productId,
      cor: product.Cor?.[0],
      price: escolhida?.preco,
      url: product.link,
      image: escolhida?.item.images?.[0]?.imageUrl,
      categoria: product.categories?.[0],
      quantidade: escolhida?.quantidade ?? 0,
      source: 'VTEX API',
    });
  }
}

module.exports = NcrScraper;
