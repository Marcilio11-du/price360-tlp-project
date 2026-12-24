/**
 * @module shoppingListRoutes
 * @description Rotas REST para gestão de listas de compras (`Lista_compras`).
 * Inclui filtragem por cliente e operações de listagem, leitura, criação,
 * atualização, soft delete, restauro e remoção permanente.
 * Prefixo registado em app.js: `/api/v1/shopping-lists`
 */

const express = require("express");
const shoppingListController = require("../controllers/shoppingListController");
const {
  authenticate,
  isAdmin,
  selfOrAdmin,
} = require("../middlewares/authenticate");
const { requireListOwner } = require("../middlewares/authorizeShoppingList");
const {
  validateShoppingListIdParam,
  validateClientIdParam,
  validateCreateShoppingList,
  validateUpdateShoppingList,
} = require("../middlewares/validateShoppingList");

const router = express.Router();

// Todas as rotas exigem sessão; cada lista só é acessível ao dono (ou a um admin).
router.use(authenticate);

router.get("/", isAdmin, shoppingListController.getShoppingLists);
router.get("/all", isAdmin, shoppingListController.getAllShoppingLists);
router.get("/deleted", isAdmin, shoppingListController.getDeletedShoppingLists);
router.get(
  "/client/:clientId",
  validateClientIdParam,
  selfOrAdmin("clientId"),
  shoppingListController.getShoppingListsByClient,
);
router.get(
  "/:id/optimizar",
  validateShoppingListIdParam,
  requireListOwner,
  shoppingListController.getOptimizedList,
);
router.get(
  "/:id",
  validateShoppingListIdParam,
  requireListOwner,
  shoppingListController.getShoppingListById,
);
router.post(
  "/",
  validateCreateShoppingList,
  shoppingListController.createShoppingList,
);
router.put(
  "/:id",
  validateShoppingListIdParam,
  requireListOwner,
  validateUpdateShoppingList,
  shoppingListController.updateShoppingList,
);
router.delete(
  "/:id",
  validateShoppingListIdParam,
  requireListOwner,
  shoppingListController.deleteShoppingList,
);
router.patch(
  "/:id/restore",
  validateShoppingListIdParam,
  requireListOwner,
  shoppingListController.restoreShoppingList,
);
router.delete(
  "/:id/hard",
  validateShoppingListIdParam,
  requireListOwner,
  shoppingListController.hardDeleteShoppingList,
);

module.exports = router;
