/** Pontuação do top 3 (função pura, sem BD). */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { recomendar, PESOS } = require('../src/services/recomendacao');

const AGORA = new Date('2026-01-10T12:00:00Z');
const ha = (horas) => new Date(AGORA - horas * 3600000);
const oferta = (id_loja, preco, extra = {}) => ({
  id_loja, preco, quantidade: 1, data_atualizacao: ha(1), avaliacao_media: null, total_avaliacoes: 0,
  municipio: 'Luanda', endereco: 'Luanda, Angola', ...extra,
});
const avaliada = (avaliacao_media, total_avaliacoes = 5) => ({ avaliacao_media, total_avaliacoes });
const em = (municipio) => ({ municipio, endereco: 'Rua 1' });
const correr = (ofertas, municipio) => recomendar(ofertas, { agora: AGORA, municipio });
const lojas = (lista) => lista.map((o) => o.id_loja);
const escolhida = (ofertas, municipio) => correr(ofertas, municipio).recomendada?.id_loja;

describe('recomendação', () => {
  test('os pesos somam 100', () => {
    assert.equal(Object.values(PESOS).reduce((a, b) => a + b), 100);
  });

  test('0 ofertas', () => {
    assert.deepEqual(correr([]), { elegiveis: [], top: [], recomendada: null });
  });

  test('1 oferta: aparece no top mas não é recomendada nem "mais baixa"', () => {
    const r = correr([oferta(1, 100)]);
    assert.equal(r.recomendada, null);
    assert.equal(r.top[0].recomendada, false);
    assert.deepEqual(r.top[0].motivos, ['Actualizado há 1 hora']);
    assert.ok(r.top[0].pontuacao > 0 && r.top[0].pontuacao <= 1);
  });

  test('2 ofertas: ganha a mais barata', () => {
    const r = correr([oferta(1, 12000), oferta(2, 10000)]);
    assert.deepEqual(lojas(r.top), [2, 1]);
    assert.equal(r.recomendada.id_loja, 2);
    assert.deepEqual(r.top[0].motivos, ['Preço mais baixo', 'Actualizado há 1 hora']);
    assert.deepEqual(r.top[1].motivos, ['Mais 2.000 Kz do que a mais barata', 'Actualizado há 1 hora']);
  });

  test('3 ofertas: todas no top, por preço, com uma só recomendada', () => {
    const r = correr([oferta(1, 300), oferta(2, 100), oferta(3, 200)]);
    assert.deepEqual(lojas(r.top), [2, 3, 1]);
    assert.equal(r.top.filter((o) => o.recomendada).length, 1);
  });

  test('mais de 3: a recomendada sai sempre das 3 mais baratas', () => {
    const r = correr([
      oferta(1, 10000, { data_atualizacao: ha(47), ...avaliada(2) }), oferta(2, 10100, { data_atualizacao: ha(47), ...avaliada(2) }),
      oferta(3, 10200, { data_atualizacao: ha(47), ...avaliada(2) }), oferta(4, 10300, { data_atualizacao: ha(0), ...avaliada(5) }),
    ]);
    assert.deepEqual([lojas(r.elegiveis), lojas(r.top), r.recomendada.id_loja], [[1, 2, 3, 4], [1, 2, 3], 1]);
  });

  test('a recomendada pode não ser a mais barata, e diz porquê', () => {
    const r = correr([oferta(1, 100000, avaliada(2)), oferta(2, 102000, avaliada(4.8, 12))]);
    assert.equal(r.recomendada.id_loja, 2);
    assert.deepEqual(lojas(r.top), [1, 2]);
    assert.deepEqual(r.recomendada.motivos, [
      'Mais 2.000 Kz, mas com melhor avaliação', 'Loja avaliada em 4,8 de 5 (12 avaliações)', 'Actualizado há 1 hora',
    ]);
  });

  test('preço mais recente pode compensar uma diferença pequena', () => {
    const r = correr([oferta(1, 100000, { data_atualizacao: ha(40) }), oferta(2, 100500.5, { data_atualizacao: ha(0.5) })]);
    assert.deepEqual(r.recomendada.motivos, ['Mais 500,50 Kz, mas com preço mais recente', 'Actualizado há menos de 1 hora']);
  });

  test('empate na pontuação: ganha o preço mais baixo', () => {
    // 60 * (100/125) + 15 * 1 = 63 = 60 * 1 + 15 * 0,2
    const r = correr([oferta(1, 100, { data_atualizacao: ha(48 * 0.8) }), oferta(2, 125, { data_atualizacao: ha(0) })]);
    assert.equal(r.top[0].pontuacao, r.top[1].pontuacao);
    assert.equal(r.recomendada.id_loja, 1);
  });

  test('preço igual: a mais recente, depois a ordem é sempre a mesma', () => {
    const r = correr([oferta(1, 100, { data_atualizacao: ha(5) }), oferta(2, 100)]);
    assert.deepEqual([lojas(r.top), r.recomendada.id_loja], [[2, 1], 2]);
    for (const o of r.top) assert.equal(o.motivos[0], 'Preço mais baixo, igual noutra loja');
    assert.deepEqual(lojas(correr([oferta(9, 100), oferta(4, 100)]).top), [4, 9]);
  });

  test('ficam de fora: sem stock, sem preço, antigas e sem data', () => {
    const r = correr([
      oferta(1, 1, { quantidade: 0 }), oferta(2, 0), oferta(3, 2, { data_atualizacao: ha(49) }),
      oferta(4, 3, { data_atualizacao: null }), oferta(5, 100), oferta(6, 200),
    ]);
    assert.deepEqual(lojas(r.elegiveis), [5, 6]);
    // Há mais barata, em stock mas com preço antigo: não se afirma o contrário
    assert.equal(r.top[0].motivos[0], 'Preço mais baixo entre os recentes');
  });

  test('limite das 48 horas: inclusive', () => {
    const exacta = AGORA - 48 * 3600000;
    const r = correr([oferta(1, 100, { data_atualizacao: new Date(exacta) }), oferta(2, 90, { data_atualizacao: new Date(exacta - 1) })]);
    assert.deepEqual(lojas(r.elegiveis), [1]);
    assert.equal(r.top[0].motivos.at(-1), 'Actualizado há 48 horas');
  });

  test('uma data no futuro não vale mais do que "agora"', () => {
    const r = correr([oferta(1, 100, { data_atualizacao: ha(0) }), oferta(2, 100, { data_atualizacao: ha(-30) })]);
    assert.deepEqual(r.top.map((o) => o.pontuacao), [1, 1]);
  });

  test('aceita os decimais em texto do MySQL', () => {
    assert.deepEqual(lojas(correr([oferta(1, '1000.00'), oferta(2, '999.00')]).top), [2, 1]);
  });

  test('não altera as ofertas recebidas', () => {
    const o = Object.freeze(oferta(1, 100));
    correr([o, Object.freeze(oferta(2, 200))]);
    assert.equal('pontuacao' in o, false);
  });

  describe('avaliação', () => {
    test('menos de 3 avaliações não contam nem aparecem nos motivos', () => {
      const r = correr([oferta(1, 100000, avaliada(1, 2)), oferta(2, 100100, avaliada(5, 2))]);
      assert.equal(r.recomendada.id_loja, 1);
      assert.ok(!r.top.some((o) => o.motivos.some((m) => /avalia/.test(m))));
      assert.equal(escolhida([oferta(1, 100000, avaliada(1, 3)), oferta(2, 100100, avaliada(5, 3))]), 2);
    });

    test('uma só loja avaliada não é comparável: o critério sai para todas', () => {
      const sem = correr([oferta(1, 100), oferta(2, 101)]);
      for (const nota of [1, 5]) {
        const com = correr([oferta(1, 100), oferta(2, 101, avaliada(nota))]);
        assert.deepEqual(com.top.map((o) => o.pontuacao), sem.top.map((o) => o.pontuacao));
        assert.equal(com.recomendada.id_loja, 1);
      }
    });

    test('não ter avaliações nunca passa à frente de quem as tem', () => {
      for (const notas of [[1, 5], [3, 4], [2, 2], [5, 5]]) {
        const r = correr([oferta(1, 100, avaliada(notas[0])), oferta(2, 100, avaliada(notas[1])), oferta(3, 100)]);
        const de = (id) => r.top.find((o) => o.id_loja === id).pontuacao;
        assert.ok(de(3) <= Math.min(de(1), de(2)), `notas ${notas}`);
        assert.notEqual(r.recomendada.id_loja, 3);
      }
    });

    test('a loja sem avaliações não perde contra a pior avaliada só por isso', () => {
      assert.equal(escolhida([oferta(1, 90), oferta(2, 100, avaliada(1)), oferta(3, 100, avaliada(2))]), 1);
    });

    test('o motivo não compara com uma avaliação que a mais barata não tem', () => {
      const r = correr([oferta(1, 100000), oferta(2, 100100, avaliada(5)), oferta(3, 100200, avaliada(1))]);
      assert.equal(r.recomendada.id_loja, 2);
      assert.equal(r.recomendada.motivos[0], 'Mais 100 Kz, mas com avaliações de clientes');
    });
  });

  describe('proximidade', () => {
    const duas = [oferta(1, 100000, em('Viana')), oferta(2, 101000, em('Belas'))];

    test('anónimo: não conta; com município: conta', () => {
      assert.equal(escolhida(duas), 1);
      assert.equal(escolhida(duas, ''), 1);
      const r = correr(duas, ' BÉLAS ');
      assert.equal(r.recomendada.id_loja, 2);
      assert.deepEqual(r.recomendada.motivos, ['Mais 1.000 Kz, mas no teu município', 'Actualizado há 1 hora']);
      assert.deepEqual(correr(duas, 'Viana').recomendada.motivos.slice(0, 2), ['Preço mais baixo', 'Loja no teu município']);
    });

    test('"Luanda" posto por defeito nas lojas de scraping não é proximidade', () => {
      const r = correr([oferta(1, 100000, em('Viana')), oferta(2, 100100, em('Belas')), oferta(3, 100200)], 'Luanda');
      assert.equal(r.recomendada.id_loja, 1);
      assert.ok(!r.top.some((o) => o.motivos.includes('Loja no teu município')));
      // Com morada verdadeira, Luanda já conta
      assert.equal(escolhida([oferta(1, 100000, em('Viana')), oferta(2, 100100, em('Luanda'))], 'Luanda'), 2);
    });
  });
});
