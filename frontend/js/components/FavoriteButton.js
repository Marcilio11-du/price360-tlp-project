/**
 * @file components/FavoriteButton.js
 * @description Coração de favoritos nos product-cards.
 * `decorateProductCards(container)` adiciona o botão a todos os cards
 * do container, marca os já favoritados (via /favorites/ids) e liga
 * os cliques ao toggle na API.
 */

import { api } from '../api.js';
import { auth } from '../auth.js';
import { router } from '../router.js';
import { toast } from './Toast.js';
import { heart } from './icons.js';

/** Cache curto dos ids favoritados do utilizador (uma fetch por página). */
let favIdsCache = null;

export const invalidateFavoritesCache = () => { favIdsCache = null; };

/** Marca um botão como activo/inactivo, também para leitores de ecrã. */
const setActive = (btn, active) => {
  btn.classList.toggle('btn-fav--active', active);
  btn.setAttribute('aria-pressed', String(active));
};

const toggleFavorite = async (e, btn) => {
  e.preventDefault();
  e.stopPropagation();

  if (!auth.isAuthenticated()) {
    toast.info('Entra na tua conta para guardar favoritos.');
    router.navigate('/login');
    return;
  }

  const pid = Number(btn.dataset.produto);
  const wasActive = btn.classList.contains('btn-fav--active');

  // Optimista: actualiza já, reverte se falhar.
  setActive(btn, !wasActive);

  try {
    if (wasActive) {
      await api.delete(`/favorites/${pid}`);
      toast.success('Removido dos favoritos.');
    } else {
      await api.post('/favorites', { id_produto: pid });
      toast.success('Adicionado aos favoritos.');
    }
    favIdsCache = null;
  } catch (err) {
    setActive(btn, wasActive);
    favIdsCache = null;
    toast.error('Não foi possível actualizar os favoritos.');
  }
};

/** Ids favoritados pelo utilizador; vazio sem sessão ou se a API falhar. */
const loadFavoriteIds = async () => {
  if (!auth.isAuthenticated()) return new Set();
  try {
    if (!favIdsCache) favIdsCache = new Set((await api.get('/favorites/ids')).data || []);
    return favIdsCache;
  } catch {
    return new Set();
  }
};

/**
 * Cria o botão de coração de um produto.
 * @param {number} idProduto
 * @param {string} nome - Nome do produto, para o rótulo do botão
 * @returns {Promise<HTMLButtonElement>}
 */
export const createFavoriteButton = async (idProduto, nome) => {
  const ids = await loadFavoriteIds();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-fav';
  btn.dataset.produto = String(idProduto);
  btn.setAttribute('aria-label', `Guardar ${nome} nos favoritos`);
  btn.innerHTML = heart;
  setActive(btn, ids.has(idProduto));
  btn.addEventListener('click', (e) => toggleFavorite(e, btn));
  return btn;
};

/**
 * Acrescenta o coração a todos os .product-card dentro de container.
 * Idempotente: os cartões que já o têm são ignorados.
 *
 * @param {HTMLElement} container
 */
export const decorateProductCards = async (container) => {
  if (!container) return;
  await loadFavoriteIds();
  await Promise.all([...container.querySelectorAll('.product-card')].map(async (card) => {
    const nome = card.querySelector('.product-card__name')?.textContent.trim() || 'produto';
    const btn = await createFavoriteButton(Number(card.dataset.produto), nome);
    if (!card.querySelector('.btn-fav')) card.append(btn);
  }));
};
