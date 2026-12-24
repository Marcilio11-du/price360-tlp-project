import { api } from "../api.js";
import { auth } from "../auth.js";
import { router } from "../router.js";
import { toast } from "../components/Toast.js";
import { observeNewElements } from "../animations.js";
import { escapeHtml, safeImagePath } from "../utils.js";

/**
 * Página de Perfil do Utilizador (com avatar, dados pessoais e preferências)
 * Implementa um design tipo Instagram com pré-preenchimento de dados.
 */
class ProfilePage {
  constructor(container) {
    this.container = container;
    this.currentUser = null;
    this.isUploadingAvatar = false;
  }

  /**
   * Verifica se o utilizador está autenticado.
   * Redireciona para /login se não estiver.
   */
  checkAuth() {
    if (!auth.isAuthenticated()) {
      router.navigate("/login");
      return false;
    }
    this.currentUser = auth.getUser();
    return true;
  }

  /**
   * Carrega dados completos do utilizador a partir do servidor.
   * Garante que formulário tem dados atualizados da base de dados.
   */
  async loadUserData() {
    try {
      if (!this.currentUser?.id) return false;
      // Usar api.js para resolver automaticamente a porta correcta (3000 vs 43097)
      const result = await api.get(`/users/${this.currentUser.id}`);
      if (result.status === 'success' && result.data) {
        this.currentUser = { ...this.currentUser, ...result.data };
        auth.setAuth(auth.getToken(), this.currentUser);
        return true;
      }
    } catch (error) {
      console.warn('Erro ao carregar dados do utilizador:', error);
    }
    return false;
  }

  /**
   * Renderiza a página de perfil com formulário de edição e upload de avatar.
   */
  async render() {
    if (!this.checkAuth()) return;
    
    // Carregar dados completos do servidor
    await this.loadUserData();

    this.container.innerHTML = `
      <div class="profile-page animate-scroll">
        <div class="profile-container">
          
          <!-- Seção de Avatar + Info (Tipo Instagram) -->
          <section class="profile-avatar-section">
            <div class="profile-avatar-box">
              <div class="profile-avatar-preview" id="avatar-preview">
                <img 
                  id="avatar-image"
                  src="${escapeHtml(this.getAvatarSrc())}" 
                  alt="Avatar de ${escapeHtml(this.currentUser.p_nome)}" 
                  class="profile-avatar-preview__img"
                  onerror="this.src='./assets/logo.png'" />
              </div>
              <div class="profile-avatar-actions">
                <label for="avatar-input" class="profile-avatar-btn profile-avatar-btn--primary">
                  Editar Foto
                </label>
                <input
                  type="file"
                  id="avatar-input"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  class="profile-avatar-input"
                  hidden />
                ${this.currentUser.avatar_path ? `
                  <button type="button" class="profile-avatar-btn profile-avatar-btn--danger" id="remove-avatar-btn">
                    Remover
                  </button>
                ` : ''}
              </div>
              <p class="profile-avatar-help">
                Máx. 5MB • JPG, PNG, WebP, GIF
              </p>
            </div>

            <!-- Informações ao lado do avatar -->
            <div class="profile-info-section">
              <div class="profile-info-header">
                <h1 class="profile-username">${escapeHtml(this.currentUser.p_nome)} ${escapeHtml(this.currentUser.u_nome || '')}</h1>
                <p class="profile-email">${escapeHtml(this.currentUser.email)}</p>
                <p class="profile-bio">${escapeHtml(this.currentUser.municipio || 'Utilizador Xé Preço')}</p>
              </div>
              <div class="profile-stats">
                <div class="profile-stat">
                  <span class="profile-stat__value">Xé Preço</span>
                  <span class="profile-stat__label">Membro</span>
                </div>
              </div>
            </div>
          </section>

          <!-- Seção de Dados Pessoais -->
          <section class="profile-section profile-data-section">
            <h2 class="profile-section__title">Dados Pessoais</h2>
            <form class="profile-form" id="profile-form" novalidate>
              <div class="profile-form-row">
                <div class="form-group profile-form-group">
                  <label for="profile-p-nome">Primeiro Nome</label>
                  <input
                    type="text"
                    id="profile-p-nome"
                    name="p_nome"
                    value="${escapeHtml(this.currentUser.p_nome || '')}"
                    placeholder="Primeiro nome"
                    required />
                </div>
                <div class="form-group profile-form-group">
                  <label for="profile-u-nome">Último Nome</label>
                  <input
                    type="text"
                    id="profile-u-nome"
                    name="u_nome"
                    value="${escapeHtml(this.currentUser.u_nome || '')}"
                    placeholder="Último nome"
                    required />
                </div>
              </div>

              <div class="form-group profile-form-group">
                <label for="profile-email">Email</label>
                <input
                  type="email"
                  id="profile-email"
                  name="email"
                  value="${escapeHtml(this.currentUser.email || '')}"
                  placeholder="email@exemplo.com"
                  required
                  autocomplete="email" />
              </div>

              <div class="profile-form-row">
                <div class="form-group profile-form-group">
                  <label for="profile-data-nascimento">Data de Nascimento</label>
                  <input
                    type="date"
                    id="profile-data-nascimento"
                    name="data_nascimento"
                    value="${this.formatDateForInput(this.currentUser.data_nascimento)}"
                    required />
                </div>
                <div class="form-group profile-form-group">
                  <label for="profile-genero">Género</label>
                  <select id="profile-genero" name="genero" required>
                    <option value="">Selecciona o género</option>
                    <option value="masculino" ${this.currentUser.genero === 'masculino' ? 'selected' : ''}>Masculino</option>
                    <option value="feminino" ${this.currentUser.genero === 'feminino' ? 'selected' : ''}>Feminino</option>
                    <option value="outro" ${this.currentUser.genero === 'outro' ? 'selected' : ''}>Outro ou prefiro não dizer</option>
                  </select>
                </div>
              </div>

              <div class="profile-form-row">
                <div class="form-group profile-form-group">
                  <label for="profile-rua">Morada</label>
                  <input
                    type="text"
                    id="profile-rua"
                    name="rua"
                    value="${escapeHtml(this.currentUser.rua || '')}"
                    placeholder="Rua, avenida, etc."
                    required />
                </div>
                <div class="form-group profile-form-group">
                  <label for="profile-municipio">Município</label>
                  <input
                    type="text"
                    id="profile-municipio"
                    name="municipio"
                    value="${escapeHtml(this.currentUser.municipio || '')}"
                    placeholder="Município de residência"
                    required />
                </div>
              </div>
            </form>
          </section>

          <!-- Seção de Preferências -->
          <section class="profile-section profile-preferences-section">
            <h2 class="profile-section__title">Preferências Regionais</h2>
            <form class="profile-form" id="preferences-form" novalidate>
              <div class="form-group profile-form-group">
                <label for="profile-municipio-preferencial">Município Preferencial para Compras</label>
                <input
                  type="text"
                  id="profile-municipio-preferencial"
                  name="municipio_preferencial"
                  value="${escapeHtml(this.currentUser.municipio_preferencial || '')}"
                  placeholder="Ex.: Viana, Belas, Lubango"
                  autocomplete="off" />
                <small class="form-help">
                  Com preços parecidos, recomendamos a loja que fica neste município.
                </small>
              </div>
            </form>
          </section>

          <!-- Seção de Ações -->
          <section class="profile-section profile-actions-section">
            <div class="profile-actions">
              <button type="submit" class="profile-btn profile-btn--primary" id="save-profile-btn">
                Guardar Alterações
              </button>
              <button type="button" class="profile-btn profile-btn--secondary" id="cancel-profile-btn">
                Cancelar
              </button>
            </div>
          </section>

          <!-- Palavra-passe: formulário à parte, com o seu próprio botão -->
          <section class="profile-section profile-data-section">
            <h2 class="profile-section__title">Palavra-passe</h2>
            ${this.currentUser.login_social?.length ? `
              <p class="form-help">Entras com ${this.currentUser.login_social.map((p) => (p === 'apple' ? 'a Apple' : 'o Google')).join(' ou ')}.
                Só podes mudar a palavra-passe se já tinhas criado uma no Xé Preço.</p>` : ''}
            <form class="profile-form" id="password-form">
              <input type="text" autocomplete="username" value="${escapeHtml(this.currentUser.email)}" hidden>
              <div class="profile-form-row">
                <div class="form-group profile-form-group">
                  <label for="profile-pass-actual">Palavra-passe actual</label>
                  <input type="password" id="profile-pass-actual" name="palavra_passe_actual"
                         autocomplete="current-password" required>
                </div>
                <div class="form-group profile-form-group">
                  <label for="profile-pass-nova">Palavra-passe nova</label>
                  <input type="password" id="profile-pass-nova" name="palavra_passe"
                         autocomplete="new-password" minlength="8" required>
                  <small class="form-help">Pelo menos 8 caracteres.</small>
                </div>
              </div>
              <button class="btn btn--outline">Mudar palavra-passe</button>
            </form>
          </section>

        </div>
      </div>
    `;

    this.bindEvents();
    observeNewElements();
  }

  /**
   * Obtém o caminho do avatar do utilizador atual.
   * Retorna o avatar existente ou uma imagem padrão.
   */
  getAvatarSrc() {
    const guardado = safeImagePath(this.currentUser?.avatar_path);
    if (guardado) return guardado;
    return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect fill='%23efefef' width='100' height='100'/%3E%3Ctext x='50' y='60' text-anchor='middle' font-size='40' font-weight='600' fill='%23999'%3E%3F%3C/text%3E%3C/svg%3E";
  }

  /**
   * Formata uma data para o formato esperado por input[type="date"] (YYYY-MM-DD)
   * @param {string} dateStr - Data em qualquer formato reconhecido
   * @returns {string} Data no formato YYYY-MM-DD ou string vazia
   */
  formatDateForInput(dateStr) {
    if (!dateStr) return '';
    try {
      const date = new Date(dateStr);
      if (isNaN(date.getTime())) return '';
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    } catch {
      return '';
    }
  }

  /**
   * Binding de eventos da página:
   *  - Upload de avatar
   *  - Remoção de avatar
   *  - Guardar dados pessoais
   *  - Guardar preferências
   */
  bindEvents() {
    // Upload de Avatar
    const avatarInput = this.container.querySelector("#avatar-input");
    avatarInput?.addEventListener("change", (e) => this.handleAvatarUpload(e));

    // Remoção de Avatar
    const removeAvatarBtn = this.container.querySelector("#remove-avatar-btn");
    removeAvatarBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      this.handleRemoveAvatar();
    });

    this.container.querySelector("#password-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleChangePassword(e.currentTarget);
    });

    // Guardar Perfil (dados pessoais + preferências)
    const saveBtn = this.container.querySelector("#save-profile-btn");
    const cancelBtn = this.container.querySelector("#cancel-profile-btn");

    saveBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      this.handleSaveProfile();
    });

    cancelBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      router.navigate("/");
    });

    // Permitir submit ao pressionar Enter nas formas
    const profileForm = this.container.querySelector("#profile-form");
    const preferencesForm = this.container.querySelector("#preferences-form");

    profileForm?.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.handleSaveProfile();
      }
    });

    preferencesForm?.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.handleSaveProfile();
      }
    });
  }

  /**
   * Manipula o upload de um novo avatar.
   * Valida o ficheiro, faz upload para o servidor e actualiza a pré-visualização.
   */
  async handleAvatarUpload(event) {
    const file = event.target.files?.[0];

    if (!file) return;

    // Validação de tamanho
    const maxSize = 5 * 1024 * 1024; // 5MB
    if (file.size > maxSize) {
      toast.error(`Ficheiro muito grande. Máximo: 5MB (enviaste: ${(file.size / 1024 / 1024).toFixed(2)}MB).`);
      event.target.value = "";
      return;
    }

    // Validação de tipo
    const validTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!validTypes.includes(file.type)) {
      toast.error("Tipo de ficheiro não suportado. Usa JPG, PNG, WebP ou GIF.");
      event.target.value = "";
      return;
    }

    // Mostrar pré-visualização local
    const reader = new FileReader();
    reader.onload = (e) => {
      const avatarImg = this.container.querySelector("#avatar-image");
      if (avatarImg) {
        avatarImg.src = e.target.result;
      }
    };
    reader.readAsDataURL(file);

    // Fazer upload
    this.isUploadingAvatar = true;
    const saveBtn = this.container.querySelector("#save-profile-btn");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "A guardar foto...";
    }

    try {
      const formData = new FormData();
      formData.append("avatar", file);

      const apiBase = window.localStorage.getItem('price360_api_base') ||
                      `${window.location.origin}/api/v1`;
      const baseUrl = apiBase.replace('/api/v1', '');
      const endpoint = `/api/v1/users/${escapeHtml(this.currentUser.id)}/upload-avatar`;

      const response = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${auth.getToken()}` },
        body: formData,
      });
      const jsonResponse = await response.json();
      if (!response.ok) throw new Error(jsonResponse.message || 'Erro ao fazer upload do avatar.');

      // Actualizar utilizador no auth com novo avatar
      this.currentUser = { ...this.currentUser, avatar_path: jsonResponse.data?.avatarPath };
      auth.setAuth(auth.getToken(), this.currentUser);

      // Actualizar navbar com novo avatar
      const navbarRootAvatar = document.getElementById('navbar-root');
      if (navbarRootAvatar) {
        const { Navbar } = await import('../components/Navbar.js');
        new Navbar().refresh(navbarRootAvatar);
      }

      // Re-renderizar para mostrar o novo avatar corretamente
      const avatarImg = this.container.querySelector("#avatar-image");
      if (avatarImg) {
        avatarImg.src = this.getAvatarSrc();
      }

      // Mostrar botão de remover foto se não existia
      if (!this.container.querySelector("#remove-avatar-btn")) {
        const actionsDiv = this.container.querySelector(".profile-avatar-actions");
        if (actionsDiv) {
          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "profile-avatar-btn profile-avatar-btn--danger";
          removeBtn.id = "remove-avatar-btn";
          removeBtn.textContent = "Remover";
          removeBtn.addEventListener("click", (e) => {
            e.preventDefault();
            this.handleRemoveAvatar();
          });
          actionsDiv.appendChild(removeBtn);
        }
      }

      toast.success("Avatar guardado com sucesso!");
      event.target.value = "";
    } catch (error) {
      console.error("Erro ao fazer upload de avatar:", error);
      toast.error(error.message || "Falha ao fazer upload da foto.");
      // Reverter preview ao avatar anterior
      const avatarImg = this.container.querySelector("#avatar-image");
      if (avatarImg) {
        avatarImg.src = this.getAvatarSrc();
      }
    } finally {
      this.isUploadingAvatar = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "Guardar Alterações";
      }
    }
  }

  /**
   * Remove o avatar do utilizador.
   * Pede confirmação antes de remover.
   */
  async handleRemoveAvatar() {
    if (!confirm("Tem a certeza que quer remover o avatar?")) return;

    try {
      await api.put(`/users/${this.currentUser.id}`, { avatar_path: null });
      this.currentUser = { ...this.currentUser, avatar_path: null };
      auth.setAuth(auth.getToken(), this.currentUser);

      // Re-renderizar o avatar
      const avatarImg = this.container.querySelector("#avatar-image");
      if (avatarImg) {
        avatarImg.src = this.getAvatarSrc();
      }

      // Remover botão de remover do DOM
      const removeBtn = this.container.querySelector("#remove-avatar-btn");
      removeBtn?.remove();

      toast.success("Avatar removido com sucesso!");
    } catch (error) {
      console.error("Erro ao remover avatar:", error);
      toast.error(error.message || "Falha ao remover avatar.");
    }
  }

  /** Muda a palavra-passe; a API confirma a actual. */
  async handleChangePassword(form) {
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await api.put(`/users/${this.currentUser.id}`, Object.fromEntries(new FormData(form)));
      form.reset();
      toast.success('Palavra-passe mudada.');
    } catch (error) {
      toast.error(error.details?.[0] || error.message || 'Não foi possível mudar a palavra-passe.');
    } finally {
      btn.disabled = false;
    }
  }

  /**
   * Guarda as alterações ao perfil do utilizador (dados pessoais + preferências).
   */
  async handleSaveProfile() {
    const profileForm = this.container.querySelector("#profile-form");
    const preferencesForm = this.container.querySelector("#preferences-form");

    if (!profileForm || !preferencesForm) return;

    try {
      // Recolher dados de ambas as formas
      const formDataProfile = new FormData(profileForm);
      const formDataPreferences = new FormData(preferencesForm);

      let updateData = {};

      // Dados pessoais
      for (let [key, value] of formDataProfile.entries()) {
        updateData[key] = value;
      }

      // Preferências
      for (let [key, value] of formDataPreferences.entries()) {
        updateData[key] = value;
      }

      // Filtrar campos vazios para evitar erros de validação da BD
      updateData = Object.fromEntries(
        Object.entries(updateData).filter(([_, value]) => value?.toString().trim() !== "")
      );

      if (Object.keys(updateData).length === 0) {
        toast.warning("Sem alterações para guardar.");
        return;
      }

      // Chamar API via cliente centralizado (resolve porta/base automaticamente)
      const jsonResponse = await api.put(`/users/${this.currentUser.id}`, updateData);
      const emailMudou = jsonResponse.data?.email !== this.currentUser.email;
      this.currentUser = { ...this.currentUser, ...jsonResponse.data };
      auth.setAuth(auth.getToken(), this.currentUser);

      // Actualizar navbar com novos dados (nome, avatar, etc.)
      const navbarRoot = document.getElementById('navbar-root');
      if (navbarRoot) {
        const { Navbar } = await import('../components/Navbar.js');
        new Navbar().refresh(navbarRoot);
      }

      // Email novo: a conta só volta a permitir login depois de confirmada
      if (emailMudou) toast.warning(jsonResponse.message);
      else toast.success("Perfil guardado com sucesso!");
    } catch (error) {
      console.error("Erro ao guardar perfil:", error);
      toast.error(error.message || "Falha ao guardar perfil.");
    }
  }
}

export default ProfilePage;