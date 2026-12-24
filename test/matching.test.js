/**
 * Matching de produtos com pares reais etiquetados à mão (NCR, Buitanda e
 * BestMarket, recolhidos a 24/12/2026).
 *
 * `afinacao`: pares usados para escrever as regras. `validacao`: pares de outras
 * pesquisas, vistos só depois. Na primeira passagem às cegas a validação deu
 * 14 de 17 junções certas e uma errada (teclado KB813 PT/FR); as falhas foram
 * depois corrigidas, por isso hoje serve de regressão e não de medida isenta.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const pares = require('./dados/pares-etiquetados.json');
const { areSameProduct, compararProdutos, IndiceProdutos, normalizeName, nameTokens, signatureTokens } = require('../src/utils/productMatching');
const { extrairAtributos, retirarCorDoNome } = require('../src/utils/productAttributes');

const descrever = ({ a, b }) => `${a.nome} [${a.referencia}] × ${b.nome} [${b.referencia}]`;

describe('pares etiquetados', () => {
  for (const conjunto of ['afinacao', 'validacao']) {
    test(`${conjunto}: zero junções erradas`, () => {
      const erradas = pares.filter((p) => p.conjunto === conjunto && !p.igual && compararProdutos(p.a, p.b).igual);
      assert.deepEqual(erradas.map(descrever), []);
    });

    test(`${conjunto}: pelo menos 80% dos pares iguais encontrados`, (t) => {
      const iguais = pares.filter((p) => p.conjunto === conjunto && p.igual);
      const falhados = iguais.filter((p) => !compararProdutos(p.a, p.b).igual);
      t.diagnostic(`${iguais.length - falhados.length}/${iguais.length}; falhados: ${falhados.map(descrever).join(' | ') || 'nenhum'}`);
      assert.ok((iguais.length - falhados.length) / iguais.length >= 0.8);
    });
  }

  test('a ordem não altera a decisão', () => {
    for (const p of pares) assert.equal(areSameProduct(p.a, p.b), areSameProduct(p.b, p.a), descrever(p));
  });

  test('o índice encontra os mesmos pares que a comparação directa', () => {
    for (const p of pares) {
      const indice = new IndiceProdutos();
      indice.adicionar(1, p.a);
      assert.equal(indice.procurar(p.b) === 1, areSameProduct(p.a, p.b), descrever(p));
    }
  });
});

describe('regras', () => {
  test('só com o nome (sem marca nem referência) os telemóveis continuam a juntar', () => {
    assert.ok(areSameProduct('Smartphone Galaxy A56 A566BDS 8GB/256GB Graphite', 'Samsung Galaxy A56 5G Dual SIM 8GB RAM + 256GB – Preto'));
    assert.ok(!areSameProduct('Smartphone Galaxy A36 5G 6GB 128GB Preto', 'Samsung Galaxy A36 5G Dual SIM 8GB RAM + 128GB – Preto'));
  });

  test('RAM em falta num dos lados não junta (excepto Apple)', () => {
    assert.ok(!areSameProduct('Samsung Galaxy A56 5G 256GB', 'Samsung Galaxy A56 5G 8GB/256GB'));
    assert.ok(areSameProduct('iPhone 17 256GB', 'Apple iPhone 17 5G 256GB, 8GB RAM'));
  });

  test('sem indicação de rede assume 4G, salvo modelos só 5G', () => {
    assert.ok(!areSameProduct('Samsung Galaxy A17 4GB/128GB', 'Samsung Galaxy A17 5G 4GB/128GB'));
    assert.ok(areSameProduct('Samsung Galaxy A36 8GB/128GB', 'Samsung Galaxy A36 5G 8GB/128GB'));
    assert.equal(extrairAtributos({ nome: 'Galaxy A17 4GB/128GB', referencia: 'SM-A176BZKEAFB' }).rede, '5g');
  });

  test('recondicionado nunca é igual a novo', () => {
    assert.ok(!areSameProduct('iPhone 13 128GB', 'iPhone 13 128GB Recondicionado'));
  });

  test('entidades HTML não estragam os atributos', () => {
    assert.equal(extrairAtributos('Smart TV Samsung 85&#8243; Crystal UHD 4K U8000H Preto').polegadas, 85);
    assert.ok(!areSameProduct('Smart TV Samsung 85&#8243; Crystal UHD 4K U8000H', 'Smart TV Samsung 65&#8243; Crystal UHD 4K U8000H'));
  });

  test('portáteis: part numbers diferentes não se juntam, mesmo com o mesmo nome', () => {
    const nome = 'Computador Portátil 15.6" HP 250 i5-1334U 8GB 512GB SSD';
    assert.ok(!areSameProduct({ nome, referencia: 'C78E7AT' }, { nome, referencia: 'C78E8AT' }));
    assert.ok(!areSameProduct('Portátil HP 250 15.6" 8GB 512GB', 'Portátil HP 250 G10 15.6" i5-1334U 8GB 512GB'));
  });

  test('quantidades diferentes não se juntam; unidades equivalentes sim', () => {
    assert.ok(!areSameProduct('Leite Mimosa Meio Gordo 1L', 'Leite Mimosa Meio Gordo 500ml'));
    assert.ok(!areSameProduct('Feijão Preto 1kg', 'Feijão Branco 1kg'));
    assert.ok(!areSameProduct('Cabo HDMI Ugreen HD104 1 m', 'Cabo HDMI Ugreen HD104 2 m'));
  });

  test('A=B e B=C não juntam A e C quando se contradizem', () => {
    const indice = new IndiceProdutos();
    indice.adicionar(1, { nome: 'Smart TV Hisense 58A6N', marca: 'Hisense', referencia: '58A6N' });
    indice.adicionar(1, { nome: 'Smart TV Hisense 58" 58A6N', marca: 'Hisense', referencia: '58A6N' });
    assert.equal(indice.procurar({ nome: 'Smart TV Hisense 65" 58A6N', marca: 'Hisense', referencia: '58A6N' }), null);
  });

  test('entradas vazias não são iguais a nada', () => {
    assert.ok(!areSameProduct('', ''));
    assert.ok(!areSameProduct(null, 'x'));
  });

  test('exports antigos mantêm-se', () => {
    assert.equal(normalizeName('Galaxy S20+ Édição'), 'galaxy s20 plus edicao');
    assert.deepEqual(nameTokens('Cabo de rede'), ['cabo', 'rede']);
    assert.deepEqual(signatureTokens('iPhone 13 128GB'), ['13', '128']);
  });

  test('o nome do produto perde a cor, o resto fica', () => {
    assert.equal(retirarCorDoNome('Samsung Galaxy A17 128GB – Preto', 'telemovel'), 'Samsung Galaxy A17 128GB');
    assert.equal(retirarCorDoNome('Feijão Preto', null), 'Feijão Preto');
  });
});
