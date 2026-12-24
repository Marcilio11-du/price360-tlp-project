/**
 * @module productRoutes
 * @description Rotas REST para gestão de produtos (`Produto`).
 * Expõe operações de listagem (incluindo pesquisa por texto), leitura,
 * criação, atualização, soft delete, restauro e remoção permanente.
 * Leituras do catálogo são públicas; escrita, `/all` e `/deleted` são só para admin.
 * Prefixo registado em app.js: `/api/v1/products`
 */

const express = require("express");
const productController = require("../controllers/productController");
const { isAdmin, authenticateOptional } = require("../middlewares/authenticate");
const {
  validateProductIdParam,
  validateCreateProduct,
  validateUpdateProduct,
} = require("../middlewares/validateProduct");

const router = express.Router();

router.get("/", productController.getProducts);
router.get("/search", productController.searchProducts);
router.get("/all", isAdmin, productController.getAllProducts);
router.get("/deleted", isAdmin, productController.getDeletedProducts);
router.get("/:id/compare", authenticateOptional, validateProductIdParam, productController.getPriceComparison);
router.get("/:id/historico-precos", validateProductIdParam, productController.getPriceHistory);
router.get("/:id", validateProductIdParam, productController.getProductById);
router.post("/", isAdmin, validateCreateProduct, productController.createProduct);
router.put(
  "/:id",
  isAdmin,
  validateProductIdParam,
  validateUpdateProduct,
  productController.updateProduct,
);
router.delete(
  "/:id",
  isAdmin,
  validateProductIdParam,
  productController.softDeleteProduct,
);
router.patch(
  "/:id/restore",
  isAdmin,
  validateProductIdParam,
  productController.restoreProduct,
);
router.delete(
  "/:id/hard",
  isAdmin,
  validateProductIdParam,
  productController.hardDeleteProduct,
);

module.exports = router;
