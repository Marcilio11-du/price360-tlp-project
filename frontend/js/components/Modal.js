/**
 * @file components/Modal.js
 * @description Modal global singleton. Injeta HTML no elemento #modal-root.
 * Suporta título, corpo HTML arbitrário, botão de confirmação assíncrono
 * e estado de loading durante a operação.
 *
 * Abertura: overlay + card fazem fade-in + slide-up suave com blur.
 * Fecho: animação de saída antes de limpar o DOM (close com delay).
 *
 * Uso:
 *   import { modal } from './components/Modal.js';
 *   modal.open({
 *     title: 'Confirmar remoção',
 *     body: '<p>Tens a certeza?</p>',
 *     onConfirm: async () => { await api.delete('/item/1'); },
 *     confirmText: 'Eliminar',
 *     size: 'sm'
 *   });
 */

import { x } from './icons.js';
import { escapeHtml } from '../utils.js';

/** Referência ao contentor DOM (lazy init) */
let modalRoot = null;

/** Duração da animação de saída em ms — deve coincidir com a transition do CSS */
const CLOSE_DURATION = 260;

/**
 * Devolve (ou localiza) o elemento raiz do modal no DOM.
 * @returns {HTMLElement|null}
 */
const getRoot = () => {
  if (!modalRoot) modalRoot = document.getElementById('modal-root');
  return modalRoot;
};

export const modal = {
  /**
   * Abre o modal com as opções fornecidas.
   *
   * @param {Object}   options
   * @param {string}   [options.title='']           - Título do modal (texto simples)
   * @param {string}   [options.body='']            - HTML do corpo. NÃO é escapado:
   *   quem chama escapa tudo o que vier de lojas ou utilizadores
   * @param {Function} [options.onConfirm=null]     - Callback assíncrono do botão confirmar
   * @param {string}   [options.confirmText='Confirmar'] - Texto do botão confirmar
   * @param {string}   [options.cancelText='Cancelar']   - Texto do botão cancelar
   * @param {string}   [options.size='']            - Modificador de tamanho: 'sm' | 'lg' | ''
   */
  open({
    title       = '',
    body        = '',
    onConfirm   = null,
    confirmText = 'Confirmar',
    cancelText  = 'Cancelar',
    size        = ''
  } = {}) {
    const root = getRoot();
    if (!root) return;

    // Injecta o HTML sem a classe modal--open (estado "fechado" inicial)
    root.innerHTML = `
      <div class="modal-overlay" id="modal-overlay">
        <div class="modal ${size ? 'modal--' + size : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal__header">
            <h3 id="modal-title">${escapeHtml(title)}</h3>
            <button class="modal__close btn btn--icon btn--ghost" id="modal-close" aria-label="Fechar"><span class="icon">${x}</span></button>
          </div>
          <div class="modal__body">${body}</div>
          <div class="modal__footer">
            <button class="btn btn--cancel-form" id="modal-cancel">${escapeHtml(cancelText)}</button>
            ${onConfirm
              ? `<button class="btn btn--save" id="modal-confirm">${escapeHtml(confirmText)}</button>`
              : ''}
          </div>
        </div>
      </div>
    `;

    // Forçar reflow antes de adicionar modal--open garante que a transição CSS dispara
    const overlay = root.querySelector('#modal-overlay');
    overlay.getBoundingClientRect(); // flush layout
    overlay.classList.add('modal--open');

    this._focoAnterior = document.activeElement;
    (root.querySelector('[autofocus]') || root.querySelector('#modal-close')).focus({ preventScroll: true });

    // Fechar ao clicar no X ou no botão cancelar
    root.querySelector('#modal-close')?.addEventListener('click',  () => this.close());
    root.querySelector('#modal-cancel')?.addEventListener('click', () => this.close());

    // Fechar ao clicar no overlay (fora do modal card)
    overlay?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.close();
    });

    // Escape fecha; Enter num campo de texto confirma, como num formulário
    if (this._onKeyDown) document.removeEventListener('keydown', this._onKeyDown);
    this._onKeyDown = (e) => {
      if (e.key === 'Escape') this.close();
      if (e.key === 'Enter' && e.target.matches?.('.modal input')) {
        e.preventDefault();
        root.querySelector('#modal-confirm')?.click();
      }
    };
    document.addEventListener('keydown', this._onKeyDown);

    // Botão de confirmação assíncrono
    if (onConfirm) {
      const btn = root.querySelector('#modal-confirm');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'A guardar...';
        try {
          await onConfirm();
        } finally {
          btn.disabled = false;
          btn.textContent = confirmText;
        }
      });
    }
  },

  /**
   * Fecha o modal com animação de saída suave antes de limpar o DOM.
   */
  close() {
    const root = getRoot();
    if (!root) return;

    const overlay = root.querySelector('#modal-overlay');
    if (!overlay) return;

    // Remove listener do Escape
    if (this._onKeyDown) {
      document.removeEventListener('keydown', this._onKeyDown);
      this._onKeyDown = null;
    }

    // Troca modal--open por modal--closing para disparar transição de saída
    overlay.classList.remove('modal--open');
    overlay.classList.add('modal--closing');

    // Só remove este modal: entretanto pode ter sido aberto outro
    setTimeout(() => overlay.remove(), CLOSE_DURATION);
    if (this._focoAnterior?.isConnected) this._focoAnterior.focus({ preventScroll: true });
  },
};
