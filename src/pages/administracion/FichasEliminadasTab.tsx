import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { AccionRegistroClinico } from '../../components/AccionRegistroClinico'
import { Campo, claseInput } from '../../components/Campo'
import { Cargando, MensajeError } from '../../components/Estados'
import { api } from '../../lib/api'
import type { GrupoActivo } from '../../lib/grupoActivo'
import type { PacienteResumen } from '../../types/db'

type FichaEliminada = Pick<PacienteResumen, 'paciente_id' | 'numero_paciente' | 'nombre_completo' | 'identificacion'>

export function FichasEliminadasTab() {
  const [grupo, setGrupo] = useState<GrupoActivo>('pediatricos')
  const [aviso, setAviso] = useState('')
  const cliente = useQueryClient()
  const ruta = grupo === 'adultos' ? '/pacientes-adultos' : '/pacientes'
  const queryKey = [ruta.slice(1), 'eliminados'] as const
  const { data: fichas, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => api.get<FichaEliminada[]>(`${ruta}?eliminados=1`),
  })

  async function restaurar(ficha: FichaEliminada) {
    await api.put(`${ruta}/${encodeURIComponent(ficha.paciente_id)}/eliminado`, { eliminado: false })
    cliente.setQueryData(queryKey, (actuales: FichaEliminada[] | undefined) => actuales?.filter((actual) => actual.paciente_id !== ficha.paciente_id))
    setAviso(`La ficha ${ficha.numero_paciente} volvió al listado activo.`)
  }

  return (
    <section aria-label="Fichas eliminadas" className="space-y-4">
      <div className="max-w-xs">
        <Campo etiqueta="Grupo de pacientes">
          <select className={claseInput} value={grupo} onChange={(evento) => {
            setGrupo(evento.target.value as GrupoActivo)
            setAviso('')
          }}>
            <option value="pediatricos">Pediatría</option>
            <option value="adultos">Adultos</option>
          </select>
        </Campo>
      </div>
      {isLoading && <Cargando />}
      {isError && <MensajeError>No se pudieron cargar las fichas eliminadas.</MensajeError>}
      {aviso && <p role="status" className="text-sm text-emerald-800">{aviso}</p>}
      {fichas?.length === 0 && <p className="text-sm text-slate-600">No hay fichas eliminadas en este grupo.</p>}
      {fichas && fichas.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {fichas.map((ficha) => (
            <li key={ficha.paciente_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">{ficha.nombre_completo}</p>
                <p className="text-xs text-slate-600">Ficha {ficha.numero_paciente} · {ficha.identificacion}</p>
              </div>
              <AccionRegistroClinico
                etiqueta="Restaurar ficha"
                titulo={`Restaurar ficha clínica ${ficha.numero_paciente}`}
                descripcion={`La ficha de ${ficha.nombre_completo} volverá al listado activo.`}
                confirmacion="Confirmar restauración"
                destructiva={false}
                ejecutar={() => restaurar(ficha)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
