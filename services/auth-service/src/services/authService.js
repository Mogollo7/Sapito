const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const userRepository = require('../repositories/userRepository');
const preferencesRepository = require('../repositories/preferencesRepository');
const config = require('../core/config');
const codigos = require('./codigosService');
const { ErrorApi } = require('../utils/errores');

const createToken = (user, rememberMe = false) => {
  const expiresIn = rememberMe ? '30d' : '1d';
  // `tv` = token_version: al cambiar la contraseña sube y el middleware rechaza los tokens anteriores.
  return jwt.sign(
    { id: user.id, email: user.email, username: user.username, role: user.role, tv: user.token_version ?? 0 },
    config.jwtSecret,
    { expiresIn }
  );
};
exports.createToken = createToken;

// Las cuentas de Google no usan nada de esto: Google ya comprobó el correo y no tienen contraseña propia
// (createUser les guarda una al azar solo para cumplir el NOT NULL). Ningún endpoint de códigos les manda correo.
const usaGoogle = (u) => !!u && u.auth_provider === 'google';
// Cuenta de Google que todavía no creó su contraseña: solo entra con Google (o la crea con «¿Olvidaste tu contraseña?»).
const sinContrasena = (u) => !!u && (u.password_definida === false || !u.password_hash);

/** Correo o usuario público (pedido 003): con '@' es correo; si no, usuario. Sin distinguir mayúsculas ni espacios al borde. */
async function buscarPorIdentificador(valor) {
  if (typeof valor !== 'string' || !valor.trim()) return null;
  const v = valor.trim();
  return v.includes('@') ? userRepository.findByEmail(v) : userRepository.findByUsernameInsensitive(v);
}
/** `identificador` (nuevo) o `email` (compatibilidad); 422 si no viene ninguno. */
function leerIdentificador(data) {
  const v = data?.identificador ?? data?.email;
  if (typeof v !== 'string' || !v.trim()) throw new ErrorApi(422, 'datos_invalidos', 'Escribe tu correo o tu usuario.', { campo: 'identificador' });
  return v;
}

const USOS = ['curiosidad', 'estudio'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** username público a partir del nombre (o del correo): minúsculas, sin acentos ni símbolos, único. */
async function usernameDisponible(base) {
  const limpio = String(base).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9_]+/g, '').slice(0, 30) || 'observador';
  for (let i = 0; i < 6; i++) {
    const candidato = i === 0 ? limpio : `${limpio}${Math.floor(Math.random() * 10000)}`;
    if (!(await userRepository.findByUsername(candidato))) return candidato;
  }
  return `${limpio}${Date.now() % 100000}`;
}

/** Contraseña aceptable: 8+ caracteres con al menos un número o un símbolo (contrato 001, recuperar/nueva). */
const contrasenaDebil = (p) => typeof p !== 'string' || p.length < 8 || !/[0-9]|[^A-Za-z0-9\s]/.test(p);

exports.registrar = async (data, req) => {
  // El rol nunca viene del formulario: toda cuenta nueva es de usuario. Solo el panel lo cambia.
  const { username, biography, nombre, uso, terminos_version } = data;
  let { email, password } = data;

  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    throw new ErrorApi(422, 'datos_invalidos', 'Escribe tu correo y una contraseña.');
  }
  email = email.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 255) throw new ErrorApi(422, 'datos_invalidos', 'El correo no parece válido.', { campo: 'email' });
  if (password.length < 8) throw new ErrorApi(422, 'datos_invalidos', 'La contraseña debe tener al menos 8 caracteres.', { campo: 'password' });
  if (typeof terminos_version !== 'string' || !terminos_version.trim()) {
    throw new ErrorApi(422, 'datos_invalidos', 'Debes aceptar los términos y condiciones.', { campo: 'terminos_version' });
  }
  if (uso !== undefined && uso !== null && !USOS.includes(uso)) throw new ErrorApi(422, 'datos_invalidos', 'El uso de la app no es válido.', { campo: 'uso' });
  const nombreLimpio = typeof nombre === 'string' ? nombre.trim().slice(0, 80) : '';

  let usuario = await userRepository.findByEmail(email);
  if (usuario && usuario.is_verified) throw new ErrorApi(409, 'correo_en_uso', 'Ese correo ya tiene una cuenta.');

  if (!usuario) {
    const nombreUsuario = await usernameDisponible(username || nombreLimpio || email.split('@')[0]);
    usuario = await userRepository.createUser({
      username: nombreUsuario,
      email,
      password_hash: bcrypt.hashSync(password, 10),
      auth_provider: 'email',
      biography,
      nombre: nombreLimpio || null,
      uso: uso || null,
      terminos_version: terminos_version.trim(),
    });
    // Crear preferencias por defecto para el nuevo usuario
    await preferencesRepository.create(usuario.id, {});
  }
  // Existe pero sin verificar: no se toca su contraseña (quien la reescribiera sin el código podría adueñarse de la
  // cuenta); solo se manda un código nuevo y se responde igual que un registro nuevo (no revela cuál caso es).

  const envio = await codigos.enviar({ req, user: usuario, proposito: 'verificar_correo' });
  return {
    usuario: { id: usuario.id, email: usuario.email },
    requiere_verificacion: true,
    correo_enmascarado: codigos.enmascarar(usuario.email),
    reenviar_en_s: envio.reenviar_en_s,
    vence_en_s: envio.vence_en_s,
  };
};

const respuestaDeSesion = async (user, rememberMe) => {
  // Obtener o crear preferencias del usuario
  let preferences = await preferencesRepository.findByUserId(user.id);
  if (!preferences) preferences = await preferencesRepository.create(user.id, {});
  return { user: user.toJSON(), preferences: preferences.toJSON(), token: createToken(user, rememberMe) };
};

exports.login = async (data, req) => {
  const { password, rememberMe } = data;
  if (typeof password !== 'string' || !password) throw new ErrorApi(400, 'datos_invalidos', 'Escribe tu usuario o correo y tu contraseña.');
  const identificador = leerIdentificador(data);

  // Mismo mensaje si el correo no existe o la contraseña no coincide: no revela qué correos
  // tienen cuenta.
  const user = await buscarPorIdentificador(identificador);
  if (!user) throw new ErrorApi(401, 'credenciales_incorrectas', 'El correo o la contraseña no coinciden.');
  if (sinContrasena(user)) {
    throw new ErrorApi(401, 'cuenta_de_google', 'Entraste con Google. Usa «¿Olvidaste tu contraseña?» para crear una contraseña.');
  }
  if (!bcrypt.compareSync(password, user.password_hash)) {
    throw new ErrorApi(401, 'credenciales_incorrectas', 'El correo o la contraseña no coinciden.');
  }
  if (user.is_active === false) {
    throw new ErrorApi(403, 'cuenta_suspendida', 'Tu cuenta está suspendida. Escribe al equipo de ANURA si crees que es un error.');
  }

  // Contraseña correcta pero correo sin confirmar: se manda un código nuevo y la app abre 02b. (El código se pide aunque
  // todavía esté vigente el anterior; si es demasiado pronto, no se manda otro y la app usa el que ya tiene.)
  if (user.is_verified !== true && !usaGoogle(user)) {
    let reenviar = codigos.CONSTANTES.REENVIO_S;
    try {
      reenviar = (await codigos.enviar({ req, user, proposito: 'verificar_correo' })).reenviar_en_s;
    } catch (err) {
      if (!(err instanceof ErrorApi) || err.status !== 429) throw err;
      reenviar = err.detalle?.reintentar_en_s ?? reenviar;
    }
    throw new ErrorApi(403, 'correo_sin_verificar', 'Confirma tu correo para entrar. Te mandamos un código.',
      { email: user.email, correo_enmascarado: codigos.enmascarar(user.email), reenviar_en_s: reenviar, vence_en_s: codigos.CONSTANTES.VIDA_S });
  }

  return { message: 'Te has logueado correctamente', ...(await respuestaDeSesion(user, rememberMe)) };
};

/** POST /verificar-correo */
exports.verificarCorreo = async ({ email, codigo }) => {
  const user = typeof email === 'string' ? await userRepository.findByEmail(email.trim()) : null;
  // Cuenta ya verificada o sin cuenta: igual que un código malo, para no revelar qué correos existen.
  await codigos.verificar({ user: user && !usaGoogle(user) && user.is_verified !== true ? user : null, proposito: 'verificar_correo', codigo });
  if (user.is_active === false) throw new ErrorApi(403, 'cuenta_suspendida', 'Tu cuenta está suspendida.');
  const verificado = await userRepository.marcarVerificado(user.id);
  return { message: 'Correo confirmado', ...(await respuestaDeSesion(verificado, false)) };
};

/** POST /reenviar-codigo — propósito verificar_correo o recuperar_contrasena. */
exports.reenviarCodigo = async ({ email, identificador, proposito }, req) => {
  if (!['verificar_correo', 'recuperar_contrasena'].includes(proposito)) {
    throw new ErrorApi(422, 'datos_invalidos', 'El propósito del código no es válido.', { campo: 'proposito' });
  }
  const generico = { reenviar_en_s: codigos.CONSTANTES.REENVIO_S, vence_en_s: codigos.CONSTANTES.VIDA_S };
  if (proposito === 'recuperar_contrasena') return exports.recuperarSolicitar({ email, identificador }, req);
  const user = typeof email === 'string' ? await userRepository.findByEmail(email.trim()) : null;
  // Cuenta inexistente o ya verificada: 200 igual, sin mandar nada (no se filtran cuentas).
  if (!user || usaGoogle(user) || user.is_verified === true) return generico;
  const envio = await codigos.enviar({ req, user, proposito });
  return { reenviar_en_s: envio.reenviar_en_s, vence_en_s: envio.vence_en_s };
};

/** POST /cambiar-correo-pendiente — solo cuentas sin verificar; pide la contraseña. */
exports.cambiarCorreoPendiente = async ({ email_actual, password, email_nuevo }, req) => {
  if (typeof email_actual !== 'string' || typeof password !== 'string' || typeof email_nuevo !== 'string') {
    throw new ErrorApi(422, 'datos_invalidos', 'Faltan datos.');
  }
  const nuevo = email_nuevo.trim().toLowerCase();
  if (!EMAIL_RE.test(nuevo) || nuevo.length > 255) throw new ErrorApi(422, 'datos_invalidos', 'El correo nuevo no parece válido.', { campo: 'email_nuevo' });
  const user = await userRepository.findByEmail(email_actual.trim());
  if (!user || usaGoogle(user) || !user.password_hash || !bcrypt.compareSync(password, user.password_hash) || user.is_verified === true) {
    throw new ErrorApi(401, 'credenciales_incorrectas', 'No pudimos cambiar el correo con esos datos.');
  }
  const otro = await userRepository.findByEmail(nuevo);
  if (otro && otro.id !== user.id) throw new ErrorApi(409, 'correo_en_uso', 'Ese correo ya tiene una cuenta.');
  const cambiado = await userRepository.cambiarCorreoPendiente(user.id, nuevo);
  if (!cambiado) throw new ErrorApi(401, 'credenciales_incorrectas', 'No pudimos cambiar el correo con esos datos.');
  const envio = await codigos.enviar({ req, user: cambiado, proposito: 'verificar_correo' });
  await codigos.auditar(user.id, 'auth.correo.cambiado_pendiente', 'verificar_correo');
  return { correo_enmascarado: codigos.enmascarar(nuevo), reenviar_en_s: envio.reenviar_en_s, vence_en_s: envio.vence_en_s };
};

/** POST /recuperar/solicitar — siempre 200 con la misma forma, exista o no la cuenta (correo o usuario). */
exports.recuperarSolicitar = async (data, req) => {
  const generico = { reenviar_en_s: codigos.CONSTANTES.REENVIO_S, vence_en_s: codigos.CONSTANTES.VIDA_S };
  const user = await buscarPorIdentificador(leerIdentificador(data));
  // Cuentas de correo Y de Google (esta crea así su contraseña); solo se salta cuenta inexistente o suspendida. Siempre el
  // mismo 200 y sin devolver el correo: no se revela si el usuario existe.
  if (!user || user.is_active === false) return generico;
  await codigos.enviar({ req, user, proposito: 'recuperar_contrasena', estricto: false });
  return generico;
};

/** POST /recuperar/verificar — devuelve el token_cambio de un solo uso. */
exports.recuperarVerificar = async (data) => {
  const { codigo } = data;
  const user = await buscarPorIdentificador(leerIdentificador(data));
  const valido = user && user.is_active !== false ? user : null;
  await codigos.verificar({ user: valido, proposito: 'recuperar_contrasena', codigo });
  return { token_cambio: await codigos.emitirTokenCambio(valido.id) };
};

/** POST /recuperar/nueva */
exports.recuperarNueva = async ({ token_cambio, password_nueva }) => {
  if (contrasenaDebil(password_nueva)) {
    throw new ErrorApi(422, 'contrasena_debil', 'Usa 8 caracteres o más, con al menos un número o un símbolo.');
  }
  const venció = () => new ErrorApi(410, 'codigo_vencido', 'El permiso para cambiar la contraseña venció. Pide un código nuevo.');
  const userId = await codigos.usuarioDeTokenCambio(token_cambio);
  if (!userId) throw venció();
  const user = await userRepository.findById(userId);
  if (!sinContrasena(user) && bcrypt.compareSync(password_nueva, user.password_hash)) {
    throw new ErrorApi(422, 'contrasena_debil', 'La contraseña nueva no puede ser igual a la actual.');
  }
  // Se gasta en una sola sentencia: dos peticiones con el mismo token no cambian la contraseña dos veces.
  if ((await codigos.gastarTokenCambio(token_cambio)) !== userId) throw venció();
  await userRepository.cambiarPasswordYRevocar(userId, bcrypt.hashSync(password_nueva, 10));
  await codigos.auditar(userId, 'auth.password.recuperada', 'recuperar_contrasena');
  return { ok: true };
};

/** Guarda qué versión de los términos aceptó la persona (pedido 002 · A1). */
exports.aceptarTerminos = async (userId, version) => {
  if (typeof version !== 'string' || !/^[0-9A-Za-z._-]{1,40}$/.test(version.trim())) {
    throw new ErrorApi(422, 'datos_invalidos', 'La versión de los términos no es válida.', { campo: 'version' });
  }
  const { rows: [u] } = await require('../config/database').query(
    `UPDATE auth.users SET terminos_version = $2, terminos_aceptados_en = NOW(), updated_at = NOW() WHERE id = $1
     RETURNING terminos_version, terminos_aceptados_en`, [userId, version.trim()]);
  if (!u) throw new ErrorApi(404, 'no_existe', 'No existe el usuario.');
  return u;
};

/** Total de observaciones de la persona (incluye privadas: es su propio conteo), para «Tus observaciones» sin bajar la lista. */
exports.contarObservaciones = async (userId) => {
  const { rows: [r] } = await require('../config/database').query('SELECT COUNT(*)::int AS n FROM observations.observations WHERE user_id = $1', [userId]);
  return r.n;
};

exports.getUserById = async (id) => {
  const user = await userRepository.findById(id);
  if (!user) throw new Error('No existe el usuario');
  return user;
};

exports.updateProfile = async (userId, data) => {
  const { username, biography, profile_image, currentPassword, newPassword } = data;
  let { nombre } = data;
  // El usuario público nunca lleva «@» ni espacios: así «Correo o usuario» (login y recuperación) distingue uno de otro.
  if (username !== undefined && (typeof username !== 'string' || !username.trim() || /[@\s]/.test(username))) {
    throw new ErrorApi(422, 'datos_invalidos', 'El usuario no puede tener «@» ni espacios.', { campo: 'username' });
  }
  if (nombre !== undefined) {
    nombre = String(nombre ?? '').trim().slice(0, 80);
    if (!nombre) throw new ErrorApi(422, 'datos_invalidos', 'El nombre no puede quedar vacío.', { campo: 'nombre' });
  }

  // 1. Validar contraseña si se quiere cambiar
  if (newPassword) {
    if (!currentPassword) {
      throw new Error('Debe proporcionar la contraseña actual para cambiarla');
    }
    const user = await userRepository.findById(userId);
    const isMatch = bcrypt.compareSync(currentPassword, user.password_hash);
    if (!isMatch) {
      throw new Error('La contraseña actual es incorrecta');
    }
    // Sube token_version: las sesiones abiertas en otros dispositivos dejan de valer (el controlador devuelve un token nuevo).
    await userRepository.cambiarPasswordYRevocar(userId, bcrypt.hashSync(newPassword, 10));
  }

  // 2. Actualizar otros campos
  const updatedUser = await userRepository.updateProfile(userId, {
    username,
    nombre,
    biography,
    profile_image: data.profile_image,
    profile_image_blob: data.profile_image_blob
  });

  return updatedUser;
};

exports.getPublicProfile = async (username) => {
  const user = await userRepository.findByUsername(username);
  if (!user) throw new Error('No existe el usuario');

  // Stats from observations
  const statsQuery = `
    SELECT 
      COUNT(o.id) as total_observations,
      COUNT(DISTINCT p.top_class) as total_species
    FROM observations.observations o
    LEFT JOIN ai.predictions p ON p.observation_id = o.id
    WHERE o.user_id = $1 AND o.is_private IS NOT TRUE
  `;
  const pool = require('../config/database');
  const statsRes = await pool.query(statsQuery, [user.id]);
  const stats = statsRes.rows[0];

  // Follower count
  const followRes = await pool.query('SELECT COUNT(*) as followers FROM auth.follows WHERE followee_id = $1', [user.id]);
  const followersCount = parseInt(followRes.rows[0].followers);

  // Following count
  const followingRes = await pool.query('SELECT COUNT(*) as following FROM auth.follows WHERE follower_id = $1', [user.id]);
  const followingCount = parseInt(followingRes.rows[0].following);

  return {
    user: user.toPublicJSON(),
    stats: {
      observations: parseInt(stats.total_observations),
      species: parseInt(stats.total_species),
      followers: followersCount,
      following: followingCount,
      joined: user.created_at,
      last_activity: user.updated_at || user.created_at
    }
  };
};

exports.toggleFollow = async (followerId, usernameToFollow) => {
  const userRepository = require('../repositories/userRepository');
  const pool = require('../config/database');

  const followingUser = await userRepository.findByUsername(usernameToFollow);
  if (!followingUser) throw new Error('Usuario no encontrado');

  if (followerId === followingUser.id) throw new Error('No puedes seguirte a ti mismo');

  // Check if following
  const checkQuery = 'SELECT 1 FROM auth.follows WHERE follower_id = $1 AND followee_id = $2';
  const checkRes = await pool.query(checkQuery, [followerId, followingUser.id]);

  if (checkRes.rows.length > 0) {
    // Unfollow
    await pool.query('DELETE FROM auth.follows WHERE follower_id = $1 AND followee_id = $2', [followerId, followingUser.id]);
    return { following: false };
  } else {
    // Follow
    await pool.query('INSERT INTO auth.follows (follower_id, followee_id) VALUES ($1, $2)', [followerId, followingUser.id]);
    return { following: true };
  }
};

exports.getFollowStatus = async (followerId, usernameToCheck) => {
  const userRepository = require('../repositories/userRepository');
  const pool = require('../config/database');

  const targetUser = await userRepository.findByUsername(usernameToCheck);
  if (!targetUser) return { following: false };

  const checkQuery = 'SELECT 1 FROM auth.follows WHERE follower_id = $1 AND followee_id = $2';
  const checkRes = await pool.query(checkQuery, [followerId, targetUser.id]);

  return { following: checkRes.rows.length > 0 };
};

/** Cuentas reales que siguen a `username` — pantalla Conexiones de la app (antes CommunityCatalog). */
exports.listFollowers = async (username) => {
  const userRepository = require('../repositories/userRepository');
  const pool = require('../config/database');

  const targetUser = await userRepository.findByUsername(username);
  if (!targetUser) throw new Error('No existe el usuario');

  const result = await pool.query(
    `SELECT u.username, u.profile_image, u.biography
     FROM auth.follows f
     JOIN auth.users u ON u.id = f.follower_id
     WHERE f.followee_id = $1
     ORDER BY u.username`,
    [targetUser.id]
  );
  return result.rows;
};

/** Cuentas reales que `username` sigue. */
exports.listFollowing = async (username) => {
  const userRepository = require('../repositories/userRepository');
  const pool = require('../config/database');

  const targetUser = await userRepository.findByUsername(username);
  if (!targetUser) throw new Error('No existe el usuario');

  const result = await pool.query(
    `SELECT u.username, u.profile_image, u.biography
     FROM auth.follows f
     JOIN auth.users u ON u.id = f.followee_id
     WHERE f.follower_id = $1
     ORDER BY u.username`,
    [targetUser.id]
  );
  return result.rows;
};
