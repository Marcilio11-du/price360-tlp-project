/**
 * @file components/ListPicker.js
 * @description Guardar um produto numa lista de compras: escolher a lista ou
 * criar uma, sem sair da página do produto. Também cria listas vazias, para a
 * página de listas.
 */

import { api } from '../api.js';
import { auth } from '../auth.js';
import { pedirEntrada } from '../entrada.js';
import { escapeHtml } from '../utils.js';
import { chevronRight, plus } from './icons.js';
import { modal } from './Modal.js';
import { toast } from './Toast.js';

const NOME_PRIMEIRA_LISTA = 'A minha lista';

const obterListas = async () => (await api.get(`/shopping-lists/client/${auth.getUser().id}`)).data || [];

/** Junta o produto à lista; já lá estar não é um erro para quem o quer lá. */
const juntar = async (lista, idProduto) => {
  try {
    await api.post('/product-shopping-lists', { id_lista: lista.id, id_produto: Number(idProduto) });
    toast.success(`Guardado na lista «${lista.nome}».`);
  } catch (err) {
    if (err.status !== 409) throw err;
    toast.info(`Este produto já está na lista «${lista.nome}».`);
  }
};

const criarLista = async (nome, descricao = '') => {
  const { data } = await api.post('/shopping-lists', { nome, descricao, id_cliente: auth.getUser().id });
  return { id: data.id, nome: data.nome || nome };
};

/**
 * Guarda sem perguntar quando não há escolha a fazer: na única lista, ou numa
 * lista nova para quem ainda não tem nenhuma.
 *
 * @returns {Promise<boolean>} false se houver várias listas e for preciso escolher
 */
export const guardarNaUnicaLista = async (idProduto) => {
  const listas = await obterListas();
  if (listas.length > 1) return false;
  await juntar(listas[0] || await criarLista(NOME_PRIMEIRA_LISTA), idProduto);
  return true;
};

/**
 * Formulário de lista nova.
 * @param {{ aoCriar: function({id: number, nome: string}): (void|Promise<void>) }} opcoes
 */
export const abrirNovaLista = ({ aoCriar }) => {
  modal.open({
    title: 'Nova lista',
    body: `
      <div class="form-group">
        <label for="new-list-name">Nome da lista</label>
        <input type="text" id="new-list-name" placeholder="Ex.: Compras do mês" maxlength="255" autofocus>
      </div>
      <div class="form-group">
        <label for="new-list-desc">Descrição (opcional)</label>
        <textarea id="new-list-desc"></textarea>
      </div>`,
    confirmText: 'Criar lista',
    onConfirm: async () => {
      const nome = document.querySelector('#new-list-name').value.trim();
      if (!nome) { toast.error('Escreve o nome da lista.'); return; }
      try {
        const lista = await criarLista(nome, document.querySelector('#new-list-desc').value.trim());
        modal.close();
        await aoCriar(lista);
      } catch (err) {
        if (err.status === 401) { modal.close(); pedirEntrada(null, { expirada: true }); return; }
        toast.error('Não foi possível criar a lista.');
      }
    },
  });
};

/**
 * Botão "Adicionar à lista": pede para entrar, ou deixa escolher a lista.
 * @param {number} idProduto
 * @param {string} nome
 */
export const openAddToListModal = async (idProduto, nome) => {
  const accao = { tipo: 'lista', id: Number(idProduto), nome };
  if (!auth.isAuthenticated()) { pedirEntrada(accao); return; }

  const falhou = (err) => {
    if (err.status === 401) { modal.close(); pedirEntrada(accao, { expirada: true }); return; }
    toast.error('Não foi possível guardar na lista.');
  };

  try {
    const listas = await obterListas();
    if (!listas.length) { await guardarNaUnicaLista(idProduto); return; }

    modal.open({
      title: 'Adicionar à lista',
      body: `
        <div class="list-picker">
          ${listas.map((l) => `
            <button type="button" class="list-picker__item" data-list-id="${Number(l.id)}">
              <span>${escapeHtml(l.nome)}</span>
              <span class="icon">${chevronRight}</span>
            </button>`).join('')}
        </div>
        <button type="button" class="btn btn--ghost" id="modal-new-list-btn"><span class="icon">${plus}</span>Criar nova lista</button>`,
      confirmText: null,
    });

    const raiz = document.getElementById('modal-root');
    raiz.querySelectorAll('[data-list-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await juntar(listas.find((l) => Number(l.id) === Number(btn.dataset.listId)), idProduto);
          modal.close();
        } catch (err) {
          btn.disabled = false;
          falhou(err);
        }
      });
    });
    raiz.querySelector('#modal-new-list-btn').addEventListener('click', () => {
      modal.close();
      abrirNovaLista({ aoCriar: (lista) => juntar(lista, idProduto) });
    });
  } catch (err) {
    falhou(err);
  }
};
