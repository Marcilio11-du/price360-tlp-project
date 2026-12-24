/**
 * @file pages/FavoritesPage.js
 * @description Página "Os meus Favoritos" (#/favoritos, requer auth).
 * Reutiliza o ProductCard com o coração pré-activado; remover via
 * coração actualiza a lista localmente.
 */

import { api }         from '../api.js';
import { router }      from '../router.js';
import { auth }        from '../auth.js';
import { toast }       from '../components/Toast.js';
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
        <div class="products-page__header">
          <h1 class="products-page__title">Os meus favoritos</h1>
        </div>
        <p class="products-page__count" id="favorites-count"></p>
        <div class="products-grid" id="favorites-grid">${Loader.renderSkeleton(4)}</div>
      </main>
    `;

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
      if (err?.status === 401) {
        // Sessão expirada: sem isto a página ficava só com
        // "Erro ao carregar" (o token dura 24h).
        toast.info('A tua sessão expirou. Entra de novo para veres os favoritos.');
        auth.logout();
        router.navigate('/login');
        return;
      }
      if (grid) mostrarErro(grid, 'Não foi possível carregar os favoritos.', () => this.loadFavorites());
    }
  }

  renderList() {
    const grid  = this.container.querySelector('#favorites-grid');
    const count = this.container.querySelector('#favorites-count');
    if (!grid) return;

    if (count) {
      count.textContent = `${this.favoritos.length} favorito${this.favoritos.length !== 1 ? 's' : ''}`;
    }

    if (this.favoritos.length === 0) {
      grid.innerHTML = estadoHtml('Ainda não tens favoritos', 'Toca no coração de um produto para o guardares aqui.',
        '<a class="btn btn--primary" href="#/produtos">Ver produtos</a>');
      return;
    }

    grid.innerHTML = productCardsHtml(this.favoritos.map((f) => ({ ...f, id: f.id_produto })));

    // Corações pré-activados + remoção em directo
    decorateProductCards(grid).then(() => {
      this.favoritos.forEach((f) => {
        const btn = grid.querySelector(`.btn-fav[data-produto="${f.id_produto}"]`);
        btn?.addEventListener('click', () => {
          setTimeout(async () => {
            try {
              const check = await api.get('/favorites/ids');
              if (!(check.data || []).includes(f.id_produto)) {
                this.favoritos = this.favoritos.filter((x) => x.id_produto !== f.id_produto);
                this.renderList();
              }
            } catch { /* silencioso */ }
          }, 250);
        });
      });
    });
  }
}
