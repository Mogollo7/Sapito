import { useCallback, useEffect, useState } from 'react'

/** Versión de los términos que acepta quien se registra (contrato 001, §2.1). */
export const TERMINOS_VERSION = '2026-10-01'

/** { codigo, detalle } del formato único de error del servidor: { error: { codigo, mensaje, detalle } }. */
export function errorDe(err) {
  const e = err?.body?.error
  return { codigo: e?.codigo ?? null, detalle: e?.detalle ?? null }
}

/** Cuenta atrás en segundos. `empezar(n)` la reinicia; devuelve [segundos, empezar]. */
export function useCuentaAtras(inicial = 0) {
  const [s, setS] = useState(inicial)
  useEffect(() => {
    if (s <= 0) return undefined
    const id = setTimeout(() => setS(x => x - 1), 1000)
    return () => clearTimeout(id)
  }, [s])
  const empezar = useCallback((n) => setS(Math.max(0, Number(n) || 0)), [])
  return [s, empezar]
}
