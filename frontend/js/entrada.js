/**
 * @file entrada.js
 * @description Pedir para entrar só quando é preciso, e retomar depois.
 *
 *  - `pedirEntrada()` guarda a página e a acção e leva ao login.
 *  - `continuarDepoisDeEntrar()` conclui a acção e volta à página. Chama-se no
 *    fim do login, do registo e do regresso do login social.
 */

import { api } from './api.js';
import { auth } from './auth.js';
import { router } from './router.js';
import { toast } from './components/Toast.js';
import { formatPrice } from './utils.js';
import { eRotaDeEntrada, guardarPendente, lerPendente, tomarPendente } from './pendente.js';

/**
 * Leva ao login e guarda o que ficou por fazer.
 *
 * @param {{ tipo: 'favorito'|'lista'|'alerta', id: number, nome: string, preco?: number, remover?: boolean }|null} [accao]
 * @param {{ expirada?: boolean }} [opcoes]
 */
export const pedirEntrada = (accao = null, { expirada = false } = {}) => {
  // Um 401 já pode ter levado ao login: mantém-se a página de onde se veio
  const anterior = eRotaDeEntrada(router.getCurrentPath()) ? lerPendente() : null;
  guardarPendente({
    destino: anterior ? anterior.destino : router.getCurrentRoute(),
    posicao: anterior ? anterior.posicao : window.navigation?.currentEntry?.key,
    accao: accao || anterior?.accao || null,
    expirada: expirada || Boolean(anterior?.expirada),
  });
  if (eRotaDeEntrada(router.getCurrentPath())) {
    window.dispatchEvent(new CustomEvent('pendente-mudou'));
    return;
  }
  router.navigate('/login');
};

/** Frase para o login e o registo explicarem porque pedem conta; '' se não houver motivo. */
export const motivoDaEntrada = () => {
  const { accao, expirada } = lerPendente() || {};
  const inicio = expirada ? 'A tua sessão expirou. Entra de novo para ' : 'Entra ou cria conta para ';
  if (accao?.tipo === 'favorito') return `${inicio}${accao.remover ? 'tirares' : 'guardares'} «${accao.nome}» ${accao.remover ? 'dos' : 'nos'} favoritos.`;
  if (accao?.tipo === 'lista') return `${inicio}guardares «${accao.nome}» numa lista.`;
  if (accao?.tipo === 'alerta') return `${inicio}receberes um aviso quando «${accao.nome}» custar menos de ${formatPrice(accao.preco)}.`;
  return expirada ? `${inicio}continuares.` : '';
};

/**
 * Faz o que ficou pendente. Repetir não duplica: o favorito e o alerta são
 * únicos por produto e a lista responde 409 se o produto já lá estiver.
 *
 * @returns {Promise<(function(): void)|void>} Passo que só faz sentido já na página
 */
const concluir = async (accao) => {
  if (accao.tipo === 'favorito') {
    const { invalidateFavoritesCache } = await import('./components/FavoriteButton.js');
    if (accao.remover) await api.delete(`/favorites/${accao.id}`).catch((err) => { if (err.status !== 404) throw err; });
    else await api.post('/favorites', { id_produto: accao.id });
    invalidateFavoritesCache();
    toast.success(accao.remover ? 'Removido dos favoritos.' : `«${accao.nome}» está nos teus favoritos.`);
    return undefined;
  }
  if (accao.tipo === 'alerta') {
    await api.post('/price-alerts', { id_produto: accao.id, preco_alvo: accao.preco });
    toast.success(`Alerta guardado: avisamos-te quando custar menos de ${formatPrice(accao.preco)}.`);
    return undefined;
  }
  const { guardarNaUnicaLista, openAddToListModal } = await import('./components/ListPicker.js');
  // Com várias listas a escolha é da pessoa: pergunta-se já na página
  if (await guardarNaUnicaLista(accao.id)) return undefined;
  return () => openAddToListModal(accao.id, accao.nome);
};

/**
 * Volta à página de onde se veio, sem deixar o login no histórico: Voltar
 * continua a partir daí, em vez de regressar ao formulário.
 */
const voltarA = (destino, posicao) => new Promise((resolve) => {
  window.addEventListener('hashchange', () => resolve(), { once: true });
  setTimeout(resolve, 1500);
  const entrada = window.navigation?.entries?.().find((e) => e.key === posicao);
  if (entrada?.url?.endsWith(`#${destino}`)) window.navigation.traverseTo(posicao);
  else router.navigate(destino, true);
});

/** Conclui o que ficou pendente e volta à página. Sem nada pendente, vai para o início. */
export const continuarDepoisDeEntrar = async () => {
  const pendente = tomarPendente();
  let depois;
  if (pendente?.accao) {
    try {
      depois = await concluir(pendente.accao);
    } catch (err) {
      toast.error(err.status === 404
        ? 'Este produto já não está no catálogo.'
        : 'Entraste, mas não foi possível guardar. Tenta outra vez.');
    }
  }
  await voltarA(pendente?.destino || (auth.isAdmin() ? '/admin' : '/'), pendente?.posicao);
  depois?.();
};
