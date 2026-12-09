import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { api, ErrorApi, mensajeDe } from '../lib/api'
import { Campo, claseBotonPrimario, claseBotonSecundario, claseInput } from './Campo'
import { MensajeError } from './Estados'
import { Tarjeta } from './Tarjeta'

type Descarga = () => Promise<void>

function ConfirmarExportacion({ confirmar, cancelar }: { confirmar: Descarga; cancelar: () => void }) {
  const { autenticadorRequerido } = useAuth()
  const [password, setPassword] = useState('')
  const [codigo, setCodigo] = useState('')
  const [confirmando, setConfirmando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setConfirmando(true)
    setError(null)
    setPassword('')
    setCodigo('')
    try {
      await api.post('/auth/reauth', { password, ...(autenticadorRequerido ? { codigo } : {}) })
      await confirmar()
    } catch (err) {
      setError(mensajeDe(err, 'No se pudo confirmar la descarga.'))
    } finally {
      setConfirmando(false)
    }
  }

  return (
    <Tarjeta titulo="Confirmar descarga">
      <form onSubmit={enviar} className="space-y-4">
        <Campo etiqueta="Contraseña actual">
          <input autoFocus required type="password" autoComplete="current-password" disabled={confirmando}
            className={claseInput} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Campo>
        {autenticadorRequerido && (
          <Campo etiqueta="Código del autenticador">
            <input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
              maxLength={6} disabled={confirmando} className={claseInput}
              value={codigo} onChange={(e) => setCodigo(e.target.value)} />
          </Campo>
        )}
        {error && <MensajeError>{error}</MensajeError>}
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={confirmando} className={claseBotonPrimario}>Confirmar y descargar</button>
          <button type="button" disabled={confirmando} className={claseBotonSecundario} onClick={cancelar}>Cancelar</button>
        </div>
      </form>
    </Tarjeta>
  )
}

export function useExportacionProtegida() {
  const [descargando, setDescargando] = useState(false)
  const [errorDescarga, setErrorDescarga] = useState<string | null>(null)
  const [pendiente, setPendiente] = useState<Descarga | null>(null)

  async function solicitarDescarga(descarga: Descarga) {
    setDescargando(true)
    setErrorDescarga(null)
    try {
      await descarga()
    } catch (err) {
      if (err instanceof ErrorApi && err.codigo === 'REAUTENTICACION_REQUERIDA') setPendiente(() => descarga)
      else setErrorDescarga(mensajeDe(err, 'No se pudo generar el archivo. Intente de nuevo.'))
    } finally {
      setDescargando(false)
    }
  }

  const confirmacion = pendiente && (
    <ConfirmarExportacion cancelar={() => setPendiente(null)} confirmar={async () => {
      setPendiente(null)
      await solicitarDescarga(pendiente)
    }} />
  )

  return { descargando, esperandoConfirmacion: Boolean(pendiente), errorDescarga, confirmarDescarga: confirmacion, solicitarDescarga }
}
