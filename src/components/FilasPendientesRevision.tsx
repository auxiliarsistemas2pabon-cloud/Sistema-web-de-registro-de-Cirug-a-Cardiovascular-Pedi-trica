import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type Ref } from 'react'
import { usePermisos } from '../auth/permisos'
import { consultaFilasPendientesRevision, identidadFilaPendiente, rutaFilasPendientesRevision, type FilaPendienteRevision } from '../hooks/useFilasPendientesRevision'
import { api } from '../lib/api'
import type { GrupoActivo } from '../lib/grupoActivo'
import { AccionRegistroClinico } from './AccionRegistroClinico'
import { claseBotonSecundarioCompacto } from './Campo'
import { EditorBorradorFilaRevision } from './EditorBorradorFilaRevision'
import { IconoChevronDerecha } from './iconos'

function DatosFila({ titulo, celdas, mostrarVacios = false }: {
  titulo: string
  celdas: FilaPendienteRevision['celdas']
  mostrarVacios?: boolean
}) {
  const datos = Object.entries(celdas).filter(([, valor]) => mostrarVacios || (valor !== null && String(valor).trim() !== ''))
  if (!datos.length) return null
  return (
    <div>
      <h3 className="text-sm font-semibold text-slate-900">{titulo}</h3>
      <dl className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {datos.map(([campo, valor]) => (
          <div key={campo} className="min-w-0 rounded-md bg-slate-50 px-3 py-2">
            <dt className="text-[11px] font-semibold break-words text-slate-600">{campo}</dt>
            <dd className="mt-0.5 text-sm break-words whitespace-pre-wrap text-slate-900">{valor === '' ? 'Vacío' : String(valor)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function MotivoPendiente({ fila }: { fila: FilaPendienteRevision }) {
  const validacion = fila.validacion_revision
  const campos = validacion ? Object.entries(validacion.campos) : []
  return (
    <span className="mt-2 block space-y-1 text-xs break-words text-slate-700">
      {validacion && validacion.version !== (fila.borrador?.version ?? 0) ? (
        <span className="block" role="status">Comprobando los datos del borrador guardado…</span>
      ) : validacion ? (
        campos.length > 0 ? (
          <>
            <span className="block font-semibold text-slate-900">Campos por revisar</span>
            {campos.map(([campo, motivo]) => (
              <span key={campo} className="block"><strong>{campo}.</strong> {motivo}</span>
            ))}
          </>
        ) : (
          <span className="block">Los datos requeridos están listos para verificar y finalizar la revisión.</span>
        )
      ) : fila.errores.length > 0 ? (
        <>
          <span className="block font-semibold text-slate-900">Motivos de la importación original</span>
          {fila.errores.map((motivo, indice) => <span key={indice} className="block">{motivo}</span>)}
        </>
      ) : (
        <span className="block">Falta verificar los datos de origen.</span>
      )}
    </span>
  )
}

function enfocarCampoPendiente(contenedor: HTMLDivElement | null) {
  const campo = contenedor?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')
  const destino = campo ?? contenedor?.querySelector<HTMLHeadingElement>('h3')
  if (!destino) return
  if (!campo) destino.tabIndex = -1
  destino.focus({ preventScroll: true })
  destino.scrollIntoView({ block: 'center' })
}

function RegistroEnRevision({ fila, grupo, escribir, administrar, onConfirmarExistente, onEliminar }: {
  fila: FilaPendienteRevision
  grupo: GrupoActivo
  escribir: boolean
  administrar: boolean
  onConfirmarExistente: (numeroFila: number) => void
  onEliminar: (numeroFila: number) => void
}) {
  const cliente = useQueryClient()
  const idEditor = useId()
  const detalle = useRef<HTMLDetailsElement>(null)
  const contenedorEditor = useRef<HTMLDivElement>(null)
  const enfocarAlAbrir = useRef(false)
  const [abierto, setAbierto] = useState(false)
  const [editor, setEditor] = useState<'cerrado' | 'visible' | 'oculto'>('cerrado')
  const { nombre, identificacion } = identidadFilaPendiente(fila)
  const editable = escribir && (fila.campos_editables?.length ?? 0) > 0
  const validacion = fila.validacion_revision
  const listoParaFinalizar = administrar && validacion && validacion.version === (fila.borrador?.version ?? 0)
    && Object.keys(validacion.campos).length === 0
  const accionRevision = listoParaFinalizar ? 'Revisar y finalizar' : 'Corregir datos'

  useEffect(() => {
    if (editor !== 'visible' || !enfocarAlAbrir.current) return
    enfocarAlAbrir.current = false
    enfocarCampoPendiente(contenedorEditor.current)
  }, [editor])

  function abrirEditorDeRevision() {
    if (!detalle.current) return
    detalle.current.open = true
    if (editor === 'visible') {
      enfocarCampoPendiente(contenedorEditor.current)
    } else {
      enfocarAlAbrir.current = true
      setEditor('visible')
    }
  }

  async function eliminar() {
    const ruta = `${rutaFilasPendientesRevision(grupo)}/${encodeURIComponent(fila.id)}/eliminar`
    await api.post(ruta, { version: fila.borrador?.version ?? 0, confirmada: true })
    const { queryKey } = consultaFilasPendientesRevision(grupo)
    cliente.setQueryData(queryKey, (filas) => filas?.filter((actual) => actual.id !== fila.id))
    onEliminar(fila.numero_fila)
  }

  return (
    <li className="rounded-lg border border-slate-200 bg-white">
      <details ref={detalle} onToggle={(evento) => setAbierto(evento.currentTarget.open)} className="group">
        <summary className="flex cursor-pointer list-none items-start gap-2.5 rounded-lg p-3 outline-none hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 [&::-webkit-details-marker]:hidden">
          <IconoChevronDerecha aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-600 transition-transform group-open:rotate-90" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium break-words text-slate-900">{nombre || 'Fila sin nombre registrado'}</span>
            <span className="block text-xs break-words text-slate-600">
              {fila.hoja} · Fila {fila.numero_fila}{identificacion && ` · ${identificacion}`}{fila.borrador && ' · Borrador guardado'}
            </span>
            <MotivoPendiente fila={fila} />
          </span>
          <span className="max-w-[9rem] rounded-full border border-amber-200 bg-amber-50 px-2 py-1 text-center text-[11px] leading-tight font-medium text-[#92400e] sm:max-w-none">Pendiente de revisión</span>
        </summary>
        <div className="space-y-4 border-t border-slate-100 p-3 sm:p-4">
          {fila.validacion_revision && fila.errores.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm font-semibold text-slate-900">Motivos de revisión de la fila original</summary>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm break-words text-slate-700">
                {fila.errores.map((error, indice) => <li key={indice}>{error}</li>)}
              </ul>
            </details>
          )}
          {editable && (
            <button
              type="button"
              aria-expanded={editor === 'visible'}
              aria-controls={idEditor}
              onClick={() => setEditor((actual) => actual === 'visible' ? 'oculto' : 'visible')}
              className={claseBotonSecundarioCompacto}
            >
              {editor === 'visible' ? 'Ocultar editor' : 'Editar borrador'}
            </button>
          )}
          {editable && (
            <div ref={contenedorEditor} id={idEditor} hidden={editor !== 'visible'}>
              {editor !== 'cerrado' && <EditorBorradorFilaRevision fila={fila} grupo={grupo} onConfirmarExistente={onConfirmarExistente} />}
            </div>
          )}
          {fila.borrador && <DatosFila titulo="Cambios guardados en el borrador" celdas={fila.borrador.campos} mostrarVacios />}
          <DatosFila titulo="Datos de origen" celdas={fila.celdas} />
        </div>
      </details>
      {((editable && !abierto) || administrar) && (
        <div className="flex flex-wrap gap-2 border-t border-slate-100 px-3 py-2">
          {editable && !abierto && (
            <button
              type="button"
              aria-label={`${accionRevision} de la fila ${fila.numero_fila}`}
              aria-controls={idEditor}
              onClick={abrirEditorDeRevision}
              className={claseBotonSecundarioCompacto}
            >
              {accionRevision}
            </button>
          )}
          {administrar && (
            <AccionRegistroClinico
              etiqueta="Eliminar fila pendiente"
              titulo={`Eliminar fila pendiente ${fila.numero_fila}`}
              descripcion={`La fila ${fila.numero_fila} de ${fila.hoja} saldrá de pendientes. Se conservarán los datos de origen, el borrador guardado y las fichas clínicas.`}
              confirmacion="Confirmar eliminación"
              ejecutar={eliminar}
            />
          )}
        </div>
      )}
    </li>
  )
}

export function FilasPendientesRevision({ filas, grupo, refEncabezado }: {
  filas: FilaPendienteRevision[]
  grupo: GrupoActivo
  refEncabezado?: Ref<HTMLHeadingElement>
}) {
  const { escribir, administrar } = usePermisos()
  const [aviso, setAviso] = useState('')
  return (
    <>
      {aviso && (
        <p role="status" className="border-t border-slate-100 px-4 py-3 text-sm text-emerald-800 sm:px-5">
          {aviso}
        </p>
      )}
      {filas.length > 0 && (
        <section aria-label="Filas de Excel pendientes de revisión" className="border-t border-slate-100 bg-slate-50/70 px-4 py-4 sm:px-5">
          <h2 ref={refEncabezado} tabIndex={refEncabezado ? -1 : undefined} className="scroll-mt-[calc(var(--alto-encabezado)+1rem)] text-sm font-semibold text-slate-900">Filas de Excel pendientes de revisión</h2>
          <p className="mt-1 text-xs text-slate-600">
            {escribir
              ? 'Corrige los campos señalados. «Guardar borrador» conserva el avance para continuar después.'
              : 'Consulta los datos del Excel y las correcciones guardadas para su revisión.'}
            {administrar && ' Después de verificar los datos, puedes guardar las correcciones y registrar la ficha o confirmar una cirugía existente en el mismo paso.'}
          </p>
          <ul className="mt-3 space-y-2">
            {filas.map((fila) => (
              <RegistroEnRevision key={fila.id} fila={fila} grupo={grupo} escribir={escribir} administrar={administrar}
                onConfirmarExistente={(numero) => setAviso(`La fila ${numero} salió de pendientes. La cirugía y su ficha clínica se conservaron.`)}
                onEliminar={(numero) => setAviso(`La fila ${numero} se retiró de pendientes. Las fichas clínicas se conservaron.`)} />
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
