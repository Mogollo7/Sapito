/**
 * Formato único de error de la app (contrato 001, §3):
 *   { error: { codigo, mensaje, detalle } }
 * Se manda además `message` (= mensaje) para no romper a la web y al panel, que leen `message`.
 */
class ErrorApi extends Error {
  constructor(status, codigo, mensaje, detalle) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.detalle = detalle;
  }
}

const cuerpo = (codigo, mensaje, detalle) => ({
  message: mensaje,
  error: { codigo, mensaje, ...(detalle ? { detalle } : {}) },
});

/** Responde con un ErrorApi; cualquier otro error es 500 `error_servidor` y se registra. */
function responderError(res, err, contexto = '') {
  if (err instanceof ErrorApi) {
    if (err.detalle?.reintentar_en_s) res.set('Retry-After', String(err.detalle.reintentar_en_s));
    return res.status(err.status).send(cuerpo(err.codigo, err.message, err.detalle));
  }
  console.error(contexto, err);
  return res.status(500).send(cuerpo('error_servidor', 'No pudimos completar la acción. Intenta de nuevo en un momento.'));
}

module.exports = { ErrorApi, responderError, cuerpo };
