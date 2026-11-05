/**
 * Textos legales públicos (pedido 002 · A1). `GET /legal/terminos` y `GET /legal/privacidad` devuelven HTML simple sin login;
 * `GET /api/legal/version` dice qué versión está vigente (la app la compara con la que aceptó la persona).
 *
 * EL TEXTO ES PROVISIONAL (lorem ipsum): lo redacta el dueño y se reemplaza en LEGAL de este archivo. Al publicar un texto nuevo
 * se sube `version` (formato AAAA-MM-DD) y se pide aceptarlo de nuevo.
 */
const router = require('express').Router();

const LEGAL = {
  terminos: {
    titulo: 'Términos de uso',
    version: '2026-10-01',
    fecha: '2026-10-01',
    fechaLarga: '1 de octubre de 2026',
    cuerpo: [
      'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.',
      'Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.',
      'Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.',
      'Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.',
    ],
  },
  privacidad: {
    titulo: 'Política de datos',
    version: '2026-10-01',
    fecha: '2026-10-01',
    fechaLarga: '1 de octubre de 2026',
    cuerpo: [
      'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Tratamiento de datos personales conforme a la Ley 1581 de 2012.',
      'Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium.',
      'Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia consequuntur magni dolores eos.',
      'Neque porro quisquam est, qui dolorem ipsum quia dolor sit amet, consectetur, adipisci velit.',
    ],
  },
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function pagina(t) {
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(t.titulo)} · ANURA</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px;color:#1b2a22;background:#f7f5ee}
h1{font-size:1.6rem}.v{color:#5b6b62;font-size:.9rem}@media(prefers-color-scheme:dark){body{background:#0e1411;color:#e2ece5}.v{color:#a3bfb0}}</style></head>
<body><h1>${esc(t.titulo)}</h1>
<p class="v">Versión del ${esc(t.fechaLarga)} (${esc(t.version)})</p>
${t.cuerpo.map((p) => `<p>${esc(p)}</p>`).join('\n')}
<p class="v">ANURA · Identificación de anuros de Colombia</p></body></html>`;
}

router.get('/version', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json({
    terminos: { version: LEGAL.terminos.version, fecha: LEGAL.terminos.fecha },
    privacidad: { version: LEGAL.privacidad.version, fecha: LEGAL.privacidad.fecha },
  });
});
for (const clave of Object.keys(LEGAL)) {
  router.get(`/${clave}`, (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.type('html').send(pagina(LEGAL[clave]));
  });
}

module.exports = router;
module.exports.LEGAL = LEGAL;
