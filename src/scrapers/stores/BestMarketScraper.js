/**
 * @file BestMarketScraper.js
 * @description Scraper para BestMarket (WooCommerce, Store API pública).
 * A API demora 2 a 9 s por pedido, por isso percorre-se o catálogo em páginas
 * de 100 (cerca de 17 pedidos) em vez de fazer uma pesquisa por termo.
 */

const WooCommerceRestScraper = require('../base/WooCommerceRestScraper');

/** Slugs das categorias da loja. Ficam de fora mobiliário, loiça e decoração. */
const SECCOES = [
  { nome: 'Telemóveis e informática', categorias: ['iphone', 'ipad', 'mac', 'apple-watch', 'airpods', 'informatica-telemoveis'] },
  { nome: 'TV e som', categorias: ['tv-entretenimento', 'som-e-imagem', 'audio'] },
  { nome: 'Grandes electrodomésticos', categorias: ['frigorificos-arcas', 'maquinas-de-lavar', 'fogoes-fornos', 'encastre', 'grandes-electrodomesticos'] },
  { nome: 'Pequenos electrodomésticos', categorias: ['pequenos-eletrodomesticos'] },
  { nome: 'Climatização', categorias: ['ar-condicionado-climatizacao', 'ar-condicionado-split'] },
  { nome: 'Acessórios', categorias: ['acessorios-apple', 'acessorios-tecnologia'] },
];

class BestMarketScraper extends WooCommerceRestScraper {
  constructor() {
    super('BestMarket', 'bestmarket', 'https://bestmarket.co.ao');
    this.modo = 'catalogo';
    this.seccoes = SECCOES;
    this.timeout = 90000; // cada página tem ~700 KB e o servidor é lento
  }

  /**
   * O SKU é quase sempre o part number, por vezes com um código interno atrás
   * ("MHFJ4-125002000107"). Os numéricos ("9259", "9915102700004", "120010129AO") e os
   * "XM100569" da Xiaomi são numeração da loja e não identificam o modelo.
   */
  lerReferencia(sku) {
    const limpo = String(sku || '').trim().replace(/-\d{9,}(?:AO)?$/, '');
    return !limpo || /^\d+(?:AO)?$/.test(limpo) || /^XM\d{6}$/i.test(limpo) ? null : limpo;
  }
}

module.exports = BestMarketScraper;
