/**
 * Testes de integração da autorização contra a app real e um MySQL de teste.
 * Saltam se TEST_DB_PORT não estiver definido (ver test/apoio/ambiente.js).
 */

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temBD, arrancarApp, criarCliente } = require('../apoio/ambiente');

describe('autorização', { skip: !temBD && 'TEST_DB_PORT não definido' }, () => {
  const sufixo = Date.now();
  const PASSE = 'palavra-passe-1';
  const enviados = [];
  let envioFunciona = true;
  let servidor, db, pedir, admin, ana, rui, idCategoria, idProduto, idLoja;

  const perfil = (nome) => ({
    p_nome: nome, u_nome: 'Teste', rua: 'Rua 1', municipio: 'Luanda',
    email: `${nome}.${sufixo}@teste.ao`, data_nascimento: '2000-01-01',
    palavra_passe: PASSE, genero: 'outro',
  });

  const entrar = async (email, palavra_passe = PASSE) =>
    pedir('POST', '/auth/login', { corpo: { email, palavra_passe } });

  const registar = async (nome, extra = {}) => {
    const r = await pedir('POST', '/auth/register', { corpo: { ...perfil(nome), ...extra } });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    return { ...r.corpo.data.user, token: r.corpo.data.token };
  };

  const naBD = async (id) =>
    (await db.query('SELECT * FROM Utilizador WHERE id = ?', [id]))[0][0];

  const criar = async (caminho, token, corpo) => {
    const r = await pedir('POST', caminho, { token, corpo });
    assert.equal(r.status, 201, `${caminho}: ${JSON.stringify(r.corpo)}`);
    return r.corpo.data;
  };

  before(async () => {
    const ligacao = await require('mysql2/promise').createConnection({
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
      user: process.env.DB_USER, password: process.env.DB_PASS,
    });
    await ligacao.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\``);
    await ligacao.end();

    // Substitui o envio de emails antes de os controllers o importarem
    require('../../src/services/mailer').sendMail = async (email) => {
      if (envioFunciona) enviados.push(email);
      return { sent: envioFunciona };
    };

    db = require('../../src/config/db');
    await require('../../src/config/initDatabase').initializeDatabaseSchema();
    const app = await arrancarApp();
    servidor = app.servidor;
    pedir = criarCliente(app.base);

    admin = await registar('admin');
    await db.query("UPDATE Utilizador SET role = 'admin' WHERE id = ?", [admin.id]);
    admin.token = (await entrar(admin.email)).corpo.data.token;
    ana = await registar('ana');
    rui = await registar('rui');

    idCategoria = (await criar('/categories', admin.token, { nome: `Cat ${sufixo}`, descricao: 'x' })).id;
    idProduto = (await criar('/products', admin.token, {
      nome: `Produto ${sufixo}`, marca: 'Marca', id_categoria: idCategoria,
    })).id;
    idLoja = (await criar('/stores', admin.token, {
      nome: `Loja ${sufixo}`, nif: String(sufixo).slice(-9), endereco: 'Rua 2', municipio: 'Luanda',
      email: `loja.${sufixo}@teste.ao`, codigo: `l${sufixo}`,
    })).id;
  });

  after(async () => {
    servidor?.closeAllConnections();
    servidor?.close();
    await db?.end();
  });

  test('admin gere o catálogo: criar, editar, remover, restaurar e listar', async () => {
    const telefone = '9' + String(sufixo).slice(-8);
    const recursos = [
      ['/categories', { nome: `Outra ${sufixo}`, descricao: 'y' }, { nome: `Nova ${sufixo}` }],
      ['/products', { nome: `Outro ${sufixo}`, marca: 'M', id_categoria: idCategoria }, { marca: 'N' }],
      ['/store-products', { id_produto: idProduto, id_loja: idLoja, quantidade: 1, preco: 1000 }, { preco: 900 }],
      ['/store-links', { link: `https://loja${sufixo}.teste.ao`, id_loja: idLoja }, { link: `https://nova${sufixo}.teste.ao` }],
      ['/store-phones', { n_telefone: telefone, id_loja: idLoja }, { id_loja: idLoja }],
    ];
    for (const [caminho, novo, alteracao] of recursos) {
      const { id } = await criar(caminho, admin.token, novo);
      const passos = [
        ['PUT', `${caminho}/${id}`, alteracao],
        ['DELETE', `${caminho}/${id}`],
        ['GET', `${caminho}/deleted`],
        ['PATCH', `${caminho}/${id}/restore`],
        ['GET', `${caminho}/all`],
      ];
      for (const [metodo, rota, corpo] of passos) {
        const r = await pedir(metodo, rota, { token: admin.token, corpo });
        assert.equal(r.status, 200, `${metodo} ${rota}: ${JSON.stringify(r.corpo)}`);
      }
      assert.equal((await pedir('PUT', `${caminho}/${id}`, { corpo: alteracao })).status, 401);
      assert.equal((await pedir('DELETE', `${caminho}/${id}/hard`, { token: ana.token })).status, 403);
    }
  });

  test('as leituras do catálogo continuam públicas', async () => {
    for (const rota of [
      '/categories', '/products', `/products/${idProduto}`, `/products/${idProduto}/compare`,
      `/products/${idProduto}/historico-precos`, '/store-products/grouped',
      '/store-products/catalog-status', '/store-links', `/store-links/store/${idLoja}`,
      `/store-phones/store/${idLoja}`, '/stores', `/stores/${idLoja}/profile`,
    ]) {
      assert.equal((await pedir('GET', rota)).status, 200, rota);
    }
  });

  test('o registo público nunca cria um admin nem aceita tokens', async () => {
    const u = await registar('esperto', { role: 'admin', email_verificacao_token: 'meu' });
    assert.equal(u.role, 'user');
    const guardado = await naBD(u.id);
    assert.equal(guardado.role, 'user');
    assert.equal(guardado.email_verificacao_token, null);
  });

  test('POST /users é só para admin', async () => {
    const corpo = { ...perfil('criado'), role: 'admin' };
    assert.equal((await pedir('POST', '/users', { corpo })).status, 401);
    assert.equal((await pedir('POST', '/users', { token: ana.token, corpo })).status, 403);
    const r = await pedir('POST', '/users', { token: admin.token, corpo });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.data.palavra_passe, undefined);
  });

  test('um utilizador só vê e edita a própria conta', async () => {
    assert.equal((await pedir('GET', `/users/${ana.id}`)).status, 401);
    assert.equal((await pedir('GET', `/users/${ana.id}`, { token: rui.token })).status, 403);
    assert.equal((await pedir('GET', `/users/${ana.id}`, { token: admin.token })).status, 200);
    const proprio = await pedir('GET', `/users/${ana.id}`, { token: ana.token });
    assert.equal(proprio.status, 200);
    assert.ok(!('palavra_passe' in proprio.corpo.data));
    assert.ok(!('email_verificacao_token' in proprio.corpo.data));

    const corpo = { p_nome: 'Invadida' };
    assert.equal((await pedir('PUT', `/users/${ana.id}`, { corpo })).status, 401);
    assert.equal((await pedir('PUT', `/users/${ana.id}`, { token: rui.token, corpo })).status, 403);
    assert.notEqual((await naBD(ana.id)).p_nome, 'Invadida');

    // O mesmo corpo que a página de perfil envia, com o email inalterado
    const r = await pedir('PUT', `/users/${ana.id}`, {
      token: ana.token,
      corpo: {
        p_nome: 'Ana Maria', u_nome: 'Teste', email: ana.email, data_nascimento: '1999-02-03',
        genero: 'feminino', rua: 'Rua 9', municipio: 'Viana', municipio_preferencial: 'Viana',
      },
    });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.data.p_nome, 'Ana Maria');
    assert.equal(r.corpo.data.email_verificado, 1);
  });

  test('escalada de role é impossível', async () => {
    const tentativas = [
      [{ role: 'admin' }, 403],
      [{ p_nome: 'X', role: 'admin' }, 403],
      [{ email_verificado: 1 }, 400],
      [{ email_verificacao_token: 'x' }, 400],
    ];
    for (const [corpo, esperado] of tentativas) {
      const r = await pedir('PUT', `/users/${rui.id}`, { token: rui.token, corpo });
      assert.equal(r.status, esperado, JSON.stringify(corpo));
    }
    const guardado = await naBD(rui.id);
    assert.equal(guardado.role, 'user');
    assert.notEqual(guardado.p_nome, 'X');
    // Nem um admin muda o próprio role; o dos outros pode
    assert.equal((await pedir('PUT', `/users/${admin.id}`, { token: admin.token, corpo: { role: 'user' } })).status, 403);
    assert.equal((await pedir('PUT', `/users/${admin.id}`, { token: admin.token, corpo: { role: 'admin', rua: 'R' } })).status, 200);
    const outro = await registar('promovido');
    assert.equal((await pedir('PUT', `/users/${outro.id}`, { token: admin.token, corpo: { role: 'admin' } })).status, 200);
    assert.equal((await naBD(outro.id)).role, 'admin');
  });

  test('mudar de email obriga a confirmar o endereço novo', async () => {
    const u = await registar('mudanca');
    const novo = `novo.${sufixo}@teste.ao`;
    const mudar = (corpo) => pedir('PUT', `/users/${u.id}`, { token: u.token, corpo });

    envioFunciona = false;
    assert.equal((await mudar({ email: novo, p_nome: 'Y' })).status, 503);
    envioFunciona = true;
    let guardado = await naBD(u.id);
    assert.equal(guardado.email, u.email);
    assert.equal(guardado.p_nome, 'mudanca');
    assert.equal(guardado.email_verificado, 1);

    assert.equal((await mudar({ email: ana.email })).status, 409);

    const r = await mudar({ email: novo });
    assert.equal(r.status, 200);
    assert.ok(!('email_verificacao_token' in r.corpo.data));
    guardado = await naBD(u.id);
    assert.equal(guardado.email, novo);
    assert.equal(guardado.email_verificado, 0);
    assert.equal(enviados.at(-1).to, novo);
    assert.equal((await entrar(novo)).status, 403);

    const token = enviados.at(-1).html.match(/token=([0-9a-f]{64})/)[1];
    assert.equal((await pedir('GET', `/auth/verify-email?token=${token}`)).status, 200);
    assert.equal((await entrar(novo)).status, 200);
  });

  test('mudar a própria palavra-passe exige a actual', async () => {
    const u = await registar('passe', { municipio_preferencial: 'Viana' });
    assert.equal((await naBD(u.id)).municipio_preferencial, 'Viana');
    const nova = 'palavra-passe-2';
    const mudar = (quem, id, corpo) => pedir('PUT', `/users/${id}`, { token: quem.token, corpo });

    const antes = (await naBD(u.id)).palavra_passe;
    for (const extra of [{}, { palavra_passe_actual: '' }, { palavra_passe_actual: 'errada-123' }, { palavra_passe_actual: ['x'] }]) {
      const r = await mudar(u, u.id, { palavra_passe: nova, p_nome: 'Mudado', ...extra });
      assert.equal(r.status, 400, JSON.stringify(extra));
    }
    let guardado = await naBD(u.id);
    assert.deepEqual([guardado.palavra_passe, guardado.p_nome], [antes, 'passe']);

    assert.equal((await mudar(u, u.id, { palavra_passe: nova, palavra_passe_actual: PASSE })).status, 200);
    assert.equal((await entrar(u.email)).status, 401);
    assert.equal((await entrar(u.email, nova)).status, 200);

    // O admin repõe a de outra pessoa, mas a dele também pede a actual
    assert.equal((await mudar(admin, u.id, { palavra_passe: PASSE })).status, 200);
    assert.equal((await mudar(admin, admin.id, { palavra_passe: nova })).status, 400);

    // Conta criada com o Google: a palavra-passe aleatória não se contorna
    await db.query("INSERT INTO Utilizador_OAuth (id_utilizador, provider, provider_user_id) VALUES (?, 'google', ?)", [u.id, `g${sufixo}`]);
    const perfilSocial = (await pedir('GET', `/users/${u.id}`, { token: u.token })).corpo.data;
    assert.deepEqual(perfilSocial.login_social, ['google']);
    assert.equal((await mudar(u, u.id, { palavra_passe: nova })).status, 400);
  });

  test('o nome de quem se regista não leva HTML para o email', async () => {
    const u = await registar('html');
    await db.query("UPDATE Utilizador SET p_nome = '<a href=x>clica</a>' WHERE id = ?", [u.id]);
    await pedir('PUT', `/users/${u.id}`, { token: u.token, corpo: { email: `html2.${sufixo}@teste.ao` } });
    assert.ok(!enviados.at(-1).html.includes('<a href=x>'));
  });

  test('avatar: só o próprio ou admin, e o caminho não é editável', async () => {
    const enviar = (token) => {
      const corpo = new FormData();
      corpo.append('avatar', new Blob([Buffer.from('imagem')], { type: 'image/png' }), 'foto.png');
      return pedir('POST', `/users/${ana.id}/upload-avatar`, { token, corpo });
    };
    assert.equal((await enviar()).status, 401);
    assert.equal((await enviar(rui.token)).status, 403);

    const ficheiro = (p) => path.join(__dirname, '../../frontend', p);
    const primeiro = await enviar(ana.token);
    assert.equal(primeiro.status, 200, JSON.stringify(primeiro.corpo));
    assert.ok(!('palavra_passe' in primeiro.corpo.data.user));
    const segundo = await enviar(admin.token);
    assert.equal(segundo.status, 200);
    assert.ok(!fs.existsSync(ficheiro(primeiro.corpo.data.avatarPath)));

    const editar = (avatar_path) =>
      pedir('PUT', `/users/${ana.id}`, { token: ana.token, corpo: { avatar_path } });
    assert.equal((await editar('../package.json')).status, 400);
    assert.equal((await editar(null)).status, 200);

    // Um caminho malicioso já gravado não apaga nada fora da pasta de avatares
    const isco = path.join(__dirname, `isco-${sufixo}.txt`);
    fs.writeFileSync(isco, 'x');
    await db.query('UPDATE Utilizador SET avatar_path = ? WHERE id = ?',
      [`../test/integracao/${path.basename(isco)}`, ana.id]);
    const terceiro = await enviar(ana.token);
    const sobreviveu = fs.existsSync(isco);
    for (const f of [isco, ficheiro(segundo.corpo.data.avatarPath), ficheiro(terceiro.corpo.data.avatarPath)]) {
      fs.rmSync(f, { force: true });
    }
    assert.ok(sobreviveu);
  });

  test('listas de compras: só o dono e o admin', async () => {
    const lista = await criar('/shopping-lists', ana.token, { nome: 'Da Ana', id_cliente: ana.id });
    const doRui = await criar('/shopping-lists', rui.token, { nome: 'Do Rui', id_cliente: rui.id });
    const item = await criar('/product-shopping-lists', ana.token, { id_lista: lista.id, id_produto: idProduto });

    const alheias = [
      ['GET', `/shopping-lists/${lista.id}`],
      ['GET', `/shopping-lists/${lista.id}/optimizar`],
      ['GET', `/shopping-lists/client/${ana.id}`],
      ['PUT', `/shopping-lists/${lista.id}`, { nome: 'Roubada' }],
      ['PATCH', `/shopping-lists/${lista.id}/restore`],
      ['DELETE', `/shopping-lists/${lista.id}`],
      ['DELETE', `/shopping-lists/${lista.id}/hard`],
      ['POST', '/shopping-lists', { nome: 'Plantada', id_cliente: ana.id }],
      ['PUT', `/shopping-lists/${doRui.id}`, { id_cliente: ana.id }],
      ['GET', `/product-shopping-lists/list/${lista.id}`],
      ['GET', `/product-shopping-lists/${item.id}`],
      ['POST', '/product-shopping-lists', { id_lista: lista.id, id_produto: idProduto }],
      ['PUT', `/product-shopping-lists/${item.id}`, { id_lista: doRui.id }],
      ['PATCH', `/product-shopping-lists/${item.id}/restore`],
      ['DELETE', `/product-shopping-lists/${item.id}`],
      ['DELETE', `/product-shopping-lists/${item.id}/hard`],
    ];
    for (const [metodo, rota, corpo] of alheias) {
      const r = await pedir(metodo, rota, { token: rui.token, corpo });
      assert.equal(r.status, 403, `${metodo} ${rota}: ${JSON.stringify(r.corpo)}`);
    }
    // O dono também não consegue empurrar um item seu para a lista de outro
    assert.equal((await pedir('PUT', `/product-shopping-lists/${item.id}`, {
      token: ana.token, corpo: { id_lista: doRui.id },
    })).status, 403);

    // Procurar por produto só mostra as listas do próprio
    const porProduto = (token) => pedir('GET', `/product-shopping-lists/product/${idProduto}`, { token });
    assert.equal((await porProduto(rui.token)).corpo.data.length, 0);
    assert.equal((await porProduto(ana.token)).corpo.data.length, 1);
    assert.equal((await porProduto(admin.token)).corpo.data.length, 1);

    // O fluxo completo da página de listas funciona para o dono
    const segunda = await criar('/shopping-lists', ana.token, { nome: 'Segunda', id_cliente: ana.id });
    const fluxo = [
      ['GET', `/shopping-lists/client/${ana.id}`],
      ['GET', `/shopping-lists/${lista.id}/optimizar`],
      ['GET', `/product-shopping-lists/list/${lista.id}`],
      ['PUT', `/shopping-lists/${lista.id}`, { nome: 'Nova', descricao: 'd' }],
      ['PUT', `/product-shopping-lists/${item.id}`, { id_lista: segunda.id }],
      ['DELETE', `/product-shopping-lists/${item.id}`],
      ['PATCH', `/product-shopping-lists/${item.id}/restore`],
      ['DELETE', `/product-shopping-lists/${item.id}/hard`],
      ['DELETE', `/shopping-lists/${lista.id}`],
      ['PATCH', `/shopping-lists/${lista.id}/restore`],
    ];
    for (const [metodo, rota, corpo] of fluxo) {
      const r = await pedir(metodo, rota, { token: ana.token, corpo });
      assert.equal(r.status, 200, `${metodo} ${rota}: ${JSON.stringify(r.corpo)}`);
    }
    for (const rota of ['/shopping-lists', '/shopping-lists/all', `/shopping-lists/${lista.id}`,
      '/product-shopping-lists', '/product-shopping-lists/deleted']) {
      assert.equal((await pedir('GET', rota, { token: admin.token })).status, 200, rota);
    }
  });
});
