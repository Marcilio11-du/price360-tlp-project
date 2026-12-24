/**
 * @file ExecucaoScraping.js
 * @description Lado Node do contrato com o motor Go: pedir uma recolha, esperar
 * por ela e registar as recolhas do Node para comparação.
 *
 * As horas são sempre as do MySQL (NOW()): o Node, o Go e a base de dados podem
 * estar em fusos horários diferentes.
 */

const db = require('../../config/db');

const ESTADOS_FINAIS = ['concluida', 'falhou', 'bloqueada'];

/** Um pedido por apanhar há mais do que isto já não interessa. */
const MINUTOS_PEDIDO_ESQUECIDO = 60;
/** O Go retoma execuções sem sinal ao fim de 2 min; depois disto é porque parou. */
const MINUTOS_SEM_SINAL = 5;
/** Leituras seguidas falhadas da BD até se desistir de esperar. */
const MAX_ERROS_SEGUIDOS = 5;

const TAMANHO_LOTE = 200;

const cortar = (texto, maximo) => (texto ? String(texto).slice(0, maximo) : null);
const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

class ExecucaoScraping {
  /** Lê uma execução, com o tempo sem sinal de vida e se a loja está ocupada por outra. */
  static async ler(id) {
    const [[execucao]] = await db.query(
      `SELECT e.*, TIMESTAMPDIFF(SECOND, COALESCE(e.batimento_em, e.iniciada_em, e.pedida_em), NOW()) AS segundos_sem_sinal,
              EXISTS (SELECT 1 FROM Execucao_Scraping o WHERE o.loja_em_curso = e.loja_codigo AND o.id <> e.id) AS loja_ocupada
         FROM Execucao_Scraping e WHERE e.id = ?`, [id]
    );
    return execucao || null;
  }

  /**
   * Pede ao motor Go a recolha de uma loja. Se já houver um pedido igual por
   * terminar (ex.: a API reiniciou a meio), usa esse em vez de criar outro.
   * @param {string} codigo
   * @param {{ sombra?: boolean }} opcoes
   * @returns {Promise<number>} id da execução
   */
  static async pedir(codigo, { sombra = false } = {}) {
    await db.query(
      `UPDATE Execucao_Scraping
          SET erro = 'O motor Go nunca respondeu a este pedido', terminada_em = NOW(), estado = 'falhou'
        WHERE motor = 'go' AND loja_codigo = ?
          AND ((estado = 'pendente' AND pedida_em < NOW() - INTERVAL ? MINUTE)
            OR (estado = 'em_curso' AND COALESCE(batimento_em, iniciada_em, pedida_em) < NOW() - INTERVAL ? MINUTE))`,
      [codigo, MINUTOS_PEDIDO_ESQUECIDO, MINUTOS_SEM_SINAL]
    );
    const [[existente]] = await db.query(
      `SELECT id FROM Execucao_Scraping
        WHERE motor = 'go' AND loja_codigo = ? AND sombra = ? AND estado IN ('pendente', 'em_curso') ORDER BY id DESC LIMIT 1`,
      [codigo, sombra]
    );
    if (existente) return existente.id;
    const [r] = await db.query("INSERT INTO Execucao_Scraping (loja_codigo, motor, sombra) VALUES (?, 'go', ?)", [codigo, sombra]);
    return r.insertId;
  }

  /**
   * Espera que o motor Go termine. Nunca fica pendurada: se o motor não apanhar
   * o pedido, deixar de dar sinal ou demorar demais, a execução passa a
   * `falhou` com o motivo, e o motor deixa de poder escrever nela.
   * @param {number} id
   * @param {{ inicio: number, maximo: number, intervalo?: number }} tempos - em ms
   * @returns {Promise<object>} a execução terminada
   */
  static async esperar(id, { inicio, maximo, intervalo = 2000 }) {
    const limite = Date.now() + maximo;
    let pendenteDesde = Date.now();
    let erros = 0;

    for (;;) {
      let e;
      try {
        e = await this.ler(id);
        erros = 0;
      } catch (erro) {
        if (++erros >= MAX_ERROS_SEGUIDOS) throw erro;
        await dormir(intervalo);
        continue;
      }
      if (!e) throw new Error(`A execução ${id} deixou de existir`);
      if (ESTADOS_FINAIS.includes(e.estado)) return e;

      // Enquanto outra recolha da mesma loja estiver em curso, o pedido espera a vez.
      if (e.estado === 'em_curso' || e.loja_ocupada) pendenteDesde = Date.now();

      let motivo = null;
      if (Date.now() - pendenteDesde >= inicio) {
        motivo = `O motor Go não apanhou o pedido em ${Math.round(inicio / 1000)} s. Está a correr? (motor servir)`;
      } else if (e.estado === 'em_curso' && e.segundos_sem_sinal > MINUTOS_SEM_SINAL * 60) {
        motivo = `O motor Go deixou de dar sinal há ${e.segundos_sem_sinal} s`;
      } else if (Date.now() >= limite) {
        motivo = `A recolha passou o tempo máximo de ${Math.round(maximo / 60000)} min`;
      }
      if (motivo) {
        // Só se o estado não mudou entretanto; senão, volta-se a ler.
        await db.query(
          "UPDATE Execucao_Scraping SET estado = 'falhou', erro = ?, terminada_em = NOW() WHERE id = ? AND estado = ?",
          [motivo, id, e.estado]
        );
        continue;
      }
      await dormir(intervalo);
    }
  }

  /**
   * Guarda uma recolha do Node em Oferta_Bruta, para comparar com a do Go. As
   * ofertas ficam já como processadas: o importador nunca lhes toca.
   * @param {string} codigo
   * @param {Array<object>} ofertas - contrato de BaseScraper
   * @param {{ estado: string, completo: boolean, duracaoMs: number, erro?: string }} execucao
   */
  static async registarNode(codigo, ofertas, { estado, completo, duracaoMs, erro }) {
    const ligacao = await db.getConnection();
    try {
      await ligacao.beginTransaction();
      const [{ insertId }] = await ligacao.query(
        `INSERT INTO Execucao_Scraping
           (loja_codigo, motor, sombra, estado, catalogo_completo, pedida_em, iniciada_em, terminada_em, total_ofertas, erro)
         SELECT ?, 'node', 1, ?, ?, NOW() - INTERVAL ? SECOND, NOW() - INTERVAL ? SECOND, NOW(), 0, ?`,
        [codigo, estado, completo, Math.round(duracaoMs / 1000), Math.round(duracaoMs / 1000), cortar(erro, 1000)]
      );
      for (let i = 0; i < ofertas.length; i += TAMANHO_LOTE) {
        const linhas = ofertas.slice(i, i + TAMANHO_LOTE).filter((o) => o.idExterno || o.url).map((o) => {
          const idade = Math.max(0, Math.round((Date.now() - Date.parse(o.fetchedAt)) / 1000)) || 0;
          return [insertId, codigo, cortar(o.idExterno || o.url, 255), cortar(o.name, 500), cortar(o.marca, 255), cortar(o.referencia, 255),
            cortar(o.cor, 120), cortar(o.categoria, 1000), o.price ?? null, o.quantidade > 0, o.quantidade ?? null,
            cortar(o.url, 1000), cortar(o.image, 1000), cortar(o.source, 50), idade];
        });
        if (linhas.length === 0) continue;
        await ligacao.query(
          `INSERT INTO Oferta_Bruta
             (id_execucao, loja_codigo, id_externo, nome, marca, referencia, cor, categoria_origem, preco, em_stock,
              quantidade, url, imagem, origem, recolhida_em, processada_em)
           VALUES ${linhas.map(() => `(${'?, '.repeat(14)}NOW() - INTERVAL ? SECOND, NOW())`).join(', ')}
           ON DUPLICATE KEY UPDATE id_externo = Oferta_Bruta.id_externo`, linhas.flat()
        );
      }
      await ligacao.query(
        'UPDATE Execucao_Scraping SET total_ofertas = (SELECT COUNT(*) FROM Oferta_Bruta WHERE id_execucao = ?) WHERE id = ?', [insertId, insertId]
      );
      await ligacao.commit();
      return insertId;
    } catch (error) {
      await ligacao.rollback();
      throw error;
    } finally {
      ligacao.release();
    }
  }

  /** Última execução do motor Go por loja, para o painel. */
  static async ultimas() {
    const [linhas] = await db.query(
      `SELECT e.id, e.loja_codigo, e.sombra, e.estado, e.catalogo_completo, e.pedida_em, e.iniciada_em, e.terminada_em,
              e.total_ofertas, e.erro, e.importada_em, TIMESTAMPDIFF(SECOND, e.pedida_em, NOW()) AS segundos_desde_pedido,
              TIMESTAMPDIFF(SECOND, COALESCE(e.batimento_em, e.pedida_em), NOW()) AS segundos_sem_sinal
         FROM Execucao_Scraping e
         JOIN (SELECT MAX(id) AS id FROM Execucao_Scraping WHERE motor = 'go' GROUP BY loja_codigo) u ON u.id = e.id`
    );
    return new Map(linhas.map((e) => [e.loja_codigo, {
      id: e.id,
      sombra: Boolean(e.sombra),
      estado: e.estado,
      catalogoCompleto: Boolean(e.catalogo_completo),
      pedidaEm: e.pedida_em,
      iniciadaEm: e.iniciada_em,
      terminadaEm: e.terminada_em,
      importadaEm: e.importada_em,
      totalOfertas: e.total_ofertas,
      erro: e.erro,
      // Pendente ou em curso, mas sem sinal: o motor Go não deve estar a correr.
      semResposta: !ESTADOS_FINAIS.includes(e.estado) && e.segundos_sem_sinal > MINUTOS_SEM_SINAL * 60,
    }]));
  }

  /** Apaga execuções terminadas há mais de X dias, com as suas ofertas brutas. */
  static async limparAntigas(dias = 14) {
    const [r] = await db.query(
      `DELETE FROM Execucao_Scraping WHERE estado IN (?) AND COALESCE(terminada_em, pedida_em) < NOW() - INTERVAL ? DAY`,
      [ESTADOS_FINAIS, dias]
    );
    return r.affectedRows;
  }
}

module.exports = ExecucaoScraping;
