import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { apiPost } from '../services/api'
import { usePreferencesStore } from '../store/preferencesStore'
import { useCuentaAtras, errorDe } from '../lib/codigos'

// Confirma el correo con el código de 6 dígitos (contrato 001). Llega aquí desde Registro
// (register → 201) o desde Login (403 correo_sin_verificar), con el estado de la navegación:
// { email, correo_enmascarado, reenviar_en_s }.
export default function VerificarCorreo({ setToken }) {
  const { state } = useLocation()
  const navigate = useNavigate()
  const { initializeFromBackend } = usePreferencesStore()
  const [email, setEmail] = useState(state?.email || '')
  const [enmascarado, setEnmascarado] = useState(state?.correo_enmascarado || '')
  const [codigo, setCodigo] = useState('')
  const [error, setError] = useState(null)
  const [aviso, setAviso] = useState(null)
  const [loading, setLoading] = useState(false)
  const [cambiando, setCambiando] = useState(false)
  const [nuevo, setNuevo] = useState('')
  const [clave, setClave] = useState('')
  const [espera, empezar] = useCuentaAtras(state?.reenviar_en_s ?? 45)

  useEffect(() => { window.history.replaceState({}, '') }, [])
  if (!email) return <Navigate to="/login" replace />

  const verificar = async (e) => {
    e.preventDefault()
    setLoading(true); setError(null); setAviso(null)
    try {
      const data = await apiPost('/api/auth/verificar-correo', { email, codigo }, { auth: false })
      localStorage.setItem('anura_token', data.token)
      localStorage.removeItem('anura_preferencesCompleted')
      setToken(data.token)
      if (data.preferences) initializeFromBackend(data.preferences)
      navigate('/ajustes')
    } catch (err) {
      const { codigo: c } = errorDe(err)
      setCodigo('')
      // A los 3 fallos (o si venció) el código ya no sirve: hay que pedir otro.
      setError(c === 'codigo_vencido' ? 'El código venció. Pide uno nuevo.' : err.message)
    } finally {
      setLoading(false)
    }
  }

  const reenviar = async () => {
    setError(null); setAviso(null)
    try {
      const r = await apiPost('/api/auth/reenviar-codigo', { email, proposito: 'verificar_correo' }, { auth: false })
      empezar(r.reenviar_en_s)
      setAviso('Te mandamos un código nuevo.')
    } catch (err) {
      const { detalle } = errorDe(err)
      if (detalle?.reintentar_en_s) empezar(detalle.reintentar_en_s)
      setError(err.message)
    }
  }

  const cambiarCorreo = async (e) => {
    e.preventDefault()
    setError(null); setAviso(null)
    try {
      const r = await apiPost('/api/auth/cambiar-correo-pendiente',
        { email_actual: email, password: clave, email_nuevo: nuevo }, { auth: false })
      setEmail(nuevo.trim().toLowerCase()); setEnmascarado(r.correo_enmascarado)
      empezar(r.reenviar_en_s); setCambiando(false); setNuevo(''); setClave('')
      setAviso('Te mandamos el código al correo nuevo.')
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="auth-view">
      <div className="auth-card card">
        <h1>📧 Confirma tu correo</h1>
        <p className="subtitle">Escribe el código de 6 dígitos que enviamos a {enmascarado || email}. Vence en 10 minutos.</p>

        <form onSubmit={verificar} className="auth-form">
          <input
            className="codigo-input" type="text" inputMode="numeric" autoComplete="one-time-code"
            placeholder="000 000" maxLength={7} required autoFocus value={codigo}
            onChange={e => setCodigo(e.target.value.replace(/[^\d ]/g, ''))}
          />
          <button type="submit" className="btn-primary" disabled={loading || codigo.replace(/\s/g, '').length !== 6}>
            {loading ? 'Verificando...' : 'Confirmar'}
          </button>
        </form>

        {error && <div className="error-box">⚠️ {error}</div>}
        {aviso && <p className="auth-guest-note">{aviso}</p>}

        <button type="button" className="btn-secondary auth-guest" onClick={reenviar} disabled={espera > 0}>
          {espera > 0 ? `Reenviar código en ${Math.floor(espera / 60)}:${String(espera % 60).padStart(2, '0')}` : 'Reenviar código'}
        </button>

        {!cambiando ? (
          <p className="auth-footer">
            ¿Te equivocaste de correo? <button type="button" className="text-link font-bold link-btn" onClick={() => setCambiando(true)}>Cambiar correo</button>
          </p>
        ) : (
          <form onSubmit={cambiarCorreo} className="auth-form">
            <input type="email" placeholder="Correo nuevo" required value={nuevo} onChange={e => setNuevo(e.target.value)} />
            <input type="password" placeholder="Tu contraseña" required value={clave} onChange={e => setClave(e.target.value)} />
            <button type="submit" className="btn-primary">Enviar código al correo nuevo</button>
          </form>
        )}

        <p className="auth-footer"><Link to="/login" className="text-link font-bold">Volver a iniciar sesión</Link></p>
      </div>
    </div>
  )
}
