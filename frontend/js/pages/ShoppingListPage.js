/**
 * @file pages/ShoppingListPage.js
 * @description Separador Listas dos Guardados (#/lista, requer auth).
 *
 * Mostra onde comprar a lista: dividida pelas lojas mais baratas ou toda numa
 * só. As contas vêm da API (`/shopping-lists/:id/optimizar`), com a mesma regra
 * de ofertas da comparação de um produto.
 */

import { api } from '../api.js';
import { auth } from '../auth.js';
import { estadoHtml, mostrarErro } from '../components/CatalogStates.js';
import { check, clock, external, plus, x } from '../components/icons.js';
import { abrirNovaLista } from '../components/ListPicker.js';
import { Loader } from '../components/Loader.js';
import { modal } from '../components/Modal.js';
import { savedHeaderHtml } from '../components/SavedHeader.js';
import { toast } from '../components/Toast.js';
import { escapeHtml, formatDate, formatPrice, plural, safeUrl } from '../utils.js';

const DIVIDIR = 'dividir', UMA_LOJA = 'uma-loja';

/** Agrupa as ofertas por loja, da que tem mais produtos para a que tem menos. */
const agruparPorLoja = (ofertas) => {
  const lojas = new Map();
  for (const o of ofertas) {
    if (!lojas.has(o.id_loja)) lojas.set(o.id_loja, { id: o.id_loja, nome: o.loja_nome, ofertas: [] });
    lojas.get(o.id_loja).ofertas.push(o);
  }
  return [...lojas.values()].sort((a, b) => b.ofertas.length - a.ofertas.length);
};

export default class ShoppingListPage {
  constructor(container) {
    this.container = container;
    this.listas = [];
    this.idActiva = null;
  }

  async render() {
    this.container.innerHTML = `
      <main class="lists-page page-wrapper container">
        ${savedHeaderHtml('/lista')}
        <div id="lists-content">${Loader.render()}</div>
      </main>`;
    await this.carregarListas();
  }

  get conteudo() { return this.container.querySelector('#lists-content'); }

  /** @param {number} [idActiva] - Lista a mostrar; por defeito mantém a actual */
  async carregarListas(idActiva = this.idActiva) {
    try {
      this.listas = (await api.get(`/shopping-lists/client/${auth.getUser().id}`)).data || [];
    } catch (err) {
      if (err.status === 401) return; // app.js leva ao login
      mostrarErro(this.conteudo, 'Não foi possível carregar as listas.', () => this.carregarListas());
      return;
    }

    if (!this.listas.length) {
      this.conteudo.innerHTML = estadoHtml('Ainda não tens listas',
        'Junta os produtos que queres comprar e vê onde fica mais barato.',
        '<button type="button" class="btn btn--primary js-nova-lista">Criar lista</button>');
      this.ligarNovaLista();
      return;
    }

    this.idActiva = (this.listas.find((l) => l.id === idActiva) || this.listas[0]).id;
    this.conteudo.innerHTML = `
      <div class="list-switcher" role="group" aria-label="Escolher lista">
        ${this.listas.map((l) => `
          <button type="button" class="list-chip" data-lista="${Number(l.id)}" aria-pressed="${l.id === this.idActiva}">${escapeHtml(l.nome)}</button>`).join('')}
        <button type="button" class="list-chip list-chip--new js-nova-lista"><span class="icon">${plus}</span>Nova lista</button>
      </div>
      <section id="list-detail"></section>`;
    this.ligarNovaLista();
    this.conteudo.querySelectorAll('[data-lista]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.idActiva = Number(btn.dataset.lista);
        this.conteudo.querySelectorAll('[data-lista]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        this.carregarLista();
      });
    });
    await this.carregarLista();
  }

  ligarNovaLista() {
    this.conteudo.querySelector('.js-nova-lista').addEventListener('click', () => abrirNovaLista({
      aoCriar: (lista) => {
        toast.success('Lista criada.');
        return this.carregarListas(lista.id);
      },
    }));
  }

  /** Lê os produtos da lista activa e onde ficam mais baratos. */
  async carregarLista() {
    const id = this.idActiva;
    const detalhe = this.container.querySelector('#list-detail');
    detalhe.innerHTML = Loader.render();
    try {
      const [itens, plano] = await Promise.all([
        api.get(`/product-shopping-lists/list/${id}`),
        api.get(`/shopping-lists/${id}/optimizar`),
      ]);
      if (id !== this.idActiva) return; // entretanto escolheu outra
      this.itens = itens.data || [];
      this.plano = plano.data;
      this.modo = this.plano.poupanca_estimativa === 0 ? UMA_LOJA : DIVIDIR;
      this.desenharLista();
    } catch (err) {
      if (err.status === 401) return;
      mostrarErro(detalhe, 'Não foi possível carregar a lista.', () => this.carregarLista());
    }
  }

  desenharLista() {
    const lista = this.listas.find((l) => l.id === this.idActiva);
    const detalhe = this.container.querySelector('#list-detail');
    const { itens_indisponiveis: semStock } = this.plano;

    detalhe.innerHTML = `
      <div class="list-head">
        <div>
          <h2>${escapeHtml(lista.nome)}</h2>
          <p>${plural(this.itens.length, 'produto')}${lista.descricao ? `. ${escapeHtml(lista.descricao)}` : ''}</p>
        </div>
        <div class="list-head__actions">
          <button type="button" class="btn btn--quiet btn--sm" id="edit-list-btn">Editar</button>
          <button type="button" class="btn btn--quiet btn--sm" id="delete-list-btn">Eliminar</button>
        </div>
      </div>
      ${!this.itens.length ? estadoHtml('Lista vazia', 'Abre um produto e carrega em «Adicionar à lista».',
        '<a class="btn btn--primary" href="#/produtos">Ver produtos</a>') : `
        ${this.opcoesHtml()}
        <div id="list-stores"></div>
        ${semStock.length ? `
          <section class="list-store list-store--soldout">
            <h3>Esgotado em todas as lojas <small>fora dos totais</small></h3>
            <ul>${semStock.map((i) => this.produtoHtml(i.id_produto)).join('')}</ul>
          </section>` : ''}
        <a class="btn btn--outline list-add" href="#/produtos"><span class="icon">${plus}</span>Juntar produtos</a>`}`;

    detalhe.querySelector('#edit-list-btn').addEventListener('click', () => this.editar(lista));
    detalhe.querySelector('#delete-list-btn').addEventListener('click', () => this.eliminar(lista));
    if (!this.itens.length) return;

    this.desenharLojas();
    detalhe.querySelectorAll('input[name="modo-compra"]').forEach((radio) => {
      radio.addEventListener('change', () => { this.modo = radio.value; this.desenharLojas(); });
    });
    detalhe.addEventListener('click', this.aoRemover);
  }

  /** As duas formas de comprar, com os totais. Só há escolha se diferirem. */
  opcoesHtml() {
    const { itens, itens_indisponiveis: semStock, total_otimizado: total, total_por_loja_unica: unicas, poupanca_estimativa: poupanca } = this.plano;
    if (!itens.length) return '';

    const antigos = itens.some((i) => i.desactualizada)
      ? `<p class="notice"><span class="icon">${clock}</span>Há preços com mais de 48 horas, confirma na loja.</p>` : '';
    const [melhor] = unicas;
    const quantos = semStock.length ? `os ${itens.length} produtos disponíveis` : 'todos os produtos';

    if (itens.length === 1 || poupanca === 0) {
      return `${antigos}
        <div class="list-total">
          <p><span class="icon">${check}</span>${itens.length === 1
            ? `Mais barato na ${escapeHtml(itens[0].loja_nome)}`
            : `A ${escapeHtml(melhor.loja_nome)} tem o melhor preço para ${quantos}`}</p>
          <strong>${formatPrice(total)}</strong>
        </div>`;
    }

    const lojas = new Set(itens.map((i) => i.id_loja)).size;
    const opcao = (modo, titulo, texto, valor, etiqueta = '') => `
      <label class="list-option">
        <input type="radio" name="modo-compra" value="${modo}" ${modo === this.modo ? 'checked' : ''}>
        <span class="list-option__title">${titulo}${etiqueta ? `<span class="list-option__tag">${etiqueta}</span>` : ''}</span>
        <span class="list-option__text">${texto}</span>
        <strong>${formatPrice(valor)}</strong>
      </label>`;

    if (!melhor) {
      return `${antigos}
        <div class="list-total">
          <p>Total a comprar em ${lojas} lojas</p>
          <strong>${formatPrice(total)}</strong>
          <small>Nenhuma loja tem ${quantos}.</small>
        </div>`;
    }
    return `${antigos}
      <fieldset class="list-options">
        <legend>Como queres comprar?</legend>
        ${opcao(DIVIDIR, `Dividir por ${lojas} lojas`, 'Cada produto onde é mais barato', total, `Menos ${formatPrice(poupanca)}`)}
        ${opcao(UMA_LOJA, 'Tudo numa loja', escapeHtml(melhor.loja_nome), melhor.total)}
      </fieldset>`;
  }

  /** Produtos agrupados pela loja onde se compram na opção escolhida. */
  desenharLojas() {
    const ofertas = this.modo === UMA_LOJA ? this.plano.total_por_loja_unica[0].itens : this.plano.itens;
    this.container.querySelector('#list-stores').innerHTML = agruparPorLoja(ofertas).map((loja) => `
      <section class="list-store">
        <h3><a href="#/loja?id=${Number(loja.id)}">${escapeHtml(loja.nome)}</a>
          <span>${formatPrice(loja.ofertas.reduce((s, o) => s + Math.round(o.preco * 100), 0) / 100)}</span></h3>
        <ul>${loja.ofertas.map((o) => this.produtoHtml(o.id_produto, o)).join('')}</ul>
      </section>`).join('');
  }

  /** Linha de um produto; sem oferta (esgotado) fica só o nome. */
  produtoHtml(idProduto, oferta) {
    const item = this.itens.find((i) => i.id_produto === idProduto);
    if (!item) return '';
    const nome = escapeHtml(item.produto_nome);
    const url = safeUrl(oferta?.produto_url);
    return `
      <li class="list-row">
        <div class="list-row__info">
          <a href="#/produto?id=${Number(idProduto)}">${nome}</a>
          ${oferta?.desactualizada ? `<small><span class="icon">${clock}</span>Preço de ${formatDate(oferta.data_atualizacao)}, há mais de 48 horas</small>` : ''}
        </div>
        ${oferta ? `<strong>${formatPrice(oferta.preco)}</strong>` : ''}
        ${url ? `<a class="list-row__go" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"
            aria-label="Ver ${nome} na loja ${escapeHtml(oferta.loja_nome)} (abre noutro separador)">Ver na loja<span class="icon">${external}</span></a>` : ''}
        <button type="button" class="list-row__remove" data-item="${Number(item.id)}" aria-label="Tirar ${nome} da lista"><span class="icon">${x}</span></button>
      </li>`;
  }

  aoRemover = async (e) => {
    const btn = e.target.closest('.list-row__remove');
    if (!btn) return;
    btn.disabled = true;
    const id = Number(btn.dataset.item);
    try {
      await api.delete(`/product-shopping-lists/${id}`);
      toast.success('Produto tirado da lista.', { texto: 'Anular', aoClicar: () => this.repor(id) });
      await this.carregarLista();
    } catch (err) {
      btn.disabled = false;
      if (err.status !== 401) toast.error('Não foi possível tirar o produto.');
    }
  };

  async repor(idItem) {
    try {
      await api.patch(`/product-shopping-lists/${idItem}/restore`);
      if (this.container.isConnected) await this.carregarLista();
    } catch {
      toast.error('Não foi possível repor o produto.');
    }
  }

  editar(lista) {
    modal.open({
      title: 'Editar lista',
      body: `
        <div class="form-group">
          <label for="edit-list-name">Nome da lista</label>
          <input type="text" id="edit-list-name" value="${escapeHtml(lista.nome)}" maxlength="255" autofocus>
        </div>
        <div class="form-group">
          <label for="edit-list-desc">Descrição (opcional)</label>
          <textarea id="edit-list-desc">${escapeHtml(lista.descricao || '')}</textarea>
        </div>`,
      confirmText: 'Guardar alterações',
      onConfirm: async () => {
        const nome = document.querySelector('#edit-list-name').value.trim();
        const descricao = document.querySelector('#edit-list-desc').value.trim();
        if (!nome) { toast.error('Escreve o nome da lista.'); return; }
        try {
          await api.put(`/shopping-lists/${lista.id}`, { nome, descricao });
          modal.close();
          toast.success('Lista actualizada.');
          await this.carregarListas();
        } catch {
          toast.error('Não foi possível actualizar a lista.');
        }
      },
    });
  }

  eliminar(lista) {
    modal.open({
      title: 'Eliminar lista',
      body: `<p>Eliminar a lista «${escapeHtml(lista.nome)}» e os produtos que lá estão?</p>`,
      confirmText: 'Eliminar',
      onConfirm: async () => {
        try {
          await api.delete(`/shopping-lists/${lista.id}`);
          modal.close();
          toast.success('Lista eliminada.');
          await this.carregarListas();
        } catch {
          toast.error('Não foi possível eliminar a lista.');
        }
      },
    });
  }
}
