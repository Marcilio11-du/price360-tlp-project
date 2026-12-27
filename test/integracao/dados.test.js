/**
 * Escrita na BD: schema, upsert, limpeza, pipeline e junção de duplicados.
 *
 * APAGA e recria a base de dados indicada. Salta se TEST_DB_PORT não estiver
 * definido. Usa uma base própria (TEST_DB_NAME_DADOS, por defeito
 * "xe_preco_teste_dados") porque os ficheiros de teste correm em paralelo.
 */

const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const temBD = Boolean(process.env.TEST_DB_PORT);
Object.assign(process.env, {
  DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
  DB_PORT: process.env.TEST_DB_PORT || '1',
  DB_USER: process.env.TEST_DB_USER || 'root',
  DB_PASS: process.env.TEST_DB_PASS ?? 'teste',
  DB_NAME: process.env.TEST_DB_NAME_DADOS || 'xe_preco_teste_dados',
  LOG_DIR: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'xe-logs-')),
});

describe('dados', { skip: !temBD && 'TEST_DB_PORT não definido' }, () => {
  let db, DatabaseUpsert, ScraperPipeline, inicializar, erros;

  const oferta = (extra) => ({
    storeCode: 'ncr', name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Preto', marca: 'SAMSUNG', referencia: 'SM-A175FZKNAFB',
    price: 295990, currency: 'AOA', quantidade: 10, url: 'https://ncr/a17-preto', categoria: '/Smartphones/', ...extra,
  });
  const naBuitanda = (extra) => oferta({
    storeCode: 'buitanda', name: 'Samsung Galaxy A17 LTE Dual SIM 4GB RAM + 128GB – Preto', referencia: 'SM-A175FZKNAFA',
    price: 311287.12, url: 'https://buitanda/a17', categoria: 'Samsung', ...extra,
  });
  const linhas = async (sql, p) => (await db.query(sql, p))[0];
  const ofertas = () => linhas('SELECT pl.*, l.codigo FROM Produto_Loja pl JOIN Loja l ON l.id = pl.id_loja ORDER BY pl.id');

  before(async () => {
    assert.match(process.env.DB_NAME, /teste|^xe_f\d/, 'esta BD vai ser apagada: o nome tem de ser de teste');
    const c = await require('mysql2/promise').createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASS,
    });
    await c.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
    await c.query(`CREATE DATABASE \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4`);
    await c.end();
    db = require('../../src/config/db');
    ({ initializeDatabaseSchema: inicializar } = require('../../src/config/initDatabase'));
    DatabaseUpsert = require('../../src/scrapers/pipeline/DatabaseUpsert');
    ScraperPipeline = require('../../src/scrapers/pipeline/ScraperPipeline');
    erros = require('../../src/scrapers/base/erros');
    await inicializar();
  });
  after(async () => { await db?.end(); });

  beforeEach(async () => {
    for (const t of ['Favorito', 'Alerta_Preco', 'Lista_compras_Produto', 'Lista_compras', 'Historico_Preco', 'Produto_Loja', 'Produto', 'Utilizador']) {
      await db.query(`DELETE FROM ${t}`);
    }
    DatabaseUpsert.clearCache();
  });

  test('o schema inicializa outra vez sem erro e normaliza a moeda antiga', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    await db.query("UPDATE Produto_Loja SET moeda = 'AKZ', updated_at = '2026-01-01'");
    await inicializar();
    const [o] = await ofertas();
    assert.equal(o.moeda, 'AOA');
    assert.equal(o.updated_at.getFullYear(), 2026);
    assert.equal(o.updated_at.getMonth(), 0);
  });

  test('o mesmo telemóvel em duas lojas fica num só produto', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    DatabaseUpsert.clearCache();
    await DatabaseUpsert.upsertBatch([naBuitanda()]);
    const produtos = await linhas('SELECT p.*, c.nome AS categoria FROM Produto p JOIN Categoria c ON c.id = p.id_categoria');
    assert.equal(produtos.length, 1);
    assert.deepEqual([produtos[0].nome, produtos[0].marca, produtos[0].categoria], ['Smartphone Galaxy A17 DS 4G 4GB 128GB', 'Samsung', 'Telemóveis']);
    const [a, b] = await ofertas();
    assert.deepEqual([a.codigo, a.cor, a.referencia, a.nome_origem], ['ncr', 'Preto', 'SM-A175FZKNAFB', oferta().name]);
    assert.equal(b.codigo, 'buitanda');
  });

  test('duas lojas ao mesmo tempo não criam o produto duas vezes', async () => {
    await Promise.all([DatabaseUpsert.upsertBatch([oferta()]), DatabaseUpsert.upsertBatch([naBuitanda()])]);
    assert.equal((await linhas('SELECT id FROM Produto')).length, 1);
  });

  test('entre cores da mesma loja fica a mais barata em stock', async () => {
    const stats = await DatabaseUpsert.upsertBatch([
      oferta(),
      oferta({ name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Azul', price: 280000, url: 'https://ncr/a17-azul' }),
      oferta({ name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Cinzento', price: 200000, quantidade: 0, url: 'https://ncr/a17-cinza' }),
    ]);
    assert.deepEqual([stats.inserts, stats.variantes, stats.errors], [1, 2, 0]);
    const [o] = await ofertas();
    assert.deepEqual([Number(o.preco), o.cor, o.quantidade], [280000, 'Azul', 10]);
  });

  test('quando a cor escolhida esgota, passa para a outra', async () => {
    const azul = { name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Azul', price: 280000, url: 'https://ncr/a17-azul' };
    await DatabaseUpsert.upsertBatch([oferta(), oferta(azul)]);
    await DatabaseUpsert.upsertBatch([oferta(), oferta({ ...azul, quantidade: 0 })]);
    const [o] = await ofertas();
    assert.deepEqual([Number(o.preco), o.cor], [295990, 'Preto']);
  });

  test('uma cor esgotada não esconde outra que ficou em stock e não foi vista', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    await DatabaseUpsert.upsertBatch([oferta({ name: 'Smartphone Galaxy A17 DS 4G 4GB 128GB Azul', url: 'https://ncr/a17-azul', quantidade: 0 })]);
    const [o] = await ofertas();
    assert.deepEqual([o.cor, o.quantidade], ['Preto', 10]);
  });

  test('esgotado grava 0; sem preço mantém o último preço', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    await DatabaseUpsert.upsertBatch([oferta({ quantidade: 0, price: 290000 })]);
    let [o] = await ofertas();
    assert.deepEqual([Number(o.preco), o.quantidade], [290000, 0]);
    await DatabaseUpsert.upsertBatch([oferta()]);
    await DatabaseUpsert.upsertBatch([oferta({ quantidade: 0, price: null })]);
    [o] = await ofertas();
    assert.deepEqual([Number(o.preco), o.quantidade], [295990, 0]);
  });

  test('sem preço não cria produtos nem ofertas', async () => {
    const r = await DatabaseUpsert.upsertBatch([oferta({ price: null, quantidade: 0 })]);
    assert.deepEqual([r.skips, r.errors], [1, 0]);
    await DatabaseUpsert.upsertBatch([naBuitanda()]);
    const r2 = await DatabaseUpsert.upsertBatch([oferta({ price: null, quantidade: 0 })]);
    assert.deepEqual([r2.skips, r2.errors], [1, 0]);
    assert.equal((await ofertas()).length, 1);
  });

  test('a limpeza esconde em vez de apagar e o upsert restaura a mesma linha', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    await db.query('UPDATE Produto_Loja SET data_atualizacao = DATE_SUB(NOW(), INTERVAL 40 DAY)');
    assert.equal((await DatabaseUpsert.cleanOldData(30)).affectedRows, 1);
    const [antes] = await ofertas();
    assert.ok(antes.deleted_at);
    assert.equal((await linhas('SELECT * FROM Historico_Preco')).length, 1);

    const r = await DatabaseUpsert.upsertBatch([oferta({ price: 300000 })]);
    assert.deepEqual([r.updates, r.errors], [1, 0]);
    const depois = await ofertas();
    assert.equal(depois.length, 1);
    assert.deepEqual([depois[0].id, depois[0].deleted_at, Number(depois[0].preco)], [antes.id, null, 300000]);
    assert.ok(depois[0].restored_at);
    assert.equal((await linhas('SELECT * FROM Historico_Preco')).length, 2);
  });

  test('criar pela API uma oferta escondida reactiva-a', async () => {
    await DatabaseUpsert.upsertBatch([oferta()]);
    const [o] = await ofertas();
    await db.query('UPDATE Produto_Loja SET deleted_at = NOW()');
    const id = await require('../../src/models/storeProductModel').create({ id_produto: o.id_produto, id_loja: o.id_loja, quantidade: 2, preco: 5 });
    const [n] = await ofertas();
    assert.deepEqual([id, n.quantidade, Number(n.preco), n.deleted_at], [o.id, 2, 5, null]);
  });

  test('corrige a marca improvisada e a categoria da loja de produtos antigos', async () => {
    const [c] = await db.query("INSERT INTO Categoria (nome, description) VALUES ('Samsung', 'Categoria criada automaticamente pelo scraper')");
    await db.query("INSERT INTO Produto (nome, marca, id_categoria) VALUES (?, 'Smartphone Galaxy', ?)", [oferta().name, c.insertId]);
    await DatabaseUpsert.upsertBatch([oferta()]);
    const [p, ...resto] = await linhas('SELECT p.marca, c.nome FROM Produto p JOIN Categoria c ON c.id = p.id_categoria');
    assert.deepEqual([p.marca, p.nome, resto.length], ['Samsung', 'Telemóveis', 0]);
  });

  test('pipeline: uma loja bloqueada e outra a falhar não afectam a terceira', async () => {
    await DatabaseUpsert.upsertBatch([naBuitanda()]);
    const pedidos = { bloqueada: 0, falha: 0 };
    const lojas = {
      ncr: { searchProduct: async (t) => (t === 'a' ? [oferta()] : []) },
      buitanda: { searchProduct: async () => { pedidos.bloqueada++; throw new erros.LojaBloqueadaError('B', '403'); } },
      outra: { searchProduct: async () => { pedidos.falha++; throw new erros.FalhaLojaError('O', 'timeout'); } },
    };
    const stats = await new ScraperPipeline({
      pausaEntreTermos: 0, obterLojas: () => Object.keys(lojas).map((codigo) => ({ codigo, nome: codigo })), criarScraper: (c) => lojas[c],
    }).execute(['a', 'b', 'c', 'd', 'e']);

    assert.deepEqual(Object.values(stats.scrapers).map((s) => s.estado), ['concluida', 'bloqueada', 'falhou']);
    assert.deepEqual([stats.processed, stats.failed, stats.totalInserts, stats.totalUpdates, stats.totalErrors], [1, 2, 1, 0, 0]);
    assert.deepEqual(pedidos, { bloqueada: 1, falha: 3 });
    for (const s of Object.values(stats.scrapers)) assert.equal(typeof s.upsertStats.inserts + typeof s.produtosColetados, 'numbernumber');
    const b = (await ofertas()).find((o) => o.codigo === 'buitanda');
    assert.deepEqual([b.quantidade, b.deleted_at], [10, null]);
  });

  describe('pipeline por catálogo', () => {
    const artigo = (i) => oferta({ name: `Rato Genius modelo NX70${i}0`, marca: 'Genius', referencia: `3103001${i}400`, url: `https://ncr/${i}` });
    /** Cada secção é uma lista de lotes; um erro no meio é lançado nesse ponto. */
    const loja = (seccoes, extra) => ({
      modo: 'catalogo',
      seccoes: seccoes.map((lotes, i) => ({ nome: `s${i}`, lotes })),
      async *recolherSeccao({ lotes }) {
        for (const lote of lotes) { if (lote instanceof Error) throw lote; yield lote; }
      },
      searchProduct: () => assert.fail('no modo catálogo não se pesquisa'),
      ...extra,
    });
    const executar = async (scraper) => (await new ScraperPipeline({
      pausaEntreTermos: 0, obterLojas: () => [{ codigo: 'ncr', nome: 'ncr' }], criarScraper: () => scraper,
    }).execute(['ignorado'])).scrapers.ncr;
    const quantidades = async () => (await ofertas()).map((o) => o.quantidade);

    test('grava os lotes anteriores a um bloqueio ou a uma falha', async () => {
      const r = await executar(loja([[[artigo(1)], [artigo(2)], new erros.LojaBloqueadaError('ncr', 'x')], [[artigo(3)]]]));
      assert.deepEqual([r.estado, r.produtosColetados, r.upsertStats.inserts, r.termosFalhados], ['bloqueada', 2, 2, ['s0']]);

      const falha = new erros.FalhaLojaError('ncr', 'x');
      const f = await executar(loja([[[artigo(4)], falha], [falha], [falha], [[artigo(5)]]]));
      assert.deepEqual([f.estado, f.upsertStats.inserts], ['falhou', 1]);
      assert.equal((await ofertas()).length, 3);
    });

    test('só um catálogo inteiro marca como esgotado o que desapareceu', async () => {
      const todos = [1, 2, 3, 4].map(artigo);
      await executar(loja([[todos]]));
      await executar(loja([[todos.slice(0, 3)]], { catalogoIncompleto: true }));
      assert.deepEqual(await quantidades(), [10, 10, 10, 10]);
      await executar(loja([[todos.slice(0, 3)], [new erros.FalhaLojaError('ncr', 'x')]]));
      assert.deepEqual(await quantidades(), [10, 10, 10, 10]);

      const r = await executar(loja([[todos.slice(0, 3)]]));
      assert.equal(r.desaparecidas, 1);
      assert.deepEqual(await quantidades(), [10, 10, 10, 0]);
    });

    test('se faltar grande parte do catálogo, desconfia-se da leitura e nada muda', async () => {
      await executar(loja([[[1, 2, 3, 4].map(artigo)]]));
      const r = await executar(loja([[[artigo(1)]]]));
      assert.equal(r.desaparecidas, 0);
      assert.deepEqual(await quantidades(), [10, 10, 10, 10]);
    });
  });

  test('pipeline: uma loja lenta não atrasa as que esperam vez', async () => {
    let soltar;
    const lenta = new Promise((ok) => { soltar = ok; });
    const feitas = [];
    const codigos = ['ncr', 'buitanda', 'bestmarket'];
    const execucao = new ScraperPipeline({
      parallelLimit: 2, pausaEntreTermos: 0, obterLojas: () => codigos.map((codigo) => ({ codigo, nome: codigo })),
      criarScraper: (codigo) => ({ searchProduct: async () => {
        if (codigo === 'ncr') await lenta;
        feitas.push(codigo);
        if (codigo === 'bestmarket') soltar();
        return [];
      } }),
    }).execute(['a']);
    const { scrapers } = await execucao;
    assert.deepEqual(feitas, ['buitanda', 'bestmarket', 'ncr']);
    assert.deepEqual(Object.keys(scrapers), codigos);
  });

  describe('junção de duplicados', () => {
    let ids, u1, u2, lista;
    const { fundirDuplicados } = temBD ? require('../../scripts/mergeDuplicateProducts') : {};
    const fundir = (aplicar) => fundirDuplicados({ aplicar, log: () => {} });
    const fotografia = async () => JSON.stringify(await Promise.all(
      ['Produto', 'Produto_Loja', 'Favorito', 'Alerta_Preco', 'Lista_compras_Produto', 'Historico_Preco'].map((t) => linhas(`SELECT * FROM ${t} ORDER BY id`))));

    beforeEach(async () => {
      const [[cat]] = await db.query('SELECT id FROM Categoria LIMIT 1');
      const [[ncr]] = await db.query("SELECT id FROM Loja WHERE codigo = 'ncr'");
      const [[bui]] = await db.query("SELECT id FROM Loja WHERE codigo = 'buitanda'");
      const inserir = async (sql, p) => (await db.query(sql, p))[0].insertId;
      const produto = (nome, marca) => inserir('INSERT INTO Produto (nome, marca, id_categoria) VALUES (?, ?, ?)', [nome, marca, cat.id]);
      const vender = async (idProduto, idLoja, preco, quantidade = 1) => {
        const id = await inserir('INSERT INTO Produto_Loja (id_produto, id_loja, preco, quantidade, data_atualizacao) VALUES (?, ?, ?, ?, NOW())', [idProduto, idLoja, preco, quantidade]);
        await db.query('INSERT INTO Historico_Preco (id_produto_loja, preco) VALUES (?, ?)', [id, preco]);
      };
      const utilizador = (n) => inserir(
        "INSERT INTO Utilizador (p_nome, u_nome, rua, municipio, email, data_nascimento, palavra_passe, genero) VALUES ('T', 'T', 'r', 'm', ?, '2000-01-01', 'x', 'outro')", [`${n}@teste.ao`]);

      ids = {
        preto: await produto('Smartphone Galaxy A17 DS 4G 4GB 128GB Preto', 'Smartphone Galaxy'),
        azul: await produto('Smartphone Galaxy A17 DS 4G 4GB 128GB Azul', 'Smartphone Galaxy'),
        bui: await produto('Samsung Galaxy A17 LTE Dual SIM 4GB RAM + 128GB – Preto', 'Samsung Galaxy'),
        cincoG: await produto('Smartphone Galaxy A17 5G 4GB 128GB Preto', 'Smartphone Galaxy'),
      };
      await vender(ids.preto, ncr.id, 300000);
      await vender(ids.azul, ncr.id, 280000);
      await vender(ids.bui, bui.id, 311000);
      await vender(ids.cincoG, ncr.id, 338990);
      [u1, u2] = [await utilizador('a'), await utilizador('b')];
      await db.query('INSERT INTO Favorito (id_utilizador, id_produto) VALUES ?', [[[u1, ids.preto], [u1, ids.bui], [u2, ids.azul], [u2, ids.bui]]]);
      await db.query('INSERT INTO Alerta_Preco (id_utilizador, id_produto, preco_alvo, ativo) VALUES ?',
        [[[u1, ids.preto, 100, 1], [u1, ids.bui, 200, 1], [u2, ids.azul, 150, 1]]]);
      lista = await inserir("INSERT INTO Lista_compras (nome, id_cliente) VALUES ('l', ?)", [u1]);
      await db.query('INSERT INTO Lista_compras_Produto (id_lista, id_produto) VALUES ?', [[[lista, ids.preto], [lista, ids.bui]]]);
    });

    test('por defeito só simula', async () => {
      const antes = await fotografia();
      const r = await fundirDuplicados({ log: () => {} });
      assert.deepEqual([r.grupos, r.produtosFundidos, r.aplicado], [1, 2, false]);
      assert.equal(await fotografia(), antes);
    });

    test('aplica sem perder favoritos, alertas, listas nem histórico', async () => {
      const r = await fundir(true);
      assert.deepEqual([r.grupos, r.produtosFundidos], [1, 2]);

      const activos = await linhas('SELECT id FROM Produto WHERE deleted_at IS NULL ORDER BY id');
      assert.deepEqual(activos.map((p) => p.id), [ids.preto, ids.cincoG]);

      const doCanonico = await linhas('SELECT l.codigo, pl.preco FROM Produto_Loja pl JOIN Loja l ON l.id = pl.id_loja WHERE id_produto = ? AND pl.deleted_at IS NULL ORDER BY l.codigo', [ids.preto]);
      assert.deepEqual(doCanonico.map((o) => [o.codigo, Number(o.preco)]), [['buitanda', 311000], ['ncr', 280000]]);

      const favoritos = await linhas('SELECT id_utilizador, id_produto FROM Favorito ORDER BY id_utilizador');
      assert.deepEqual(favoritos, [{ id_utilizador: u1, id_produto: ids.preto }, { id_utilizador: u2, id_produto: ids.preto }]);

      const alertas = await linhas('SELECT id_utilizador, id_produto, preco_alvo FROM Alerta_Preco ORDER BY id_utilizador');
      assert.deepEqual(alertas.map((a) => [a.id_utilizador, a.id_produto, Number(a.preco_alvo)]), [[u1, ids.preto, 200], [u2, ids.preto, 150]]);

      const itens = await linhas('SELECT id_produto FROM Lista_compras_Produto WHERE deleted_at IS NULL');
      assert.deepEqual(itens, [{ id_produto: ids.preto }]);

      const historico = await linhas('SELECT hp.preco FROM Historico_Preco hp JOIN Produto_Loja pl ON pl.id = hp.id_produto_loja WHERE pl.id_produto = ? ORDER BY hp.preco', [ids.preto]);
      assert.deepEqual(historico.map((h) => Number(h.preco)), [280000, 300000, 311000]);

      assert.equal((await fundir(true)).grupos, 0, 'a segunda passagem não encontra nada');
    });

    test('se algo falha a meio, nada muda', async () => {
      const antes = await fotografia();
      await db.query('CREATE TRIGGER falhar BEFORE UPDATE ON Produto FOR EACH ROW SIGNAL SQLSTATE \'45000\' SET MESSAGE_TEXT = \'x\'');
      try { await assert.rejects(fundir(true)); } finally { await db.query('DROP TRIGGER falhar'); }
      assert.equal(await fotografia(), antes);
    });
  });
});
