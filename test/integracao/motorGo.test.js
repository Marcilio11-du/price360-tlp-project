/**
 * Contrato com o motor Go: pedido, espera, importação e comparação. O motor é
 * simulado escrevendo nas duas tabelas, que é tudo o que ele faz.
 *
 * APAGA e recria uma base própria (<TEST_DB_NAME>_motor). Salta se TEST_DB_PORT
 * não estiver definido.
 */

const { describe, test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { temBD, arrancarApp, criarCliente } = require('../apoio/ambiente');

process.env.DB_NAME += '_motor';
process.env.LOG_DIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'xe-logs-'));

describe('motor Go', { skip: !temBD && 'TEST_DB_PORT não definido' }, () => {
  let db, DatabaseUpsert, ExecucaoScraping, ImportadorOfertas, ScraperPipeline, inicializar;
  const linhas = async (sql, p) => (await db.query(sql, p))[0];
  const ofertas = () => linhas('SELECT pl.*, l.codigo FROM Produto_Loja pl JOIN Loja l ON l.id = pl.id_loja ORDER BY pl.link');
  const execucao = async (id) => (await linhas('SELECT * FROM Execucao_Scraping WHERE id = ?', [id]))[0];

  const bruta = (i, extra) => ({
    id_externo: `${i}`, nome: `Rato Genius modelo NX70${i}0`, marca: 'Genius', referencia: `3103001${i}400`, categoria_origem: 'Ratos',
    preco: '1000.50', em_stock: 1, quantidade: 7, url: `https://ncr/${i}`, imagem: 'https://ncr/i.jpg', ...extra,
  });
  const guardar = async (id, lista, loja = 'ncr') => {
    for (const o of lista) await db.query('INSERT INTO Oferta_Bruta SET ?', { id_execucao: id, loja_codigo: loja, ...o });
  };
  /** Uma execução do Go já terminada. */
  const recolhida = async (lista, extra = {}) => {
    const [{ insertId }] = await db.query('INSERT INTO Execucao_Scraping SET ?, terminada_em = NOW()',
      { loja_codigo: 'ncr', estado: 'concluida', catalogo_completo: 1, total_ofertas: lista.length, ...extra });
    await guardar(insertId, lista, extra.loja_codigo);
    return insertId;
  };
  const importar = (id) => { DatabaseUpsert.clearCache(); return ImportadorOfertas.importar(id); };

  before(async () => {
    assert.match(process.env.DB_NAME, /_motor$/);
    const c = await require('mysql2/promise').createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASS,
    });
    await c.query(`DROP DATABASE IF EXISTS \`${process.env.DB_NAME}\``);
    await c.query(`CREATE DATABASE \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4`);
    await c.end();
    db = require('../../src/config/db');
    ({ initializeDatabaseSchema: inicializar } = require('../../src/config/initDatabase'));
    DatabaseUpsert = require('../../src/scrapers/pipeline/DatabaseUpsert');
    ExecucaoScraping = require('../../src/scrapers/pipeline/ExecucaoScraping');
    ImportadorOfertas = require('../../src/scrapers/pipeline/ImportadorOfertas');
    ScraperPipeline = require('../../src/scrapers/pipeline/ScraperPipeline');
    await inicializar();
  });
  after(async () => { await db?.end(); });
  beforeEach(async () => {
    for (const t of ['Execucao_Scraping', 'Alerta_Preco', 'Historico_Preco', 'Produto_Loja', 'Produto']) await db.query(`DELETE FROM ${t}`);
    DatabaseUpsert.clearCache();
  });
  afterEach(() => { delete process.env.MOTOR_GO_LOJAS; delete process.env.MOTOR_GO_SOMBRA; });

  test('o schema inicializa outra vez sem perder execuções', async () => {
    const id = await recolhida([bruta(1)]);
    await inicializar();
    assert.equal((await execucao(id)).estado, 'concluida');
    assert.equal((await linhas('SELECT id FROM Oferta_Bruta')).length, 1);
  });

  describe('importação', () => {
    test('passa pelo upsert existente, com preço exacto e stock por saber = 1', async () => {
      const id = await recolhida([bruta(1), bruta(2, { quantidade: null }), bruta(3, { em_stock: 0, quantidade: 0 }), bruta(4, { preco: null, em_stock: 0 })]);
      const r = await importar(id);
      assert.deepEqual([r.importada, r.produtosColetados, r.rejeitadas, r.upsertStats.inserts, r.upsertStats.skips], [true, 4, 0, 3, 1]);
      assert.deepEqual((await ofertas()).map((o) => [o.preco, o.quantidade, o.moeda, o.codigo]),
        [['1000.50', 7, 'AOA', 'ncr'], ['1000.50', 1, 'AOA', 'ncr'], ['1000.50', 0, 'AOA', 'ncr']]);
      assert.ok((await execucao(id)).importada_em);
      assert.equal((await linhas('SELECT id FROM Oferta_Bruta WHERE processada_em IS NULL')).length, 0);
    });

    test('duas vezes não muda nada, em série ou ao mesmo tempo', async () => {
      const id = await recolhida([bruta(1), bruta(2)]);
      const juntas = await Promise.all([importar(id), importar(id), importar(id)]);
      assert.equal(juntas.filter((r) => r.importada).length, 1);
      const antes = JSON.stringify(await ofertas());
      assert.deepEqual(await importar(id), { importada: false, motivo: 'já foi importada' });
      assert.equal(JSON.stringify(await ofertas()), antes);
      assert.equal((await linhas('SELECT id FROM Historico_Preco')).length, 2);
      assert.equal((await linhas('SELECT id FROM Produto')).length, 2);
    });

    test('se o processo morrer a meio, repetir não duplica produtos nem histórico', async () => {
      const id = await recolhida([bruta(1), bruta(2), bruta(3)]);
      const original = DatabaseUpsert.esgotarDesaparecidas;
      DatabaseUpsert.esgotarDesaparecidas = async () => { throw new Error('processo morto'); };
      try { await assert.rejects(importar(id), /processo morto/); } finally { DatabaseUpsert.esgotarDesaparecidas = original; }
      assert.equal((await execucao(id)).importada_em, null);

      const r = await importar(id);
      assert.deepEqual([r.importada, r.upsertStats.inserts, r.upsertStats.updates], [true, 0, 3]);
      assert.deepEqual([(await linhas('SELECT id FROM Produto')).length, (await linhas('SELECT id FROM Historico_Preco')).length], [3, 3]);
    });

    test('rejeita o que não é aproveitável e diz porquê', async () => {
      const id = await recolhida([bruta(1), bruta(2, { moeda: 'USD' }), bruta(3, { url: 'javascript:alert(1)' }), bruta(4, { preco: '999999999.00' }),
        bruta(5, { nome: 'ab' }), bruta(6, { imagem: 'javascript:alert(1)' })]);
      const r = await importar(id);
      assert.deepEqual([r.produtosColetados, r.rejeitadas], [2, 4]);
      assert.deepEqual((await ofertas()).map((o) => [o.link, o.imagem]), [['https://ncr/1', 'https://ncr/i.jpg'], ['https://ncr/6', null]]);
      const motivos = await linhas('SELECT motivo_rejeicao m FROM Oferta_Bruta WHERE motivo_rejeicao IS NOT NULL ORDER BY id');
      assert.deepEqual(motivos.map((x) => x.m), ['Moeda não suportada: USD', 'Endereço inválido', 'Preço fora do limite: 999999999.00', 'Sem nome']);
    });

    test('só uma execução concluída com o catálogo completo esgota o que desapareceu', async () => {
      const todas = [1, 2, 3, 4].map((i) => bruta(i));
      const quantidades = async () => (await ofertas()).map((o) => o.quantidade);
      await importar(await recolhida(todas));
      for (const extra of [{ catalogo_completo: 0 }, { estado: 'falhou' }, { estado: 'bloqueada' }]) {
        const r = await importar(await recolhida(todas.slice(0, 3), extra));
        assert.deepEqual([r.importada, r.desaparecidas], [true, undefined]);
        assert.deepEqual(await quantidades(), [7, 7, 7, 7]);
      }
      // Faltar grande parte do catálogo é mais provável ser um erro de leitura
      assert.equal((await importar(await recolhida(todas.slice(0, 1)))).desaparecidas, 0);
      assert.deepEqual(await quantidades(), [7, 7, 7, 7]);

      assert.equal((await importar(await recolhida(todas.slice(0, 3)))).desaparecidas, 1);
      assert.deepEqual(await quantidades(), [7, 7, 7, 0]);
    });

    test('não importa sombra, execuções do Node, por terminar, antigas ou ultrapassadas', async () => {
      const casos = [
        [await recolhida([bruta(1)], { sombra: 1 }), /sombra/],
        [await recolhida([bruta(1)], { motor: 'node' }), /não é do motor Go/],
        [await recolhida([bruta(1)], { estado: 'em_curso' }), /ainda não terminou/],
        [999999, /não existe/],
      ];
      const antiga = await recolhida([bruta(1)]);
      await db.query('UPDATE Execucao_Scraping SET terminada_em = NOW() - INTERVAL 2 DAY WHERE id = ?', [antiga]);
      const anterior = await recolhida([bruta(1, { preco: '5.00' })]);
      assert.equal((await importar(await recolhida([bruta(1)]))).importada, true);
      casos.push([antiga, /há mais de/], [anterior, /mais recente/]);
      for (const [id, motivo] of casos) {
        const r = await importar(id);
        assert.equal(r.importada, false);
        assert.match(r.motivo, motivo);
      }
      assert.deepEqual((await ofertas()).map((o) => o.preco), ['1000.50']);
    });

    test('retirar a loja da lista basta para os seus dados não entrarem', async () => {
      await recolhida([bruta(1)]);
      assert.deepEqual(await ImportadorOfertas.importarPendentes(), []);
      process.env.MOTOR_GO_LOJAS = 'buitanda';
      assert.deepEqual(await ImportadorOfertas.importarPendentes(), []);
      process.env.MOTOR_GO_LOJAS = 'ncr';
      assert.equal((await ImportadorOfertas.importarPendentes()).length, 1);
      assert.deepEqual(await ImportadorOfertas.importarPendentes(), []);
    });

    test('avisa quando a loja traz menos de metade do normal', async () => {
      await recolhida([], { total_ofertas: 100 });
      const id = await recolhida([]);
      assert.deepEqual([await ImportadorOfertas.avisarQuebra(id, 'ncr', 49), await ImportadorOfertas.avisarQuebra(id, 'ncr', 50)], [true, false]);
    });
  });

  describe('pipeline', () => {
    const tempos = { inicio: 300, maximo: 5000, intervalo: 20 };
    const correr = (scraper, temposMotorGo = tempos) => new ScraperPipeline({
      pausaEntreTermos: 0, temposMotorGo, obterLojas: () => [{ codigo: 'ncr', nome: 'NCR' }],
      criarScraper: () => scraper || assert.fail('o Node não pode recolher esta loja'),
    }).execute(['a']);
    /** Faz de motor Go: apanha o primeiro pedido e termina-o. */
    const motor = async (lista, { estado = 'concluida', completo = 1, erro = null } = {}) => {
      for (;;) {
        const [pedido] = await linhas("SELECT * FROM Execucao_Scraping WHERE motor = 'go' AND estado = 'pendente'");
        if (pedido) {
          await db.query("UPDATE Execucao_Scraping SET estado = 'em_curso', iniciada_em = NOW(), batimento_em = NOW() WHERE id = ?", [pedido.id]);
          await guardar(pedido.id, lista);
          await db.query('UPDATE Execucao_Scraping SET estado = ?, catalogo_completo = ?, erro = ?, total_ofertas = ?, terminada_em = NOW() WHERE id = ?',
            [estado, completo, erro, lista.length, pedido.id]);
          return pedido;
        }
        await new Promise((ok) => setTimeout(ok, 10));
      }
    };
    const doNode = { searchProduct: async () => [{
      storeCode: 'ncr', idExterno: '1', name: bruta(1).nome, marca: 'Genius', referencia: bruta(1).referencia, categoria: 'Ratos',
      price: 1000.5, currency: 'AOA', quantidade: 7, url: 'https://ncr/1', image: null, source: 'x', fetchedAt: new Date().toISOString(),
    }] };

    test('por defeito o Node recolhe e nada muda nas tabelas do motor', async () => {
      const { scrapers: { ncr } } = await correr(doNode);
      assert.deepEqual([ncr.estado, ncr.upsertStats.inserts], ['concluida', 1]);
      assert.equal((await linhas('SELECT id FROM Execucao_Scraping')).length, 0);
    });

    test('uma loja no Go é pedida, esperada e importada, com o mesmo formato de resultado', async () => {
      process.env.MOTOR_GO_LOJAS = 'ncr';
      const [stats] = await Promise.all([correr(), motor([bruta(1), bruta(2)])]);
      const { ncr } = stats.scrapers;
      assert.deepEqual([ncr.motor, ncr.estado, ncr.success, ncr.produtosColetados, ncr.desaparecidas], ['go', 'concluida', true, 2, 0]);
      assert.deepEqual([stats.processed, stats.failed, stats.totalInserts], [1, 0, 2]);
      assert.equal((await ofertas()).length, 2);
    });

    test('bloqueio e falha chegam ao resultado, e o que foi recolhido antes é gravado', async () => {
      process.env.MOTOR_GO_LOJAS = 'ncr';
      for (const estado of ['bloqueada', 'falhou']) {
        const [stats] = await Promise.all([correr(), motor([bruta(1)], { estado, completo: 0, erro: 'HTTP 403' })]);
        const { ncr } = stats.scrapers;
        assert.deepEqual([ncr.estado, ncr.success, ncr.error, ncr.produtosColetados], [estado, false, 'HTTP 403', 1]);
      }
      assert.equal((await ofertas()).length, 1);
    });

    test('sem o motor a correr, falha com um motivo claro em vez de ficar à espera', async () => {
      process.env.MOTOR_GO_LOJAS = 'ncr';
      const inicio = Date.now();
      const { scrapers: { ncr } } = await correr();
      assert.ok(Date.now() - inicio < 3000);
      assert.equal(ncr.estado, 'falhou');
      assert.match(ncr.error, /não apanhou o pedido/);
      const e = await execucao(ncr.idExecucao);
      assert.equal(e.estado, 'falhou');
      assert.ok(e.terminada_em);
    });

    test('desiste de um motor que deixou de dar sinal ou passou o tempo máximo', async () => {
      const emCurso = async (minutos) => (await db.query(
        "INSERT INTO Execucao_Scraping (loja_codigo, estado, batimento_em) VALUES ('ncr', 'em_curso', NOW() - INTERVAL ? MINUTE)", [minutos]))[0].insertId;
      const semSinal = await ExecucaoScraping.esperar(await emCurso(10), tempos);
      assert.deepEqual([semSinal.estado, /deixou de dar sinal/.test(semSinal.erro)], ['falhou', true]);
      const lenta = await ExecucaoScraping.esperar(await emCurso(0), { ...tempos, maximo: 100 });
      assert.deepEqual([lenta.estado, /tempo máximo/.test(lenta.erro)], ['falhou', true]);
    });

    test('um pedido à espera de outra recolha da mesma loja não conta como motor parado', async () => {
      const [{ insertId: outra }] = await db.query("INSERT INTO Execucao_Scraping (loja_codigo, sombra, estado, batimento_em) VALUES ('ncr', 1, 'em_curso', NOW())");
      const id = await ExecucaoScraping.pedir('ncr');
      assert.notEqual(id, outra);
      const espera = ExecucaoScraping.esperar(id, tempos);
      await new Promise((ok) => setTimeout(ok, 600));
      assert.equal((await execucao(id)).estado, 'pendente');
      await db.query("UPDATE Execucao_Scraping SET estado = 'concluida' WHERE id IN (?)", [[outra, id]]);
      assert.equal((await espera).estado, 'concluida');
    });

    test('se a API reiniciar, reutiliza o pedido em vez de criar outro; os esquecidos falham', async () => {
      const id = await ExecucaoScraping.pedir('ncr');
      assert.equal(await ExecucaoScraping.pedir('ncr'), id);
      await db.query('UPDATE Execucao_Scraping SET pedida_em = NOW() - INTERVAL 2 HOUR WHERE id = ?', [id]);
      assert.notEqual(await ExecucaoScraping.pedir('ncr'), id);
      assert.equal((await execucao(id)).estado, 'falhou');
    });

    test('em sombra o Node grava, o Go é só pedido e nunca importado', async () => {
      process.env.MOTOR_GO_SOMBRA = 'ncr';
      const { scrapers: { ncr } } = await correr(doNode);
      assert.deepEqual([ncr.estado, ncr.upsertStats.inserts], ['concluida', 1]);
      const pedido = await motor([bruta(1, { preco: '1.00' }), bruta(2)]);
      assert.equal(pedido.sombra, 1);

      process.env.MOTOR_GO_LOJAS = 'ncr'; // nem depois de trocada
      assert.deepEqual(await ImportadorOfertas.importarPendentes(), []);
      assert.deepEqual((await ofertas()).map((o) => o.preco), ['1000.50']);

      const { compararLoja } = require('../../scripts/compararMotores');
      const r = await compararLoja(db, 'ncr');
      const [c] = r.comparacoes;
      assert.deepEqual([r.cumpre, c.cobertura, c.igualdadePrecos, c.precosDiferentes[0].node, c.precosDiferentes[0].go], [false, 100, 0, '1000.50', '1.00']);
    });

    test('uma loja que bloqueou o Node não leva pedidos do Go', async () => {
      process.env.MOTOR_GO_SOMBRA = 'ncr';
      const { LojaBloqueadaError } = require('../../src/scrapers/base/erros');
      await correr({ searchProduct: async () => { throw new LojaBloqueadaError('NCR', '403'); } });
      assert.deepEqual((await linhas('SELECT motor, estado FROM Execucao_Scraping')).map((e) => [e.motor, e.estado]), [['node', 'bloqueada']]);
    });

    test('os alertas de preço correm depois da importação', async () => {
      process.env.MOTOR_GO_LOJAS = 'ncr';
      const { ScraperScheduler } = require('../../src/scrapers/scheduler');
      const PriceAlertChecker = require('../../src/scrapers/pipeline/PriceAlertChecker');
      const original = PriceAlertChecker.checkAndNotify;
      let vistas = null;
      PriceAlertChecker.checkAndNotify = async () => { vistas = (await ofertas()).length; };
      try {
        const s = new ScraperScheduler();
        s.pipeline = new ScraperPipeline({ temposMotorGo: tempos, obterLojas: () => [{ codigo: 'ncr', nome: 'NCR' }] });
        await Promise.all([s.executeMainPipeline(), motor([bruta(1)])]);
        assert.equal(vistas, 1);

        // Terminada com a API parada: importa-se no arranque, seguida dos alertas.
        await recolhida([bruta(1), bruta(2)]);
        await s.retomarImportacoes();
        assert.equal(vistas, 2);
      } finally { PriceAlertChecker.checkAndNotify = original; }
    });
  });

  test('a limpeza apaga só execuções terminadas e antigas', async () => {
    const antiga = await recolhida([bruta(1)]);
    const recente = await recolhida([bruta(1)]);
    const [{ insertId: aberta }] = await db.query("INSERT INTO Execucao_Scraping (loja_codigo, pedida_em) VALUES ('ncr', NOW() - INTERVAL 30 DAY)");
    await db.query('UPDATE Execucao_Scraping SET terminada_em = NOW() - INTERVAL 20 DAY WHERE id = ?', [antiga]);
    assert.equal(await ExecucaoScraping.limparAntigas(14), 1);
    assert.deepEqual((await linhas('SELECT id FROM Execucao_Scraping ORDER BY id')).map((e) => e.id), [recente, aberta]);
    assert.equal((await linhas('SELECT id FROM Oferta_Bruta')).length, 1);
  });

  test('o painel mostra o motor de cada loja e a última execução do Go', async () => {
    process.env.MOTOR_GO_LOJAS = 'ncr';
    process.env.MOTOR_GO_SOMBRA = 'itec';
    await recolhida([bruta(1)]);
    await db.query("INSERT INTO Execucao_Scraping (loja_codigo, sombra, pedida_em) VALUES ('itec', 1, NOW() - INTERVAL 1 HOUR)");
    const { servidor, base } = await arrancarApp();
    try {
      const token = require('../../src/config/jwt').signToken({ id: 1, email: 'a@teste.ao', role: 'admin' });
      await db.query("INSERT IGNORE INTO Utilizador (id, p_nome, u_nome, rua, municipio, email, data_nascimento, palavra_passe, genero, role) VALUES (1, 'A', 'T', 'r', 'm', 'a@teste.ao', '2000-01-01', 'x', 'outro', 'admin')");
      const r = await criarCliente(base)('GET', '/admin/scraping/config', { token });
      assert.equal(r.status, 200, JSON.stringify(r.corpo));
      const loja = Object.fromEntries(r.corpo.data.scrapers.map((s) => [s.codigo, s]));
      assert.deepEqual([loja.ncr.motor, loja.ncr.ultimaExecucaoGo.estado, loja.ncr.ultimaExecucaoGo.semResposta], ['go', 'concluida', false]);
      assert.deepEqual([loja.itec.motor, loja.itec.emSombra, loja.itec.ultimaExecucaoGo.semResposta], ['node', true, true]);
      assert.deepEqual([loja.ishop.motor, loja.ishop.ultimaExecucaoGo], ['node', null]);
    } finally { servidor.close(); }
  });
});
