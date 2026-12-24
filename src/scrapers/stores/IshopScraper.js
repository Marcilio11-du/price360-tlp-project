/**
 * @file IshopScraper.js
 * @description Scraper para iShop Angola (PrestaShop).
 *
 * O robots.txt proíbe a pesquisa (`q`, `search_query`, `order`). Usa-se a
 * listagem de categoria em JSON, a mesma que o site pede ao mudar de página.
 * A listagem não diz se há stock, por isso abre-se a página de cada produto,
 * que traz a quantidade e o part number. São cerca de 250 pedidos (uns 8 min).
 */

const cheerio = require('cheerio');
const BaseScraper = require('../base/BaseScraper');
const { FalhaLojaError, LojaBloqueadaError } = require('../base/erros');

/**
 * Categorias do menu. Ficam de fora os 290 acessórios (quase só capas e
 * películas), que mais do que duplicavam os pedidos à loja.
 */
const SECCOES = ['4-iphone', '3-mac', '5-ipad', '7-airpods', '115-som', '9-apple-tv', '6-apple-watch']
  .map((caminho) => ({ nome: caminho, caminho }));

/** Secções só com aparelhos Apple: a loja não preenche a marca nem a põe sempre no nome. */
const SO_APPLE = new Set(['4-iphone', '3-mac', '5-ipad', '9-apple-tv', '6-apple-watch']);

/** Combinações extra (cor/armazenamento) a abrir por produto. */
const MAX_VARIANTES = 6;
/** Páginas de produto seguidas a falhar que já indicam uma mudança no site. */
const MAX_FALHAS_SEGUIDAS = 3;

const RE_CAPACIDADE = /(\d+) ?(GB|TB)/gi;
const capacidades = (texto) => [...String(texto).matchAll(RE_CAPACIDADE)].map((m) => `${m[1]}${m[2]}`.toUpperCase());

class IshopScraper extends BaseScraper {
  constructor() {
    super('iShop Angola', 'ishop', 'https://ishop.co.ao', {
      'Accept': 'text/html', // com JSON, a página de produto vem noutro formato
      'Accept-Language': 'pt-PT,pt;q=0.9',
    });
    this.modo = 'catalogo';
    this.seccoes = SECCOES;
    this.produtosVistos = new Set();
  }

  async *recolherSeccao({ caminho }) {
    let falhasSeguidas = 0;
    for await (const produto of this.listarProdutos(caminho)) {
      if (this.produtosVistos.has(produto.id_product)) continue;
      this.produtosVistos.add(produto.id_product);
      try {
        yield await this.recolherProduto(produto, SO_APPLE.has(caminho) ? 'Apple' : null);
        falhasSeguidas = 0;
      } catch (error) {
        // Um produto que falha fica como estava na BD; vários seguidos são outra coisa.
        this.catalogoIncompleto = true;
        if (error instanceof LojaBloqueadaError || ++falhasSeguidas >= MAX_FALHAS_SEGUIDAS) throw error;
        this.log('warn', 'Produto ignorado', { nome: produto.name, erro: error.message });
      }
    }
  }

  /** Percorre a listagem de uma categoria. */
  async *listarProdutos(caminho) {
    for (let pagina = 1; this.podePedir(); pagina++) {
      const url = `${this.storeUrl}/${caminho}?page=${pagina}&from-xhr`;
      const dados = await this.fetchWithRetry(url, {
        headers: { ...this.headers, 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      });
      const produtos = this.exigirArray(dados?.products, `products (${caminho})`);
      const paginas = Number(dados.pagination?.pages_count);
      if (produtos.length === 0 || !paginas || !produtos.every((p) => p.id_product && p.url)) {
        throw new FalhaLojaError(this.storeName, `Listagem inesperada em ${url}: a loja mudou?`);
      }
      yield* produtos;
      if (pagina >= paginas) return;
    }
  }

  /**
   * Ofertas de um produto. Nos que juntam várias capacidades ("iPhone 16",
   * 128/256/512 GB) abre também uma combinação em stock de cada capacidade que
   * a loja anuncia na listagem, porque o preço muda.
   */
  async recolherProduto(produto, marca) {
    const ofertas = [];
    const resolvidas = new Set();
    const capacidadeDe = (url) => /-armazenamento-([^/]+)/.exec(url)?.[1] ?? '';
    const visitar = async (url) => {
      if (!this.podePedir()) return null;
      const { oferta, stockTotal } = await this.lerProduto(url, marca);
      if (oferta) ofertas.push(oferta);
      if (oferta?.quantidade > 0) resolvidas.add(capacidadeDe(url));
      return stockTotal;
    };

    const stockTotal = await visitar(produto.url);
    if (!stockTotal) return ofertas; // esgotado em todas as combinações

    const variantes = (produto.main_variants || []).map((v) => v.url).filter((url) => url && url !== produto.url);
    let abertas = 0;
    for (const url of variantes) {
      if (resolvidas.has(capacidadeDe(url))) continue;
      if (abertas++ >= MAX_VARIANTES) break;
      await visitar(url);
    }
    return ofertas;
  }

  /** Abre a página de uma combinação e lê os dados que o próprio site usa. */
  async lerProduto(url, marca) {
    const html = await this.fetchWithRetry(url.split('#')[0], { responseType: 'text' });
    const $ = cheerio.load(String(html || ''));
    let dados = null;
    try { dados = JSON.parse($('[data-product]').attr('data-product')); } catch { /* tratado abaixo */ }
    if (!dados?.name || typeof dados.price_amount !== 'number' || !Number.isFinite(Number(dados.quantity))) {
      throw new FalhaLojaError(this.storeName, `Página de produto sem dados legíveis: ${url}`);
    }
    return { oferta: this.converterProduto(dados, url, { marca, mpn: this.lerMpn($, dados) }), stockTotal: Number(dados.quantity_all_versions) };
  }

  /** Part number: vem na combinação ou, sem combinações, no ld+json. */
  lerMpn($, dados) {
    // Só algarismos é numeração da loja (ou o id do produto), não do fabricante.
    const aceitar = (mpn) => (mpn && !/^\d+$/.test(mpn) ? mpn : null);
    const daCombinacao = Object.values(dados.attributes || {}).map((a) => a.mpn).find(Boolean);
    if (daCombinacao) return aceitar(daCombinacao);
    const bloco = $('script[type="application/ld+json"]').toArray().map((e) => $(e).text())
      .find((t) => /"@type":\s*"Product"/.test(t));
    return aceitar(/"mpn":\s*"([^"]+)"/.exec(bloco || '')?.[1]);
  }

  converterProduto(dados, url, { marca, mpn }) {
    const atributos = Object.values(dados.attributes || {});
    const cor = atributos.find((a) => a.group === 'Cor')?.name;
    const armazenamento = atributos.find((a) => a.group === 'Armazenamento')?.name;

    let nome = dados.name;
    if (armazenamento) {
      const [valor] = capacidades(armazenamento);
      const noNome = capacidades(nome);
      if (noNome.length === 0) nome = `${nome} ${armazenamento}`;
      else if (valor && !noNome.includes(valor)) {
        this.log('warn', 'Produto ignorado: o nome e a combinação indicam capacidades diferentes', { nome, armazenamento });
        return null;
      }
    }

    return this.criarOferta({
      name: nome,
      marca: dados.manufacturer_name || marca,
      referencia: mpn,
      idExterno: dados.id_product_attribute ? `${dados.id_product}-${dados.id_product_attribute}` : dados.id_product,
      cor,
      price: dados.price_amount, // com IVA e já com desconto
      url,
      image: dados.cover?.large?.url || dados.cover?.bySize?.large_default?.url,
      categoria: dados.category_name,
      quantidade: Number(dados.available_for_order) ? Number(dados.quantity) : 0,
      source: 'PrestaShop',
    });
  }
}

module.exports = IshopScraper;
