import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { api, ErrorApi, mensajeDe } from '../lib/api'
import { Campo, claseBotonSecundarioCompacto, claseInput } from './Campo'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'
import { Button } from './ui/button'

interface Props {
  etiqueta: string
  titulo: string
  descripcion: string
  confirmacion: string
  destructiva?: boolean
  ejecutar: () => Promise<void>
}

export function AccionRegistroClinico({ etiqueta, titulo, descripcion, confirmacion, destructiva = true, ejecutar }: Props) {
  const { autenticadorRequerido } = useAuth()
  const [abierto, setAbierto] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [pedirIdentidad, setPedirIdentidad] = useState(false)
  const [password, setPassword] = useState('')
  const [codigo, setCodigo] = useState('')
  const [error, setError] = useState('')

  function cambiarDialogo(valor: boolean) {
    if (ocupado) return
    setAbierto(valor)
    setPedirIdentidad(false)
    setPassword('')
    setCodigo('')
    setError('')
  }

  async function confirmar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (ocupado) return
    setOcupado(true)
    setError('')
    try {
      if (pedirIdentidad) {
        setPassword('')
        setCodigo('')
        await api.post('/auth/reauth', { password, ...(autenticadorRequerido ? { codigo } : {}) })
        setPedirIdentidad(false)
      }
      await ejecutar()
      setAbierto(false)
    } catch (causa) {
      if (causa instanceof ErrorApi && causa.codigo === 'REAUTENTICACION_REQUERIDA') setPedirIdentidad(true)
      else setError(mensajeDe(causa, 'No se pudo completar la operación. Intente de nuevo.'))
    } finally {
      setOcupado(false)
    }
  }

  return (
    <AlertDialog open={abierto} onOpenChange={cambiarDialogo}>
      <AlertDialogTrigger asChild>
        <button type="button" className={claseBotonSecundarioCompacto}>{etiqueta}</button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{titulo}</AlertDialogTitle>
          <AlertDialogDescription>{descripcion}</AlertDialogDescription>
        </AlertDialogHeader>
        <form className="space-y-4" onSubmit={confirmar}>
          {pedirIdentidad && (
            <>
              <Campo etiqueta="Contraseña actual">
                <input autoFocus required type="password" autoComplete="current-password" disabled={ocupado}
                  className={claseInput} value={password} onChange={(evento) => setPassword(evento.target.value)} />
              </Campo>
              {autenticadorRequerido && (
                <Campo etiqueta="Código del autenticador">
                  <input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                    disabled={ocupado} className={claseInput} value={codigo} onChange={(evento) => setCodigo(evento.target.value)} />
                </Campo>
              )}
            </>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado}>Cancelar</AlertDialogCancel>
            <Button type="submit" variant={destructiva ? 'destructive' : 'default'} disabled={ocupado}>
              {ocupado ? 'Procesando…' : pedirIdentidad ? 'Confirmar contraseña' : confirmacion}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
