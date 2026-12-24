import { api } from "../api.js";
import { auth } from "../auth.js";
import { toast } from "../components/Toast.js";
import { mail } from "../components/icons.js";
import { continuarDepoisDeEntrar, motivoDaEntrada } from "../entrada.js";
import { escapeHtml } from "../utils.js";
import { requestResend } from "../components/EmailVerificationUI.js";
import { observeNewElements } from "../animations.js";

export default class LoginPage {
  constructor(container) {
    this.container = container;
  }

  render() {
    if (auth.isAuthenticated()) {
      // Ex.: entrou noutro separador entretanto
      continuarDepoisDeEntrar();
      return;
    }

    this.container.innerHTML = `
      <div class="onboarding" id="login-root">
        <aside class="onboarding__aside" aria-hidden="true">
          <div class="onboarding__aside-content">
            <div class="onboarding__brand">
              <span class="brand-price">XÉ</span><span class="brand-360">PREÇO</span>
            </div>
            <p class="onboarding__tagline">Compara preços.<br>Poupa dinheiro.<br>Decide melhor.</p>
            <div class="onboarding__bubbles">
              <div class="bubble bubble--1"></div>
              <div class="bubble bubble--2"></div>
              <div class="bubble bubble--3"></div>
            </div>
          </div>
        </aside>

        <main class="onboarding__main">
          <div class="onboarding__card">
            <div class="ob-step ob-step--visible">
              <div class="ob-step__header">
                <img class="login-logo" src="./assets/logo.png" alt="Xé Preço"
                  onerror="this.style.display='none'" />
                <h1 class="ob-step__title">Bem-vindo de volta</h1>
                <p class="ob-step__subtitle" id="login-motivo">${escapeHtml(motivoDaEntrada() || "Entra para veres as tuas listas, favoritos e alertas.")}</p>
              </div>

              <form class="ob-fields login-fields" id="login-form" novalidate>
                <div class="ob-field">
                  <label class="ob-field__label" for="login-email">Email</label>
                  <div class="ob-field__wrap">
                    <input class="ob-field__input" type="email" id="login-email"
                           placeholder="email@exemplo.com" required autocomplete="email" />
                  </div>
                </div>
                <div class="ob-field">
                  <label class="ob-field__label" for="login-password">Palavra-passe</label>
                  <div class="ob-field__wrap">
                    <input class="ob-field__input" type="password" id="login-password"
                           placeholder="A tua palavra-passe" required autocomplete="current-password" />
                  </div>
                </div>
                <button type="submit" class="ob-btn ob-btn--submit ob-btn--full" id="login-submit">Entrar</button>
              </form>

              <div class="social-auth-slot"></div>

              <p class="onboarding__login-link">
                Ainda não tens conta? <a href="#/onboarding">Criar conta →</a>
              </p>
            </div>
          </div>
        </main>
      </div>
    `;
    this.bindEvents();
    observeNewElements();
    import("../components/SocialAuthButtons.js").then(m => m.renderSocialAuthButtons(this.container));
  }

  /**
   * Mostra um banner no cartão de login com o botão de reenvio do
   * email de verificação (aparece quando o login falha por 403).
   */
  _showResendVerification() {
    const card = this.container.querySelector(".onboarding__card");
    if (!card || card.querySelector("#resend-verification-banner")) return;

    const banner = document.createElement("div");
    banner.id = "resend-verification-banner";
    banner.className = "resend-verification";
    banner.innerHTML = `
      <p class="resend-verification__title"><span class="icon">${mail}</span> A tua conta ainda não está activa</p>
      <p class="resend-verification__text">
        Enviámos um link de confirmação quando criaste a conta.
        Não chegou nada? Reenvia para o email indicado acima.
      </p>
      <button type="button" id="resend-verification-btn" class="resend-verification__btn">
        Reenviar email de verificação
      </button>
      <p id="resend-verification-status" class="resend-verification__status" style="display:none"></p>
    `;
    card.querySelector(".onboarding__login-link")?.before(banner);
    this._bindResendEvent();
  }

  /** Liga o botão de reenvio (chamado após injectar o banner). */
  _bindResendEvent() {
    const btn = this.container.querySelector("#resend-verification-btn");
    const status = this.container.querySelector("#resend-verification-status");
    const form = this.container.querySelector("#login-form");

    btn?.addEventListener("click", async () => {
      const email = form?.querySelector("#login-email")?.value.trim();
      if (!email) {
        toast.error("Escreve o teu email no campo acima e tenta de novo.");
        return;
      }

      btn.disabled = true;
      btn.textContent = "A reenviar...";

      const result = await requestResend(email);
      status.style.display = "block";
      status.textContent = result.message;
      status.className = `resend-verification__status ${result.ok ? "is-ok" : "is-err"}`;
      toast[result.ok ? "success" : "error"](result.message);

      btn.disabled = false;
      btn.textContent = "Reenviar email de verificação";
    });
  }

  bindEvents() {
    const pagina = this.container;
    // Vários pedidos recusados ao mesmo tempo: o motivo pode chegar depois do ecrã
    window.addEventListener("pendente-mudou", function actualizar() {
      if (!pagina.isConnected) { window.removeEventListener("pendente-mudou", actualizar); return; }
      const el = pagina.querySelector("#login-motivo");
      if (el && motivoDaEntrada()) el.textContent = motivoDaEntrada();
    });

    const form = this.container.querySelector("#login-form");
    const submitBtn = this.container.querySelector("#login-submit");

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = form.querySelector("#login-email").value.trim();
      const palavra_passe = form.querySelector("#login-password").value;

      if (!email || !palavra_passe) {
        toast.error("Preenche todos os campos.");
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "A entrar...";

      try {
        const res = await api.post("/auth/login", { email, palavra_passe });
        auth.setAuth(res.data.token, res.data.user);

        toast.success(
          `Bem-vindo${res.data.user.p_nome ? ", " + res.data.user.p_nome : ""}!`,
        );

        await continuarDepoisDeEntrar();
      } catch (err) {
        const isVerificationBlocked =
          err.status === 403 && /confirm|verific/i.test(err.message || "");

        if (isVerificationBlocked) {
          this._showResendVerification(email);
        }

        const message =
          err.status === 404
            ? "Endpoint de login não encontrado. Confirma se o backend está ativo em /api/v1/auth/login."
            : isVerificationBlocked
              ? (err.message || "Confirma o teu email antes de entrar.")
              : err.message || "Email ou palavra-passe incorrectos.";
        toast.error(message);
        submitBtn.disabled = false;
        submitBtn.textContent = "Entrar";
      }
    });

    // Enter no campo de email foca o campo de password
    form?.querySelector("#login-email")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        form.querySelector("#login-password")?.focus();
      }
    });
  }
}