/**
 * @file scripts/compararMotores.js
 * @description Compara as ofertas recolhidas pelo motor Go com as do Node e diz
 *              se a loja cumpre o critério para mudar de motor.
 *
 * Uso:  node scripts/compararMotores.js --loja ncr             última recolha do Node
 *       node scripts/compararMotores.js --loja ncr --dias 7    todas as dos últimos 7 dias
 *       node scripts/compararMotores.js --loja ncr --json
 *
 * As recolhas do Node só ficam guardadas para as lojas em MOTOR_GO_SOMBRA. Cada
 * uma é comparada com a recolha do Go mais próxima no tempo.
 *
 * Critério: o Go encontra pelo menos 98 % das ofertas do Node, e os preços são
 * iguais em pelo menos 99 % das ofertas comuns recolhidas com menos de uma hora
 * de diferença.
 *
 * Código de saída: 0 cumpre, 1 não cumpre, 2 não há dados para decidir.
 * Só lê a base de dados.
 */

require('dotenv').config();

const COBERTURA_MINIMA = 98;
const PRECOS_IGUAIS_MINIMO = 99;
const MAX_DIFERENCA_S = 3600;
const MAX_EXEMPLOS = 10;

const percentagem = (parte, total) => (total > 0 ? (parte / total) * 100 : null);

/**
 * Compara duas recolhas da mesma loja.
 * @param {Array<object>} doNode - linhas de Oferta_Bruta, com `segundos` (hora UNIX da recolha)
 * @param {Array<object>} doGo
 */
function compararOfertas(doNode, doGo) {
  const porId = new Map(doGo.map((o) => [o.id_externo, o]));
  const porUrl = new Map(doGo.filter((o) => o.url).map((o) => [o.url, o]));
  const r = {
    ofertasNode: doNode.length, ofertasGo: doGo.length, comuns: 0, comparaveis: 0, precosIguais: 0, stockIgual: 0, textosIguais: 0,
    emFalta: [], precosDiferentes: [], stockDiferente: [], textosDiferentes: [],
  };
  for (const n of doNode) {
    const g = porId.get(n.id_externo) || porUrl.get(n.url);
    if (!g) { r.emFalta.push({ id: n.id_externo, nome: n.nome, url: n.url }); continue; }
    r.comuns++;

    const diferentes = ['nome', 'marca', 'referencia', 'cor', 'categoria_origem'].filter((c) => (n[c] ?? '') !== (g[c] ?? ''));
    if (diferentes.length === 0) r.textosIguais++;
    else r.textosDiferentes.push({ id: n.id_externo, campos: diferentes.map((c) => `${c}: "${n[c] ?? ''}" / "${g[c] ?? ''}"`) });

    // Com mais de uma hora de diferença, um preço diferente não prova nada.
    if (Math.abs(n.segundos - g.segundos) >= MAX_DIFERENCA_S) continue;
    r.comparaveis++;
    // O MySQL devolve DECIMAL como texto com duas casas: a comparação é exacta.
    if (n.preco === g.preco) r.precosIguais++;
    else r.precosDiferentes.push({ id: n.id_externo, nome: n.nome, node: n.preco, go: g.preco });
    if (Boolean(n.em_stock) === Boolean(g.em_stock)) r.stockIgual++;
    else r.stockDiferente.push({ id: n.id_externo, nome: n.nome, node: n.em_stock, go: g.em_stock });
  }
  r.cobertura = percentagem(r.comuns, r.ofertasNode);
  r.igualdadePrecos = percentagem(r.precosIguais, r.comparaveis);
  r.igualdadeStock = percentagem(r.stockIgual, r.comparaveis);
  // null quando não há dados para decidir
  r.cumpre = r.cobertura === null || r.igualdadePrecos === null
    ? null
    : r.cobertura >= COBERTURA_MINIMA && r.igualdadePrecos >= PRECOS_IGUAIS_MINIMO;
  return r;
}

/** Recolhas concluídas do Node, cada uma com a do Go mais próxima no tempo. */
async function encontrarPares(db, loja, dias) {
  const [nodes] = await db.query(
    `SELECT id, terminada_em FROM Execucao_Scraping
      WHERE motor = 'node' AND loja_codigo = ? AND estado = 'concluida' ${dias ? 'AND terminada_em > NOW() - INTERVAL ? DAY' : ''}
      ORDER BY id DESC ${dias ? '' : 'LIMIT 1'}`, dias ? [loja, dias] : [loja]
  );
  const pares = [];
  for (const { id, terminada_em: em } of nodes) {
    const [[go]] = await db.query(
      `SELECT g.id FROM Execucao_Scraping g JOIN Execucao_Scraping n ON n.id = ?
        WHERE g.motor = 'go' AND g.loja_codigo = n.loja_codigo AND g.estado = 'concluida'
        ORDER BY ABS(TIMESTAMPDIFF(SECOND, g.iniciada_em, n.terminada_em)) LIMIT 1`, [id]
    );
    pares.push({ node: id, go: go?.id ?? null, em });
  }
  return pares.reverse();
}

const lerOfertas = async (db, id) => (await db.query(
  `SELECT id_externo, nome, marca, referencia, cor, categoria_origem, preco, em_stock, quantidade, url, UNIX_TIMESTAMP(recolhida_em) AS segundos
     FROM Oferta_Bruta WHERE id_execucao = ? ORDER BY id`, [id]))[0];

async function compararLoja(db, loja, { dias = 0 } = {}) {
  const resultados = [];
  for (const par of await encontrarPares(db, loja, dias)) {
    if (!par.go) continue;
    resultados.push({ ...par, ...compararOfertas(await lerOfertas(db, par.node), await lerOfertas(db, par.go)) });
  }
  const decididos = resultados.map((r) => r.cumpre);
  const cumpre = resultados.length === 0 || decididos.includes(null) ? null : decididos.every(Boolean);
  return { loja, cumpre: decididos.includes(false) ? false : cumpre, comparacoes: resultados };
}

const fmt = (valor) => (valor === null ? 'sem dados' : `${valor.toFixed(2)} %`);

function escrever({ loja, cumpre, comparacoes }) {
  if (comparacoes.length === 0) {
    console.log(`${loja}: não há uma recolha concluída de cada motor para comparar. Põe a loja em MOTOR_GO_SOMBRA e corre o pipeline com o motor Go activo.`);
    return;
  }
  for (const c of comparacoes) {
    console.log(`\n${loja}: execução ${c.node} (Node, ${new Date(c.em).toLocaleString('pt-PT')}) com ${c.go} (Go)`);
    console.log(`  ofertas:           Node ${c.ofertasNode}, Go ${c.ofertasGo}, comuns ${c.comuns}`);
    console.log(`  cobertura:         ${fmt(c.cobertura)} (mínimo ${COBERTURA_MINIMA} %)`);
    console.log(`  preços iguais:     ${fmt(c.igualdadePrecos)} de ${c.comparaveis} com menos de 1 h de diferença (mínimo ${PRECOS_IGUAIS_MINIMO} %)`);
    console.log(`  stock igual:       ${fmt(c.igualdadeStock)}`);
    console.log(`  textos iguais:     ${fmt(percentagem(c.textosIguais, c.comuns))}`);
    const exemplos = (titulo, lista, linha) => {
      if (lista.length === 0) return;
      console.log(`  ${titulo} (${lista.length}):`);
      for (const x of lista.slice(0, MAX_EXEMPLOS)) console.log(`    - ${linha(x)}`);
    };
    exemplos('em falta no Go', c.emFalta, (x) => `${x.id} ${x.nome} ${x.url || ''}`);
    exemplos('preços diferentes', c.precosDiferentes, (x) => `${x.id} ${x.nome}: Node ${x.node}, Go ${x.go}`);
    exemplos('stock diferente', c.stockDiferente, (x) => `${x.id} ${x.nome}: Node ${x.node}, Go ${x.go}`);
    exemplos('textos diferentes (Node / Go)', c.textosDiferentes, (x) => `${x.id} ${x.campos.join('; ')}`);
  }
  const veredicto = { true: 'CUMPRE o critério', false: 'NÃO cumpre o critério', null: 'sem dados suficientes para decidir' }[String(cumpre)];
  console.log(`\n${loja}: ${veredicto} em ${comparacoes.length} comparação(ões).`);
}

async function principal() {
  const { values } = require('node:util').parseArgs({
    options: { loja: { type: 'string' }, dias: { type: 'string' }, json: { type: 'boolean', default: false } },
  });
  const dias = Number(values.dias ?? 0);
  if (!values.loja || !Number.isInteger(dias) || dias < 0) {
    console.error('Uso: node scripts/compararMotores.js --loja CODIGO [--dias 7] [--json]');
    return 2;
  }
  const db = require('../src/config/db');
  try {
    const resultado = await compararLoja(db, values.loja.toLowerCase(), { dias });
    if (values.json) console.log(JSON.stringify(resultado, null, 2));
    else escrever(resultado);
    return { true: 0, false: 1, null: 2 }[String(resultado.cumpre)];
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  principal().then((codigo) => { process.exitCode = codigo; }, (erro) => {
    console.error('Erro ao comparar os motores:', erro.message);
    process.exitCode = 2;
  });
}

module.exports = { compararOfertas, compararLoja };
