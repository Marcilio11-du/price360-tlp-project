/**
 * @file utils/moeda.js
 * @description Moeda única do projecto: kwanza, sempre gravado como "AOA".
 */

const MOEDA = 'AOA';

/** Formas como as lojas (e registos antigos) escrevem kwanza. */
const KWANZA = new Set([MOEDA, 'AKZ', 'AOZ', 'KZ', 'KZS']);

/** "AKZ" → "AOA"; vazio → "AOA"; outra moeda → null (o preço não é comparável). */
function normalizarMoeda(valor) {
  const codigo = String(valor || MOEDA).trim().toUpperCase();
  return KWANZA.has(codigo) ? MOEDA : null;
}

module.exports = { MOEDA, normalizarMoeda };
