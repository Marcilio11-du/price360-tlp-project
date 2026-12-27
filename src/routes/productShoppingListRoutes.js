/**
 * @module productShoppingListRoutes
 * @description Rotas REST para gestão da associação N:N entre produtos
 * e listas de compras (`Lista_compras_Produto`).
 * Inclui filtragem por lista e por produto, e operações de listagem,
 * leitura, criação, atualização, soft delete, restauro e remoção permanente.
 * Prefixo registado em app.js: `/api/v1/product-shopping-lists`
 */

const express = require("express");
const productShoppingListController = require("../controllers/productShoppingListController");
const { authenticate, isAdmin } = require("../middlewares/authenticate");
const {
  requireListOwnerByListId,
  requireItemOwner,
  requireBodyListOwner,
} = require("../middlewares/authorizeShoppingList");
const {
  validateProductShoppingListIdParam,
  validateListIdParam,
  validateProductIdParam,
  validateCreateProductShoppingList,
  validateUpdateProductShoppingList,
} = require("../middlewares/validateProductShoppingList");

const router = express.Router();

// Todas as rotas exigem sessão; os itens só são acessíveis ao dono da lista (ou a um admin).
router.use(authenticate);

router.get("/", isAdmin, productShoppingListController.getProductShoppingLists);
router.get("/all", isAdmin, productShoppingListController.getAllProductShoppingLists);
router.get(
  "/deleted",
  isAdmin,
  productShoppingListController.getDeletedProductShoppingLists,
);
router.get(
  "/list/:listId",
  validateListIdParam,
  requireListOwnerByListId,
  productShoppingListController.getProductShoppingListsByList,
);
router.get(
  "/product/:productId",
  validateProductIdParam,
  productShoppingListController.getProductShoppingListsByProduct,
);
router.get(
  "/:id",
  validateProductShoppingListIdParam,
  requireItemOwner,
  productShoppingListController.getProductShoppingListById,
);
router.post(
  "/",
  validateCreateProductShoppingList,
  requireBodyListOwner,
  productShoppingListController.createProductShoppingList,
);
router.put(
  "/:id",
  validateProductShoppingListIdParam,
  requireItemOwner,
  validateUpdateProductShoppingList,
  requireBodyListOwner,
  productShoppingListController.updateProductShoppingList,
);
router.delete(
  "/:id",
  validateProductShoppingListIdParam,
  requireItemOwner,
  productShoppingListController.softDeleteProductShoppingList,
);
router.patch(
  "/:id/restore",
  validateProductShoppingListIdParam,
  requireItemOwner,
  productShoppingListController.restoreProductShoppingList,
);
router.delete(
  "/:id/hard",
  validateProductShoppingListIdParam,
  requireItemOwner,
  productShoppingListController.hardDeleteProductShoppingList,
);

module.exports = router;
