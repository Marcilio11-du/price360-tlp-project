/**
 * @module storeProductRoutes
 * @description Rotas REST para gestão da relação produto-loja (`Produto_Loja`).
 * Associa produtos a lojas com quantidade e preço específicos.
 * Expõe operações de listagem, leitura, criação, atualização,
 * soft delete, restauro e remoção permanente.
 * Leituras do catálogo são públicas; escrita, `/all` e `/deleted` são só para admin.
 * Prefixo registado em app.js: `/api/v1/store-products`
 */

const express = require("express");
const storeProductController = require("../controllers/storeProductController");
const { isAdmin } = require("../middlewares/authenticate");
const {
  validateStoreProductIdParam,
  validateCreateStoreProduct,
  validateUpdateStoreProduct,
} = require("../middlewares/validateStoreProduct");

const router = express.Router();

router.get("/", storeProductController.getStoreProducts);
router.get("/all", isAdmin, storeProductController.getAllStoreProducts);
router.get("/deleted", isAdmin, storeProductController.getDeletedStoreProducts);
router.get("/grouped", storeProductController.getGroupedSummary);
router.get("/catalog-status", storeProductController.getCatalogStatus);
router.get(
  "/:id",
  validateStoreProductIdParam,
  storeProductController.getStoreProductById,
);
router.post(
  "/",
  isAdmin,
  validateCreateStoreProduct,
  storeProductController.createStoreProduct,
);
router.put(
  "/:id",
  isAdmin,
  validateStoreProductIdParam,
  validateUpdateStoreProduct,
  storeProductController.updateStoreProduct,
);
router.delete(
  "/:id",
  isAdmin,
  validateStoreProductIdParam,
  storeProductController.softDeleteStoreProduct,
);
router.patch(
  "/:id/restore",
  isAdmin,
  validateStoreProductIdParam,
  storeProductController.restoreStoreProduct,
);
router.delete(
  "/:id/hard",
  isAdmin,
  validateStoreProductIdParam,
  storeProductController.hardDeleteStoreProduct,
);

module.exports = router;
