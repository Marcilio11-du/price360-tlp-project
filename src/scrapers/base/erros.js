/**
 * @file erros.js
 * @description Erros que os scrapers propagam ao pipeline. Uma loja que falha
 * nunca pode parecer uma loja sem resultados.
 */

/** Falha normal: rede, timeout, 5xx, 429 persistente ou resposta inesperada. */
class FalhaLojaError extends Error {
  constructor(loja, mensagem, { status = null, causa = null } = {}) {
    super(`[${loja}] ${mensagem}`);
    this.name = 'FalhaLojaError';
    this.loja = loja;
    this.status = status;
    if (causa) this.cause = causa;
  }
}

/**
 * A loja recusou o acesso (401, 403 ou página de challenge). Não se repete nem
 * se contorna: o pipeline pára essa loja e regista-a como `bloqueada`.
 */
class LojaBloqueadaError extends FalhaLojaError {
  constructor(loja, mensagem, opcoes) {
    super(loja, mensagem, opcoes);
    this.name = 'LojaBloqueadaError';
  }
}

module.exports = { FalhaLojaError, LojaBloqueadaError };
