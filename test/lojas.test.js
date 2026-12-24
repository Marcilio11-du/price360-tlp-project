/**
 * Lojas recolhidas por catálogo, com respostas reais recortadas (test/dados/lojas)
 * servidas por um servidor local. O que não existe ao vivo é feito a partir do
 * recorte real e está assinalado: nem a BestMarket nem a iTec mostram esgotados.
 */

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const BaseScraper = require('../src/scrapers/base/BaseScraper');
const BestMarketScraper = require('../src/scrapers/stores/BestMarketScraper');
const ItecScraper = require('../src/scrapers/stores/ItecScraper');
const IshopScraper = require('../src/scrapers/stores/IshopScraper');
const BuitandaScraper = require('../src/scrapers/stores/BuitandaScraper');
const { LojaBloqueadaError, FalhaLojaError } = require('../src/scrapers/base/erros');
const { extrairAtributos } = require('../src/utils/productAttributes');

const ler = (ficheiro) => fs.readFileSync(path.join(__dirname, 'dados/lojas', ficheiro), 'utf8');
const DESAFIO = '<html><head><title>Just a moment...</title></head></html>';
const eFalha = (e) => e instanceof FalhaLojaError && !(e instanceof LojaBloqueadaError);

let servidor, base, responder, pedidos;
before(async () => {
  servidor = http.createServer((req, res) => {
    pedidos.push(req.url);
    const [corpo, status = 200] = [].concat(responder(req));
    res.writeHead(status, { 'content-type': /^\s*[[{]/.test(corpo) ? 'application/json' : 'text/html' });
    res.end(corpo);
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => servidor.close());
beforeEach(() => { pedidos = []; });

const preparar = (scraper) => Object.assign(scraper, { storeUrl: base, delay: async () => {}, log: () => {} });
const recolher = async (scraper, seccao = scraper.seccoes[0]) => {
  const ofertas = [];
  for await (const lote of scraper.recolherSeccao(seccao)) ofertas.push(...lote);
  return ofertas;
};

const LOJAS = { BestMarket: BestMarketScraper, iTec: ItecScraper, 'iShop Angola': IshopScraper };
for (const [nome, Classe] of Object.entries(LOJAS)) {
  test(`${nome}: um challenge é bloqueio e não se insiste`, async () => {
    responder = () => DESAFIO;
    await assert.rejects(recolher(preparar(new Classe())), LojaBloqueadaError);
    assert.equal(pedidos.length, 1);
  });

  test(`${nome}: uma página sem os produtos esperados é falha e não lista vazia`, async () => {
    for (const corpo of ['<html><body><h1>Nova loja</h1></body></html>', '[]', '{"products":[]}']) {
      responder = () => corpo;
      await assert.rejects(recolher(preparar(new Classe())), eFalha, corpo);
    }
  });
}

test('o script de análise do Cloudflare numa página normal não é um challenge', async () => {
  const s = preparar(new BaseScraper('L', 'l', base));
  responder = () => "<html>loja<script>a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js'</script></html>";
  assert.match(await s.fetchWithRetry(base), /loja/);
  responder = () => "<script src='/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1'></script>";
  await assert.rejects(s.fetchWithRetry(base), LojaBloqueadaError);
});

test('há um intervalo mínimo entre pedidos à mesma loja', async () => {
  responder = () => '{}';
  const esperas = [];
  const s = Object.assign(preparar(new BaseScraper('L', 'l', base)), { delay: async (ms) => { esperas.push(ms); } });
  await s.fetchWithRetry(base);
  await s.fetchWithRetry(base);
  assert.equal(esperas.length, 1);
  assert.ok(esperas[0] > 800 && esperas[0] <= 1000);
});

describe('BestMarket', () => {
  const catalogo = JSON.parse(ler('bestmarket-catalogo.json'));

  test('usa o preço a pagar, a marca e só as referências do fabricante', async () => {
    responder = () => JSON.stringify(catalogo);
    const [tv, promocao, numerico] = await recolher(preparar(new BestMarketScraper()));
    assert.deepEqual([tv.name, tv.price, tv.marca, tv.referencia, tv.quantidade],
      ['Smart TV Samsung 85″ Crystal UHD 4K U8000H Preto', 1536400, 'Samsung', 'UA85U8000HUMIC-SKD', 1]);
    assert.equal(promocao.price, 779900); // antes 859.900
    assert.equal(numerico.referencia, null);
  });

  test('códigos internos não passam por referência', () => {
    const s = new BestMarketScraper();
    assert.equal(s.lerReferencia('MHFJ4-125002000107'), 'MHFJ4');
    assert.equal(s.lerReferencia('BHD-TW14-120010169AO'), 'BHD-TW14');
    for (const sku of ['9259', '120010129AO', 'XM100569', '', null]) assert.equal(s.lerReferencia(sku), null);
  });

  test('esgotado é quantidade 0 (recorte real com is_in_stock alterado)', async () => {
    responder = () => JSON.stringify([{ ...catalogo[0], is_in_stock: false }]);
    const [o] = await recolher(preparar(new BestMarketScraper()));
    assert.deepEqual([o.quantidade, o.price], [0, 1536400]);
  });

  test('segue as páginas de 100 e respeita o tecto', async () => {
    const pagina = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...catalogo[0], id: i })));
    responder = (req) => pagina(/[?&]page=3&/.test(req.url) ? 5 : 100);
    const completo = preparar(new BestMarketScraper());
    assert.equal((await recolher(completo)).length, 205);
    assert.equal(completo.catalogoIncompleto, false);

    const curto = Object.assign(preparar(new BestMarketScraper()), { maxPaginas: 2 });
    assert.equal((await recolher(curto)).length, 200);
    assert.equal(curto.catalogoIncompleto, true);
  });
});

describe('iTec', () => {
  const html = ler('itec-categoria.html');
  const lerPagina = (texto, pagina = 2) => preparar(new ItecScraper()).lerPagina(texto, base, pagina);

  test('lê o preço com IVA em formato inglês e ignora o antigo e o sem IVA', () => {
    const { ofertas: [normal, promocao], temSeguinte } = lerPagina(html);
    assert.deepEqual([normal.name, normal.price, normal.marca, normal.quantidade, normal.categoria],
      ['SMARTPHONE HOTWAV NOTE 18 PRO 6GB 128GB VERDE', 140676, 'HOTWAV', 1, 'smartphones e tablets/smartphone']);
    // Antes 244,416.00; sem IVA 107,200.00
    assert.deepEqual([promocao.price, promocao.referencia], [122208, 'QJ4-00009']);
    assert.equal(temSeguinte, true);
    assert.equal(lerPagina(html, 3).temSeguinte, false);
  });

  test('esgotado é quantidade 0 (recorte real com a classe do CS-Cart)', () => {
    const { ofertas } = lerPagina(html.replace('ty-qty-in-stock', 'ty-qty-out-of-stock'));
    assert.deepEqual(ofertas.map((o) => o.quantidade), [0, 1]);
  });

  test('se o preço, o stock ou o formato mudarem, falha', () => {
    assert.throws(() => lerPagina(html.replaceAll('sec_discounted_price_', 'preco_')), eFalha);
    assert.throws(() => lerPagina(html.replaceAll('ty-qty-in-stock', 'disponivel')), eFalha);
    assert.throws(() => lerPagina(html.replace('122,208.00', '122.208,00')), eFalha);
  });

  test('só pede endereços permitidos pelo robots.txt e pára se a página se repetir', async () => {
    responder = () => html.replaceAll('/page-3/', '/page-2/');
    await recolher(preparar(new ItecScraper()));
    assert.deepEqual(pedidos, ['/smartphones-e-tablets/', '/smartphones-e-tablets/page-2/']);
  });
});

describe('iShop', () => {
  const emStock = ler('ishop-em-stock.html');
  const esgotado = ler('ishop-esgotado.html');
  const listagem = JSON.parse(ler('ishop-listagem.json'));
  /** Listagem de um só produto, com os endereços a apontar para o servidor local. */
  const listar = (produto) => JSON.stringify({ pagination: { pages_count: 1 }, products: [produto] })
    .replaceAll('https://ishop.co.ao', base);

  test('lê preço, stock e part number da página do produto', async () => {
    responder = (req) => (req.url.includes('from-xhr') ? listar({ id_product: 1186, name: 'x', url: 'https://ishop.co.ao/p' }) : emStock);
    const [o] = await recolher(preparar(new IshopScraper()));
    assert.deepEqual([o.name, o.price, o.quantidade, o.referencia, o.marca], ['IPHONE 17E 256GB BLACK', 1120000, 10, 'MHRV4', 'Apple']);
    assert.deepEqual(pedidos, ['/4-iphone?page=1&from-xhr', '/p']);
  });

  test('esgotado é quantidade 0, com capacidade e cor da combinação', async () => {
    responder = () => esgotado;
    const { oferta, stockTotal } = await preparar(new IshopScraper()).lerProduto(`${base}/p`, 'Apple');
    assert.deepEqual([oferta.name, oferta.quantidade, oferta.cor, oferta.referencia, stockTotal],
      ['iPhone 13 mini 512GB', 0, 'Azul', 'MLKF3', 2]);
  });

  test('com desconto, o preço é o que se paga', () => {
    const dados = { name: 'iPhone', id_product: 1, price_amount: 900, regular_price_amount: 1000, quantity: 1, available_for_order: '1' };
    assert.equal(new IshopScraper().converterProduto(dados, base, {}).price, 900);
  });

  test('abre outras combinações enquanto não encontra a capacidade em stock', async () => {
    responder = (req) => (req.url.includes('from-xhr') ? listar(listagem.products[0]) : esgotado);
    const ofertas = await recolher(preparar(new IshopScraper()));
    assert.ok(ofertas.length > 1 && ofertas.length <= 7);
    assert.ok(ofertas.every((o) => o.quantidade === 0));
  });

  test('números internos não são part number', () => {
    const $ = require('cheerio').load('');
    const comMpn = (mpn) => new IshopScraper().lerMpn($, { attributes: { 1: { mpn } } });
    assert.deepEqual([comMpn('MLKF3'), comMpn('130005000006')], ['MLKF3', null]);
  });

  test('um produto ilegível é saltado; três seguidos param a secção', async () => {
    const produtos = (n) => JSON.stringify({ pagination: { pages_count: 1 },
      products: Array.from({ length: n }, (_, i) => ({ id_product: i + 1, name: 'x', url: `${base}/p${i + 1}` })) });
    responder = (req) => (req.url.includes('from-xhr') ? produtos(2) : req.url === '/p1' ? '<html></html>' : emStock);
    const s = preparar(new IshopScraper());
    assert.equal((await recolher(s)).length, 1);
    assert.equal(s.catalogoIncompleto, true);

    responder = (req) => (req.url.includes('from-xhr') ? produtos(9) : '<html></html>');
    pedidos = [];
    await assert.rejects(recolher(preparar(new IshopScraper())), eFalha);
    assert.equal(pedidos.length, 4);
  });
});

test('Buitanda: pagina com offset, porque a API ignora "page"', async () => {
  const artigo = (i) => ({ id: `u${i}`, name: `Artigo número ${i}`, slug: `a${i}`, brand: { name: 'HP' }, productCategories: [],
    ProductVariant: [{ isDefault: true, SKU: `REF-${i}`, quantity: 1, finalPrice: 10 }] });
  responder = (req) => {
    const p = new URL(req.url, base).searchParams;
    const de = Number(p.get('offset') || 0);
    const lista = Array.from({ length: de < 40 ? 40 : 3 }, (_, i) => artigo(de + i));
    return JSON.stringify({ data: { data: lista } });
  };
  const s = Object.assign(preparar(new BuitandaScraper()), { apiUrl: base });
  assert.equal((await s.searchProduct('hp')).length, 43);
  assert.equal(pedidos.length, 2);
});

test('atributos: casos encontrados nas lojas novas', () => {
  const ler1 = (nome, extra) => extrairAtributos({ nome, ...extra });
  assert.equal(ler1('SMARTPHONE SAMSUNG GALAXY A065FDS 4GB/64GB LIGHT BLUE').modelo, 'a06');
  assert.equal(ler1('APPLE WATCH SERIES 10 GPS 46MM PRETO ALUMMINIUM (D)').condicao, 'usado');
  assert.equal(ler1('TELEFONE IP GRANDSTREAM GRP2601').tipo, 'telefone_fixo');
  assert.equal(ler1('AppleTV 4K WiFi 64GB').tipo, 'caixa_tv');
  // "36.000" é um número e não um código; "DC12V-1.2A" e "DC12V-12A" são transformadores diferentes.
  assert.deepEqual(ler1('Ar Condicionado LG 36.000 BTU').codigos, []);
  assert.notEqual(ler1('TRANSFORMADOR', { referencia: 'DC12V-1.2A' }).referencia, ler1('TRANSFORMADOR', { referencia: 'DC12V-12A' }).referencia);
  // Medidas que existem em centenas de artigos.
  assert.deepEqual(ler1('Condensador CBB65 450V VIVA 10 µF').codigos, []);
  assert.deepEqual(ler1('ROUTER TP-LINK AX3000 1200DPI').codigos, []);
});
