/**
 * Escolha do motor por loja e comparação entre o Node e o Go (sem BD).
 */

const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./apoio/ambiente');
const { motorDaLoja, emSombra, lojasNoGo, temposDeEspera, codigosDesconhecidos } = require('../src/scrapers/base/MotorConfig');
const { compararOfertas } = require('../scripts/compararMotores');
const { getAllStoreCodes } = require('../src/scrapers/base/ScraperConfig');

const raiz = path.join(__dirname, '..');

describe('configuração', () => {
  const VARIAVEIS = ['MOTOR_GO_LOJAS', 'MOTOR_GO_SOMBRA', 'MOTOR_GO_ESPERA_INICIO_S', 'MOTOR_GO_ESPERA_MAX_MIN'];
  afterEach(() => VARIAVEIS.forEach((v) => delete process.env[v]));

  test('sem configuração, tudo fica no Node', () => {
    for (const codigo of getAllStoreCodes()) assert.deepEqual([motorDaLoja(codigo), emSombra(codigo)], ['node', false]);
    assert.deepEqual(lojasNoGo(), []);
  });

  test('troca só as lojas indicadas, e trocada deixa de estar em sombra', () => {
    process.env.MOTOR_GO_LOJAS = ' NCR, itec ,,';
    process.env.MOTOR_GO_SOMBRA = 'ncr,buitanda';
    assert.deepEqual(['ncr', 'itec', 'buitanda'].map(motorDaLoja), ['go', 'go', 'node']);
    assert.deepEqual(['ncr', 'itec', 'buitanda'].map(emSombra), [false, false, true]);
  });

  test('erros de escrita são assinalados', () => {
    process.env.MOTOR_GO_LOJAS = 'ncr,bestmarkt';
    assert.deepEqual(codigosDesconhecidos(getAllStoreCodes()), ['bestmarkt']);
  });

  test('tempos de espera inválidos usam o valor por defeito', () => {
    process.env.MOTOR_GO_ESPERA_INICIO_S = 'abc';
    process.env.MOTOR_GO_ESPERA_MAX_MIN = '-1';
    assert.deepEqual(temposDeEspera(), { inicio: 120000, maximo: 2400000 });
  });
});

test('o motor Go tem as mesmas lojas e os mesmos termos de pesquisa', () => {
  const { TERMOS_PESQUISA } = require('../src/scrapers/scheduler');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(raiz, 'motor/internal/buitanda/termos.json'), 'utf8')), TERMOS_PESQUISA);
  const main = fs.readFileSync(path.join(raiz, 'motor/cmd/motor/main.go'), 'utf8');
  const noGo = [...main.matchAll(/^\t"(\w+)": func\(agente string\)/gm)].map((m) => m[1]);
  assert.deepEqual(noGo.sort(), getAllStoreCodes().sort());
});

describe('comparação', () => {
  const oferta = (i, extra) => ({ id_externo: `${i}`, nome: `Artigo ${i}`, url: `https://l/${i}`, preco: '10.00', em_stock: 1, segundos: 1000, ...extra });
  const varias = (n, extra) => Array.from({ length: n }, (_, i) => oferta(i, extra));

  test('98 % de cobertura e 99 % de preços iguais cumprem; abaixo disso não', () => {
    assert.equal(compararOfertas(varias(100), varias(98)).cumpre, true);
    assert.equal(compararOfertas(varias(100), varias(97)).cumpre, false);
    const com = (diferentes) => varias(100).map((o, i) => (i < diferentes ? { ...o, preco: '11.00' } : o));
    assert.equal(compararOfertas(varias(100), com(1)).cumpre, true);
    const r = compararOfertas(varias(100), com(2));
    assert.deepEqual([r.cumpre, r.igualdadePrecos, r.precosDiferentes.length], [false, 98, 2]);
  });

  test('ofertas a mais no Go não contam contra', () => {
    assert.equal(compararOfertas(varias(10), varias(500)).cumpre, true);
  });

  test('com uma hora ou mais de diferença os preços não são comparáveis', () => {
    const r = compararOfertas(varias(10), varias(10, { preco: '99.00', segundos: 4600 }));
    assert.deepEqual([r.cobertura, r.comparaveis, r.igualdadePrecos, r.cumpre], [100, 0, null, null]);
  });

  test('sem ofertas não há decisão; sem preço nos dois é igual', () => {
    assert.equal(compararOfertas([], varias(5)).cumpre, null);
    assert.equal(compararOfertas([oferta(1, { preco: null })], [oferta(1, { preco: null })]).precosIguais, 1);
    assert.equal(compararOfertas([oferta(1, { preco: null })], [oferta(1)]).precosIguais, 0);
  });

  test('na falta do mesmo ID usa a página, e mostra stock e textos diferentes', () => {
    const r = compararOfertas([oferta(1)], [oferta(1, { id_externo: 'outro', em_stock: 0, marca: 'HP' })]);
    assert.deepEqual([r.comuns, r.stockIgual, r.stockDiferente.length, r.textosDiferentes[0].campos], [1, 0, 1, ['marca: "" / "HP"']]);
  });
});
