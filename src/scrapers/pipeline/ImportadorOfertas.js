/**
 * @file ImportadorOfertas.js
 * @description Passa para o site as ofertas que o motor Go deixou em Oferta_Bruta.
 *
 * O Go recolhe; o matching, as categorias e a escrita em Produto_Loja ficam no
 * DatabaseUpsert, exactamente como nas recolhas do Node.
 *
 * Seguro para repetir: cada execução é importada sob um bloqueio com nome e só
 * fica com `importada_em` no fim. Se o processo morrer a meio, a importação
 * recomeça do princípio, e gravar as mesmas ofertas outra vez não muda nada.
 *
 * Quem chama deve fazer DatabaseUpsert.clearCache() antes, como o pipeline, e
 * não importar noutro processo com o pipeline a correr.
 */

const db = require('../../config/db');
const DatabaseUpsert = require('./DatabaseUpsert');
const logger = require('./Logger');
const { lojasNoGo } = require('../base/MotorConfig');
const { normalizarMoeda } = require('../../utils/moeda');

/** Preços recolhidos há mais tempo do que isto já não são de confiança. */
const HORAS_VALIDADE = 24;
/** Limite de Produto_Loja.preco, DECIMAL(10,2). */
const PRECO_MAXIMO = 99999999.99;

const RE_ENDERECO = /^https?:\/\/[^\s]+$/i;

/** Motivo para recusar uma linha de Oferta_Bruta, ou null se for aproveitável. */
function motivoRejeicao(linha, codigo) {
  if (linha.loja_codigo !== codigo) return `Loja diferente da execução: ${linha.loja_codigo}`;
  if (String(linha.nome || '').trim().length < 3) return 'Sem nome';
  if (!normalizarMoeda(linha.moeda)) return `Moeda não suportada: ${linha.moeda}`;
  if (linha.url && !RE_ENDERECO.test(linha.url)) return 'Endereço inválido';
  if (linha.preco !== null && !(Number(linha.preco) >= 0 && Number(linha.preco) <= PRECO_MAXIMO)) return `Preço fora do limite: ${linha.preco}`;
  return null;
}

/** Converte uma linha de Oferta_Bruta no contrato de BaseScraper. */
function converterOferta(linha) {
  const preco = Number(linha.preco) > 0 ? Number(linha.preco) : null;
  // Em stock sem quantidade: 1, que significa "há pelo menos uma".
  const quantidade = linha.em_stock ? Number(linha.quantidade ?? 1) : 0;
  return {
    storeCode: linha.loja_codigo,
    name: linha.nome,
    marca: linha.marca,
    referencia: linha.referencia,
    idExterno: linha.id_externo,
    cor: linha.cor,
    price: preco,
    currency: linha.moeda,
    url: linha.url,
    image: RE_ENDERECO.test(linha.imagem || '') ? linha.imagem : null,
    categoria: linha.categoria_origem,
    quantidade: preco ? quantidade : 0,
    source: linha.origem,
  };
}

class ImportadorOfertas {
  /**
   * Importa uma execução terminada do motor Go.
   * @param {number} id
   * @returns {Promise<{ importada: boolean, motivo?: string, produtosColetados?: number,
   *   rejeitadas?: number, desaparecidas?: number, upsertStats?: object }>}
   */
  static async importar(id) {
    const ligacao = await db.getConnection();
    const bloqueio = `importar_ofertas_${process.env.DB_NAME}_${id}`.slice(-64);
    try {
      const [[{ obtido }]] = await ligacao.query('SELECT GET_LOCK(?, 0) AS obtido', [bloqueio]);
      if (obtido !== 1) return { importada: false, motivo: 'já está a ser importada' };
      try {
        return await this._importar(id);
      } finally {
        await ligacao.query('DO RELEASE_LOCK(?)', [bloqueio]);
      }
    } finally {
      ligacao.release();
    }
  }

  static async _importar(id) {
    const [[execucao]] = await db.query(
      `SELECT e.*, COALESCE(e.terminada_em, e.pedida_em) < NOW() - INTERVAL ? HOUR AS fora_de_prazo,
              EXISTS (SELECT 1 FROM Execucao_Scraping n
                       WHERE n.loja_codigo = e.loja_codigo AND n.motor = 'go' AND n.importada_em IS NOT NULL AND n.id > e.id) AS ultrapassada
         FROM Execucao_Scraping e WHERE e.id = ?`, [HORAS_VALIDADE, id]
    );
    const recusar = (motivo) => ({ importada: false, motivo });
    if (!execucao) return recusar('não existe');
    if (execucao.motor !== 'go') return recusar('não é do motor Go');
    if (execucao.sombra) return recusar('é de comparação (sombra)');
    if (!['concluida', 'falhou', 'bloqueada'].includes(execucao.estado)) return recusar('ainda não terminou');
    if (execucao.importada_em) return recusar('já foi importada');
    if (execucao.fora_de_prazo) return recusar(`terminou há mais de ${HORAS_VALIDADE} horas`);
    if (execucao.ultrapassada) return recusar('já foi importada uma execução mais recente');

    const codigo = execucao.loja_codigo;
    const [linhas] = await db.query('SELECT * FROM Oferta_Bruta WHERE id_execucao = ? ORDER BY id', [id]);

    const rejeitadas = new Map(); // motivo → ids
    const unicas = new Map();
    for (const linha of linhas) {
      const motivo = motivoRejeicao(linha, codigo);
      if (motivo) {
        rejeitadas.set(motivo, [...(rejeitadas.get(motivo) || []), linha.id]);
        continue;
      }
      // Como no pipeline: a mesma página não conta duas vezes.
      const chave = linha.url || linha.id_externo;
      if (!unicas.has(chave)) unicas.set(chave, converterOferta(linha));
    }

    // O que foi recolhido antes de uma falha é real e pode ser gravado. Vai tudo
    // num só lote: é aí que se escolhe a cor mais barata em stock.
    const upsertStats = await DatabaseUpsert.upsertBatch([...unicas.values()]);

    // Só com o catálogo inteiro é que uma oferta que não apareceu está esgotada.
    // As rejeitadas também foram vistas.
    let desaparecidas;
    if (execucao.estado === 'concluida' && execucao.catalogo_completo) {
      desaparecidas = await DatabaseUpsert.esgotarDesaparecidas(codigo, new Set(linhas.map((l) => l.url).filter(Boolean)));
    }

    for (const [motivo, ids] of rejeitadas) {
      await db.query('UPDATE Oferta_Bruta SET motivo_rejeicao = ? WHERE id IN (?)', [motivo.slice(0, 255), ids]);
      logger.warn(`${codigo}: ofertas do motor Go rejeitadas`, { execucao: id, motivo, total: ids.length });
    }
    await db.query('UPDATE Oferta_Bruta SET processada_em = NOW() WHERE id_execucao = ? AND processada_em IS NULL', [id]);
    await db.query('UPDATE Execucao_Scraping SET importada_em = NOW() WHERE id = ?', [id]);
    await this.avisarQuebra(id, codigo, linhas.length);

    return {
      importada: true,
      produtosColetados: unicas.size,
      rejeitadas: linhas.length - unicas.size,
      desaparecidas,
      upsertStats,
    };
  }

  /** Avisa se a loja trouxe menos de metade da média dos últimos 7 dias. */
  static async avisarQuebra(id, codigo, total) {
    const [[{ media }]] = await db.query(
      `SELECT AVG(total_ofertas) AS media FROM Execucao_Scraping
        WHERE motor = 'go' AND loja_codigo = ? AND estado = 'concluida' AND id < ? AND terminada_em > NOW() - INTERVAL 7 DAY`, [codigo, id]
    );
    if (media === null || total >= Number(media) / 2) return false;
    logger.warn(`${codigo}: recolha muito abaixo do normal`, { ofertas: total, media_7_dias: Math.round(Number(media)) });
    return true;
  }

  /**
   * Importa o que o Go terminou e ficou por importar (ex.: a API reiniciou a
   * meio). Só para lojas que estão em MOTOR_GO_LOJAS: retirar uma loja da lista
   * basta para os seus dados deixarem de entrar.
   * @param {string[]} lojas
   * @returns {Promise<Array<object>>} resultado de cada execução importada
   */
  static async importarPendentes(lojas = lojasNoGo()) {
    if (lojas.length === 0) return [];
    const [linhas] = await db.query(
      `SELECT id, loja_codigo FROM Execucao_Scraping
        WHERE motor = 'go' AND sombra = 0 AND importada_em IS NULL AND loja_codigo IN (?)
          AND estado IN ('concluida', 'falhou', 'bloqueada') AND total_ofertas > 0 AND terminada_em > NOW() - INTERVAL ? HOUR
        ORDER BY id`, [lojas, HORAS_VALIDADE]
    );
    const resultados = [];
    for (const { id, loja_codigo: codigo } of linhas) {
      const r = await this.importar(id);
      logger.info(`${codigo}: execução ${id} do motor Go ${r.importada ? 'importada' : `não importada (${r.motivo})`}`);
      if (r.importada) resultados.push({ id, codigo, ...r });
    }
    return resultados;
  }
}

module.exports = ImportadorOfertas;
