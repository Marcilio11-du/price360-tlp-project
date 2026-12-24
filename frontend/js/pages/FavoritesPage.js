/**
 * @file pages/FavoritesPage.js
 * @description Separador Favoritos dos Guardados (#/favoritos, requer auth).
 * Reutiliza o ProductCard com o coração activo; tirar um favorito pelo coração
 * retira-o da página, com opção de anular.
 */

import { api }         from '../api.js';
import { savedHeaderHtml } from '../components/SavedHeader.js';
import { productCardsHtml } from '../components/ProductCard.js';
import { estadoHtml, mostrarErro } from '../components/CatalogStates.js';
import { Loader }      from '../components/Loader.js';
import { decorateProductCards, invalidateFavoritesCache } from '../components/FavoriteButton.js';

export default class FavoritesPage {
  constructor(container) {
    this.container = container;
    this.favoritos = [];
  }

  async render() {
    this.container.innerHTML = `
      <main class="favorites-page page-wrapper container">
        ${savedHeaderHtml('/favoritos')}
        <p class="saved-count" id="favorites-count"></p>
        <div class="products-grid" id="favorites-grid">${Loader.renderSkeleton(4)}</div>
      </main>
    `;

    // Tirar ou repor (Anular) um favorito actualiza a página
    const pagina = this.container;
    const actualizar = () => {
      if (pagina.isConnected) this.loadFavorites();
      else document.removeEventListener('favoritos-mudaram', actualizar);
    };
    document.addEventListener('favoritos-mudaram', actualizar);

    await this.loadFavorites();
  }

  async loadFavorites() {
    const grid = this.container.querySelector('#favorites-grid');
    try {
      invalidateFavoritesCache();
      const res = await api.get('/favorites');
      this.favoritos = res.data || [];
      this.renderList();
    } catch (err) {
      if (err.status === 401) return; // app.js leva ao login
      mostrarErro(grid, 'Não foi possível carregar os favoritos.', () => this.loadFavorites());
    }
  }

  renderList() {
    const grid = this.container.querySelector('#favorites-grid');
    const total = this.favoritos.length;
    this.container.querySelector('#favorites-count').textContent = total
      ? `${total} favorito${total === 1 ? '' : 's'}`
      : '';

    if (!total) {
      grid.innerHTML = estadoHtml('Ainda não tens favoritos', 'Toca no coração de um produto para o guardares aqui.',
        '<a class="btn btn--primary" href="#/produtos">Ver produtos</a>');
      return;
    }

    grid.innerHTML = productCardsHtml(this.favoritos.map((f) => ({ ...f, id: f.id_produto })));
    decorateProductCards(grid);
  }
}
