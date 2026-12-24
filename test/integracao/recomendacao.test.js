/**
 * Top 3, listagem agrupada, optimizador e índices contra um MySQL de teste.
 *
 * APAGA e recria uma base própria (<TEST_DB_NAME>_top3), porque os ficheiros de
 * teste correm em paralelo. Salta se TEST_DB_PORT não estiver definido.
 */

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { temBD, arrancarApp, criarCliente } = require('../apoio/ambiente');

process.env.DB_NAME += '_top3';

describe('top 3 e listagem agrupada', { skip: !temBD && 'TEST_DB_PORT não definido' }, () => {
  let db, servidor, pedir, token, tokenApagado, cat, lista, inicializar;
  const loja = {}, produto = {}, avisos = [];
  const inserir = async (sql, p) => (await db.query(sql, p))[0].insertId;
  const vender = (idProduto, codigo, preco, { stock = 1, horas = 1, cor = null } = {}) => inserir(
    'INSERT INTO Produto_Loja (id_produto, id_loja, preco, quantidade, cor, data_atualizacao) VALUES (?, ?, ?, ?, ?, DATE_SUB(NOW(), INTERVAL ? HOUR))',
    [idProduto, loja[codigo], preco, stock, cor, horas]);
  const comparar = async (nome, tk) => {
    const r = await pedir('GET', `/products/${produto[nome]}/compare`, { token: tk });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    return r.corpo.data;
  };
  const agrupar = async (consulta = '') => (await pedir('GET', `/store-products/grouped${consulta}`)).corpo;

  before(async () => {
    assert.match(process.env.DB_NAME, /_top3$/);
    const c = await require('mysql2/promise').createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASS,
    });
    await c.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
    await c.query(`CREATE DATABASE \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4`);
    await c.end();
    db = require('../../src/config/db');
    ({ initializeDatabaseSchema: inicializar } = require('../../src/config/initDatabase'));
    await inicializar();
    const app = await arrancarApp();
    servidor = app.servidor;
    pedir = criarCliente(app.base);

    cat = await inserir("INSERT INTO Categoria (nome) VALUES ('Telemóveis de teste')");
    for (const [codigo, municipio] of [['a', 'Viana'], ['b', 'Belas'], ['c', 'Cacuaco'], ['d', 'Viana'], ['x', 'Viana']]) {
      loja[codigo] = await inserir("INSERT INTO Loja (codigo, nome, municipio, endereco) VALUES (?, ?, ?, 'Rua 1')", [`t-${codigo}`, `Loja ${codigo}`, municipio]);
    }
    await db.query('UPDATE Loja SET deleted_at = NOW() WHERE id = ?', [loja.x]);
    for (const nome of ['1 comum', '2 esgotado barato', '3 esgotado', '4 uma loja', '5 sem ofertas', '6 loja removida']) {
      produto[nome] = await inserir("INSERT INTO Produto (nome, marca, id_categoria) VALUES (?, 'M', ?)", [nome, cat]);
    }
    await vender(produto['1 comum'], 'a', 100000, { stock: 99999, cor: 'Preto' });
    await vender(produto['1 comum'], 'b', 101000);
    await vender(produto['1 comum'], 'c', 105000);
    await vender(produto['1 comum'], 'd', 110000);
    await vender(produto['1 comum'], 'x', 1);
    await vender(produto['2 esgotado barato'], 'a', 50, { stock: 0 });
    await vender(produto['2 esgotado barato'], 'b', 90);
    await vender(produto['2 esgotado barato'], 'c', 80, { horas: 72 });
    await vender(produto['3 esgotado'], 'a', 70, { stock: 0, horas: 100 });
    await vender(produto['3 esgotado'], 'b', 75, { stock: 0, horas: 2 });
    await vender(produto['4 uma loja'], 'a', 40);
    await vender(produto['6 loja removida'], 'x', 40);

    const { signToken: assinar } = require('../../src/config/jwt');
    const utilizador = (n, preferencial) => inserir(
      "INSERT INTO Utilizador (p_nome, u_nome, rua, municipio, municipio_preferencial, email, data_nascimento, palavra_passe, genero) VALUES ('T', 'T', 'r', 'Viana', ?, ?, '2000-01-01', 'x', 'outro')",
      [preferencial, `${n}@teste.ao`]);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await utilizador(`u${i}`, 'Belas'));
    token = assinar({ id: ids[0], email: 'u0@teste.ao', role: 'user' });
    tokenApagado = assinar({ id: ids[2], email: 'u2@teste.ao', role: 'user' });
    await db.query('UPDATE Utilizador SET deleted_at = NOW() WHERE id = ?', [ids[2]]);
    for (const [i, nota] of [4, 5, 5].entries()) {
      await inserir('INSERT INTO Avaliacao_Loja (id_utilizador, id_loja, nota) VALUES (?, ?, ?)', [ids[i], loja.a, nota]);
    }
    await inserir('INSERT INTO Avaliacao_Loja (id_utilizador, id_loja, nota, deleted_at) VALUES (?, ?, 1, NOW())', [ids[0], loja.b]);
    lista = await inserir("INSERT INTO Lista_compras (nome, id_cliente) VALUES ('l', ?)", [ids[0]]);
    for (const nome of ['1 comum', '2 esgotado barato', '3 esgotado']) {
      await inserir('INSERT INTO Lista_compras_Produto (id_lista, id_produto) VALUES (?, ?)', [lista, produto[nome]]);
    }
  });
  after(async () => {
    servidor?.closeAllConnections();
    servidor?.close();
    await db?.end();
  });

  test('favoritos: preço e lojas só com stock; esgotado mostra o último preço', async () => {
    const nomes = ['1 comum', '2 esgotado barato', '3 esgotado', '5 sem ofertas'];
    for (const nome of nomes) await inserir('INSERT INTO Favorito (id_utilizador, id_produto) SELECT MIN(id), ? FROM Utilizador WHERE email = \'u0@teste.ao\'', [produto[nome]]);
    const r = await pedir('GET', '/favorites', { token });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    const ver = (nome) => {
      const f = r.corpo.data.find((x) => x.id_produto === produto[nome]);
      return [f.disponivel, f.preco_min, f.total_lojas];
    };
    assert.deepEqual(nomes.map(ver), [[true, 100000, 4], [true, 80, 2], [false, 70, 0], [false, null, 0]]);
  });

  test('compare: campos novos sem perder os antigos', async () => {
    const d = await comparar('1 comum');
    assert.deepEqual([d.total_ofertas, d.total_elegiveis, d.top_ofertas.length], [4, 4, 3]);
    assert.deepEqual(d.top_ofertas.map((o) => o.recomendada), [true, false, false]);
    const [o] = d.ofertas;
    for (const campo of ['id_produto_loja', 'id_loja', 'loja_nome', 'municipio', 'preco', 'quantidade', 'produto_url', 'imagem', 'updated_at', 'disponivel', 'melhor_preco']) {
      assert.ok(campo in o, campo);
    }
    assert.deepEqual([o.avaliacao_media, o.total_avaliacoes, o.desactualizada, o.cor], [4.67, 3, false, 'Preto']);
    assert.ok(o.data_atualizacao);
    // A avaliação removida da loja b não conta
    assert.deepEqual([d.ofertas[1].avaliacao_media, d.ofertas[1].total_avaliacoes], [null, 0]);
    assert.deepEqual([d.estatisticas.preco_min, d.estatisticas.preco_max, d.estatisticas.poupanca_absoluta, d.estatisticas.total_lojas], [100000, 110000, 10000, 4]);
    const [t] = d.top_ofertas;
    assert.equal(t.disponivel, true);
    assert.ok(!('quantidade' in t) && !('endereco' in t) && !('endereco' in o));
    assert.deepEqual(t.motivos, ['Preço mais baixo', 'Loja avaliada em 4,7 de 5 (3 avaliações)', 'Actualizado há 1 hora']);
  });

  test('compare: o município só conta com um token válido', async () => {
    const recomendada = async (tk) => (await comparar('1 comum', tk)).top_ofertas.find((o) => o.recomendada).id_loja;
    assert.equal(await recomendada(token), loja.b);
    assert.equal(await recomendada('invalido'), loja.a);
    assert.equal(await recomendada(tokenApagado), loja.a);
  });

  test('compare: uma oferta esgotada nunca é o melhor preço', async () => {
    const d = await comparar('2 esgotado barato');
    assert.deepEqual(d.ofertas.map((o) => [o.preco, o.disponivel, o.melhor_preco, o.desactualizada]),
      [[50, false, false, false], [80, true, true, true], [90, true, false, false]]);
    assert.deepEqual([d.estatisticas.preco_min, d.estatisticas.preco_max, d.estatisticas.total_lojas], [80, 90, 2]);
    assert.deepEqual([d.total_ofertas, d.total_elegiveis, d.top_ofertas.map((o) => o.preco)], [3, 1, [90]]);
    assert.equal(d.top_ofertas[0].recomendada, false);
  });

  test('compare: tudo esgotado e sem ofertas', async () => {
    const d = await comparar('3 esgotado');
    assert.deepEqual([d.top_ofertas, d.total_ofertas, d.total_elegiveis], [[], 2, 0]);
    assert.ok(d.ofertas.every((o) => !o.melhor_preco));
    assert.deepEqual([d.estatisticas.disponivel, d.estatisticas.preco_min, d.estatisticas.total_lojas, d.estatisticas.poupanca_absoluta], [false, 70, 0, 0]);
    const v = await comparar('5 sem ofertas');
    assert.deepEqual([v.ofertas, v.estatisticas, v.top_ofertas, v.total_ofertas, v.total_elegiveis], [[], null, [], 0, 0]);
    assert.equal((await pedir('GET', '/products/999999/compare')).status, 404);
  });

  test('grouped: preços e lojas só com stock; o esgotado vem assinalado', async () => {
    const corpo = await agrupar(`?categoria=${cat}`);
    assert.equal('paginacao' in corpo, false);
    const linhas = Object.fromEntries(corpo.data.map((p) => [p.nome, p]));
    assert.deepEqual(Object.keys(linhas), ['1 comum', '2 esgotado barato', '3 esgotado', '4 uma loja']);

    const comum = linhas['1 comum'];
    assert.deepEqual([comum.preco_min, comum.preco_max, comum.total_lojas, comum.disponivel, comum.ultimo_preco_conhecido], [100000, 110000, 4, true, null]);
    assert.deepEqual(comum.top_lojas, [
      { id_loja: loja.a, loja_nome: 'Loja a', preco: 100000 }, { id_loja: loja.b, loja_nome: 'Loja b', preco: 101000 }, { id_loja: loja.c, loja_nome: 'Loja c', preco: 105000 },
    ]);
    const parcial = linhas['2 esgotado barato'];
    assert.deepEqual([parcial.preco_min, parcial.total_lojas, parcial.top_lojas.map((l) => l.preco)], [80, 2, [80, 90]]);
    const esgotado = linhas['3 esgotado'];
    assert.deepEqual([esgotado.disponivel, esgotado.total_lojas, esgotado.top_lojas, esgotado.ultimo_preco_conhecido, esgotado.preco_min, esgotado.preco_max, esgotado.quantidade_total],
      [false, 0, [], 75, 75, 75, 0]);
  });

  test('grouped: paginação opcional', async () => {
    const nomes = (c) => c.data.map((p) => p.nome);
    const p1 = await agrupar(`?categoria=${cat}&limit=3`);
    const p2 = await agrupar(`?categoria=${cat}&limit=3&offset=3`);
    assert.deepEqual(p1.paginacao, { total: 4, limit: 3, offset: 0 });
    assert.deepEqual([...nomes(p1), ...nomes(p2)], nomes(await agrupar(`?categoria=${cat}`)));
    assert.deepEqual((await agrupar('?q=esgotado&limit=1')).paginacao, { total: 2, limit: 1, offset: 0 });
    assert.equal((await agrupar('?limit=100000')).paginacao.limit, 200);
    assert.equal((await agrupar('?offset=1')).paginacao.limit, 24);
    for (const mau of ['limit=0', 'limit=-1', 'limit=abc', 'limit=1;DROP', 'offset=-1', 'limit=', 'limit=1&limit=2']) {
      assert.equal((await pedir('GET', `/store-products/grouped?${mau}`)).status, 400, mau);
    }
  });

  test('grouped: ordenação numa lista fechada, igual com e sem paginação', async () => {
    const nomes = async (c) => (await agrupar(`?categoria=${cat}${c}`)).data.map((p) => p.nome[0]).join('');
    // 1: 100000-110000, 4 lojas; 2: 80-90, 2 lojas; 3: esgotado (último preço 75); 4: 40, 1 loja
    const esperado = { nome: '1234', 'preco-asc': '4213', 'preco-desc': '1243', lojas: '1243', poupanca: '1243' };
    for (const [ordem, resultado] of Object.entries(esperado)) {
      assert.equal(await nomes(`&ordem=${ordem}`), resultado, `${ordem} sem paginação`);
      const paginas = await Promise.all([0, 2].map((o) => nomes(`&ordem=${ordem}&limit=2&offset=${o}`)));
      assert.equal(paginas.join(''), resultado, `${ordem} paginado`);
    }
    assert.deepEqual(Object.keys(esperado), [...require('../../src/models/priceComparisonModel').ORDENS_VALIDAS]);
    for (const mau of ['ordem=', 'ordem=id', 'ordem=constructor', 'ordem=nome;DROP', 'ordem=nome&ordem=lojas']) {
      assert.equal((await pedir('GET', `/store-products/grouped?${mau}`)).status, 400, mau);
    }
  });

  test('o optimizador de listas ignora ofertas esgotadas e antigas', async () => {
    const r = (await pedir('GET', `/shopping-lists/${lista}/optimizar`, { token })).corpo.data;
    // O de 50 está esgotado e o de 80 tem 72 horas: há um confirmado a 90
    assert.deepEqual(r.itens.map((i) => [i.produto_nome, i.preco_mais_barato, i.loja_mais_barata, i.desactualizada]).sort(),
      [['1 comum', 100000, 'Loja a', false], ['2 esgotado barato', 90, 'Loja b', false]]);
    assert.deepEqual(r.itens_indisponiveis, [{ id_produto: produto['3 esgotado'], produto_nome: '3 esgotado' }]);
    // Os dois totais comparam os mesmos produtos: o esgotado fica fora de ambos
    assert.deepEqual(r.total_por_loja_unica.map((l) => [l.loja_nome, l.total, l.itens.length]), [['Loja b', 101090, 2]]);
    assert.deepEqual([r.total_otimizado, r.poupanca_estimativa], [100090, 1000]);
  });

  test('o optimizador usa e assinala preços antigos só quando não há outros', async () => {
    const antigo = await inserir("INSERT INTO Produto (nome, marca, id_categoria) VALUES ('7 antigo', 'M', ?)", [cat]);
    await vender(antigo, 'a', 10.1, { horas: 72 });
    await vender(antigo, 'c', 20, { horas: 60 });
    const [[{ dono }]] = await db.query('SELECT id_cliente AS dono FROM Lista_compras WHERE id = ?', [lista]);
    const outra = await inserir("INSERT INTO Lista_compras (nome, id_cliente) VALUES ('antiga', ?)", [dono]);
    const optimizar = async () => (await pedir('GET', `/shopping-lists/${outra}/optimizar`, { token })).corpo.data;

    assert.deepEqual(await optimizar(), {
      itens: [], itens_indisponiveis: [], total_otimizado: 0, total_por_loja_unica: [], poupanca_estimativa: null,
    });
    for (const id of [antigo, produto['4 uma loja']]) {
      await inserir('INSERT INTO Lista_compras_Produto (id_lista, id_produto) VALUES (?, ?)', [outra, id]);
    }
    const r = await optimizar();
    assert.deepEqual(r.itens.map((i) => [i.preco, i.desactualizada]).sort((x, y) => x[0] - y[0]), [[10.1, true], [40, false]]);
    assert.deepEqual([r.total_otimizado, r.poupanca_estimativa, r.total_por_loja_unica.length], [50.1, 0, 1]);
  });

  test('notificações e descidas de preço não usam ofertas esgotadas', async () => {
    const [[{ id }]] = await db.query("SELECT id FROM Utilizador WHERE email = 'u0@teste.ao'");
    const favorito = (nome, preco) => db.query(
      'INSERT INTO Favorito (id_utilizador, id_produto, preco_no_momento) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE preco_no_momento = VALUES(preco_no_momento)',
      [id, produto[nome], preco]);
    await favorito('1 comum', 120000);          // desceu para 100000; a 1 só numa loja removida
    await favorito('2 esgotado barato', 70);    // só esgotado (50) está abaixo
    await favorito('3 esgotado', 90);           // 70 e 75, esgotados
    for (const nome of ['2 esgotado barato', '3 esgotado']) {
      await db.query('INSERT INTO Alerta_Preco (id_utilizador, id_produto, preco_alvo, notificado_em) VALUES (?, ?, 95, NOW()) ON DUPLICATE KEY UPDATE notificado_em = NOW()', [id, produto[nome]]);
    }
    const r = (await pedir('GET', '/notifications', { token })).corpo.data;
    assert.deepEqual(r.favoritos.map((f) => [f.nome, f.preco_min_actual]), [['1 comum', 100000]]);
    assert.deepEqual(Object.fromEntries(r.alertas.map((a) => [a.produto_nome, a.preco_min_actual])),
      { '2 esgotado barato': 80, '3 esgotado': null });
    await db.query('DELETE FROM Alerta_Preco WHERE id_utilizador = ?', [id]);
  });

  test('favoritar guarda o preço em stock; repetir não duplica', async () => {
    const [[{ id }]] = await db.query("SELECT id FROM Utilizador WHERE email = 'u0@teste.ao'");
    await db.query('DELETE FROM Favorito WHERE id_utilizador = ?', [id]);
    for (const [nome, esperado] of [['2 esgotado barato', 80], ['3 esgotado', null]]) {
      const corpo = { id_produto: produto[nome] };
      assert.equal((await pedir('POST', '/favorites', { token, corpo })).status, 201);
      assert.ok((await pedir('POST', '/favorites', { token, corpo })).status < 300);
      const [linhas] = await db.query('SELECT preco_no_momento AS p FROM Favorito WHERE id_utilizador = ? AND id_produto = ?', [id, produto[nome]]);
      assert.deepEqual(linhas.map(({ p }) => (p == null ? null : Number(p))), [esperado]);
    }
  });

  test('um alerta não é atingido por um preço esgotado', async () => {
    await pedir('POST', '/price-alerts', { token, corpo: { id_produto: produto['3 esgotado'], preco_alvo: 1000 } });
    const r = await pedir('GET', '/price-alerts', { token });
    const [alerta] = r.corpo.data;
    assert.deepEqual([alerta.preco_atual, alerta.atingido], [null, false]);
  });

  test('editar o preço de uma oferta torna-a actual', async () => {
    const modelo = require('../../src/models/storeProductModel');
    const id = await vender(produto['5 sem ofertas'], 'a', 10, { horas: 72 });
    assert.equal((await comparar('5 sem ofertas')).total_elegiveis, 0);
    await modelo.update(id, { preco: 12 });
    assert.equal((await comparar('5 sem ofertas')).total_elegiveis, 1);
    await db.query('DELETE FROM Produto_Loja WHERE id = ?', [id]);
  });

  test('os arranques seguintes não criam índices repetidos e avisam dos antigos', async (t) => {
    const indices = async () => (await db.query(
      "SELECT TABLE_NAME AS t, INDEX_NAME AS i, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND NON_UNIQUE = 0 AND INDEX_NAME <> 'PRIMARY' GROUP BY t, i ORDER BY t, i"))[0];
    const antes = await indices();
    const unicos = new Set(antes.map((x) => `${x.t}.${x.c}`));
    assert.equal(unicos.size, antes.length, 'o primeiro arranque já criou repetidos');
    for (const u of ['Categoria.nome', 'Loja.nif', 'Loja.codigo', 'Produto_Loja.id_produto,id_loja']) assert.ok(unicos.has(u), u);

    t.mock.method(console, 'warn', (m) => avisos.push(m));
    await inicializar();
    assert.deepEqual(await indices(), antes);
    assert.deepEqual(avisos, []);

    await db.query('ALTER TABLE Loja ADD UNIQUE (codigo), ADD UNIQUE (codigo)');
    await inicializar();
    assert.equal((await indices()).length, antes.length + 2, 'não apaga nem acrescenta');
    assert.equal(avisos.length, 1);
    const comando = avisos[0].match(/ALTER TABLE.*;/)[0];
    await db.query(comando);
    assert.deepEqual(await indices(), antes, 'o comando sugerido deixa só o original');
  });
});
