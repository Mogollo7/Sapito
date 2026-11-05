-- Fase 38 — Cuentas de Google que también pueden tener contraseña (pedido 003 del canal app↔servidor).
-- `password_definida` = la cuenta tiene una contraseña que la persona eligió. Las cuentas de correo la tienen siempre; las de
-- Google no hasta que la crean con «¿Olvidaste tu contraseña?» (hoy guardan una al azar solo para cumplir el NOT NULL).
-- Idempotente.
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS password_definida BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE auth.users SET password_definida = FALSE WHERE auth_provider = 'google' AND password_definida IS TRUE
  AND NOT EXISTS (SELECT 1 FROM auth.codigos c WHERE c.user_id = auth.users.id AND c.proposito = 'token_cambio' AND c.usado_en IS NOT NULL);
