/**
 * Percorre TODAS as rotas registadas nos ficheiros de src/routes e confirma a
 * protecção de cada uma. Uma rota nova fica obrigada a pedir admin, a não ser
 * que seja acrescentada de propósito a uma das listas abaixo.
 * Não precisa de base de dados: a autorização é decidida antes de a consultar.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { arrancarApp, criarCliente } = require('./apoio/ambiente');

const PASTA_ROTAS = path.join(__dirname, '../src/routes');

const PREFIXOS = {
  'adminRoutes.js': '/admin',
  'authRoutes.js': '/auth',
  'categoryRoutes.js': '/categories',
  'favoriteRoutes.js': '/favorites',
  'notificationRoutes.js': '/notifications',
  'priceAlertRoutes.js': '/price-alerts',
  'productRoutes.js': '/products',
  'productShoppingListRoutes.js': '/product-shopping-lists',
  'shoppingListRoutes.js': '/shopping-lists',
  'storeLinkRoutes.js': '/store-links',
  'storePhoneRoutes.js': '/store-phones',
  'storeProductRoutes.js': '/store-products',
  'storeRoutes.js': '/stores',
  'userRoutes.js': '/users',
};

/** Rotas de escrita sem sessão: só a própria autenticação. */
const ESCRITA_PUBLICA = [
  'POST /auth/login',
  'POST /auth/register',
  'POST /auth/resend-verification',
  'POST /auth/oauth/apple/callback',
];

/** Rotas que qualquer utilizador com sessão usa sobre os seus próprios dados. */
const COM_SESSAO = [
  'GET /favorites/', 'GET /favorites/ids', 'POST /favorites/', 'DELETE /favorites/:idProduto',
  'GET /notifications/', 'PATCH /notifications/:alertId/marcar-visto',
  'GET /price-alerts/', 'POST /price-alerts/', 'DELETE /price-alerts/:id',
  'POST /stores/:id/reviews', 'DELETE /stores/:id/reviews/:reviewId',
  'GET /users/:id', 'PUT /users/:id', 'POST /users/:id/upload-avatar',
  'GET /shopping-lists/client/:clientId', 'GET /shopping-lists/:id/optimizar',
  'GET /shopping-lists/:id', 'POST /shopping-lists/', 'PUT /shopping-lists/:id',
  'DELETE /shopping-lists/:id', 'PATCH /shopping-lists/:id/restore', 'DELETE /shopping-lists/:id/hard',
  'GET /product-shopping-lists/list/:listId', 'GET /product-shopping-lists/product/:productId',
  'GET /product-shopping-lists/:id', 'POST /product-shopping-lists/', 'PUT /product-shopping-lists/:id',
  'DELETE /product-shopping-lists/:id', 'PATCH /product-shopping-lists/:id/restore',
  'DELETE /product-shopping-lists/:id/hard',
];

/** Leituras públicas do catálogo. */
const LEITURA_PUBLICA = [
  'GET /auth/verify-email', 'GET /auth/oauth/providers', 'GET /auth/oauth/google',
  'GET /auth/oauth/google/callback', 'GET /auth/oauth/apple', 'GET /auth/oauth/apple/callback',
  'GET /categories/', 'GET /categories/:id',
  'GET /products/', 'GET /products/search', 'GET /products/:id', 'GET /products/:id/compare',
  'GET /products/:id/historico-precos',
  'GET /store-links/', 'GET /store-links/store/:storeId', 'GET /store-links/:id',
  'GET /store-phones/', 'GET /store-phones/store/:storeId', 'GET /store-phones/:id',
  'GET /store-products/', 'GET /store-products/grouped', 'GET /store-products/catalog-status',
  'GET /store-products/:id',
  'GET /stores/', 'GET /stores/:id', 'GET /stores/:id/profile', 'GET /stores/:id/products',
  'GET /stores/:id/reviews',
];

const listarRotas = () =>
  fs.readdirSync(PASTA_ROTAS).flatMap((ficheiro) => {
    assert.ok(PREFIXOS[ficheiro], `Falta o prefixo de ${ficheiro} neste teste.`);
    return require(path.join(PASTA_ROTAS, ficheiro)).stack
      .filter((camada) => camada.route)
      .flatMap(({ route }) =>
        Object.keys(route.methods).map((m) => `${m.toUpperCase()} ${PREFIXOS[ficheiro]}${route.path}`));
  });

let servidor;
let pedir;
let rotas;

/** Faz o pedido com os parâmetros da rota preenchidos com um id qualquer. */
const pedirRota = (rota, token) => {
  const [metodo, caminho] = rota.split(' ');
  return pedir(metodo, caminho.replace(/:\w+/g, '999'), { token });
};

before(async () => {
  const app = await arrancarApp();
  servidor = app.servidor;
  pedir = criarCliente(app.base);
  rotas = listarRotas();
});
after(() => servidor.close());

test('as listas de excepções só têm rotas que existem', () => {
  for (const rota of [...ESCRITA_PUBLICA, ...COM_SESSAO, ...LEITURA_PUBLICA]) {
    assert.ok(rotas.includes(rota), `${rota} já não existe`);
  }
});

test('sem token, tudo o que não é público responde 401', async () => {
  const protegidas = rotas.filter((r) => !ESCRITA_PUBLICA.includes(r) && !LEITURA_PUBLICA.includes(r));
  assert.ok(protegidas.length > 50);
  for (const rota of protegidas) {
    assert.equal((await pedirRota(rota)).status, 401, rota);
  }
});

test('token inválido responde 401', async () => {
  assert.equal((await pedirRota('PUT /users/:id', 'abc')).status, 401);
});

test('um utilizador comum recebe 403 em todas as rotas de administração', async () => {
  const { signToken } = require('../src/config/jwt');
  const token = signToken({ id: 1, email: 'a@teste.ao', role: 'user' });
  const excepcoes = [...ESCRITA_PUBLICA, ...LEITURA_PUBLICA, ...COM_SESSAO];
  const deAdmin = rotas.filter((r) => !excepcoes.includes(r));
  assert.ok(deAdmin.length > 30);
  for (const rota of deAdmin) {
    assert.equal((await pedirRota(rota, token)).status, 403, rota);
  }
});
