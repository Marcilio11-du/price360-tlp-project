/**
 * @module categoryRoutes
 * @description Rotas REST para gestão de categorias de produtos (`Categoria`).
 * Expõe operações de listagem, leitura, criação, atualização,
 * soft delete, restauro e remoção permanente.
 * Leituras do catálogo são públicas; escrita, `/all` e `/deleted` são só para admin.
 * Prefixo registado em app.js: `/api/v1/categories`
 */

const express = require("express");
const router = express.Router();
const categoryController = require("../controllers/categoryControllers");
const { isAdmin } = require("../middlewares/authenticate");
const {
  validateCategoryIdParam,
  validateCreateCategory,
  validateUpdateCategory,
} = require("../middlewares/validateCategory");

// Listagens
router.get("/", categoryController.getCategories);
router.get("/all", isAdmin, categoryController.getAllCategories);
router.get("/deleted", isAdmin, categoryController.getDeletedCategories);

// Leitura por id
router.get("/:id", validateCategoryIdParam, categoryController.getCategoryById);

// Criação
router.post("/", isAdmin, validateCreateCategory, categoryController.createCategory);

// Atualização
router.put(
  "/:id",
  isAdmin,
  validateCategoryIdParam,
  validateUpdateCategory,
  categoryController.updateCategory,
);

// Remoção lógica e restauro
router.delete(
  "/:id",
  isAdmin,
  validateCategoryIdParam,
  categoryController.softDeleteCategory,
);
router.patch(
  "/:id/restore",
  isAdmin,
  validateCategoryIdParam,
  categoryController.restoreCategory,
);

// Remoção permanente
router.delete(
  "/:id/hard",
  isAdmin,
  validateCategoryIdParam,
  categoryController.hardDeleteCategory,
);

module.exports = router;
