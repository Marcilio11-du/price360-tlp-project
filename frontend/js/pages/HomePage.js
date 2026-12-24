/**
 * @file pages/HomePage.js
 * @description Página inicial: pesquisa, categorias e produtos que já se podem
 * comparar entre lojas.
 */

import { api }               from '../api.js';
import { CategoryCard }      from '../components/CategoryCard.js';
import { productCardsHtml }  from '../components/ProductCard.js';
import { decorateProductCards } from '../components/FavoriteButton.js';
import { mostrarCatalogoVazio, mostrarErro } from '../components/CatalogStates.js';
import { Footer }            from '../components/Footer.js';
import { openSearchModal }   from '../components/SearchModal.js';
import { Loader }            from '../components/Loader.js';
import { search }            from '../components/icons.js';

const MAX_CATEGORIAS = 8;
const MAX_PRODUTOS = 8;

export default class HomePage {
  constructor(container) {
    this.container = container;
  }

  async render() {
    this.container.innerHTML = `
      <main class="home">
        <section class="home-hero container">
          <h1 class="home-hero__title">Vê onde está mais barato, antes de comprares</h1>
          <p class="home-hero__subtitle">Pesquisa, compara 3 lojas, compra na melhor.</p>
          <button class="home-search" id="home-search" type="button" aria-haspopup="dialog">
            <span class="icon">${search}</span>
            <span class="home-search__hint">Que produto procuras?</span>
            <span class="home-search__go">Pesquisar</span>
          </button>
        </section>

        <section class="container home-section" id="home-categories" aria-labelledby="titulo-categorias">
          <h2 class="home-section__title" id="titulo-categorias">Categorias</h2>
          <div class="categories-row">${Loader.renderCategorySkeleton(MAX_CATEGORIAS)}</div>
        </section>

        <section class="container home-section" aria-labelledby="titulo-produtos">
          <div class="home-section__header">
            <h2 class="home-section__title" id="titulo-produtos">Compara estes produtos</h2>
            <a href="#/produtos?ordem=lojas" class="link-more">Ver todos</a>
          </div>
          <div class="products-grid" id="home-products">${Loader.renderSkeleton(4)}</div>
        </section>

        <div id="footer-root"></div>
      </main>`;

    new Footer().init(this.container.querySelector('#footer-root'));
    this._bindSearch();
    await Promise.all([this._loadCategories(), this._loadProducts()]);
  }

  /**
   * A pesquisa da barra só aparece quando a grande sai do ecrã: assim há sempre
   * uma pesquisa à vista, e nunca duas.
   */
  _bindSearch() {
    const botao = this.container.querySelector('#home-search');
    botao.addEventListener('click', () => openSearchModal());

    const observador = new IntersectionObserver(([entrada]) => {
      if (!botao.isConnected) {
        document.body.classList.remove('search-in-page');
        observador.disconnect();
        return;
      }
      document.body.classList.toggle('search-in-page', entrada.isIntersecting);
    }, { rootMargin: '-70px 0px 0px 0px' });
    observador.observe(botao);
  }

  /** As categorias com mais produtos. Sem elas a página continua a servir. */
  async _loadCategories() {
    const seccao = this.container.querySelector('#home-categories');
    try {
      const categorias = ((await api.get('/categories')).data || [])
        .filter((c) => c.totalProdutos > 0)
        .sort((a, b) => b.totalProdutos - a.totalProdutos)
        .slice(0, MAX_CATEGORIAS);
      if (!categorias.length) throw new Error('sem categorias');
      seccao.querySelector('.categories-row').innerHTML =
        categorias.map((c) => new CategoryCard(c).render()).join('');
    } catch {
      seccao.remove();
    }
  }

  async _loadProducts() {
    const grid = this.container.querySelector('#home-products');
    try {
      const produtos = (await api.get(`/store-products/grouped?ordem=lojas&limit=${MAX_PRODUTOS}`)).data || [];
      if (!produtos.length) {
        await mostrarCatalogoVazio(grid);
        return;
      }
      // Só promete comparação se houver produtos em mais de uma loja
      const comparaveis = produtos.filter((p) => p.total_lojas > 1);
      if (!comparaveis.length) this.container.querySelector('#titulo-produtos').textContent = 'Produtos no catálogo';
      grid.innerHTML = productCardsHtml(comparaveis.length ? comparaveis : produtos);
      decorateProductCards(grid);
    } catch {
      mostrarErro(grid, 'Não foi possível carregar os produtos.', () => {
        grid.innerHTML = Loader.renderSkeleton(4);
        this._loadProducts();
      });
    }
  }
}
