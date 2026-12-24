/**
 * Scrapers contra um servidor HTTP local: contrato, stock, paginação e erros.
 */

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const BaseScraper = require('../src/scrapers/base/BaseScraper');
const WooCommerceRestScraper = require('../src/scrapers/base/WooCommerceRestScraper');
const NcrScraper = require('../src/scrapers/stores/NcrScraper');
const BuitandaScraper = require('../src/scrapers/stores/BuitandaScraper');
const { LojaBloqueadaError, FalhaLojaError } = require('../src/scrapers/base/erros');
const { getAllStoreCodes, getActiveScrapers } = require('../src/scrapers/base/ScraperConfig');

const CAMPOS = ['store', 'storeCode', 'name', 'marca', 'referencia', 'idExterno', 'cor', 'price', 'currency',
  'url', 'image', 'categoria', 'quantidade', 'source', 'fetchedAt'];

let servidor, base, responder, pedidos;

before(async () => {
  servidor = http.createServer((req, res) => { pedidos.push(req.url); responder(req, res); });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => servidor.close());
beforeEach(() => { pedidos = []; });

const json = (dados, status = 200, cabecalhos = {}) => (req, res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...cabecalhos });
  res.end(JSON.stringify(dados));
};
const preparar = (scraper) => Object.assign(scraper, { storeUrl: base, delay: async () => {}, log: () => {} });

const produtoVtex = (i, extra = {}, oferta = {}) => ({
  productId: String(i), productName: `Smartphone Galaxy A${i} 4GB/128GB Preto`, brand: 'SAMSUNG',
  productReference: `SM-A${i}5F`, link: `${base}/p${i}`, categories: ['/Smartphones e Tablets/Smartphones/'], Cor: ['PRETO'],
  items: [{ images: [{ imageUrl: 'x.jpg' }], sellers: [{ sellerDefault: true, commertialOffer: { Price: 1000 + i, AvailableQuantity: 10, IsAvailable: true, ...oferta } }] }],
  ...extra,
});

describe('NCR', () => {
  test('percorre as páginas com _from/_to e pára na última', async () => {
    responder = (req, res) => {
      const de = Number(new URL(req.url, base).searchParams.get('_from'));
      json(Array.from({ length: de < 50 ? 50 : 7 }, (_, i) => produtoVtex(de + i)))(req, res);
    };
    const ofertas = await preparar(new NcrScraper()).searchProduct('galaxy a');
    assert.equal(ofertas.length, 57);
    assert.deepEqual(pedidos.map((u) => u.split('?')[1]), ['ft=galaxy%20a&_from=0&_to=49', 'ft=galaxy%20a&_from=50&_to=99']);
  });

  test('tem um limite de páginas', async () => {
    responder = json(Array.from({ length: 50 }, (_, i) => produtoVtex(i)));
    await preparar(new NcrScraper()).searchProduct('tudo');
    assert.equal(pedidos.length, 4);
  });

  test('cumpre o contrato e usa o stock real', async () => {
    responder = json([
      produtoVtex(1),
      produtoVtex(2, {}, { AvailableQuantity: 0, IsAvailable: false }),
      produtoVtex(3, {}, { Price: 0, AvailableQuantity: 0, IsAvailable: false }),
    ]);
    const [a, esgotado, semPreco] = await preparar(new NcrScraper()).searchProduct('x');
    assert.deepEqual(Object.keys(a).sort(), [...CAMPOS].sort());
    assert.deepEqual([a.price, a.quantidade, a.currency, a.marca, a.referencia, a.cor], [1001, 10, 'AOA', 'SAMSUNG', 'SM-A15F', 'PRETO']);
    assert.deepEqual([esgotado.price, esgotado.quantidade], [1002, 0]);
    assert.deepEqual([semPreco.price, semPreco.quantidade], [null, 0]);
  });
});

test('Buitanda: esgotados vêm com quantidade 0 e os códigos internos não são referência', () => {
  const s = preparar(new BuitandaScraper());
  const artigo = (SKU, quantity) => s.converterProduto({
    id: 'u1', name: 'Tinteiro HP 711 Azul', slug: 't', brand: { name: 'HP' },
    productCategories: [{ name: 'Liquidação' }], ProductVariant: [{ isDefault: true, SKU, quantity, finalPrice: 100.5 }],
  });
  assert.equal(artigo('ST-CZ130A', 3).referencia, 'CZ130A');
  assert.equal(artigo('SC-27', 0).referencia, null);
  assert.equal(artigo('SC-27', 0).quantidade, 0);
  assert.equal(artigo('X', 3).price, 100.5);
});

test('WooCommerce: "em stock" sem quantidade é 1, esgotado é 0, entidades descodificadas', async () => {
  const produto = (extra) => ({ id: 9, name: 'Smart TV 85&#8243; TV &amp; Som', sku: 'UA85', permalink: 'u',
    prices: { price: '1536400', currency_minor_unit: 0, currency_code: 'AOA' }, is_in_stock: true, ...extra });
  responder = json([produto(), produto({ is_in_stock: false }), produto({ low_stock_remaining: 2 }),
    produto({ prices: { price: '10', currency_minor_unit: 0, currency_code: 'USD' } })]);
  const r = await preparar(new WooCommerceRestScraper('W', 'w', base)).searchProduct('tv');
  assert.deepEqual(r.map((o) => o.quantidade), [1, 0, 2]);
  assert.equal(r[0].name, 'Smart TV 85″ TV & Som');
  assert.equal(r[0].price, 1536400);
});

describe('erros', () => {
  const pedir = () => preparar(new BaseScraper('L', 'l', base)).fetchWithRetry(base);

  for (const status of [401, 403]) {
    test(`${status} é bloqueio e não se repete`, async () => {
      responder = json({}, status);
      await assert.rejects(pedir(), LojaBloqueadaError);
      assert.equal(pedidos.length, 1);
    });
  }

  test('página de challenge é bloqueio, mesmo com 200 ou 503', async () => {
    for (const status of [200, 503]) {
      pedidos = [];
      responder = (req, res) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end('<title>Just a moment...</title>'); };
      await assert.rejects(pedir(), LojaBloqueadaError);
      assert.equal(pedidos.length, 1);
    }
  });

  test('404 é falha normal e não se repete', async () => {
    responder = json({}, 404);
    await assert.rejects(pedir(), (e) => e instanceof FalhaLojaError && !(e instanceof LojaBloqueadaError) && e.status === 404);
    assert.equal(pedidos.length, 1);
  });

  test('429 e 5xx repetem-se', async () => {
    for (const status of [429, 500]) {
      pedidos = [];
      responder = (req, res) => json({ ok: 1 }, pedidos.length < 3 ? status : 200)(req, res);
      assert.deepEqual(await pedir(), { ok: 1 });
      assert.equal(pedidos.length, 3);
    }
  });

  test('uma falha não passa por "sem resultados"', async () => {
    responder = json({}, 500);
    await assert.rejects(preparar(new NcrScraper()).searchProduct('x'), FalhaLojaError);
    responder = json({ mensagem: 'mudou' });
    await assert.rejects(preparar(new NcrScraper()).searchProduct('x'), FalhaLojaError);
    responder = json([]);
    assert.deepEqual(await preparar(new NcrScraper()).searchProduct('x'), []);
  });
});

test('só estão registadas lojas a funcionar', () => {
  assert.ok(!getAllStoreCodes().includes('multitek'));
  assert.ok(getActiveScrapers().some((s) => s.codigo === 'ncr') && getActiveScrapers().some((s) => s.codigo === 'buitanda'));
});
