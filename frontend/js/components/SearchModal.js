/**
 * @file components/SearchModal.js
 * @description Pesquisa global. Sugere produtos com preço e número de lojas
 * enquanto se escreve; setas, Enter e Esc funcionam a partir do campo.
 * Enter sem sugestão escolhida abre a lista completa de resultados.
 */

import { api } from '../api.js';
import { router } from '../router.js';
import { search, x } from './icons.js';
import { debounce, escapeHtml, formatPrice, plural, productImgHtml } from '../utils.js';

const CLOSE_DURATION = 260;
const MIN_CHARS = 2;
const MAX_SUGGESTIONS = 6;

let overlay = null;
let input = null;
let resultsEl = null;
let selectedIndex = -1;
let abortController = null;
let previousFocus = null;

const opcoes = () => [...resultsEl.querySelectorAll('[role="option"]')];
const resultadosUrl = () => `/produtos?q=${encodeURIComponent(input.value.trim())}`;

const linhaHtml = (p, i) => `
  <a class="search-modal__item" role="option" id="sugestao-${i}" tabindex="-1" href="#/produto?id=${Number(p.id)}">
    <span class="search-modal__thumb">${productImgHtml(p.imagem, '')}</span>
    <span class="search-modal__info">
      <span class="search-modal__name">${escapeHtml(p.nome)}</span>
      <span class="search-modal__meta">${p.disponivel
        ? `<strong>${formatPrice(p.preco_min)}</strong> · ${plural(p.total_lojas, 'loja')}`
        : 'Indisponível'}</span>
    </span>
  </a>`;

const mensagem = (html) => {
  selectedIndex = -1;
  input.removeAttribute('aria-activedescendant');
  resultsEl.innerHTML = html ? `<p class="search-modal__message" role="status">${html}</p>` : '';
};

const renderResults = (produtos, total) => {
  if (!produtos.length) {
    mensagem(`Nenhum produto encontrado para “${escapeHtml(input.value.trim())}”.`);
    return;
  }
  mensagem('');
  resultsEl.innerHTML = `
    <div role="listbox" aria-label="Sugestões">
      ${produtos.map(linhaHtml).join('')}
      <a class="search-modal__all" role="option" id="sugestao-todos" tabindex="-1" href="${escapeHtml(`#${resultadosUrl()}`)}">
        ${total > produtos.length ? `Ver os ${total} resultados` : 'Abrir na lista de produtos'}
      </a>
    </div>`;
};

const setSelected = (index) => {
  const els = opcoes();
  if (!els.length) return;
  selectedIndex = (index + els.length) % els.length;
  els.forEach((el, i) => {
    el.classList.toggle('is-selected', i === selectedIndex);
    el.setAttribute('aria-selected', String(i === selectedIndex));
  });
  input.setAttribute('aria-activedescendant', els[selectedIndex].id);
  els[selectedIndex].scrollIntoView({ block: 'nearest' });
};

const fetchSuggestions = async () => {
  if (!overlay) return;
  abortController?.abort();
  const q = input.value.trim();
  if (q.length < MIN_CHARS) {
    mensagem('');
    return;
  }

  const pedido = (abortController = new AbortController());
  if (!opcoes().length) mensagem('A procurar…');
  try {
    // Primeiro os que se podem comparar em mais lojas; os esgotados ficam no fim
    const res = await api.get(
      `/store-products/grouped?q=${encodeURIComponent(q)}&ordem=lojas&limit=${MAX_SUGGESTIONS}`,
      { signal: pedido.signal },
    );
    if (overlay && !pedido.signal.aborted) renderResults(res.data || [], res.paginacao.total);
  } catch {
    if (overlay && !pedido.signal.aborted) mensagem('Não foi possível procurar agora. Tenta de novo.');
  }
};

const onKeyDown = (e) => {
  if (e.key === 'Escape') close();
  if (e.key === 'ArrowDown') { e.preventDefault(); setSelected(selectedIndex + 1); }
  if (e.key === 'ArrowUp') { e.preventDefault(); setSelected(selectedIndex < 0 ? -1 : selectedIndex - 1); }
  if (e.key === 'Tab') {
    // O foco fica dentro da janela: campo e botão de fechar
    e.preventDefault();
    const fechar = overlay.querySelector('.search-modal__close');
    (document.activeElement === input ? fechar : input).focus();
  }
};

export function openSearchModal() {
  const mount = document.getElementById('modal-root');
  if (!mount || overlay) return;
  previousFocus = document.activeElement;

  mount.innerHTML = `
    <div class="modal-overlay search-overlay">
      <div class="search-modal" role="dialog" aria-modal="true" aria-label="Pesquisar produtos">
        <form class="search-modal__bar" role="search">
          <span class="icon">${search}</span>
          <input type="search" class="search-modal__input" enterkeyhint="search"
                 role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list"
                 aria-label="Nome do produto" placeholder="Nome, marca ou modelo"
                 autocomplete="off" autocapitalize="off" spellcheck="false">
          <button type="button" class="search-modal__close" aria-label="Fechar pesquisa"><span class="icon">${x}</span></button>
        </form>
        <div class="search-modal__results" id="search-results"></div>
      </div>
    </div>`;

  overlay = mount.querySelector('.search-overlay');
  input = mount.querySelector('.search-modal__input');
  resultsEl = mount.querySelector('.search-modal__results');
  selectedIndex = -1;

  overlay.getBoundingClientRect(); // flush → transição de entrada
  overlay.classList.add('modal--open');

  input.addEventListener('input', debounce(fetchSuggestions, 250));
  overlay.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const escolhida = opcoes()[selectedIndex];
    if (!escolhida && !input.value.trim()) return;
    const destino = escolhida ? escolhida.getAttribute('href').slice(1) : resultadosUrl();
    close();
    router.navigate(destino);
  });
  resultsEl.addEventListener('click', (e) => {
    if (e.target.closest('a')) close();
  });
  overlay.querySelector('.search-modal__close').addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === e.currentTarget) close();
  });
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('hashchange', close);

  input.focus();
}

export function close() {
  if (!overlay) return;
  abortController?.abort();
  document.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('hashchange', close);
  const el = overlay;
  overlay = null;
  el.classList.remove('modal--open');
  el.classList.add('modal--closing');
  setTimeout(() => el.remove(), CLOSE_DURATION);
  previousFocus?.focus?.({ preventScroll: true });
}
