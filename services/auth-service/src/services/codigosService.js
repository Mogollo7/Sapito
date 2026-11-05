/**
 * Códigos de 6 dígitos por correo (contrato 001): verificar el correo al registrarse y recuperar la contraseña.
 *
 * - CSPRNG (crypto.randomInt), con ceros a la izquierda. En base de datos solo va el HMAC-SHA256 con un secreto del
 *   servidor (OTP_SECRET, o derivado de JWT_SECRET); se compara en tiempo constante.
 * - Un solo código vigente por (usuario, propósito): el nuevo invalida al anterior, pero solo cuando el correo SALIÓ. Si
 *   Resend falla, el código nuevo se borra y el límite de reenvío del usuario no se consume.
 * - Vence a los 10 min, sirve una vez, muere al tercer intento fallido.
 * - Límites: reenvío ≥ 45 s; 5 códigos por hora por cuenta; 10 envíos por hora por IP (memoria del proceso, como rateLimit.js).
 */
const crypto = require('crypto');
const pool = require('../config/database');
const correo = require('./correoService');
const audit = require('../repositories/auditRepository');
const { ErrorApi } = require('../utils/errores');
const { ipDe } = require('../middleware/rateLimit');

const VIDA_S = 10 * 60;
const REENVIO_S = 45;
const MAX_INTENTOS = 3;
const MAX_POR_HORA_CUENTA = 5;
const MAX_POR_HORA_IP = 10;
const HORA_MS = 60 * 60 * 1000;

const envios = new Map(); // ip -> marcas de tiempo de envíos

const secreto = () => process.env.OTP_SECRET
  || crypto.createHmac('sha256', process.env.JWT_SECRET || '').update('anura-otp-v1').digest('hex');

const hash = (valor) => crypto.createHmac('sha256', secreto()).update(String(valor)).digest('hex');

function iguales(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const generarCodigo = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function enmascarar(email) {
  const [local, dominio] = String(email).split('@');
  return `${(local || '?')[0]}•••••@${dominio || ''}`;
}

/** Normaliza lo que escribe la persona: "482 913" o "482-913" valen igual que "482913". */
const limpiarCodigo = (c) => String(c ?? '').replace(/[\s-]/g, '');

function frenarPorIp(req) {
  const ip = ipDe(req);
  const ahora = Date.now();
  const lista = (envios.get(ip) || []).filter((t) => ahora - t < HORA_MS);
  if (lista.length >= MAX_POR_HORA_IP) {
    const espera = Math.max(1, Math.ceil((lista[0] + HORA_MS - ahora) / 1000));
    throw new ErrorApi(429, 'demasiados_intentos', 'Pediste demasiados códigos. Espera un rato y vuelve a intentarlo.', { reintentar_en_s: espera });
  }
  return { ip, lista };
}
function anotarIp({ ip, lista }) {
  lista.push(Date.now());
  envios.set(ip, lista);
  if (envios.size > 20000) envios.delete(envios.keys().next().value);
}

/** Segundos que faltan para poder reenviar (0 = ya se puede) y cuántos códigos se mandaron en la última hora. */
async function estadoDeEnvios(userId, proposito) {
  const { rows: [r] } = await pool.query(
    `SELECT
       (SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM (ultimo_envio_en + make_interval(secs => $3) - NOW()))))::int
          FROM auth.codigos WHERE user_id = $1 AND proposito = $2 ORDER BY creado_en DESC LIMIT 1) AS espera_s,
       (SELECT COUNT(*)::int FROM auth.codigos WHERE user_id = $1 AND proposito IN ('verificar_correo', 'recuperar_contrasena')
          AND creado_en > NOW() - interval '1 hour') AS ultima_hora`,
    [userId, proposito, REENVIO_S]);
  return { esperaS: r.espera_s || 0, ultimaHora: r.ultima_hora };
}

/**
 * Crea y manda un código nuevo. `estricto`: si es false (recuperar contraseña) no se avisa de que se pasó el límite de
 * la cuenta, para no revelar que el correo existe; simplemente no se manda y se devuelve `{ enviado: false }`.
 */
async function enviar({ req, user, proposito, estricto = true }) {
  // Cinturón y tirantes: una cuenta de Google ya viene verificada, así que nunca recibe código de verificar_correo
  // (sí el de recuperar_contrasena: así crea su contraseña).
  if (user.auth_provider === 'google' && proposito === 'verificar_correo') return { enviado: false, reenviar_en_s: REENVIO_S, vence_en_s: VIDA_S };
  const { esperaS, ultimaHora } = await estadoDeEnvios(user.id, proposito);
  if (esperaS > 0) {
    if (!estricto) return { enviado: false, reenviar_en_s: REENVIO_S, vence_en_s: VIDA_S };
    throw new ErrorApi(429, 'demasiado_pronto', `Espera ${esperaS} s para pedir otro código.`, { reintentar_en_s: esperaS });
  }
  if (ultimaHora >= MAX_POR_HORA_CUENTA) {
    if (!estricto) return { enviado: false, reenviar_en_s: REENVIO_S, vence_en_s: VIDA_S };
    throw new ErrorApi(429, 'demasiados_intentos', 'Pediste demasiados códigos. Espera un rato y vuelve a intentarlo.', { reintentar_en_s: 600 });
  }
  const ipEstado = frenarPorIp(req);

  const codigo = generarCodigo();
  const { rows: [fila] } = await pool.query(
    `INSERT INTO auth.codigos (user_id, proposito, codigo_hash, vence_en)
     VALUES ($1, $2, $3, NOW() + make_interval(secs => $4)) RETURNING id`,
    [user.id, proposito, hash(codigo), VIDA_S]);

  let enviado;
  try {
    enviado = await correo.enviarCodigo({ email: user.email, nombre: user.nombre || user.username, codigo, proposito });
  } catch (err) {
    await pool.query('DELETE FROM auth.codigos WHERE id = $1', [fila.id]);
    throw err; // el controlador lo convierte en 500 error_servidor
  }
  await pool.query(
    `UPDATE auth.codigos SET usado_en = NOW()
     WHERE user_id = $1 AND proposito = $2 AND id <> $3 AND usado_en IS NULL`, [user.id, proposito, fila.id]);
  anotarIp(ipEstado);
  await auditar(user.id, 'auth.codigo.enviado', proposito, { resend_id: enviado?.id ?? null });
  return { enviado: true, reenviar_en_s: REENVIO_S, vence_en_s: VIDA_S };
}

async function auditar(userId, accion, proposito, extra = {}) {
  try {
    await audit.log({ actorId: userId, action: accion, targetType: 'usuario', targetId: userId, metadata: { proposito, ...extra } });
  } catch (err) {
    console.warn('[audit] no se pudo registrar', accion, err.message);
  }
}

/**
 * Comprueba un código. Devuelve true si es correcto (y lo gasta). Lanza ErrorApi:
 *   400 codigo_incorrecto { intentos_restantes }   410 codigo_vencido (vencido, gastado o al 3.er fallo)
 */
async function verificar({ user, proposito, codigo }) {
  const limpio = limpiarCodigo(codigo);
  const vencido = () => new ErrorApi(410, 'codigo_vencido', 'El código venció. Pide uno nuevo.');
  if (!user) throw new ErrorApi(400, 'codigo_incorrecto', 'El código no coincide.', { intentos_restantes: MAX_INTENTOS - 1 });

  const { rows: [vigente] } = await pool.query(
    `SELECT id FROM auth.codigos WHERE user_id = $1 AND proposito = $2 AND usado_en IS NULL
     ORDER BY creado_en DESC LIMIT 1`, [user.id, proposito]);
  if (!vigente) throw vencido();

  // El intento se cuenta ANTES de comparar y en una sola sentencia: dos peticiones a la vez no se reparten un intento.
  const { rows: [c] } = await pool.query(
    `UPDATE auth.codigos SET intentos = intentos + 1
     WHERE id = $1 AND usado_en IS NULL AND vence_en > NOW() AND intentos < $2
     RETURNING codigo_hash, intentos`, [vigente.id, MAX_INTENTOS]);
  if (!c) {
    await pool.query('UPDATE auth.codigos SET usado_en = COALESCE(usado_en, NOW()) WHERE id = $1', [vigente.id]);
    throw vencido();
  }

  if (/^\d{6}$/.test(limpio) && iguales(c.codigo_hash, hash(limpio))) {
    const { rowCount } = await pool.query('UPDATE auth.codigos SET usado_en = NOW() WHERE id = $1 AND usado_en IS NULL', [vigente.id]);
    if (rowCount === 1) {
      await auditar(user.id, 'auth.codigo.verificado', proposito);
      return true;
    }
    throw vencido();
  }

  await auditar(user.id, 'auth.codigo.fallido', proposito, { intentos: c.intentos });
  if (c.intentos >= MAX_INTENTOS) {
    await pool.query('UPDATE auth.codigos SET usado_en = NOW() WHERE id = $1', [vigente.id]);
    throw vencido();
  }
  throw new ErrorApi(400, 'codigo_incorrecto', `El código no coincide. Te quedan ${MAX_INTENTOS - c.intentos} intentos.`,
    { intentos_restantes: MAX_INTENTOS - c.intentos });
}

/** Permiso de un solo uso (10 min) para fijar la contraseña nueva, que sale de verificar el código de recuperación. */
async function emitirTokenCambio(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(
    `INSERT INTO auth.codigos (user_id, proposito, codigo_hash, vence_en)
     VALUES ($1, 'token_cambio', $2, NOW() + make_interval(secs => $3))`, [userId, hash(token), VIDA_S]);
  return token;
}

/** Mira a quién pertenece un token_cambio vigente SIN gastarlo (para validar la contraseña antes de quemarlo). */
async function usuarioDeTokenCambio(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const { rows: [r] } = await pool.query(
    `SELECT user_id FROM auth.codigos
     WHERE proposito = 'token_cambio' AND codigo_hash = $1 AND usado_en IS NULL AND vence_en > NOW()`, [hash(token)]);
  return r ? r.user_id : null;
}

/** Gasta el token_cambio y devuelve el user_id, o null si no existe, venció o ya se usó. */
async function gastarTokenCambio(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
  const { rows: [r] } = await pool.query(
    `UPDATE auth.codigos SET usado_en = NOW()
     WHERE proposito = 'token_cambio' AND codigo_hash = $1 AND usado_en IS NULL AND vence_en > NOW()
     RETURNING user_id`, [hash(token)]);
  return r ? r.user_id : null;
}

module.exports = {
  enviar, verificar, emitirTokenCambio, gastarTokenCambio, usuarioDeTokenCambio, enmascarar, limpiarCodigo, auditar,
  CONSTANTES: { VIDA_S, REENVIO_S, MAX_INTENTOS, MAX_POR_HORA_CUENTA, MAX_POR_HORA_IP },
  _envios: envios,
};
