/**
 * @module authorizeShoppingList
 * @description Middlewares de autorização das listas de compras e dos seus itens.
 * Só o dono da lista ou um admin passa. Devem ser usados APÓS `authenticate`
 * e APÓS a validação dos parâmetros/body da rota.
 */

const shoppingListModel = require("../models/shoppingListModel");
const productShoppingListModel = require("../models/productShoppingListModel");

const sendError = (res, statusCode, message) =>
  res.status(statusCode).json({ status: "error", data: null, message });

/**
 * Cria um middleware que carrega um registo com `id_cliente` e compara-o com
 * o utilizador do token. Inclui registos removidos, para cobrir o restauro e
 * a remoção permanente; o controller decide o que fazer com o estado deles.
 *
 * @param {(id: number) => Promise<Object|null>} load - Carrega o registo pelo ID.
 * @param {(req: import('express').Request) => number|undefined} getId - Lê o ID do pedido.
 * @param {string} notFoundMessage - Mensagem do 404.
 * @returns {import('express').RequestHandler}
 */
const requireOwner = (load, getId, notFoundMessage) => async (req, res, next) => {
  try {
    const id = getId(req);
    // Campo opcional não enviado (ex.: actualização sem mudar de lista)
    if (id === undefined) return next();

    const row = await load(id);
    if (!row) return sendError(res, 404, notFoundMessage);

    if (
      Number(row.id_cliente) !== Number(req.user.id) &&
      req.user.role !== "admin"
    ) {
      return sendError(res, 403, "Não tem permissão para aceder a esta lista.");
    }
    return next();
  } catch (error) {
    console.error("Erro ao verificar o dono da lista de compras:", error);
    return sendError(res, 500, "Falha interna ao verificar permissões.");
  }
};

const loadList = shoppingListModel.getShoppingListByIdIncludingDeleted;
const loadItem = productShoppingListModel.findByIdIncludingDeleted;
const LIST_NOT_FOUND = "Lista de compras nao encontrada.";

module.exports = {
  /** Dono da lista em `/:id`. */
  requireListOwner: requireOwner(loadList, (req) => req.params.id, LIST_NOT_FOUND),
  /** Dono da lista em `/list/:listId`. */
  requireListOwnerByListId: requireOwner(loadList, (req) => req.params.listId, LIST_NOT_FOUND),
  /** Dono da lista de destino em `req.body.id_lista` (criar ou mover um item). */
  requireBodyListOwner: requireOwner(loadList, (req) => req.body.id_lista, LIST_NOT_FOUND),
  /** Dono da lista a que o item `/:id` pertence. */
  requireItemOwner: requireOwner(
    loadItem,
    (req) => req.params.id,
    "Registo Lista_compras_Produto nao encontrado.",
  ),
};
