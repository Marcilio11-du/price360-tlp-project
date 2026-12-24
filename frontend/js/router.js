/**
 * @file router.js
 * @description Router hash-based para a SPA Xé Preço.
 * Suporta rotas protegidas (requerem auth) e rotas de admin.
 *
 * Rotas registadas em app.js:
 *   /           → HomePage
 *   /produtos   → ProductsPage
 *   /login      → LoginPage
 *   /produto    → ProductDetailPage
 *   /lista      → ShoppingListPage  (requer auth)
 *   /admin      → AdminDashboardPage (requer admin)
 */

import { auth } from './auth.js';

/** @type {Object.<string, function(HTMLElement): Promise<void>|void>} */
const routes = {};

/** Rotas que requerem utilizador autenticado */
const protectedRoutes = ['/lista', '/profile', '/alertas', '/favoritos'];

/** Rotas que requerem role 'admin' */
const adminRoutes = ['/admin'];

const TITULO = document.title;

/**
 * Posição de scroll de cada entrada do histórico. Cada entrada recebe uma chave
 * em `history.state`: se já a tiver, chegou-se lá com Voltar ou Avançar e a
 * posição é reposta; se não, é uma página nova e começa no topo.
 */
const posicoes = new Map();
let chaveActual = null;
const novaChave = () => `${Date.now()}-${Math.random()}`;

export const router = {
  /**
   * Regista um handler para um dado path.
   * @param {string} path        - Ex: '/produtos'
   * @param {function(HTMLElement): Promise<void>|void} handler
   */
  register(path, handler) {
    routes[path] = handler;
  },

  /**
   * Navega para o path dado, actualizando o hash da URL.
   * @param {string} path - Ex: '/produtos' ou '/produtos?q=arroz'
   */
  navigate(path) {
    const [rawPath, query = ''] = String(path || '/').split('?');
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    window.location.hash = `#${normalizedPath}${query ? `?${query}` : ''}`;
  },

  /**
   * Muda o URL sem voltar a desenhar a página (filtros, "Carregar mais").
   * @param {string}  path         - Ex: '/produtos?ordem=lojas'
   * @param {boolean} [substituir] - true: não cria uma entrada no histórico
   */
  updateUrl(path, substituir = false) {
    if (substituir) {
      history.replaceState(history.state, '', `#${path}`);
      return;
    }
    chaveActual = novaChave();
    history.pushState({ chave: chaveActual }, '', `#${path}`);
  },

  /**
   * Devolve o path actual sem query string.
   * @returns {string}  Ex: '/produtos'
   */
  getCurrentPath() {
    const hash = window.location.hash.slice(1) || '/';
    const basePath = hash.split('?')[0] || '/';
    if (basePath.length > 1 && basePath.endsWith('/')) {
      return basePath.slice(0, -1);
    }
    return basePath.startsWith('/') ? basePath : `/${basePath}`;
  },

  /**
   * Devolve os query params do hash actual como objecto.
   * @returns {Object.<string, string>}  Ex: { q: 'arroz' }
   */
  getQueryParams() {
    const hash = window.location.hash.slice(1) || '/';
    const qs   = hash.split('?')[1] || '';
    return Object.fromEntries(new URLSearchParams(qs));
  },

  /**
   * Resolve a rota actual: valida permissões, cria a vista em #app e chama o handler.
   * @returns {Promise<void>}
   */
  async resolve() {
    const path = this.getCurrentPath();

    // --- Protecção de rotas ---
    if (protectedRoutes.includes(path) && !auth.isAuthenticated()) {
      this.navigate('/login');
      return;
    }
    if (adminRoutes.includes(path) && !auth.isAdmin()) {
      this.navigate('/');
      return;
    }

    const handler = routes[path] || routes['/404'];
    if (!handler) return;

    const vez = (this.vez = (this.vez || 0) + 1);
    if (!history.state?.chave) history.replaceState({ chave: novaChave() }, '');
    chaveActual = history.state.chave;
    const posicao = posicoes.get(chaveActual) || 0;

    // Um elemento novo por página: os pedidos lentos da página anterior
    // escrevem no elemento antigo, já fora do documento, e não nesta.
    const vista = document.createElement('div');
    vista.className = 'app-view';
    vista.tabIndex = -1;
    document.getElementById('app').replaceChildren(vista);
    document.title = TITULO;
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (vez > 1) vista.focus({ preventScroll: true });

    await handler(vista);
    if (vez !== this.vez) return;

    // Re-observa elementos animados após cada render
    import('./animations.js').then(m => m.observeNewElements());

    if (posicao) window.scrollTo({ top: posicao, behavior: 'instant' });
  },

  /**
   * Inicializa o router: regista o listener de hashchange e resolve a rota inicial.
   */
  init() {
    history.scrollRestoration = 'manual';
    window.addEventListener('scroll', () => posicoes.set(chaveActual, window.scrollY), { passive: true });
    window.addEventListener('hashchange', () => this.resolve());
    this.resolve();
  }
};
