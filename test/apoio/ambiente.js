/**
 * @module test/apoio/ambiente
 * @description Prepara as variáveis de ambiente ANTES de carregar a app.
 * O dotenv não substitui variáveis já definidas, por isso os testes nunca usam
 * a base de dados, o SMTP ou o segredo do `.env` de quem os corre.
 *
 * Testes de integração: definir TEST_DB_PORT (e, se preciso, TEST_DB_HOST,
 * TEST_DB_USER, TEST_DB_PASS e TEST_DB_NAME) de um MySQL descartável.
 */

const temBD = Boolean(process.env.TEST_DB_PORT);

Object.assign(process.env, {
  DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
  // Sem BD de teste aponta para uma porta fechada: falha em vez de tocar numa BD real
  DB_PORT: process.env.TEST_DB_PORT || '1',
  DB_USER: process.env.TEST_DB_USER || 'root',
  DB_PASS: process.env.TEST_DB_PASS ?? 'teste',
  DB_NAME: process.env.TEST_DB_NAME || 'xe_preco_teste',
  JWT_SECRET: 'teste',
  BCRYPT_SALT_ROUNDS: '4',
  ENABLE_SCRAPERS: 'false',
  SMTP_HOST: '',
  SMTP_USER: '',
});

/** Arranca a app numa porta livre e devolve o endereço base da API e o servidor. */
const arrancarApp = async () => {
  const app = require('../../src/app');
  const servidor = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return { servidor, base: `http://127.0.0.1:${servidor.address().port}/api/v1` };
};

/** Pedido à API com fetch nativo; devolve o código HTTP e o corpo JSON. */
const criarCliente = (base) => async (metodo, caminho, { token, corpo } = {}) => {
  const comFicheiro = corpo instanceof FormData;
  const resposta = await fetch(`${base}${caminho}`, {
    method: metodo,
    headers: {
      ...(corpo && !comFicheiro ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: comFicheiro ? corpo : corpo && JSON.stringify(corpo),
  });
  return { status: resposta.status, corpo: await resposta.json() };
};

module.exports = { temBD, arrancarApp, criarCliente };
