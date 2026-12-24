/**
 * @file pendente.js
 * @description O que a pessoa estava a fazer quando lhe pedimos para entrar:
 * a página onde estava e a acção que ficou por concluir. Vive em sessionStorage
 * (sobrevive à ida ao Google ou à Apple, não passa para outros separadores) e
 * expira. Só guarda e valida; quem pede a sessão e retoma é `entrada.js`.
 */

const CHAVE = 'xepreco_pendente';

/** Depois disto a pessoa já não se lembra do que pediu: não se faz nada por ela. */
export const VALIDADE_MS = 30 * 60 * 1000;

/** Páginas do próprio processo de entrada: nunca são destino de regresso. */
const ROTAS_ENTRADA = ['/login', '/cadastro', '/onboarding', '/verificar-email', '/autenticacao-social'];

/** Únicas páginas para onde se pode voltar depois de entrar. */
const ROTAS_REGRESSO = [
  '/', '/produtos', '/produto', '/loja', '/lista', '/favoritos', '/alertas', '/guardados', '/profile', '/admin',
];

export const eRotaDeEntrada = (caminho) => ROTAS_ENTRADA.includes(caminho);

/**
 * Valida um destino de regresso: só rotas internas conhecidas.
 *
 * @param {*} destino - Ex.: '/produto?id=3'
 * @returns {string|null}
 */
export const destinoSeguro = (destino) => {
  if (typeof destino !== 'string' || destino.length > 500) return null;
  return ROTAS_REGRESSO.includes(destino.split('?')[0]) ? destino : null;
};

/** Uma acção só é aceite com o tipo e os dados esperados. */
const accaoSegura = (accao) => {
  const id = Number(accao?.id);
  if (!Number.isInteger(id) || id < 1) return null;
  const base = { tipo: accao.tipo, id, nome: String(accao.nome || 'produto').slice(0, 300) };
  if (accao.tipo === 'favorito') return { ...base, remover: accao.remover === true };
  if (accao.tipo === 'lista') return base;
  if (accao.tipo === 'alerta') {
    const preco = Number(accao.preco);
    return preco > 0 && Number.isFinite(preco) ? { ...base, preco } : null;
  }
  return null;
};

/** @returns {{ destino: string|null, accao: Object|null, expirada: boolean, posicao: string|null }|null} */
export const lerPendente = () => {
  try {
    const p = JSON.parse(sessionStorage.getItem(CHAVE));
    const idade = Date.now() - Number(p?.criado);
    if (!p || !(idade >= 0 && idade < VALIDADE_MS)) return null;
    return {
      destino: destinoSeguro(p.destino),
      accao: accaoSegura(p.accao),
      expirada: p.expirada === true,
      posicao: typeof p.posicao === 'string' ? p.posicao : null,
    };
  } catch {
    return null;
  }
};

export const guardarPendente = (pendente) => {
  try {
    sessionStorage.setItem(CHAVE, JSON.stringify({ ...pendente, criado: Date.now() }));
  } catch { /* sem sessionStorage entra-se na mesma, só não se retoma */ }
};

export const esquecerPendente = () => {
  try { sessionStorage.removeItem(CHAVE); } catch { /* idem */ }
};

/** Lê e apaga de uma vez: uma acção nunca é retomada duas vezes. */
export const tomarPendente = () => {
  const pendente = lerPendente();
  esquecerPendente();
  return pendente;
};
