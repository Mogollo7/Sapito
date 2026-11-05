const jwt = require('jsonwebtoken');
const config = require('../core/config');
const pool = require('../config/database');

module.exports = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({ message: 'No se proporcionó token' });
  }

  const token = authHeader.split(' ')[1];
  let decoded;
  try {
    decoded = jwt.verify(token, config.jwtSecret || process.env.JWT_SECRET || 'fallback_secret');
  } catch (err) {
    return res.status(401).json({ message: 'Token inválido' });
  }
  // token_version: cambiar la contraseña sube el contador y cierra las sesiones anteriores. Un token sin `tv` (emitido antes
  // de este cambio) cuenta como 0, así que sigue valiendo hasta el primer cambio de contraseña.
  try {
    const { rows: [u] } = await pool.query('SELECT token_version FROM auth.users WHERE id = $1', [decoded.id]);
    if (u && (u.token_version ?? 0) !== (decoded.tv ?? 0)) {
      return res.status(401).json({ message: 'Tu sesión se cerró. Inicia sesión de nuevo.', error: { codigo: 'sesion_revocada', mensaje: 'Tu sesión se cerró. Inicia sesión de nuevo.' } });
    }
  } catch (err) {
    console.error('[authMiddleware] no se pudo comprobar token_version', err.message);
    return res.status(500).json({ message: 'No se pudo comprobar la sesión.' });
  }
  req.user = decoded;
  next();
};
