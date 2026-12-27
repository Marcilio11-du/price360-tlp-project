/**
 * @file MotorConfig.js
 * @description Que motor recolhe cada loja: o Node (por defeito) ou o Go (motor/).
 *
 *   MOTOR_GO_LOJAS=ncr,itec     o Go recolhe estas lojas e o Node importa o resultado
 *   MOTOR_GO_SOMBRA=buitanda    o Node continua a recolher; o Go recolhe também, só
 *                               para comparar (scripts/compararMotores.js)
 *
 * Voltar atrás é retirar a loja da lista e reiniciar a API.
 */

/** Lista de códigos de uma variável de ambiente ("ncr, iTec" → {ncr, itec}). */
const lerLista = (nome) => new Set(
  String(process.env[nome] || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean)
);

/** Número positivo de uma variável de ambiente, ou o valor por defeito. */
const lerNumero = (nome, porDefeito) => {
  const valor = Number(process.env[nome]);
  return Number.isFinite(valor) && valor > 0 ? valor : porDefeito;
};

const lojasNoGo = () => [...lerLista('MOTOR_GO_LOJAS')];

/** @returns {'node'|'go'} Motor cujos dados entram no site. */
const motorDaLoja = (codigo) => (lerLista('MOTOR_GO_LOJAS').has(codigo) ? 'go' : 'node');

/** O Go recolhe esta loja só para comparação? Uma loja já trocada não está em sombra. */
const emSombra = (codigo) => motorDaLoja(codigo) === 'node' && lerLista('MOTOR_GO_SOMBRA').has(codigo);

/** Tempos de espera pelo motor Go, em milissegundos. */
const temposDeEspera = () => ({
  inicio: lerNumero('MOTOR_GO_ESPERA_INICIO_S', 120) * 1000,
  maximo: lerNumero('MOTOR_GO_ESPERA_MAX_MIN', 40) * 60000,
});

/** Códigos configurados que não correspondem a nenhuma loja (erros de escrita). */
const codigosDesconhecidos = (conhecidos) =>
  [...lerLista('MOTOR_GO_LOJAS'), ...lerLista('MOTOR_GO_SOMBRA')].filter((c) => !conhecidos.includes(c));

module.exports = { lojasNoGo, motorDaLoja, emSombra, temposDeEspera, codigosDesconhecidos };
