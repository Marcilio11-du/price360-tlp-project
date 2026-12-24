/**
 * @file scripts/importarOfertas.js
 * @description Importa à mão o que o motor Go recolheu, sem esperar pelo pipeline.
 *
 * Uso:  node scripts/importarOfertas.js                 tudo o que está por importar
 *                                                       das lojas em MOTOR_GO_LOJAS
 *       node scripts/importarOfertas.js --execucao 12   só essa execução
 *
 * No fim verifica os alertas de preço, como o pipeline (pode enviar emails).
 * Não correr com o pipeline em execução.
 */

require('dotenv').config();

async function principal() {
  const { values } = require('node:util').parseArgs({ options: { execucao: { type: 'string' } } });
  const db = require('../src/config/db');
  const ImportadorOfertas = require('../src/scrapers/pipeline/ImportadorOfertas');
  const PriceAlertChecker = require('../src/scrapers/pipeline/PriceAlertChecker');
  try {
    const resultados = values.execucao
      ? [{ id: Number(values.execucao), ...await ImportadorOfertas.importar(Number(values.execucao)) }]
      : await ImportadorOfertas.importarPendentes();
    for (const { id, importada, motivo, produtosColetados, rejeitadas, desaparecidas, upsertStats: u } of resultados) {
      console.log(importada
        ? `Execução ${id}: ${produtosColetados} ofertas (${u.inserts} novas, ${u.updates} actualizadas, ${u.variantes} variantes, ${u.skips} ignoradas, ${u.errors} erros, ${rejeitadas} rejeitadas ou repetidas, ${desaparecidas ?? 0} desaparecidas)`
        : `Execução ${id}: não importada (${motivo})`);
    }
    if (resultados.length === 0) console.log('Nada para importar.');
    if (resultados.some((r) => r.importada)) await PriceAlertChecker.checkAndNotify();
    return resultados.every((r) => r.importada) ? 0 : 1;
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  principal().then((codigo) => { process.exitCode = codigo; }, (erro) => {
    console.error('Erro na importação:', erro.message);
    process.exitCode = 1;
  });
}
