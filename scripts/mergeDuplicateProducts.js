/**
 * @file scripts/mergeDuplicateProducts.js
 * @description Backfill de matching multi-loja: encontra produtos duplicados
 *              (mesmo artigo com nomes diferentes), junta as ofertas no
 *              produto mais antigo e soft-deleta os duplicados.
 *
 * Uso:  node scripts/mergeDuplicateProducts.js             simulação (não altera nada)
 *       node scripts/mergeDuplicateProducts.js --aplicar   altera a base de dados
 *
 * Fazer sempre uma cópia de segurança e ler a simulação antes de aplicar.
 * Não correr com o pipeline de scraping em execução.
 *
 * Segurança:
 *   - A decisão é a de utils/productMatching: na dúvida, não junta.
 *   - Tudo numa transacção: ou fica tudo feito, ou nada.
 *   - Produtos e ofertas duplicados ficam com deleted_at. Favoritos, alertas,
 *     listas e histórico de preços passam para o produto que fica. Só são
 *     apagadas as linhas de Favorito e Alerta_Preco que o utilizador já tem
 *     nesse produto, porque a chave única só permite uma.
 */

require('dotenv').config();
const db = require('../src/config/db');
const { IndiceProdutos, areSameProduct, encontrarConflito } = require('../src/utils/productMatching');
const { extrairAtributos, marcaImprovisada } = require('../src/utils/productAttributes');

/** Descrições de um produto: o seu nome e o nome de cada oferta nas lojas. */
function descrever(produto, ofertas) {
  const marca = marcaImprovisada(produto.nome, produto.marca) ? null : produto.marca;
  return [
    { nome: produto.nome, marca },
    ...ofertas.filter((o) => o.nome_origem).map((o) => ({ nome: o.nome_origem, marca, referencia: o.referencia })),
  ].map(extrairAtributos);
}

/**
 * Agrupa produtos iguais. O canónico é o de menor id.
 * @returns {Array<{canonico: object, duplicados: object[]}>}
 */
function agruparDuplicados(produtos, ofertasPorProduto) {
  const indice = new IndiceProdutos();
  const grupos = new Map();
  for (const produto of [...produtos].sort((a, b) => a.id - b.id)) {
    const descricoes = descrever(produto, ofertasPorProduto.get(produto.id) || []);
    const id = descricoes.map((d) => indice.procurar(d)).find((encontrado) => {
      if (!encontrado) return false;
      const outras = indice.produtos.get(encontrado).descricoes;
      return descricoes.some((d) => outras.some((o) => areSameProduct(d, o)))
        && !descricoes.some((d) => outras.some((o) => encontrarConflito(d, o)));
    });
    if (id) grupos.get(id).duplicados.push(produto);
    else grupos.set(produto.id, { canonico: produto, duplicados: [] });
    for (const d of descricoes) indice.adicionar(id || produto.id, d);
  }
  return [...grupos.values()].filter((g) => g.duplicados.length > 0);
}

/** A oferta `a` deve ficar em vez de `b`? Activa, em stock, mais barata, mais recente. */
function preferirOferta(a, b) {
  return ((!a.deleted_at) - (!b.deleted_at)
    || (a.quantidade > 0) - (b.quantidade > 0)
    || Number(b.preco) - Number(a.preco)
    || new Date(a.data_atualizacao || 0) - new Date(b.data_atualizacao || 0)) > 0;
}

async function juntarOfertas(con, canonico, dup, resumo) {
  const [ofertas] = await con.query('SELECT * FROM Produto_Loja WHERE id_produto = ?', [dup]);
  for (const oferta of ofertas) {
    const [[existente]] = await con.query(
      'SELECT * FROM Produto_Loja WHERE id_produto = ? AND id_loja = ?', [canonico, oferta.id_loja]
    );
    if (!existente) {
      await con.query('UPDATE Produto_Loja SET id_produto = ?, updated_at = updated_at WHERE id = ?', [canonico, oferta.id]);
      resumo.ofertasMovidas++;
      continue;
    }
    // Só cabe uma oferta por loja: os dados da melhor ficam na linha do canónico.
    if (preferirOferta(oferta, existente)) {
      const campos = ['preco', 'quantidade', 'link', 'imagem', 'moeda', 'nome_origem', 'referencia', 'cor',
        'data_atualizacao', 'updated_at', 'deleted_at'];
      await con.query(
        `UPDATE Produto_Loja SET ${campos.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
        [...campos.map((c) => oferta[c]), existente.id]
      );
    }
    await con.query('UPDATE Historico_Preco SET id_produto_loja = ? WHERE id_produto_loja = ?', [existente.id, oferta.id]);
    await con.query(
      'UPDATE Produto_Loja SET deleted_at = COALESCE(deleted_at, NOW()) WHERE id = ?', [oferta.id]
    );
    resumo.conflitosDeOferta++;
  }
}

async function juntarDadosDeUtilizadores(con, canonico, dup, resumo) {
  // Favoritos: UNIQUE (id_utilizador, id_produto)
  const [repetidos] = await con.query(
    `DELETE d FROM Favorito d INNER JOIN Favorito c
        ON c.id_utilizador = d.id_utilizador AND c.id_produto = ? WHERE d.id_produto = ?`, [canonico, dup]);
  const [favoritos] = await con.query('UPDATE Favorito SET id_produto = ? WHERE id_produto = ?', [canonico, dup]);
  resumo.favoritos += favoritos.affectedRows;
  resumo.repetidos += repetidos.affectedRows;

  // Alertas: UNIQUE (id_utilizador, id_produto)
  const [alertas] = await con.query('SELECT * FROM Alerta_Preco WHERE id_produto = ?', [dup]);
  for (const alerta of alertas) {
    const [[existente]] = await con.query(
      'SELECT * FROM Alerta_Preco WHERE id_utilizador = ? AND id_produto = ?', [alerta.id_utilizador, canonico]
    );
    if (!existente) {
      await con.query('UPDATE Alerta_Preco SET id_produto = ? WHERE id = ?', [canonico, alerta.id]);
      resumo.alertas++;
      continue;
    }
    // Fica o alerta activo; com os dois activos, o que avisa primeiro.
    const vale = (a) => Boolean(a.ativo) && !a.deleted_at && !a.notificado_em;
    if (vale(alerta) && (!vale(existente) || Number(alerta.preco_alvo) > Number(existente.preco_alvo))) {
      await con.query(
        'UPDATE Alerta_Preco SET preco_alvo = ?, ativo = 1, notificado_em = NULL, visto = ?, deleted_at = NULL WHERE id = ?',
        [alerta.preco_alvo, alerta.visto, existente.id]
      );
    }
    await con.query('DELETE FROM Alerta_Preco WHERE id = ?', [alerta.id]);
    resumo.repetidos++;
  }

  // Listas de compras: sem chave única, mas o produto só deve aparecer uma vez por lista
  const [itensRepetidos] = await con.query(
    `UPDATE Lista_compras_Produto d INNER JOIN Lista_compras_Produto c
        ON c.id_lista = d.id_lista AND c.id_produto = ? AND c.deleted_at IS NULL
        SET d.deleted_at = NOW()
      WHERE d.id_produto = ? AND d.deleted_at IS NULL`, [canonico, dup]);
  const [itens] = await con.query('UPDATE Lista_compras_Produto SET id_produto = ? WHERE id_produto = ?', [canonico, dup]);
  resumo.itensDeLista += itens.affectedRows;
  resumo.repetidos += itensRepetidos.affectedRows;
}

/**
 * @param {{ aplicar?: boolean, log?: Function }} opcoes  Por defeito só simula.
 */
async function fundirDuplicados({ aplicar = false, log = console.log } = {}) {
  const resumo = {
    produtos: 0, grupos: 0, produtosFundidos: 0, ofertasMovidas: 0, conflitosDeOferta: 0,
    favoritos: 0, alertas: 0, itensDeLista: 0, repetidos: 0, aplicado: aplicar,
  };
  const con = await db.getConnection();
  try {
    await con.beginTransaction();
    const [produtos] = await con.query('SELECT id, nome, marca FROM Produto WHERE deleted_at IS NULL ORDER BY id');
    const [ofertas] = await con.query(
      `SELECT pl.id_produto, pl.preco, l.nome AS loja, pl.nome_origem, pl.referencia
         FROM Produto_Loja pl INNER JOIN Loja l ON l.id = pl.id_loja WHERE pl.deleted_at IS NULL`
    );
    const ofertasPorProduto = new Map();
    for (const o of ofertas) {
      if (!ofertasPorProduto.has(o.id_produto)) ofertasPorProduto.set(o.id_produto, []);
      ofertasPorProduto.get(o.id_produto).push(o);
    }
    const lojas = (id) => (ofertasPorProduto.get(id) || []).map((o) => `${o.loja}: ${Number(o.preco)}`).join(', ') || 'sem ofertas';

    const grupos = agruparDuplicados(produtos, ofertasPorProduto);
    resumo.produtos = produtos.length;
    resumo.grupos = grupos.length;

    for (const { canonico, duplicados } of grupos) {
      log(`▸ #${canonico.id} "${canonico.nome}" (${lojas(canonico.id)})`);
      for (const dup of duplicados) {
        log(`   ← #${dup.id} "${dup.nome}" (${lojas(dup.id)})`);
        resumo.produtosFundidos++;
        if (!aplicar) continue;
        await juntarOfertas(con, canonico.id, dup.id, resumo);
        await juntarDadosDeUtilizadores(con, canonico.id, dup.id, resumo);
        await con.query('UPDATE Produto SET deleted_at = NOW() WHERE id = ?', [dup.id]);
      }
    }
    if (aplicar) await con.commit();
    else await con.rollback();
    return resumo;
  } catch (erro) {
    await con.rollback();
    throw erro;
  } finally {
    con.release();
  }
}

async function main() {
  const aplicar = process.argv.includes('--aplicar');
  console.log(`=== Junção de produtos duplicados ${aplicar ? '(A APLICAR)' : '(SIMULAÇÃO)'} ===`);
  console.log(`Base de dados: ${process.env.DB_NAME} em ${process.env.DB_HOST}:${process.env.DB_PORT || 3306}\n`);

  const r = await fundirDuplicados({ aplicar });
  console.log('\n=== Resumo ===');
  console.log(`Produtos activos: ${r.produtos} · grupos: ${r.grupos} · duplicados: ${r.produtosFundidos}`);
  if (aplicar) {
    console.log(`Ofertas movidas: ${r.ofertasMovidas} · conflitos de oferta: ${r.conflitosDeOferta}`);
    console.log(`Favoritos: ${r.favoritos} · alertas: ${r.alertas} · itens de lista: ${r.itensDeLista} · repetidos: ${r.repetidos}`);
  } else {
    console.log('Nada foi alterado. Para aplicar: node scripts/mergeDuplicateProducts.js --aplicar');
  }
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('FALHA na junção (nada foi alterado):', err.message);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}

module.exports = { fundirDuplicados, agruparDuplicados };
