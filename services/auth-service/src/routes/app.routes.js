/**
 * GET /api/app/version (pedido 002 · baja): para la actualización obligatoria de la app (pantallas 04b–04d).
 * Se configura con variables de entorno, sin tocar código: APP_MIN_VERSION, APP_LATEST_VERSION y APP_UPDATE_PROGRAMADA_PARA (ISO).
 * Sin configurar no obliga a nadie: min_version = latest_version = null.
 */
const router = require('express').Router();

router.get('/version', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json({
    min_version: process.env.APP_MIN_VERSION || null,
    latest_version: process.env.APP_LATEST_VERSION || null,
    programada_para: process.env.APP_UPDATE_PROGRAMADA_PARA || null,
  });
});

module.exports = router;
