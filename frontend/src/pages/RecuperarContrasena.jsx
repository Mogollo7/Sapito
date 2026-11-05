import { useState } from 'react'
import { Link } from 'react-router-dom'
import { apiPost } from '../services/api'
import { useCuentaAtras, errorDe } from '../lib/codigos'

// Recuperar contraseña en tres pasos (contrato 001, §2.6): correo → código → contraseña nueva.
// El servidor responde 200 igual exista o no la cuenta; no se promete que el correo llegue.
export default function RecuperarContrasena() {
  const [paso, setPaso] = useState('correo') // correo | codigo | nueva | listo
  const [email, setEmail] = useState('')
  const [codigo, setCodigo] = useState('')
  const [tokenCambio, setTokenCambio] = useState('')
  const [clave, setClave] = useState('')
  const [error, setError] = useState(null)
  const [aviso, setAviso] = useState(null)
  const [loading, setLoading] = useState(false)
  const [espera, empezar] = useCuentaAtras(0)

  const llamar = async (fn) => {
    setLoading(true); setError(null); setAviso(null)
    try { await fn() } catch (err) {
      const { codigo: c, detalle } = errorDe(err)
      if (detalle?.reintentar_en_s) empezar(detalle.reintentar_en_s)
      if (c === 'codigo_vencido' && paso === 'codigo') setCodigo('')
      setError(err.message)
    } finally { setLoading(false) }
  }

  const solicitar = (e) => { e?.preventDefault(); return llamar(async () => {
    const r = await apiPost('/api/auth/recuperar/solicitar', { identificador: email }, { auth: false })
    empezar(r.reenviar_en_s); setPaso('codigo')
    setAviso('Si hay una cuenta con ese dato, te mandamos un código al correo de la cuenta.')
  }) }

  const verificar = (e) => { e.preventDefault(); return llamar(async () => {
    const r = await apiPost('/api/auth/recuperar/verificar', { identificador: email, codigo }, { auth: false })
    setTokenCambio(r.token_cambio); setPaso('nueva')
  }) }

  const guardar = (e) => { e.preventDefault(); return llamar(async () => {
    await apiPost('/api/auth/recuperar/nueva', { token_cambio: tokenCambio, password_nueva: clave }, { auth: false })
    setPaso('listo')
  }) }

  return (
    <div className="auth-view">
      <div className="auth-card card">
        {paso === 'correo' && (<>
          <h1>🔑 Recupera tu contraseña</h1>
          <p className="subtitle">Escribe tu correo o tu usuario y te mandamos un código de 6 dígitos al correo de tu cuenta. Si entraste con Google, así creas tu contraseña.</p>
          <form onSubmit={solicitar} className="auth-form">
            <input type="text" placeholder="Correo o usuario" required autoFocus autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} />
            <button type="submit" className="btn-primary" disabled={loading}>{loading ? 'Enviando...' : 'Enviar código'}</button>
          </form>
        </>)}

        {paso === 'codigo' && (<>
          <h1>📧 Revisa tu correo</h1>
          <p className="subtitle">Escribe el código que enviamos al correo de tu cuenta. Vence en 10 minutos.</p>
          <form onSubmit={verificar} className="auth-form">
            <input className="codigo-input" type="text" inputMode="numeric" autoComplete="one-time-code" placeholder="000 000"
              maxLength={7} required autoFocus value={codigo} onChange={e => setCodigo(e.target.value.replace(/[^\d ]/g, ''))} />
            <button type="submit" className="btn-primary" disabled={loading || codigo.replace(/\s/g, '').length !== 6}>
              {loading ? 'Verificando...' : 'Continuar'}
            </button>
          </form>
          <button type="button" className="btn-secondary auth-guest" onClick={solicitar} disabled={espera > 0 || loading}>
            {espera > 0 ? `Reenviar código en ${Math.floor(espera / 60)}:${String(espera % 60).padStart(2, '0')}` : 'Reenviar código'}
          </button>
        </>)}

        {paso === 'nueva' && (<>
          <h1>🔒 Contraseña nueva</h1>
          <p className="subtitle">Mínimo 8 caracteres, con al menos un número o un símbolo. Cerraremos tu sesión en los demás dispositivos.</p>
          <form onSubmit={guardar} className="auth-form">
            <input type="password" placeholder="Contraseña nueva" required minLength={8} autoFocus value={clave} onChange={e => setClave(e.target.value)} />
            <button type="submit" className="btn-primary" disabled={loading}>{loading ? 'Guardando...' : 'Guardar contraseña'}</button>
          </form>
        </>)}

        {paso === 'listo' && (<>
          <h1>✅ ¡Contraseña actualizada!</h1>
          <p className="subtitle">Ya puedes entrar con tu contraseña nueva.</p>
          <Link to="/login" className="btn-primary" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}>Iniciar sesión</Link>
        </>)}

        {error && <div className="error-box">⚠️ {error}</div>}
        {aviso && <p className="auth-guest-note">{aviso}</p>}
        {paso !== 'listo' && <p className="auth-footer"><Link to="/login" className="text-link font-bold">Volver a iniciar sesión</Link></p>}
      </div>
    </div>
  )
}
