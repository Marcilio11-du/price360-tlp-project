/**
 * @file app.js
 * @description Entry point principal da SPA Xé Preço.
 *
 * Responsabilidades:
 *  1. Renderiza a Navbar persistente em #navbar-root
 *  2. Regista todas as rotas no router
 *  3. Aplica efeito scroll na navbar
 *  4. Inicializa o sistema de animações
 *  5. Arranca o router (resolve rota inicial)
 */

import { router }          from './router.js';
import { auth }            from './auth.js';
import { initAnimations }  from './animations.js';
import { api }             from './api.js';
import { Navbar }          from './components/Navbar.js';
import { toast }           from './components/Toast.js';
import { continuarDepoisDeEntrar, pedirEntrada } from './entrada.js';

// --- Páginas ---
import HomePage            from './pages/HomePage.js';
import ProductsPage        from './pages/ProductsPage.js';
import LoginPage           from './pages/LoginPage.js';
import OnboardingPage      from './pages/OnboardingPage.js';
import ShoppingListPage    from './pages/ShoppingListPage.js';
import ProfilePage         from './pages/ProfilePage.js';
import AdminDashboardPage  from './pages/AdminDashboardPage.js';
import ProductDetailPage   from './pages/ProductDetailPage.js';
import PriceAlertsPage     from './pages/PriceAlertsPage.js';
import StorePage           from './pages/StorePage.js';
import FavoritesPage       from './pages/FavoritesPage.js';
import EmailVerificationPage from './pages/EmailVerificationPage.js';

// ─── 1. Navbar persistente ────────────────────────────────────────────────────
const navbarRoot = document.getElementById('navbar-root');
const navbar = new Navbar({ auth, router });
if (navbarRoot) navbar.init(navbarRoot);

// ─── 2. Registo de rotas ──────────────────────────────────────────────────────
router.register('/',         (container) => new HomePage(container).render());
router.register('/produtos', (container) => new ProductsPage(container).render());
router.register('/produto',  (container) => new ProductDetailPage(container).render());
router.register('/login',    (container) => new LoginPage(container).render());
router.register('/onboarding', (container) => new OnboardingPage(container).render());
router.register('/cadastro', () => router.navigate('/onboarding'));
router.register('/verificar-email', (container) => new EmailVerificationPage(container).render());
router.register('/lista',    (container) => new ShoppingListPage(container).render());
router.register('/guardados', () => router.navigate('/lista', true));
router.register('/profile',  (container) => new ProfilePage(container).render());
router.register('/admin',    (container) => new AdminDashboardPage(container).render());
router.register('/alertas',  (container) => new PriceAlertsPage(container).render());
router.register('/loja',     (container) => new StorePage(container).render());
router.register('/favoritos', (container) => new FavoritesPage(container).render());

/**
 * Retorno do fluxo OAuth (Google/Apple): o backend redirecciona para
 * #/autenticacao-social?token=…&novo=1 ou ?erro=….
 */
router.register('/autenticacao-social', async () => {
  const query = window.location.hash.split('?')[1] || '';
  const params = new URLSearchParams(query);
  const token = params.get('token');

  // Decodifica o payload do JWT para reconstruir a sessão local
  let payload = null;
  try {
    const bytes = atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'));
    payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0))));
  } catch { /* sem token, ou token ilegível */ }

  if (!payload?.id) {
    toast.error(
      'Autenticação social falhou: ' +
      (params.get('erro') || 'resposta inválida').replace(/_/g, ' '),
    );
    router.navigate('/login', true);
    return;
  }

  const base = { id: payload.id, email: payload.email, role: payload.role };
  auth.setAuth(token, base);
  // O token não traz o nome nem a fotografia que a navbar mostra
  const perfil = await api.get(`/users/${payload.id}`).catch(() => null);
  if (perfil?.data) {
    const { p_nome, u_nome, avatar_path } = perfil.data;
    auth.setAuth(token, { ...base, p_nome, u_nome, avatar_path });
  }

  if (!auth.isAuthenticated()) {
    toast.error('Autenticação social falhou: a sessão não foi aceite.');
    router.navigate('/login', true);
    return;
  }

  toast.success(params.get('novo') === '1'
    ? 'Conta criada! Bem-vindo ao Xé Preço.'
    : 'Sessão iniciada. Bem-vindo de volta!');
  await continuarDepoisDeEntrar();
});

/**
 * O servidor recusou a sessão (o token dura 24 horas). Numa página pública
 * continua-se como anónimo; numa que precisa de conta, pede-se para entrar.
 */
window.addEventListener('sessao-expirada', () => {
  if (router.requerSessao()) pedirEntrada(null, { expirada: true });
  else if (navbarRoot) navbar.refresh(navbarRoot);
});

/** Página 404 inline */
router.register('/404', (container) => {
  container.innerHTML = `
    <div style="text-align:center;padding:6rem 1rem">
      <div style="width:68px;height:68px;border-radius:50%;margin:0 auto;background:var(--color-accent-soft);display:flex;align-items:center;justify-content:center;color:var(--color-accent-dark);font-weight:800;font-size:1.6rem">404</div>
      <h2 style="font-size:2rem;font-weight:800;margin:1rem 0">Página não encontrada</h2>
      <p style="color:var(--color-text-muted);margin-bottom:2rem">A página que procuras não existe.</p>
      <a href="#/" class="btn btn--primary">Voltar ao início</a>
    </div>
  `;
});

// ─── 3. Efeito scroll na navbar ───────────────────────────────────────────────
window.addEventListener('scroll', () => {
  const navbarEl = document.querySelector('.navbar');
  if (navbarEl) {
    navbarEl.classList.toggle('navbar--scrolled', window.scrollY > 10);
  }
});

// Navbar visibility on first load (Navbar.js handles subsequent route changes)
{
  const currentPath = router.getCurrentPath();
  const hideNavbarRoutes = ['/login', '/cadastro', '/onboarding'];
  if (navbarRoot && hideNavbarRoutes.includes(currentPath)) {
    navbarRoot.style.display = 'none';
  }
}

// ─── 4 & 5. Animações + router ───────────────────────────────────────────────
initAnimations();
router.init();
