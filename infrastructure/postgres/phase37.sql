-- Fase 37 — Código de 6 dígitos por correo (pedido 001 del canal app↔servidor): verificar correo y recuperar contraseña.
-- Idempotente. Aplicar con un psql sin reiniciar nada; auth-service la usa en cuanto existe.

-- Códigos: solo el HMAC del código (nunca en claro). `token_cambio` es el permiso de un solo uso que sale de verificar el
-- código de recuperación y que /recuperar/nueva gasta.
CREATE TABLE IF NOT EXISTS auth.codigos (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  proposito       TEXT NOT NULL CHECK (proposito IN ('verificar_correo', 'recuperar_contrasena', 'token_cambio')),
  codigo_hash     TEXT NOT NULL,
  intentos        SMALLINT NOT NULL DEFAULT 0,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  vence_en        TIMESTAMPTZ NOT NULL,
  usado_en        TIMESTAMPTZ,
  ultimo_envio_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auth_codigos_user_idx ON auth.codigos (user_id, proposito, creado_en DESC);

ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS nombre                text;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS uso                   TEXT CHECK (uso IN ('curiosidad', 'estudio'));
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS correo_verificado_en  TIMESTAMPTZ;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS terminos_version      TEXT;
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS terminos_aceptados_en TIMESTAMPTZ;
-- Cada cambio de contraseña lo sube; el JWT lleva `tv` y auth-service rechaza el que no coincide.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS token_version         INTEGER NOT NULL DEFAULT 0;

-- Decisión por defecto (pendiente del contrato, §7): las cuentas que ya existen quedan VERIFICADAS. Sin esto, el primer login
-- después del despliegue les respondería 403 correo_sin_verificar, incluidas las cuentas del panel de administración.
UPDATE auth.users SET is_verified = TRUE, correo_verificado_en = COALESCE(correo_verificado_en, created_at, NOW())
WHERE is_verified IS NOT TRUE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'auth_service') THEN
    GRANT ALL PRIVILEGES ON auth.codigos TO auth_service;
  END IF;
END $$;
