/**
 * Envío del código de 6 dígitos con Resend (pantallas 02b y 03b–03h de la app). Usa la plantilla publicada `anura-codigo`
 * del dominio juanlabs.me. Variables de entorno (nunca en el repo ni en logs):
 *   RESEND_API_KEY   clave de Resend con permiso solo de envío
 *   RESEND_FROM      opcional, por defecto "ANURA <no-responder@juanlabs.me>"
 * Pasado del módulo TypeScript del canal (para-servidor/001-otp-correo/archivos/enviar_codigo_resend.ts).
 */
const TEXTOS = {
  verificar_correo: {
    titulo: 'Activa tu cuenta',
    instruccion: 'Escribe este código en la app para confirmar tu correo.',
    aviso: 'Si no creaste una cuenta en ANURA, ignora este correo. Nunca te pediremos este código por chat o llamada.',
  },
  recuperar_contrasena: {
    titulo: 'Recupera tu contraseña',
    instruccion: 'Escribe este código en la app para crear una contraseña nueva.',
    aviso: 'Si no lo pediste, ignora este correo: tu contraseña no cambia. Nunca te pediremos este código por chat o llamada.',
  },
};

// El nombre lo escribe el usuario: se escapa antes de entrar al HTML de la plantilla.
const escapar = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const conEspacio = (c) => (c.length === 6 ? `${c.slice(0, 3)} ${c.slice(3)}` : c);

/** Se puede cambiar en pruebas (`_usarEnvio`) para no mandar correo de verdad. */
let envio = null;

async function enviarConResend(mensaje) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error('Falta RESEND_API_KEY');
  const { Resend } = require('resend');
  // Resend no lanza excepción en errores de API: devuelve { data, error }.
  const { data, error } = await new Resend(apiKey).emails.send(mensaje);
  if (error) throw new Error(`Resend: ${error.name}: ${error.message}`);
  return data;
}

/** Devuelve `{ id }` de Resend (para auditar el envío, sin guardar el código). Lanza si no se pudo enviar. */
async function enviarCodigo({ email, nombre, codigo, proposito }) {
  const t = TEXTOS[proposito];
  if (!t) throw new Error(`Propósito de código desconocido: ${proposito}`);
  const visible = conEspacio(codigo);
  const asunto = `Tu código de ANURA: ${visible}`;
  return (envio || enviarConResend)({
    from: process.env.RESEND_FROM || 'ANURA <no-responder@juanlabs.me>',
    to: email,
    subject: asunto,
    template: {
      id: 'anura-codigo',
      variables: {
        ASUNTO: asunto,
        PREHEADER: `Tu código de ANURA es ${visible}. Vence en 10 minutos y sirve una sola vez.`,
        TITULO: t.titulo,
        NOMBRE: escapar((nombre || '').trim() || 'observador'),
        INSTRUCCION: t.instruccion,
        CODIGO: visible,
        AVISO: t.aviso,
      },
    },
  });
}

module.exports = { enviarCodigo, escapar, conEspacio, _usarEnvio: (fn) => { envio = fn; } };
