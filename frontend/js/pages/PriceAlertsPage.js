/**
 * @file pages/PriceAlertsPage.js
 * @description Separador Alertas dos Guardados (#/alertas, requer auth).
 */

import { api } from '../api.js';
import { estadoHtml, mostrarErro } from '../components/CatalogStates.js';
import { check } from '../components/icons.js';
import { Loader } from '../components/Loader.js';
import { savedHeaderHtml } from '../components/SavedHeader.js';
import { toast } from '../components/Toast.js';
import { escapeHtml, formatPrice } from '../utils.js';

export default class PriceAlertsPage {
  constructor(container) { this.container = container; }

  async render() {
    this.container.innerHTML = `
      <main class="page-wrapper container">
        ${savedHeaderHtml('/alertas')}
        <div id="alerts-content">${Loader.render()}</div>
      </main>`;
    await this.carregar();
  }

  async carregar() {
    const content = this.container.querySelector('#alerts-content');
    let alertas;
    try {
      alertas = (await api.get('/price-alerts')).data || [];
    } catch (err) {
      if (err.status === 401) return; // app.js leva ao login
      mostrarErro(content, 'Não foi possível carregar os alertas.', () => this.carregar());
      return;
    }

    if (!alertas.length) {
      content.innerHTML = estadoHtml('Ainda não tens alertas',
        'Abre um produto e diz a que preço queres ser avisado.',
        '<a class="btn btn--primary" href="#/produtos">Ver produtos</a>');
      return;
    }

    content.innerHTML = `
      <p class="saved-count">${alertas.length} alerta${alertas.length === 1 ? '' : 's'}. Avisamos-te por email e no sino quando o preço chegar ao teu alvo.</p>
      <div class="alerts-list">${alertas.map((a) => this.alertaHtml(a)).join('')}</div>`;

    content.querySelectorAll('.alert-card__remove').forEach((btn) => {
      btn.addEventListener('click', () => this.remover(alertas.find((a) => a.id === Number(btn.dataset.id)), btn));
    });
  }

  async remover(alerta, btn) {
    btn.disabled = true;
    try {
      await api.delete(`/price-alerts/${alerta.id}`);
      toast.success('Alerta removido.', { texto: 'Anular', aoClicar: () => this.repor(alerta) });
      await this.carregar();
    } catch (err) {
      btn.disabled = false;
      if (err.status !== 401) toast.error('Não foi possível remover o alerta.');
    }
  }

  async repor({ id_produto, preco_alvo }) {
    try {
      await api.post('/price-alerts', { id_produto, preco_alvo: Number(preco_alvo) });
      if (this.container.isConnected) await this.carregar();
    } catch {
      toast.error('Não foi possível repor o alerta.');
    }
  }

  alertaHtml(a) {
    // Progresso até à meta, quando há preço actual
    const pct = a.preco_atual > 0
      ? Math.max(4, Math.min(100, Math.round((a.preco_alvo / a.preco_atual) * 100)))
      : null;
    return `
      <article class="alert-card">
        <div class="alert-card__info">
          <a class="alert-card__name" href="#/produto?id=${Number(a.id_produto)}">${escapeHtml(a.produto_nome)}</a>
          <div class="alert-card__meta">
            <span>Alvo: <strong>${formatPrice(a.preco_alvo)}</strong></span>
            <span>${a.preco_atual == null ? 'Esgotado de momento' : `Actual: ${formatPrice(a.preco_atual)}`}</span>
          </div>
          ${pct == null ? '' : `
          <div class="alert-card__progress" aria-hidden="true">
            <div class="alert-card__progress-bar" style="width:${pct}%"></div>
          </div>`}
        </div>
        <span class="alert-badge ${a.atingido ? 'alert-badge--hit' : 'alert-badge--wait'}">
          ${a.atingido ? `<span class="icon">${check}</span> Atingido` : 'Em espera'}
        </span>
        <button type="button" class="alert-card__remove" data-id="${Number(a.id)}"
                aria-label="Remover alerta de ${escapeHtml(a.produto_nome)}">Remover</button>
      </article>`;
  }
}
