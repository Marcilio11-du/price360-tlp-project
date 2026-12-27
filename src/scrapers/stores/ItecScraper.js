/**
 * @file ItecScraper.js
 * @description Scraper para iTec Angola (CS-Cart), por páginas de categoria.
 *
 * O robots.txt da loja proíbe a pesquisa e os parâmetros `sort_by`,
 * `items_per_page`, `features_hash` e `layout`. Só se usam os endereços limpos:
 * /categoria/ e /categoria/page-N/ (40 produtos cada).
 *
 * A listagem traz tudo: part number do fabricante, preço com IVA e stock.
 */

const cheerio = require('cheerio');
const BaseScraper = require('../base/BaseScraper');
const { FalhaLojaError } = require('../base/erros');

/** Categorias de topo: cada uma inclui os produtos das suas subcategorias. */
const SECCOES = ['smartphones-e-tablets', 'apple', 'informatica', 'monitores', 'multimidia', 'impressoras-e-scanners',
  'energia', 'rede-e-infraestrutura', 'consumiveis'].map((caminho) => ({ nome: caminho, caminho }));

/** Formato inglês: "1,384,929.00". */
const RE_PRECO = /^\d{1,3}(?:,\d{3})*\.\d{2}$/;

class ItecScraper extends BaseScraper {
  constructor() {
    super('iTec', 'itec', 'https://itec.co.ao', {
      'Accept': 'text/html',
      'Accept-Language': 'pt-PT,pt;q=0.9',
    });
    this.modo = 'catalogo';
    this.seccoes = SECCOES;
  }

  async *recolherSeccao({ caminho }) {
    const vistos = new Set();
    for (let pagina = 1; this.podePedir(); pagina++) {
      const url = `${this.storeUrl}/${caminho}/${pagina > 1 ? `page-${pagina}/` : ''}`;
      const html = await this.fetchWithRetry(url, { responseType: 'text' });
      const { ofertas, ids, temSeguinte } = this.lerPagina(html, url, pagina);
      yield ofertas;

      // Se a loja repetir a última página em vez de acabar, não ficamos em ciclo.
      const novos = ids.filter((id) => !vistos.has(id));
      novos.forEach((id) => vistos.add(id));
      if (!temSeguinte || novos.length === 0) return;
    }
  }

  /**
   * Lê uma página de categoria. Lança FalhaLojaError se a estrutura mudou:
   * uma página mal lida nunca pode passar por uma categoria vazia.
   */
  lerPagina(html, url, pagina) {
    const $ = cheerio.load(String(html || ''));
    const cartoes = $('.ut2-gl__item').toArray().map((el) => $(el)).filter((c) => c.find('a.product-title').length);
    if (cartoes.length === 0) {
      throw new FalhaLojaError(this.storeName, `Nenhum produto em ${url}: a página mudou?`);
    }

    const lidos = cartoes.map((c) => this.lerCartao(c));
    const falta = (campo) => lidos.every((l) => l[campo] === null);
    for (const campo of ['price', 'quantidade']) {
      if (falta(campo)) throw new FalhaLojaError(this.storeName, `Nenhum produto com ${campo} em ${url}: a página mudou?`);
    }

    return {
      ofertas: lidos.map((l) => this.criarOferta(l)).filter(Boolean),
      ids: lidos.map((l) => l.idExterno),
      temSeguinte: $(`a[href$="/page-${pagina + 1}/"]`).length > 0,
    };
  }

  /** Campos de um cartão de produto; `null` no que não se conseguiu ler. */
  lerCartao(c) {
    const titulo = c.find('a.product-title').first();
    const url = titulo.attr('href');
    const imagem = c.find('.ut2-gl__image img').first();
    return {
      name: titulo.attr('title') || titulo.text(),
      marca: c.find('.brand-img img').attr('alt'),
      referencia: c.find('[id^="product_code_"]').first().text().trim(),
      idExterno: c.find('input[name$="[product_id]"]').attr('value') || url,
      price: this.lerPreco(c),
      url,
      image: (imagem.attr('srcset') || '').split(' ')[0] || imagem.attr('src'),
      // O caminho do produto é a árvore de categorias da loja.
      categoria: new URL(url, this.storeUrl).pathname.split('/').filter(Boolean).slice(0, -1).join('/').replace(/-/g, ' '),
      quantidade: this.lerStock(c),
      source: 'CS-Cart HTML',
    };
  }

  /** Preço a pagar, com IVA. Ao lado há o preço antigo e o "Without VAT", que não servem. */
  lerPreco(c) {
    const texto = c.find('[id^="sec_discounted_price_"]').first().text().trim();
    if (!texto) return null;
    if (!RE_PRECO.test(texto)) {
      throw new FalhaLojaError(this.storeName, `Formato de preço desconhecido: "${texto}".`);
    }
    return Number(texto.replace(/,/g, ''));
  }

  /** A loja só diz se há ou não: 1 = "há pelo menos uma". */
  lerStock(c) {
    if (c.find('.ty-qty-in-stock').length) return 1;
    if (c.find('.ty-qty-out-of-stock').length) return 0;
    return null;
  }
}

module.exports = ItecScraper;
