const db = require("../config/db");
const productModel = require("./productModel");
const { recomendar, emStock, estaDesactualizada, municipioConhecido } = require("../services/recomendacao");

const PRODUCT_TABLE = process.env.DB_PRODUCT_TABLE || "Produto";
const CATEGORY_TABLE = process.env.DB_CATEGORY_TABLE || "Categoria";
const STORE_PRODUCT_TABLE = process.env.DB_STORE_PRODUCT_TABLE || "Produto_Loja";
const STORE_TABLE = process.env.DB_STORE_TABLE || "Loja";
const REVIEW_TABLE = process.env.DB_REVIEW_TABLE || "Avaliacao_Loja";

/**
 * Estatísticas de preço. Usa só ofertas em stock; quando não há nenhuma, mostra
 * os últimos preços conhecidos com `disponivel: false`, zero lojas e sem poupança.
 */
const calcularEstatisticas = (ofertas) => {
  const comPreco = ofertas.filter((o) => o.preco > 0);
  const compraveis = comPreco.filter(emStock);
  const disponivel = compraveis.length > 0;
  const precos = (disponivel ? compraveis : comPreco).map(({ preco }) => preco);
  if (!precos.length) return null;
  const preco_min = Math.min(...precos), preco_max = Math.max(...precos);
  const poupanca = disponivel ? preco_max - preco_min : 0;
  return {
    preco_min, preco_max, preco_medio: precos.reduce((a, b) => a + b, 0) / precos.length,
    poupanca_absoluta: poupanca,
    poupanca_percentual: (poupanca / preco_max) * 100,
    total_lojas: compraveis.length,
    disponivel,
  };
};

/** Município preferencial, o único que o utilizador escolheu como tal. */
const obterMunicipioPreferencial = async (idUtilizador) => {
  if (!idUtilizador) return null;
  const [[utilizador]] = await db.execute(
    "SELECT municipio_preferencial FROM Utilizador WHERE id = ? AND deleted_at IS NULL", [idUtilizador]);
  return utilizador?.municipio_preferencial || null;
};

/**
 * Compara as ofertas activas de um produto e escolhe o top 3.
 *
 * @param {number} idProduto
 * @param {{ idUtilizador?: number|null }} [opcoes] - Utilizador autenticado, se
 *   houver: o município preferencial dele conta para a recomendação.
 */
const getComparison = async (idProduto, { idUtilizador = null } = {}) => {
  const produto = await productModel.findById(idProduto);
  const vazio = { ofertas: [], estatisticas: null, top_ofertas: [], total_ofertas: 0, total_elegiveis: 0 };
  if (!produto) return { produto: null, ...vazio };
  // `agora` vem da mesma query que as datas: a idade do preço não depende do
  // fuso horário do servidor da aplicação ser igual ao do MySQL.
  const [[rows], municipio] = await Promise.all([
    db.execute(`
    SELECT pl.id AS id_produto_loja, pl.id_loja, l.nome AS loja_nome, l.municipio, l.endereco,
      pl.preco, pl.quantidade, pl.link AS produto_url, pl.imagem, pl.updated_at, pl.cor,
      COALESCE(pl.data_atualizacao, pl.updated_at) AS data_atualizacao,
      (SELECT AVG(nota) FROM ${REVIEW_TABLE} WHERE id_loja = pl.id_loja AND deleted_at IS NULL) AS avaliacao_media,
      (SELECT COUNT(*) FROM ${REVIEW_TABLE} WHERE id_loja = pl.id_loja AND deleted_at IS NULL) AS total_avaliacoes,
      NOW() AS agora
    FROM ${STORE_PRODUCT_TABLE} pl INNER JOIN ${STORE_TABLE} l ON l.id = pl.id_loja
    WHERE pl.id_produto = ? AND pl.deleted_at IS NULL AND l.deleted_at IS NULL
    ORDER BY pl.preco ASC, pl.id ASC`, [idProduto]),
    obterMunicipioPreferencial(idUtilizador),
  ]);
  if (!rows.length) return { produto, ...vazio };

  const agora = rows[0].agora;
  const melhor = rows.find(emStock);
  const completas = rows.map(({ agora: _agora, ...row }) => ({
    ...row,
    preco: Number(row.preco),
    avaliacao_media: row.avaliacao_media != null ? Math.round(Number(row.avaliacao_media) * 100) / 100 : null,
    total_avaliacoes: Number(row.total_avaliacoes),
    disponivel: Number(row.quantidade) > 0,
    desactualizada: estaDesactualizada(row, agora),
    // Nunca uma oferta esgotada: sem stock em lado nenhum, não há melhor preço
    melhor_preco: row.id_produto_loja === melhor?.id_produto_loja,
  }));
  const { elegiveis, top } = recomendar(completas, { agora, municipio });

  return {
    produto,
    ofertas: completas.map(({ endereco, ...oferta }) => oferta),
    estatisticas: calcularEstatisticas(completas),
    // Sem `quantidade`: há lojas que só publicam escalões (1, 10, 100, 99999)
    top_ofertas: top.map((o) => ({
      id_produto_loja: o.id_produto_loja, id_loja: o.id_loja, loja_nome: o.loja_nome,
      municipio: municipioConhecido(o),
      preco: o.preco, cor: o.cor, disponivel: o.disponivel,
      produto_url: o.produto_url, imagem: o.imagem,
      avaliacao_media: o.avaliacao_media, total_avaliacoes: o.total_avaliacoes,
      data_atualizacao: o.data_atualizacao,
      recomendada: o.recomendada, pontuacao: o.pontuacao, motivos: o.motivos,
    })),
    total_ofertas: completas.length,
    total_elegiveis: elegiveis.length,
  };
};

/** Condições e parâmetros comuns à listagem agrupada e à sua contagem. */
const filtrosAgrupados = ({ q, categoriaId }) => {
  const clauses = ["p.deleted_at IS NULL"];
  const params = [];
  if (q) {
    clauses.push("(p.nome LIKE ? OR p.marca LIKE ? OR p.descricao LIKE ? OR c.nome LIKE ?)");
    params.push(...Array(4).fill(`%${q}%`));
  }
  if (categoriaId) { clauses.push("p.id_categoria = ?"); params.push(categoriaId); }
  return { where: clauses.join(" AND "), params };
};

/** Produtos com alguma oferta activa: os únicos que a listagem mostra. */
const COM_OFERTA = `EXISTS (
    SELECT 1 FROM ${STORE_PRODUCT_TABLE} pl INNER JOIN ${STORE_TABLE} l ON l.id = pl.id_loja
    WHERE pl.id_produto = p.id AND pl.deleted_at IS NULL AND l.deleted_at IS NULL)`;

/** Preço mínimo só de quem tem stock: um preço antigo não compete com os actuais. */
const PRECO_EM_STOCK = "IF(r.total_lojas > 0, r.preco_min, NULL)";
/** Os esgotados ficam sempre no fim, excepto na ordem alfabética. */
const ESGOTADO = "COALESCE(r.total_lojas, 0) = 0";

/**
 * Ordenações da listagem agrupada. Lista fechada: o texto entra directamente no
 * SQL, por isso só pode vir daqui. `r` é o resumo de cada produto.
 */
const ORDENS = Object.freeze({
  nome: [],
  "preco-asc": [ESGOTADO, `${PRECO_EM_STOCK} ASC`],
  "preco-desc": [ESGOTADO, `${PRECO_EM_STOCK} DESC`],
  lojas: [ESGOTADO, "r.total_lojas DESC"],
  poupanca: [ESGOTADO, `r.preco_max - ${PRECO_EM_STOCK} DESC`],
});
const ORDENS_VALIDAS = Object.freeze(Object.keys(ORDENS));

/** ORDER BY completo; nome e id desempatam para a paginação ser estável. */
const ordenarPor = (ordem = "nome") => {
  if (!ORDENS_VALIDAS.includes(ordem)) throw new RangeError(`ordem desconhecida: ${ordem}`);
  return [...ORDENS[ordem], "p.nome ASC", "p.id ASC"].join(", ");
};

/** Total de produtos da listagem agrupada, para a paginação. */
const countGroupedSummary = async (filters = {}) => {
  const { where, params } = filtrosAgrupados(filters);
  const [[{ total }]] = await db.execute(
    `SELECT COUNT(*) AS total FROM ${PRODUCT_TABLE} p
     INNER JOIN ${CATEGORY_TABLE} c ON c.id = p.id_categoria WHERE ${where} AND ${COM_OFERTA}`, params);
  return Number(total);
};

/**
 * Resumo por produto para os cartões, por ordem alfabética se nada for pedido.
 * Preços, `total_lojas` e `top_lojas` só contam ofertas em stock. Se não houver
 * nenhuma: `disponivel: false`, `total_lojas: 0`, `top_lojas: []` e os preços
 * trazem o último conhecido, repetido em `ultimo_preco_conhecido`.
 *
 * @param {{ q?: string, categoriaId?: string|number, ordem?: string, limit?: number, offset?: number }} [filters]
 *   `ordem` é uma de ORDENS_VALIDAS; qualquer outro valor lança RangeError.
 *   Sem `limit` devolve todos. `limit` e `offset` têm de ser inteiros já validados.
 */
const listGroupedSummary = async (filters = {}) => {
  let { where, params } = filtrosAgrupados(filters);
  const orderBy = ordenarPor(filters.ordem);
  if (Number.isInteger(filters.limit)) {
    // Escolhe primeiro os produtos da página: só se agregam as ofertas deles.
    // LIMIT não aceita parâmetros de forma fiável em prepared statements.
    const limite = Math.max(0, filters.limit), inicio = Math.max(0, Math.trunc(filters.offset) || 0);
    // A ordem alfabética não precisa de preços: evita agregar todas as ofertas.
    const resumo = ORDENS[filters.ordem ?? "nome"].length === 0 ? "" : `
      LEFT JOIN (
        SELECT pl.id_produto, COUNT(*) AS total_lojas, MIN(pl.preco) AS preco_min, MAX(pl.preco) AS preco_max
        FROM ${STORE_PRODUCT_TABLE} pl INNER JOIN ${STORE_TABLE} l ON l.id = pl.id_loja
        WHERE pl.deleted_at IS NULL AND l.deleted_at IS NULL AND pl.quantidade > 0 AND pl.preco > 0
        GROUP BY pl.id_produto
      ) r ON r.id_produto = p.id`;
    const [pagina] = await db.execute(`
      SELECT p.id FROM ${PRODUCT_TABLE} p INNER JOIN ${CATEGORY_TABLE} c ON c.id = p.id_categoria${resumo}
      WHERE ${where} AND ${COM_OFERTA}
      ORDER BY ${orderBy} LIMIT ${limite} OFFSET ${inicio}`, params);
    if (!pagina.length) return [];
    params = pagina.map(({ id }) => id);
    where = `p.id IN (${params.map(() => "?").join(", ")})`;
  }
  // Dentro de cada produto, posicao 1 é a oferta mais barata em stock ou, sem
  // stock, a actualizada mais recentemente (o último preço conhecido).
  const [rows] = await db.execute(`
    WITH activas AS (
      SELECT pl.id_produto, pl.id_loja, l.nome AS loja_nome, pl.preco, pl.quantidade, pl.imagem,
        (pl.quantidade > 0 AND pl.preco > 0) AS em_stock,
        COALESCE(pl.data_atualizacao, pl.updated_at) AS actualizada
      FROM ${STORE_PRODUCT_TABLE} pl
      INNER JOIN ${PRODUCT_TABLE} p ON p.id = pl.id_produto
      INNER JOIN ${CATEGORY_TABLE} c ON c.id = p.id_categoria
      INNER JOIN ${STORE_TABLE} l ON l.id = pl.id_loja
      WHERE ${where} AND pl.deleted_at IS NULL AND l.deleted_at IS NULL
    ), ordenadas AS (
      SELECT a.*, ROW_NUMBER() OVER (
        PARTITION BY id_produto
        ORDER BY em_stock DESC, preco > 0 DESC, IF(em_stock, preco, 0) ASC, actualizada DESC, id_loja ASC
      ) AS posicao FROM activas a
    ), resumo AS (
      SELECT id_produto,
        SUM(em_stock) AS total_lojas,
        SUM(quantidade) AS quantidade_total,
        MAX(IF(posicao = 1, preco, NULL)) AS preco_min,
        MAX(IF(em_stock, preco, NULL)) AS preco_max,
        MAX(CASE WHEN TRIM(imagem) <> '' THEN imagem END) AS imagem,
        ${[1, 2, 3].map((n) => `
        MAX(IF(posicao = ${n} AND em_stock, id_loja, NULL)) AS top${n}_id,
        MAX(IF(posicao = ${n} AND em_stock, loja_nome, NULL)) AS top${n}_nome,
        MAX(IF(posicao = ${n} AND em_stock, preco, NULL)) AS top${n}_preco`).join(",")}
      FROM ordenadas GROUP BY id_produto
    )
    SELECT p.id, p.nome, p.marca, p.descricao, p.id_categoria, c.nome AS categoria_nome, r.*
    FROM resumo r
    INNER JOIN ${PRODUCT_TABLE} p ON p.id = r.id_produto
    INNER JOIN ${CATEGORY_TABLE} c ON c.id = p.id_categoria
    ORDER BY ${orderBy}`, params);

  return rows.map((row) => {
    const total_lojas = Number(row.total_lojas);
    const disponivel = total_lojas > 0;
    const preco_min = Number(row.preco_min);
    return {
      id: row.id, nome: row.nome, marca: row.marca, descricao: row.descricao,
      id_categoria: row.id_categoria, categoria_nome: row.categoria_nome,
      preco_min,
      preco_max: disponivel ? Number(row.preco_max) : preco_min,
      total_lojas,
      quantidade_total: Number(row.quantidade_total),
      imagem: row.imagem || null,
      disponivel,
      ultimo_preco_conhecido: !disponivel && preco_min > 0 ? preco_min : null,
      top_lojas: [1, 2, 3].filter((n) => row[`top${n}_id`] != null).map((n) => ({
        id_loja: row[`top${n}_id`], loja_nome: row[`top${n}_nome`], preco: Number(row[`top${n}_preco`]),
      })),
    };
  });
};

/**
 * Devolve os produtos de uma loja (ofertas activas), com o preço directo
 * dessa loja. Usado pela página pública de perfil de loja.
 *
 * @param {number} idLoja - Identificador da loja.
 * @returns {Promise<Array>} Lista de produtos com preço na loja.
 */
const findByStore = async (idLoja) => {
  const [rows] = await db.execute(`
    SELECT p.id, p.nome, p.marca, p.descricao, p.id_categoria, c.nome AS categoria_nome,
      pl.preco AS preco_loja,
      pl.quantidade,
      pl.link AS produto_url,
      pl.imagem,
      pl.updated_at AS actualizado_em
    FROM ${STORE_PRODUCT_TABLE} pl
    INNER JOIN ${PRODUCT_TABLE} p ON p.id = pl.id_produto AND p.deleted_at IS NULL
    INNER JOIN ${CATEGORY_TABLE} c ON c.id = p.id_categoria
    WHERE pl.id_loja = ? AND pl.deleted_at IS NULL
    ORDER BY p.nome ASC`, [idLoja]);
  return rows.map(row => ({
    ...row,
    preco_loja: Number(row.preco_loja),
    quantidade: Number(row.quantidade),
    imagem: row.imagem || null,
  }));
};

const getPriceHistory = async (idProduto, dias = 90) => {
  const safeDays = Math.min(Math.max(Number(dias) || 90, 1), 3650);
  const [rows] = await db.execute(`
    SELECT DATE(hp.registado_em) AS data, MIN(hp.preco) AS preco_min
    FROM Historico_Preco hp INNER JOIN ${STORE_PRODUCT_TABLE} pl ON pl.id = hp.id_produto_loja
    WHERE pl.id_produto = ? AND hp.registado_em >= DATE_SUB(NOW(), INTERVAL ? DAY)
    GROUP BY DATE(hp.registado_em) ORDER BY data ASC`, [idProduto, safeDays]);
  return rows.map(row => ({ ...row, preco_min: Number(row.preco_min) }));
};

module.exports = { getComparison, listGroupedSummary, countGroupedSummary, getPriceHistory, findByStore, ORDENS_VALIDAS };
