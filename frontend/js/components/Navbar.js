/**
 * @file components/Navbar.js
 * @description Navbar global persistente da aplicação.
 * Logótipo, pesquisa, Produtos, Guardados (listas, favoritos e alertas) e
 * conta; no telemóvel as ligações passam para o menu.
 */

import { auth } from "../auth.js";
import { router } from "../router.js";
import { api } from "../api.js";
import { openSearchModal } from "./SearchModal.js";
import { ROTAS_GUARDADOS } from "./SavedHeader.js";
import { bell, chevronDown, search, trendDown } from "./icons.js";
import { escapeHtml, formatPrice, safeImagePath } from "../utils.js";

export class Navbar {
  /**
   * @param {Object} [props={}] - Props opcionais (reservado para extensão futura)
   */
  constructor(props = {}) {
    this.props = props;
  }

  /**
   * Gera o HTML da navbar em função do estado de autenticação.
   * @returns {string}
   */
  render() {
    const user = auth.getUser();
    const isAuth = auth.isAuthenticated();
    const nome = escapeHtml(user?.p_nome || "Conta");
    const iniciais = escapeHtml(`${user?.p_nome?.[0] || ""}${user?.u_nome?.[0] || ""}`.toUpperCase() || "X");
    const imagem = safeImagePath(user?.avatar_path);
    const avatar = imagem
      ? `<img src="${escapeHtml(imagem)}" alt="">`
      : iniciais;

    // As mesmas ligações no menu da conta (desktop) e no menu do telemóvel
    const ligacoesConta = !isAuth ? "" : `
      ${auth.isAdmin() ? '<a href="#/admin">Painel de administração</a>' : ""}
      <a href="#/profile">Perfil</a>
      <button type="button" class="js-logout">Terminar sessão</button>`;

    return `
      <header class="navbar">
        <a href="#/" class="navbar__logo" aria-label="Xé Preço, página inicial">
          <span class="navbar__logo-mark" aria-hidden="true">X</span>
          <span class="navbar__logo-text">Xé Preço</span>
        </a>

        <button type="button" class="navbar__search" id="navbar-search" aria-haspopup="dialog">
          <span class="icon">${search}</span><span>Pesquisar produtos</span>
        </button>

        <nav class="navbar__nav" aria-label="Principal">
          <a href="#/produtos" class="navbar__link">Produtos</a>
          <a href="#/lista" class="navbar__link js-guardados">Guardados</a>

          ${isAuth ? `
          <div class="navbar__notif" id="navbar-notif">
            <button type="button" class="navbar__round" id="navbar-notif-btn" aria-label="Notificações"
                    aria-expanded="false" aria-controls="notif-panel">
              <span class="icon">${bell}</span>
              <span class="navbar__notif-badge" id="notif-badge" hidden>0</span>
            </button>
            <div class="navbar__panel navbar__notif-panel" id="notif-panel" hidden>
              <h2 class="navbar__notif-head">Notificações</h2>
              <div class="navbar__notif-list" id="notif-list">
                <p class="navbar__notif-empty">A carregar…</p>
              </div>
            </div>
          </div>

          <div class="navbar__user" id="navbar-user">
            <button type="button" class="navbar__user-btn" id="navbar-user-btn" aria-expanded="false" aria-controls="user-panel">
              <span class="navbar__user-avatar" aria-hidden="true">${avatar}</span>
              <span class="navbar__user-name">${nome}</span>
              <span class="icon">${chevronDown}</span>
            </button>
            <div class="navbar__panel navbar__menu" id="user-panel" hidden>${ligacoesConta}</div>
          </div>` : '<a href="#/login" class="navbar__link navbar__login">Entrar</a>'}
        </nav>

        <div class="navbar__mobile" id="navbar-mobile">
          <button type="button" class="navbar__hamburger" id="navbar-hamburger" aria-label="Menu"
                  aria-expanded="false" aria-controls="mobile-panel">
            <span></span><span></span><span></span>
          </button>
          <nav class="navbar__panel navbar__menu" id="mobile-panel" aria-label="Menu" hidden>
            <a href="#/produtos">Produtos</a>
            <a href="#/lista" class="js-guardados">Guardados</a>
            ${isAuth ? ligacoesConta : '<a href="#/login">Entrar</a><a href="#/onboarding">Criar conta</a>'}
          </nav>
        </div>
      </header>`;
  }

  /**
   * Associa todos os event listeners depois de o HTML estar no DOM.
   * @param {HTMLElement} container - Elemento onde a navbar foi injectada
   */
  bindEvents(container) {
    // Os listeners do documento saem quando a navbar é redesenhada
    this.listeners?.abort();
    this.listeners = new AbortController();
    const { signal } = this.listeners;

    container.querySelector("#navbar-search").addEventListener("click", () => openSearchModal());

    // --- Painéis (notificações, conta, menu do telemóvel): um aberto de cada vez ---
    const paineis = [];
    const ligarPainel = (zona, botao, painel, aoAbrir) => {
      if (!botao) return;
      const alternar = (aberto) => {
        painel.hidden = !aberto;
        botao.setAttribute("aria-expanded", String(aberto));
      };
      paineis.push({ zona, botao, painel, alternar });
      botao.addEventListener("click", () => {
        const abrir = painel.hidden;
        paineis.forEach((p) => p.alternar(p.painel === painel && abrir));
        if (abrir) aoAbrir?.();
      });
      painel.addEventListener("click", (e) => {
        if (e.target.closest("a, .js-logout")) alternar(false);
      });
    };
    const el = (id) => container.querySelector(`#${id}`);
    ligarPainel(el("navbar-user"), el("navbar-user-btn"), el("user-panel"));
    ligarPainel(el("navbar-mobile"), el("navbar-hamburger"), el("mobile-panel"));

    document.addEventListener("click", (e) => {
      paineis.forEach((p) => { if (!p.zona.contains(e.target)) p.alternar(false); });
    }, { signal });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const aberto = paineis.find((p) => !p.painel.hidden);
      aberto?.alternar(false);
      aberto?.botao.focus();
    }, { signal });

    // --- Página actual ---
    const currentPath = router.getCurrentPath();
    container.querySelectorAll("nav a, .navbar__menu a").forEach((link) => {
      const guardados = link.classList.contains("js-guardados") && ROTAS_GUARDADOS.includes(currentPath);
      if (guardados || link.getAttribute("href") === `#${currentPath}`) link.setAttribute("aria-current", "page");
    });

    container.querySelectorAll(".js-logout").forEach((btn) => {
      btn.addEventListener("click", () => {
        auth.logout();
        // Já no início o hash não muda, por isso a navbar não se redesenhava
        this.refresh(container);
      });
    });

    // --- Sino de notificações ---
    const notifList = container.querySelector("#notif-list");
    const notifBadge = container.querySelector("#notif-badge");

    const renderNotifs = (data) => {
      if (!notifList) return;
      const items = [];

      (data.alertas || []).forEach((a) => {
        items.push(`
          <a class="navbar__notif-item ${a.visto ? "" : "navbar__notif-item--new"}" href="#/produto?id=${Number(a.id_produto)}" data-alert-id="${Number(a.id)}">
            <strong><span class="icon">${bell}</span> Alerta de preço</strong>
            <span>${escapeHtml(a.produto_nome)}: chegou ao teu alvo de ${formatPrice(a.preco_alvo)}</span>
            <small>${new Date(a.notificado_em).toLocaleString("pt-PT")}</small>
          </a>`);
      });

      (data.favoritos || []).forEach((f) => {
        const pct = Math.round(((f.preco_no_momento - f.preco_min_actual) / f.preco_no_momento) * 100);
        items.push(`
          <a class="navbar__notif-item" href="#/produto?id=${Number(f.id_produto)}">
            <strong><span class="icon">${trendDown}</span> Desceu ${pct}%</strong>
            <span>${escapeHtml(f.nome)}: agora a ${formatPrice(f.preco_min_actual)}</span>
            <small>Nos teus favoritos desde ${new Date(f.favoritado_em).toLocaleDateString("pt-PT")}</small>
          </a>`);
      });

      notifList.innerHTML = items.length
        ? items.join("")
        : '<p class="navbar__notif-empty">Sem notificações por agora.</p>';

      // Abrir um alerta marca-o como visto; a ligação trata da navegação
      notifList.querySelectorAll("[data-alert-id]").forEach((item) => {
        item.addEventListener("click", () => {
          api.patch(`/notifications/${item.dataset.alertId}/marcar-visto`, {}).catch(() => {});
        });
      });
    };

    const loadNotifs = async () => {
      if (!auth.isAuthenticated()) return;
      try {
        const res = await api.get("/notifications");
        renderNotifs(res.data || {});
        if (notifBadge) {
          const total = res.data?.totalNaoVistas ?? 0;
          notifBadge.textContent = String(total);
          notifBadge.hidden = total === 0;
        }
      } catch {
        if (notifList) notifList.innerHTML =
          '<p class="navbar__notif-empty">Não foi possível carregar as notificações.</p>';
      }
    };

    ligarPainel(el("navbar-notif"), el("navbar-notif-btn"), el("notif-panel"), async () => {
      await loadNotifs();
      // Ao abrir, considera tudo visto visualmente
      if (notifBadge) notifBadge.hidden = true;
    });

    if (auth.isAuthenticated()) loadNotifs();
  }

  /**
   * Re-renderiza a navbar (HTML + eventos). Chama-se a cada mudança de rota
   * para garantir que o estado de auth (logado/deslogado) está sempre correcto.
   * @param {HTMLElement} container
   */
  refresh(container) {
    container.innerHTML = this.render();
    this.bindEvents(container);
  }

  /**
   * Inicializa a navbar: injeta HTML, associa eventos e regista re-render
   * automático a cada hashchange para reflectir mudanças de estado de auth.
   * @param {HTMLElement} container - Elemento raiz onde a navbar deve ser montada
   */
  init(container) {
    this.refresh(container);
    // Re-renderiza e mostra/esconde a cada mudança de rota
    window.addEventListener("hashchange", () => {
      const currentPath = router.getCurrentPath();
      const hideNavbarRoutes = ["/login", "/cadastro", "/onboarding"];
      document.body.classList.remove("search-in-page");
      if (hideNavbarRoutes.includes(currentPath)) {
        container.style.display = "none";
      } else {
        container.style.display = "";
        this.refresh(container);
      }
    });
  }
}
