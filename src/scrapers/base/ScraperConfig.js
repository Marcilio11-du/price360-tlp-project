/**
 * @file ScraperConfig.js
 * @description Configuração centralizada de todas as lojas e seus scrapers.
 * Permite fácil adição de novos scrapers e configuração de parâmetros.
 */

/**
 * Configuração de scrapers por loja.
 * Estrutura:
 * {
 *   codigo: {
 *     nome: 'Nome da Loja',
 *     scraperClass: Class,
 *     ativo: boolean,
 *     categorias: ['cat1', 'cat2'],  // Categorias que a loja vende
 *     intervaloExecucao: 'daily',     // Frequência de atualização
 *     maxPaginas: 60                  // Opcional: tecto de pedidos por execução (modo catálogo)
 *   }
 * }
 */

const NcrScraper = require('../stores/NcrScraper');
const BuitandaScraper = require('../stores/BuitandaScraper');
const BestMarketScraper = require('../stores/BestMarketScraper');
const ItecScraper = require('../stores/ItecScraper');
const IshopScraper = require('../stores/IshopScraper');

// Só entram aqui lojas que respondem e permitem a recolha. De fora: MultiTek e
// ELETROPANGA (403, challenge Cloudflare) e SISTEC (API assinada, 401).
const SCRAPER_CONFIG = {
  ncr: {
    nome: 'NCR Angola',
    codigo: 'ncr',
    url: 'https://www.ncrangola.com',
    scraperClass: NcrScraper,
    ativo: true,
    categoria_principal: 'Tecnologia',
    categorias: ['Laptops', 'Telemóveis', 'Tablets', 'Acessórios', 'Informática'],
    prioridade: 1,
    intervaloExecucao: 'daily', // diário
    horaExecucao: '03:00', // 03:00 AM
    descricao: 'Maior e-commerce de tecnologia em Angola (VTEX API)',
    ativo_desde: '2024-01-01'
  },

  buitanda: {
    nome: 'Buitanda',
    codigo: 'buitanda',
    url: 'https://www.buitanda.com',
    scraperClass: BuitandaScraper,
    ativo: true,
    categoria_principal: 'Tecnologia',
    categorias: ['Laptops', 'Telemóveis', 'Tablets', 'Acessórios'],
    prioridade: 2,
    intervaloExecucao: 'daily',
    horaExecucao: '03:15',
    descricao: 'Plataforma de e-commerce com foco em eletrônicos',
    ativo_desde: '2024-01-01'
  },

  bestmarket: {
    nome: 'BestMarket',
    codigo: 'bestmarket',
    url: 'https://bestmarket.co.ao',
    scraperClass: BestMarketScraper,
    ativo: true,
    maxPaginas: 40,
    categoria_principal: 'Electrodomésticos',
    categorias: ['Electrodomésticos', 'Televisores', 'Áudio', 'Telemóveis', 'Acessórios'],
    prioridade: 3,
    intervaloExecucao: 'daily',
    horaExecucao: '03:00',
    descricao: 'Electrodomésticos, TV e Apple (WooCommerce Store API, por catálogo)',
    ativo_desde: '2026-12-24'
  },

  itec: {
    nome: 'iTec',
    codigo: 'itec',
    url: 'https://itec.co.ao',
    scraperClass: ItecScraper,
    ativo: true,
    maxPaginas: 60,
    categoria_principal: 'Informática',
    categorias: ['Informática', 'Telemóveis', 'Monitores', 'Impressão', 'Redes', 'Energia'],
    prioridade: 4,
    intervaloExecucao: 'daily',
    horaExecucao: '03:00',
    descricao: 'Informática e consumíveis (CS-Cart, por páginas de categoria)',
    ativo_desde: '2026-12-24'
  },

  ishop: {
    nome: 'iShop Angola',
    codigo: 'ishop',
    url: 'https://ishop.co.ao',
    scraperClass: IshopScraper,
    ativo: true,
    maxPaginas: 400,
    categoria_principal: 'Apple',
    categorias: ['Telemóveis', 'Computadores', 'Tablets', 'Smartwatches', 'Áudio'],
    prioridade: 5,
    intervaloExecucao: 'daily',
    horaExecucao: '03:00',
    descricao: 'Revendedor Apple (PrestaShop, por catálogo; cerca de 8 minutos)',
    ativo_desde: '2026-12-24'
  }
};

/**
 * Obtém scraper por código.
 * @param {string} codigo - Código da loja
 * @returns {object} Config da loja ou null
 */
function getScraperConfig(codigo) {
  return SCRAPER_CONFIG[codigo.toLowerCase()] || null;
}

/**
 * Lista todos os scrapers activos.
 * @returns {Array} Configs das lojas activas
 */
function getActiveScrapers() {
  return Object.values(SCRAPER_CONFIG)
    .filter(config => config.ativo)
    .sort((a, b) => a.prioridade - b.prioridade);
}

/**
 * Lista todos os códigos de lojas.
 * @returns {Array} Códigos das lojas
 */
function getAllStoreCodes() {
  return Object.keys(SCRAPER_CONFIG);
}

/**
 * Instancia um scraper baseado na config.
 * @param {string} codigo - Código da loja
 * @returns {BaseScraper|null} Instância do scraper
 */
function instantiateScraper(codigo) {
  const config = getScraperConfig(codigo);
  if (!config || !config.ativo) return null;

  const { nome, scraperClass, url } = config;
  const scraper = new scraperClass(nome, codigo, url);
  if (config.maxPaginas) scraper.maxPaginas = config.maxPaginas;
  return scraper;
}

module.exports = {
  SCRAPER_CONFIG,
  getScraperConfig,
  getActiveScrapers,
  getAllStoreCodes,
  instantiateScraper
};
