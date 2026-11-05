const pool = require('../config/database');
const User = require('../models/User');
const bcrypt = require('bcryptjs');

exports.findByEmail = async (email) => {
  // Sin distinguir mayúsculas: el panel identifica sus cuentas por lower(email); si "Ana@x.co" y
  // "ana@x.co" pudieran ser dos personas, la segunda heredaría los permisos de la primera.
  const query = 'SELECT * FROM auth.users WHERE lower(email) = lower($1) ORDER BY (email = $1) DESC, created_at LIMIT 1';
  const result = await pool.query(query, [email]);
  return result.rows[0] ? new User(result.rows[0]) : null;
};

exports.findByUsername = async (username) => {
  const query = 'SELECT * FROM auth.users WHERE username = $1';
  const result = await pool.query(query, [username]);
  return result.rows[0] ? new User(result.rows[0]) : null;
};

/** Usuario público sin distinguir mayúsculas (un usuario nunca lleva '@', así se distingue de un correo). */
exports.findByUsernameInsensitive = async (username) => {
  const result = await pool.query('SELECT * FROM auth.users WHERE lower(username) = lower($1) LIMIT 1', [username]);
  return result.rows[0] ? new User(result.rows[0]) : null;
};

exports.findByGoogleId = async (googleId) => {
  const query = 'SELECT * FROM auth.users WHERE google_id = $1';
  const result = await pool.query(query, [googleId]);
  return result.rows[0] ? new User(result.rows[0]) : null;
};

exports.findById = async (id) => {
  const query = 'SELECT * FROM auth.users WHERE id = $1';
  const result = await pool.query(query, [id]);
  return result.rows[0] ? new User(result.rows[0]) : null;
};

exports.createUser = async (userData) => {
  // OAuth users may not have a password — generate a random one to satisfy NOT NULL
  let passwordHash = userData.password_hash;
  if (!passwordHash) {
    const randomPassword = Math.random().toString(36).slice(-10) + Date.now();
    passwordHash = bcrypt.hashSync(randomPassword, 10);
  }

  const query = `
    INSERT INTO auth.users
      (username, email, password_hash, auth_provider, google_id, profile_image, biography, role,
       password_definida, nombre, uso, is_verified, correo_verificado_en, terminos_version, terminos_aceptados_en)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, CASE WHEN $12 THEN NOW() END, $13, CASE WHEN $13::text IS NOT NULL THEN NOW() END)
    RETURNING *
  `;
  const values = [
    userData.username,
    userData.email,
    passwordHash,
    userData.auth_provider || 'email',
    userData.google_id  || null,
    userData.profile_image || null,
    userData.biography || null,
    userData.role || 'user',
    !!userData.password_hash, // sin password_hash (alta con Google) la contraseña aleatoria no cuenta como definida
    userData.nombre || null,
    userData.uso || null,
    userData.is_verified === true, // las cuentas de correo nacen sin verificar; las de Google, verificadas
    userData.terminos_version || null,
  ];

  const result = await pool.query(query, values);
  return new User(result.rows[0]);
};

/** Marca el correo como confirmado. Devuelve el usuario actualizado. */
exports.marcarVerificado = async (userId) => {
  const { rows } = await pool.query(
    `UPDATE auth.users SET is_verified = TRUE, correo_verificado_en = COALESCE(correo_verificado_en, NOW()), updated_at = NOW()
     WHERE id = $1 RETURNING *`, [userId]);
  return rows[0] ? new User(rows[0]) : null;
};

/** Cambia el correo de una cuenta SIN verificar (la verificación sigue pendiente). */
exports.cambiarCorreoPendiente = async (userId, email) => {
  const { rows } = await pool.query(
    `UPDATE auth.users SET email = $2, updated_at = NOW() WHERE id = $1 AND is_verified IS NOT TRUE RETURNING *`, [userId, email]);
  return rows[0] ? new User(rows[0]) : null;
};

/** Nueva contraseña + sube token_version: los JWT emitidos antes dejan de valer. */
exports.cambiarPasswordYRevocar = async (userId, passwordHash) => {
  const { rows } = await pool.query(
    `UPDATE auth.users SET password_hash = $1, password_definida = TRUE, token_version = token_version + 1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [passwordHash, userId]);
  return rows[0] ? new User(rows[0]) : null;
};

/** Rellena `nombre` solo si está vacío (cuentas anteriores a la columna, o Google en su primer ingreso). */
exports.rellenarNombreSiVacio = async (userId, nombre) => {
  const { rows } = await pool.query(
    `UPDATE auth.users SET nombre = $2, updated_at = NOW() WHERE id = $1 AND (nombre IS NULL OR btrim(nombre) = '') RETURNING *`, [userId, nombre]);
  return rows[0] ? new User(rows[0]) : null;
};

exports.updatePassword = async (userId, passwordHash) => {
  const query = 'UPDATE auth.users SET password_hash = $1, updated_at = NOW() WHERE id = $2';
  await pool.query(query, [passwordHash, userId]);
};

exports.updateProfile = async (userId, fields) => {
  const allowed = ['username', 'nombre', 'biography', 'profile_image', 'profile_image_blob'];
  const updates = [];
  const values  = [];
  let idx = 1;

  for (const key of allowed) {
    if (fields[key] !== undefined) {
      updates.push(`${key} = $${idx++}`);
      values.push(fields[key]);
    }
  }
  if (updates.length === 0) return exports.findById(userId);

  updates.push(`updated_at = NOW()`);
  values.push(userId);

  const query = `UPDATE auth.users SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`;
  const result = await pool.query(query, values);
  return result.rows[0] ? new User(result.rows[0]) : null;
};
