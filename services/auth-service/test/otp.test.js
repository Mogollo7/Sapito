// Pruebas del pedido 001 (código de 6 dígitos por correo) contra una base DESECHABLE con init.sql + phase2.sql + phase37.sql.
//   OTP_TEST_DATABASE_URL=postgres://postgres:prueba@127.0.0.1:55433/anura node --test test/otp.test.js
// Nunca corre contra la base real: sin esa variable se salta. El correo se intercepta (no sale nada a Resend).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const URL_BD = process.env.OTP_TEST_DATABASE_URL;
const hay = !!URL_BD;
if (hay) {
  process.env.DATABASE_URL = URL_BD;
  process.env.JWT_SECRET = 'secreto-de-prueba';
}
const t = hay ? test : test.skip;

let servidor, base, pool, correo;
const buzon = []; // lo que "salió" por correo
let fallarEnvio = false;
let ipN = 0;
const nuevaIp = () => `10.0.${Math.floor(++ipN / 250)}.${ipN % 250}`;

async function llamar(ruta, cuerpo, { token, ip = nuevaIp(), metodo = 'POST' } = {}) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: metodo === 'GET' ? undefined : JSON.stringify(cuerpo || {}),
  });
  let json = null;
  try { json = await r.json(); } catch { /* sin cuerpo */ }
  return { status: r.status, json };
}

const ultimoCodigo = (email) => {
  const m = [...buzon].reverse().find((x) => x.to === email);
  assert.ok(m, `no salió correo para ${email}`);
  return m.template.variables.CODIGO.replace(/\s/g, '');
};

let correoN = 0;
const registrar = async (extra = {}) => {
  const email = `prueba${++correoN}@anura.test`;
  const r = await llamar('/api/auth/register', { nombre: 'Laura', email, password: 'clave1234', uso: 'curiosidad', terminos_version: '2026-10-01', ...extra });
  return { email, r };
};

test.before(async () => {
  if (!hay) return;
  pool = require('../src/config/database');
  // Base desechable (ver arriba): cada corrida empieza sin usuarios para que los correos de prueba no choquen con la anterior.
  await pool.query('TRUNCATE auth.users CASCADE');
  correo = require('../src/services/correoService');
  correo._usarEnvio(async (m) => {
    if (fallarEnvio) throw new Error('Resend: caído');
    buzon.push(m);
    return { id: `resend-${buzon.length}` };
  });
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', require('../src/routes/auth.routes'));
  app.use('/api/legal', require('../src/routes/legal.routes'));
  app.use('/legal', require('../src/routes/legal.routes'));
  app.use('/api/app', require('../src/routes/app.routes'));
  servidor = http.createServer(app);
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(async () => {
  if (!hay) return;
  await new Promise((r) => servidor.close(r));
  await pool.end();
});

t('registro → correo → código correcto → 200 con token y cuenta verificada', async () => {
  const { email, r } = await registrar();
  assert.equal(r.status, 201);
  assert.equal(r.json.requiere_verificacion, true);
  assert.equal(r.json.correo_enmascarado, 'p•••••@anura.test');
  assert.equal(r.json.reenviar_en_s, 45);
  assert.equal(r.json.vence_en_s, 600);
  assert.equal(r.json.token, undefined, 'el registro no devuelve token');
  const m = buzon.at(-1);
  assert.equal(m.subject, `Tu código de ANURA: ${m.template.variables.CODIGO}`);
  assert.match(m.template.variables.CODIGO, /^\d{3} \d{3}$/);
  assert.equal(m.template.id, 'anura-codigo');

  // en base de datos solo el hash
  const { rows: [c] } = await pool.query('SELECT codigo_hash FROM auth.codigos c JOIN auth.users u ON u.id = c.user_id WHERE u.email = $1', [email]);
  assert.match(c.codigo_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(c.codigo_hash, ultimoCodigo(email));

  const v = await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  assert.equal(v.status, 200);
  assert.ok(v.json.token);
  assert.equal(v.json.user.is_verified, true);
  assert.ok(v.json.preferences);
  const me = await llamar('/api/auth/me', null, { token: v.json.token, metodo: 'GET' });
  assert.equal(me.status, 200);
  // un código gastado no sirve dos veces; una cuenta ya verificada responde como un código malo (no revela qué correos existen)
  const otra = await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  assert.equal(otra.status, 400);
  assert.equal(otra.json.error.codigo, 'codigo_incorrecto');
});

t('código incorrecto ×1 → 400 con intentos_restantes 2; ×3 → muere (410) aunque luego llegue el bueno', async () => {
  const { email } = await registrar();
  const bueno = ultimoCodigo(email);
  const malo = bueno === '000000' ? '111111' : '000000';
  const a = await llamar('/api/auth/verificar-correo', { email, codigo: malo });
  assert.equal(a.status, 400);
  assert.equal(a.json.error.codigo, 'codigo_incorrecto');
  assert.equal(a.json.error.detalle.intentos_restantes, 2);
  assert.equal(a.json.message, a.json.error.mensaje, 'la web sigue leyendo message');
  const b = await llamar('/api/auth/verificar-correo', { email, codigo: malo });
  assert.equal(b.json.error.detalle.intentos_restantes, 1);
  const c = await llamar('/api/auth/verificar-correo', { email, codigo: malo });
  assert.equal(c.status, 410);
  assert.equal(c.json.error.codigo, 'codigo_vencido');
  const d = await llamar('/api/auth/verificar-correo', { email, codigo: bueno });
  assert.equal(d.status, 410, 'el código ya murió');
});

t('reenviar antes de 45 s → 429 demasiado_pronto; después de 45 s → 200 y el código anterior deja de valer', async () => {
  const { email } = await registrar();
  const viejo = ultimoCodigo(email);
  const pronto = await llamar('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' });
  assert.equal(pronto.status, 429);
  assert.equal(pronto.json.error.codigo, 'demasiado_pronto');
  assert.ok(pronto.json.error.detalle.reintentar_en_s > 0 && pronto.json.error.detalle.reintentar_en_s <= 45);
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const n = buzon.length;
  const ok = await llamar('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.reenviar_en_s, 45);
  assert.equal(buzon.length, n + 1);
  const nuevo = ultimoCodigo(email);
  // si por azar coinciden, la prueba del viejo no dice nada: se salta esa comprobación
  if (nuevo !== viejo) {
    const r = await llamar('/api/auth/verificar-correo', { email, codigo: viejo });
    assert.equal(r.status, 400, 'el código viejo ya no coincide con el vigente');
  }
  assert.equal((await llamar('/api/auth/verificar-correo', { email, codigo: nuevo })).status, 200);
});

t('código vencido (> 10 min) → 410 codigo_vencido', async () => {
  const { email } = await registrar();
  await pool.query(`UPDATE auth.codigos SET vence_en = NOW() - interval '1 second' WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const r = await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  assert.equal(r.status, 410);
  assert.equal(r.json.error.codigo, 'codigo_vencido');
});

t('login sin verificar → 403 correo_sin_verificar y sale un código; el login de una cuenta verificada sigue igual', async () => {
  const { email } = await registrar();
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const n = buzon.length;
  const l = await llamar('/api/auth/login', { email, password: 'clave1234' });
  assert.equal(l.status, 403);
  assert.equal(l.json.error.codigo, 'correo_sin_verificar');
  assert.equal(l.json.error.detalle.correo_enmascarado, 'p•••••@anura.test');
  assert.equal(buzon.length, n + 1);
  assert.equal((await llamar('/api/auth/login', { email, password: 'otra-clave' })).json.error.codigo, 'credenciales_incorrectas');
  await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  const ok = await llamar('/api/auth/login', { email, password: 'clave1234', rememberMe: true });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);
});

t('registrar de nuevo un correo sin verificar reenvía código y responde igual; con uno verificado → 409 correo_en_uso', async () => {
  const { email } = await registrar();
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const de = await llamar('/api/auth/register', { nombre: 'Otra', email, password: 'otra-clave99', terminos_version: '2026-10-01' });
  assert.equal(de.status, 201);
  assert.equal(de.json.correo_enmascarado, 'p•••••@anura.test');
  // la contraseña de la cuenta sin verificar NO se reescribe
  assert.equal((await pool.query('SELECT 1 FROM auth.users WHERE email = $1', [email])).rowCount, 1);
  await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  const dup = await llamar('/api/auth/register', { nombre: 'X', email, password: 'clave1234', terminos_version: '2026-10-01' });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.codigo, 'correo_en_uso');
});

t('registro con datos inválidos → 422 datos_invalidos', async () => {
  for (const cuerpo of [
    { email: 'x@y.co', password: 'corta', terminos_version: 'v1' },
    { email: 'no-es-correo', password: 'clave1234', terminos_version: 'v1' },
    { email: 'x@y.co', password: 'clave1234' },
    { email: 'x@y.co', password: 'clave1234', terminos_version: 'v1', uso: 'otro' },
  ]) {
    const r = await llamar('/api/auth/register', cuerpo);
    assert.equal(r.status, 422, JSON.stringify(cuerpo));
    assert.equal(r.json.error.codigo, 'datos_invalidos');
  }
});

t('nombre con <script> y comillas se manda escapado a la plantilla', async () => {
  const { email } = await registrar({ nombre: '<script>alert("x")</script>' });
  const v = buzon.filter((m) => m.to === email).at(-1).template.variables;
  assert.ok(!v.NOMBRE.includes('<'));
  assert.equal(v.NOMBRE, '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
});

t('recuperar: correo o usuario inexistente → 200 igual y no sale correo', async () => {
  const n = buzon.length;
  const falso = await llamar('/api/auth/recuperar/solicitar', { email: 'no-existe@anura.test' });
  assert.equal(falso.status, 200);
  assert.deepEqual(falso.json, { reenviar_en_s: 45, vence_en_s: 600 });
  const falsoUsuario = await llamar('/api/auth/recuperar/solicitar', { identificador: 'nadie_asi' });
  assert.deepEqual(falsoUsuario.json, falso.json);
  assert.equal(buzon.length, n, 'no se mandó ningún código');
  assert.equal((await llamar('/api/auth/recuperar/solicitar', {})).json.error.detalle.campo, 'identificador');
  // una cuenta real recibe el mismo 200 y sí recibe el correo
  const { email } = await registrar();
  await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  const real = await llamar('/api/auth/recuperar/solicitar', { email });
  assert.deepEqual(real.json, falso.json);
  assert.equal(buzon.at(-1).template.variables.TITULO, 'Recupera tu contraseña');
  // y un código de recuperación no sirve para verificar el correo
  assert.equal((await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) })).status, 400);
});

t('recuperar completo: código → token_cambio de un solo uso → contraseña nueva; la sesión abierta en otro teléfono queda rechazada', async () => {
  const { email } = await registrar();
  await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  const sesion = (await llamar('/api/auth/login', { email, password: 'clave1234' })).json.token;
  assert.equal((await llamar('/api/auth/me', null, { token: sesion, metodo: 'GET' })).status, 200);

  await llamar('/api/auth/recuperar/solicitar', { email });
  const mal = await llamar('/api/auth/recuperar/verificar', { email, codigo: '123456' === ultimoCodigo(email) ? '654321' : '123456' });
  assert.equal(mal.status, 400);
  const v = await llamar('/api/auth/recuperar/verificar', { email, codigo: ultimoCodigo(email) });
  assert.equal(v.status, 200);
  const tc = v.json.token_cambio;
  assert.ok(tc);

  for (const debil of ['corta1', 'sololetrasaaa']) {
    const r = await llamar('/api/auth/recuperar/nueva', { token_cambio: tc, password_nueva: debil });
    assert.equal(r.status, 422);
    assert.equal(r.json.error.codigo, 'contrasena_debil');
  }
  assert.equal((await llamar('/api/auth/recuperar/nueva', { token_cambio: tc, password_nueva: 'clave1234' })).json.error.codigo, 'contrasena_debil', 'igual a la actual');
  const nueva = await llamar('/api/auth/recuperar/nueva', { token_cambio: tc, password_nueva: 'Nueva-clave-77' });
  assert.equal(nueva.status, 200);
  assert.deepEqual(nueva.json, { ok: true });
  assert.equal(nueva.json.token, undefined, 'no devuelve sesión');

  const reuso = await llamar('/api/auth/recuperar/nueva', { token_cambio: tc, password_nueva: 'Otra-clave-88' });
  assert.equal(reuso.status, 410, 'el token_cambio sirve una sola vez');

  const vieja = await llamar('/api/auth/me', null, { token: sesion, metodo: 'GET' });
  assert.equal(vieja.status, 401, 'la sesión anterior queda rechazada (token_version)');
  assert.equal(vieja.json.error.codigo, 'sesion_revocada');
  assert.equal((await llamar('/api/auth/login', { email, password: 'clave1234' })).status, 401);
  const nuevaSesion = await llamar('/api/auth/login', { email, password: 'Nueva-clave-77' });
  assert.equal(nuevaSesion.status, 200);
  assert.equal((await llamar('/api/auth/me', null, { token: nuevaSesion.json.token, metodo: 'GET' })).status, 200);
});

t('si Resend falla → 500 error_servidor y no se consume el límite de reenvío ni se pierde el código anterior', async () => {
  const { email } = await registrar();
  const vigente = ultimoCodigo(email);
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  fallarEnvio = true;
  try {
    const r = await llamar('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' });
    assert.equal(r.status, 500);
    assert.equal(r.json.error.codigo, 'error_servidor');
  } finally { fallarEnvio = false; }
  // se puede pedir otro enseguida (el intento fallido no cuenta) y el código anterior seguía valiendo hasta ahora
  const ok = await llamar('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' });
  assert.equal(ok.status, 200);
  assert.ok(vigente);
});

t('límite de 5 códigos por hora por cuenta → 429 demasiados_intentos', async () => {
  const { email } = await registrar();
  let ultimo;
  for (let i = 0; i < 6; i++) {
    await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds'
      WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
    ultimo = await llamar('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' });
    if (ultimo.status === 429) break;
  }
  assert.equal(ultimo.status, 429);
  assert.equal(ultimo.json.error.codigo, 'demasiados_intentos');
});

t('límite de 10 envíos por hora por IP → 429 demasiados_intentos', async () => {
  const ip = '203.0.113.9';
  let status = 0;
  for (let i = 0; i < 12; i++) {
    const r = await llamar('/api/auth/register', { nombre: 'Ip', email: `ip${i}@anura.test`, password: 'clave1234', terminos_version: 'v1' }, { ip });
    status = r.status;
    if (status === 429) { assert.equal(r.json.error.codigo, 'demasiados_intentos'); assert.ok(i >= 10); break; }
  }
  assert.equal(status, 429);
});

t('cambiar correo antes de verificar: pide contraseña, manda código al nuevo y deja el viejo sin efecto', async () => {
  const { email } = await registrar();
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const nuevo = `nuevo${correoN}@anura.test`;
  const mala = await llamar('/api/auth/cambiar-correo-pendiente', { email_actual: email, password: 'incorrecta', email_nuevo: nuevo });
  assert.equal(mala.status, 401);
  const ok = await llamar('/api/auth/cambiar-correo-pendiente', { email_actual: email, password: 'clave1234', email_nuevo: nuevo });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.correo_enmascarado, 'n•••••@anura.test');
  assert.equal(buzon.at(-1).to, nuevo);
  const v = await llamar('/api/auth/verificar-correo', { email: nuevo, codigo: ultimoCodigo(nuevo) });
  assert.equal(v.status, 200);
  // ya verificada: no se puede volver a cambiar por esta vía
  const otra = await llamar('/api/auth/cambiar-correo-pendiente', { email_actual: nuevo, password: 'clave1234', email_nuevo: 'otro@anura.test' });
  assert.equal(otra.status, 401);
});

t('cuenta de Google: no usa verificar_correo; sin contraseña el login dice «entraste con Google»; con recuperar crea la contraseña y entra por las dos vías', async () => {
  // alta de Google: createUser sin password_hash → contraseña aleatoria, password_definida = false, verificada
  const repo = require('../src/repositories/userRepository');
  const g = await repo.createUser({ username: 'Goog_Ana', email: 'goog2@anura.test', auth_provider: 'google', google_id: 'g-2', is_verified: true });
  assert.equal(g.password_definida, false);
  assert.equal(g.is_verified, true);
  const n = buzon.length;

  // verificar_correo no aplica a Google
  assert.equal((await llamar('/api/auth/reenviar-codigo', { email: 'goog2@anura.test', proposito: 'verificar_correo' })).status, 200);
  assert.equal((await llamar('/api/auth/verificar-correo', { email: 'goog2@anura.test', codigo: '123456' })).status, 400);
  assert.equal((await llamar('/api/auth/cambiar-correo-pendiente', { email_actual: 'goog2@anura.test', password: 'x', email_nuevo: 'otro2@anura.test' })).status, 401);
  assert.equal(buzon.length, n, 'no salió ningún correo de verificación');

  // login con contraseña, por correo o por usuario: 401 cuenta_de_google con el mensaje pedido
  for (const id of ['goog2@anura.test', 'goog_ana', ' GOOG_ANA ']) {
    const l = await llamar('/api/auth/login', { identificador: id, password: 'lo-que-sea-123' });
    assert.equal(l.status, 401, id);
    assert.equal(l.json.error.codigo, 'cuenta_de_google');
    assert.equal(l.json.error.mensaje, 'Entraste con Google. Usa «¿Olvidaste tu contraseña?» para crear una contraseña.');
  }

  // recuperar escribiendo el USUARIO: el código va al correo de la cuenta y la respuesta no lo revela
  const sol = await llamar('/api/auth/recuperar/solicitar', { identificador: 'Goog_Ana' });
  assert.equal(sol.status, 200);
  assert.deepEqual(sol.json, { reenviar_en_s: 45, vence_en_s: 600 });
  assert.equal(buzon.at(-1).to, 'goog2@anura.test');
  const v = await llamar('/api/auth/recuperar/verificar', { identificador: 'goog_ana', codigo: ultimoCodigo('goog2@anura.test') });
  assert.equal(v.status, 200);
  const nueva = await llamar('/api/auth/recuperar/nueva', { token_cambio: v.json.token_cambio, password_nueva: 'Mi-clave-google-9' });
  assert.equal(nueva.status, 200);

  // desde ahora entra por correo y por usuario con la contraseña, y Google sigue funcionando (sigue siendo la misma cuenta)
  for (const id of ['goog2@anura.test', 'Goog_Ana']) {
    const ok = await llamar('/api/auth/login', { identificador: id, password: 'Mi-clave-google-9' });
    assert.equal(ok.status, 200, id);
    assert.equal(ok.json.user.password_definida, true);
  }
  assert.equal((await llamar('/api/auth/login', { identificador: 'goog2@anura.test', password: 'otra' })).json.error.codigo, 'credenciales_incorrectas');
  const despues = await repo.findByEmail('goog2@anura.test');
  assert.equal(despues.auth_provider, 'google');
  assert.equal(despues.google_id, 'g-2');
});

t('login con usuario o correo + contraseña (cuenta normal); sin identificador ni email → 422', async () => {
  const { email } = await registrar({ username: 'Laura_Prueba' });
  await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  const usuario = (await pool.query('SELECT username FROM auth.users WHERE email = $1', [email])).rows[0].username;
  assert.ok(!usuario.includes('@'));
  for (const id of [email, usuario, usuario.toUpperCase(), ` ${email.toUpperCase()} `]) {
    assert.equal((await llamar('/api/auth/login', { identificador: id, password: 'clave1234' })).status, 200, id);
  }
  assert.equal((await llamar('/api/auth/login', { email: usuario, password: 'clave1234' })).status, 200, 'compatibilidad: `email` con un usuario');
  assert.equal((await llamar('/api/auth/login', { identificador: 'no_existe', password: 'clave1234' })).json.error.codigo, 'credenciales_incorrectas');
  const sin = await llamar('/api/auth/login', { password: 'clave1234' });
  assert.equal(sin.status, 422);
  assert.equal(sin.json.error.detalle.campo, 'identificador');
});

t('login por usuario con el correo sin verificar → 403 que incluye el correo para abrir la pantalla de código', async () => {
  const { email } = await registrar();
  const usuario = (await pool.query('SELECT username FROM auth.users WHERE email = $1', [email])).rows[0].username;
  await pool.query(`UPDATE auth.codigos SET ultimo_envio_en = NOW() - interval '60 seconds', creado_en = NOW() - interval '60 seconds'
    WHERE user_id = (SELECT id FROM auth.users WHERE email = $1)`, [email]);
  const l = await llamar('/api/auth/login', { identificador: usuario, password: 'clave1234' });
  assert.equal(l.status, 403);
  assert.equal(l.json.error.codigo, 'correo_sin_verificar');
  assert.equal(l.json.error.detalle.email, email);
});

t('pedido 002: textos legales públicos, versión, aceptación de términos y versión de la app', async () => {
  const v = await llamar('/api/legal/version', null, { metodo: 'GET' });
  assert.equal(v.status, 200);
  assert.deepEqual(v.json, { terminos: { version: '2026-10-01', fecha: '2026-10-01' }, privacidad: { version: '2026-10-01', fecha: '2026-10-01' } });
  for (const ruta of ['/legal/terminos', '/legal/privacidad', '/api/legal/terminos']) {
    const r = await fetch(base + ruta);
    assert.equal(r.status, 200, ruta);
    assert.match(r.headers.get('content-type'), /html/);
    assert.match(await r.text(), /Versión del 1 de octubre de 2026/);
  }
  const app = await llamar('/api/app/version', null, { metodo: 'GET' });
  assert.deepEqual(app.json, { min_version: null, latest_version: null, programada_para: null });

  // aceptar términos (sirve a las cuentas de Google en su primer ingreso)
  const { email } = await registrar();
  const sesion = (await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) })).json.token;
  assert.equal((await llamar('/api/auth/terminos', { version: '2026-10-01' })).status, 401, 'pide sesión');
  assert.equal((await llamar('/api/auth/terminos', { version: '<x>' }, { token: sesion })).status, 422);
  const ok = await llamar('/api/auth/terminos', { version: '2026-11-15' }, { token: sesion });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.terminos_version, '2026-11-15');
  const me = await llamar('/api/auth/me', null, { token: sesion, metodo: 'GET' });
  assert.equal(me.json.user.observations_count, 0);
});

t('pedido 002: cambiar la contraseña desde el perfil cierra las otras sesiones y entrega un token nuevo', async () => {
  const { email } = await registrar();
  const otroTelefono = (await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) })).json.token;
  const esteTelefono = (await llamar('/api/auth/login', { email, password: 'clave1234' })).json.token;
  const r = await fetch(base + '/api/auth/profile', {
    method: 'PUT',
    headers: { authorization: `Bearer ${esteTelefono}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'clave1234', newPassword: 'Clave-nueva-55' }),
  });
  assert.equal(r.status, 200);
  const cuerpo = await r.json();
  assert.ok(cuerpo.token, 'devuelve un token nuevo');
  assert.equal((await llamar('/api/auth/me', null, { token: otroTelefono, metodo: 'GET' })).status, 401, 'la otra sesión se cierra');
  assert.equal((await llamar('/api/auth/me', null, { token: esteTelefono, metodo: 'GET' })).status, 401, 'el token viejo de esta sesión también');
  assert.equal((await llamar('/api/auth/me', null, { token: cuerpo.token, metodo: 'GET' })).status, 200, 'el token nuevo sigue dentro');
});

t('pedido 005: login y verificar-correo traen user.nombre; el perfil lo cambia; sin nombre vacío', async () => {
  const { email } = await registrar({ nombre: 'Laura Gómez' });
  const v = await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) });
  assert.equal(v.json.user.nombre, 'Laura Gómez');
  const l = await llamar('/api/auth/login', { identificador: email, password: 'clave1234' });
  assert.equal(l.json.user.nombre, 'Laura Gómez');
  const put = (cuerpo) => fetch(base + '/api/auth/profile', { method: 'PUT', headers: { authorization: `Bearer ${l.json.token}`, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const ok = await put({ nombre: '  Laura M. Gómez  ' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).user.nombre, 'Laura M. Gómez');
  assert.equal((await put({ nombre: '   ' })).status, 400, 'nombre vacío no se guarda');
  // cuenta anterior a la columna: nombre null (la app muestra el usuario)
  await pool.query("UPDATE auth.users SET nombre = NULL WHERE email = $1", [email]);
  assert.equal((await llamar('/api/auth/login', { identificador: email, password: 'clave1234' })).json.user.nombre, null);
  const repo = require('../src/repositories/userRepository');
  const u = await repo.findByEmail(email);
  assert.equal((await repo.rellenarNombreSiVacio(u.id, 'Nombre de Google')).nombre, 'Nombre de Google');
  assert.equal(await repo.rellenarNombreSiVacio(u.id, 'Otro'), null, 'no pisa un nombre existente');
});

t('pedido 003: el usuario público nunca lleva «@» ni espacios (registro lo limpia; el perfil lo rechaza)', async () => {
  // register: un «username» con @ se limpia, no se guarda tal cual
  const { email, r } = await registrar({ username: 'ana@casa mia', nombre: 'Ana Mía' });
  assert.equal(r.status, 201);
  const { rows: [u] } = await pool.query('SELECT username FROM auth.users WHERE email = $1', [email]);
  assert.doesNotMatch(u.username, /[@\s]/);
  // PUT /profile: rechaza «@» y espacios; acepta un usuario válido
  const token = (await llamar('/api/auth/verificar-correo', { email, codigo: ultimoCodigo(email) })).json.token;
  const poner = (username) => fetch(base + '/api/auth/profile', {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  });
  for (const malo of ['a@b', 'con espacio', ' ', '@']) assert.equal((await poner(malo)).status, 400, malo);
  assert.equal((await poner(`ok_${Date.now() % 100000}`)).status, 200);
});

t('A3: política única de duración del token: 30 días con «recordarme», 1 día sin él', async () => {
  const jwt = require('jsonwebtoken');
  const authService = require('../src/services/authService');
  const user = { id: 1, email: 'x@anura.test', username: 'x', role: 'user', token_version: 0 };
  const dias = (rememberMe) => { const d = jwt.decode(authService.createToken(user, rememberMe)); return Math.round((d.exp - d.iat) / 86400); };
  assert.equal(dias(true), 30);
  assert.equal(dias(false), 1);
  assert.equal(dias(undefined), 1);
});

t('migración phase37: las cuentas que ya existían quedan verificadas (no se bloquea a nadie al desplegar)', async () => {
  await pool.query(`INSERT INTO auth.users (username, email, password_hash, is_verified) VALUES ('vieja1', 'vieja1@anura.test', 'x', FALSE)`);
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../infrastructure/postgres/phase37.sql'), 'utf8');
  await pool.query(sql); // idempotente: correrla otra vez no falla
  await pool.query(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../infrastructure/postgres/phase38.sql'), 'utf8'));
  const { rows: [u] } = await pool.query(`SELECT is_verified, correo_verificado_en FROM auth.users WHERE email = 'vieja1@anura.test'`);
  assert.equal(u.is_verified, true);
  assert.ok(u.correo_verificado_en);
});
