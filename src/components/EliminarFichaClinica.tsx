import { useNavigate } from 'react-router-dom'
import { usePermisos } from '../auth/permisos'
import { api } from '../lib/api'
import type { GrupoActivo } from '../lib/grupoActivo'
import { AccionRegistroClinico } from './AccionRegistroClinico'

export function EliminarFichaClinica({ grupo, id, numero }: { grupo: GrupoActivo; id: string; numero: number }) {
  const { administrar } = usePermisos()
  const navigate = useNavigate()
  if (!administrar) return null

  const adultos = grupo === 'adultos'
  async function eliminar() {
    const ruta = adultos ? '/pacientes-adultos' : '/pacientes'
    await api.put(`${ruta}/${encodeURIComponent(id)}/eliminado`, { eliminado: true })
    navigate(adultos ? '/adultos' : '/pacientes', { replace: true })
  }

  return (
    <AccionRegistroClinico
      etiqueta="Eliminar ficha clínica"
      titulo={`Eliminar ficha clínica ${numero}`}
      descripcion={`La ficha saldrá del listado activo${adultos ? ' junto con todas sus intervenciones' : ''}. Podrás restaurarla desde Fichas eliminadas en Administración.`}
      confirmacion="Confirmar eliminación"
      ejecutar={eliminar}
    />
  )
}
