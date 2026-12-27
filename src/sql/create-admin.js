#!/usr/bin/env node

/**
 * @module create-admin
 * @description Script para criar um utilizador administrador
 * 
 * Uso: ADMIN_EMAIL=... ADMIN_PASS=... node src/sql/create-admin.js
 * A palavra-passe não tem valor por omissão: o repositório é partilhado.
 */

require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('../config/db');

const { ADMIN_EMAIL, ADMIN_PASS } = process.env;
const MIN_PASS = 10;

const createAdminUser = async () => {
  if (!ADMIN_EMAIL || !ADMIN_PASS || ADMIN_PASS.length < MIN_PASS) {
    console.error(`Define ADMIN_EMAIL e ADMIN_PASS (mínimo ${MIN_PASS} caracteres).`);
    process.exit(1);
  }

  const connection = await db.getConnection();

  try {
    console.log('\n=== Criando Utilizador Admin ===\n');

    // Dados do admin padrão
    const adminData = {
      p_nome: 'Admin',
      u_nome: 'System',
      rua: 'Rua do Admin',
      municipio: 'Luanda',
      email: ADMIN_EMAIL.trim().toLowerCase(),
      data_nascimento: '1990-01-01',
      palavra_passe: ADMIN_PASS,
      genero: 'outro',
      role: 'admin'
    };

    // Hash da palavra-passe
    const hashedPassword = await bcrypt.hash(adminData.palavra_passe, 10);

    // Verificar se o email já existe
    const [existingUser] = await connection.query(
      'SELECT id FROM Utilizador WHERE email = ? LIMIT 1',
      [adminData.email]
    );

    if (existingUser.length > 0) {
      console.log('AVISO: Utilizador com este email já existe!\n');
      await connection.end();
      process.exit(0);
    }

    // Inserir o admin
    await connection.query(
      `INSERT INTO Utilizador 
      (p_nome, u_nome, rua, municipio, email, data_nascimento, palavra_passe, genero, role, email_verificado, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW(), NOW())`,
      [
        adminData.p_nome,
        adminData.u_nome,
        adminData.rua,
        adminData.municipio,
        adminData.email,
        adminData.data_nascimento,
        hashedPassword,
        adminData.genero,
        adminData.role
      ]
    );

    console.log('Utilizador Admin criado com sucesso!\n');
    console.log(`Email: ${adminData.email}
`);

    await connection.end();
    process.exit(0);

  } catch (error) {
    console.error('Erro ao criar admin:', error.message);
    await connection.end();
    process.exit(1);
  }
};

createAdminUser();
