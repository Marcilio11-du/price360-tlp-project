/**
 * @file pages/ProductsPage.js
 * @description Listagem de produtos, paginada e ordenada no servidor.
 * O estado vive todo no URL (#/produtos?q=&categoria=&ordem=&pagina=), para o
 * botão Voltar devolver a mesma lista.
 */

import { api }              from '../api.js';
import { router }           from '../router.js';
import { productCardsHtml } from '../components/ProductCard.js';
import { decorateProductCards } from '../components/FavoriteButton.js';
import { estadoHtml, mostrarCatalogoVazio, mostrarErro } from '../components/CatalogStates.js';
import { Loader }           from '../components/Loader.js';
import { x }                from '../components/icons.js';
import { escapeHtml, plural } from '../utils.js';

const POR_PAGINA = 24;
/** Máximo que a API devolve num só pedido, em páginas inteiras. */
const PAGINAS_POR_PEDIDO = 8;

/** As mesmas ordens que a API aceita (ORDENS_VALIDAS); a primeira é a inicial. */
const ORDENS = [
  ['lojas', 'Mais lojas'],
  ['nome', 'Nome (A–Z)'],
  ['preco-asc', 'Preço mais baixo'],
  ['preco-desc', 'Preço mais alto'],
  ['poupanca', 'Maior poupança'],
];

const inteiro = (valor) => (/^[1-9]\d{0,8}$/.test(valor || '') ? Number(valor) : null);

export default class ProductsPage {
  constructor(container) {
    this.container = container;
    this.pedido = 0;
  }

  async render() {
    const params = router.getQueryParams();
    this.q = (params.q || '').trim();
    this.categoria = inteiro(params.categoria);
    this.ordem = ORDENS.some(([id]) => id === params.ordem) ? params.ordem : ORDENS[0][0];
    this.pagina = inteiro(params.pagina) || 1;
    if (this.q) document.title = `${this.q} | Xé Preço`;

    this.container.innerHTML = `
      <main class="products-page page-wrapper container">
        <header class="products-page__header">
          <h1 class="products-page__title">${this.q ? `Resultados para “${escapeHtml(this.q)}”` : 'Produtos'}</h1>
          ${this.q ? `<a class="products-page__clear" href="${escapeHtml(`#${this._url({ q: '' })}`)}"><span class="icon">${x}</span>Limpar pesquisa</a>` : ''}
        </header>
        <div class="products-page__toolbar">
          <p class="products-page__count" id="products-count" role="status"></p>
          <label class="select-field">
            <span>Categoria</span>
            <select id="products-category"><option value="">Todas</option></select>
          </label>
          <label class="select-field">
            <span>Ordenar por</span>
            <select id="products-sort">
              ${ORDENS.map(([id, nome]) => `<option value="${id}" ${id === this.ordem ? 'selected' : ''}>${nome}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="products-grid" id="products-grid"></div>
        <div class="products-page__more" id="products-more"></div>
      </main>`;

    this.grid = this.container.querySelector('#products-grid');
    this.contagem = this.container.querySelector('#products-count');
    this.mais = this.container.querySelector('#products-more');

    this.container.querySelector('#products-category').addEventListener('change', (e) => {
      this._filtrar({ categoria: inteiro(e.target.value) });
    });
    this.container.querySelector('#products-sort').addEventListener('change', (e) => {
      this._filtrar({ ordem: e.target.value });
    });

    await Promise.all([this._loadCategories(), this._load()]);
  }

  /** Caminho da listagem com as alterações dadas; omite os valores por defeito. */
  _url(alteracoes = {}) {
    const { q, categoria, ordem, pagina } = {
      q: this.q, categoria: this.categoria, ordem: this.ordem, pagina: 1, ...alteracoes,
    };
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (categoria) params.set('categoria', categoria);
    if (ordem !== ORDENS[0][0]) params.set('ordem', ordem);
    if (pagina > 1) params.set('pagina', pagina);
    const texto = params.toString();
    return `/produtos${texto ? `?${texto}` : ''}`;
  }

  /** Aplica um filtro sem redesenhar a página: o foco fica no controlo usado. */
  _filtrar(alteracoes) {
    Object.assign(this, alteracoes, { pagina: 1 });
    router.updateUrl(this._url());
    if (this.q) this.container.querySelector('.products-page__clear').href = `#${this._url({ q: '' })}`;
    this._load();
  }

  async _loadCategories() {
    const select = this.container.querySelector('#products-category');
    try {
      const categorias = ((await api.get('/categories')).data || [])
        .filter((c) => c.totalProdutos > 0 || c.id === this.categoria);
      // Sem número ao lado do nome: com uma pesquisa activa estaria errado
      select.insertAdjacentHTML('beforeend', categorias.map((c) =>
        `<option value="${Number(c.id)}" ${c.id === this.categoria ? 'selected' : ''}>${escapeHtml(c.nome)}</option>`).join(''));
    } catch {
      select.closest('label').hidden = true;
    }
  }

  /** Pede `paginas` páginas a partir da página `inicio` (0 é a primeira). */
  async _pedir(inicio, paginas) {
    const produtos = [];
    let total = 0;
    for (let feitas = 0; feitas < paginas; feitas += PAGINAS_POR_PEDIDO) {
      const params = new URLSearchParams({
        ordem: this.ordem,
        limit: Math.min(paginas - feitas, PAGINAS_POR_PEDIDO) * POR_PAGINA,
        offset: (inicio + feitas) * POR_PAGINA,
      });
      if (this.q) params.set('q', this.q);
      if (this.categoria) params.set('categoria', this.categoria);
      const res = await api.get(`/store-products/grouped?${params}`);
      produtos.push(...(res.data || []));
      total = res.paginacao.total;
      if (produtos.length + inicio * POR_PAGINA >= total) break;
    }
    return { produtos, total };
  }

  /** Carrega a lista do início até à página actual. */
  async _load() {
    const pedido = ++this.pedido;
    this.grid.innerHTML = Loader.renderSkeleton(8);
    this.mais.innerHTML = '';
    this.contagem.textContent = 'A carregar…';

    try {
      const { produtos, total } = await this._pedir(0, this.pagina);
      if (pedido !== this.pedido) return;
      if (!total) {
        await this._renderVazio();
        return;
      }
      this.grid.innerHTML = productCardsHtml(produtos);
      this._actualizarTotal(produtos.length, total);
      decorateProductCards(this.grid);
    } catch {
      if (pedido !== this.pedido) return;
      this.contagem.textContent = '';
      mostrarErro(this.grid, 'Não foi possível carregar os produtos.', () => this._load());
    }
  }

  async _renderVazio() {
    this.contagem.textContent = '0 produtos';
    if (!this.q && !this.categoria) {
      await mostrarCatalogoVazio(this.grid);
      return;
    }
    this.grid.innerHTML = estadoHtml(
      'Nenhum produto encontrado',
      this.categoria ? 'Experimenta outro nome ou procura em todas as categorias.' : 'Experimenta um nome mais curto, só com a marca ou o modelo.',
      this.categoria && this.q
        ? `<a class="btn btn--primary" href="${escapeHtml(`#${this._url({ categoria: null })}`)}">Procurar em todas as categorias</a>`
        : '<a class="btn btn--primary" href="#/produtos">Ver todos os produtos</a>');
  }

  /** Total real de resultados e botão para a página seguinte. */
  _actualizarTotal(visiveis, total) {
    this.contagem.textContent = plural(total, 'produto');
    if (visiveis >= total) {
      this.mais.innerHTML = '';
      return;
    }
    this.mais.innerHTML = `
      <p>A ver ${visiveis} de ${total}</p>
      <button type="button" class="btn btn--outline">Carregar mais</button>`;
    this.mais.querySelector('button').addEventListener('click', (e) => this._carregarMais(e.currentTarget));
  }

  async _carregarMais(botao) {
    const pedido = ++this.pedido;
    botao.disabled = true;
    botao.textContent = 'A carregar…';
    try {
      const { produtos, total } = await this._pedir(this.pagina, 1);
      if (pedido !== this.pedido) return;
      this.pagina += 1;
      router.updateUrl(this._url({ pagina: this.pagina }), true);

      const antes = this.grid.children.length;
      this.grid.insertAdjacentHTML('beforeend', productCardsHtml(produtos));
      this._actualizarTotal(this.grid.children.length, total);
      decorateProductCards(this.grid);
      // Quem usa teclado continua no primeiro produto novo
      this.grid.children[antes]?.querySelector('a').focus({ preventScroll: true });
    } catch {
      if (pedido !== this.pedido) return;
      botao.disabled = false;
      botao.textContent = 'Não deu. Tentar de novo';
    }
  }
}
