import { useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { usePermisos } from '../auth/permisos'
import {
  consultaFilasPendientesRevision,
  identidadFilaPendiente,
  rutaFilasPendientesRevision,
  type BorradorFilaRevision,
  type FilaPendienteRevision,
} from '../hooks/useFilasPendientesRevision'
import { useOpciones } from '../hooks/useOpciones'
import { api, ErrorApi, mensajeDe } from '../lib/api'
import type { GrupoActivo } from '../lib/grupoActivo'
import { cn } from '../lib/utils'
import { Campo, claseBotonPrimario, claseBotonSecundario, claseBotonTexto, claseInput } from './Campo'
import { OpcionTrasladoNoAplica } from './OpcionTrasladoNoAplica'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from './ui/alert-dialog'

const ACCIONES_REVISION = [
  {
    ruta: 'registrar',
    etiqueta: 'Registrar ficha clínica',
    etiquetaConCambios: 'Guardar y registrar ficha',
    titulo: 'Registrar ficha clínica',
    descripcion: 'Se registrará la intervención con los datos verificados y la fila saldrá de pendientes.',
    confirmar: 'Confirmar registro',
    procesando: 'Registrando…',
  },
  {
    ruta: 'confirmar-existente',
    etiqueta: 'Confirmar cirugía ya registrada',
    etiquetaConCambios: 'Guardar y confirmar cirugía',
    titulo: 'Confirmar cirugía ya registrada',
    descripcion: 'Si los datos coinciden con una cirugía registrada, la fila saldrá de pendientes y la ficha clínica se conservará.',
    confirmar: 'Confirmar y cerrar revisión',
    procesando: 'Confirmando…',
  },
] as const

type AccionRevision = typeof ACCIONES_REVISION[number]['ruta']

const DIAGNOSTICO = 'DIAGNOSTICO'
const VALVULOPATIA = 'TIPO DE VALVULOPATIA'
const RIESGO_1 = 'FACTORES DE RIESGO 1'
const RIESGO_2 = 'FACTOR DE RIESGO 2'
const SIN_SEGUNDO_RIESGO = new Set(['', 'ninguno', 'na', 'noaplica', 'sindato', 'sininformacion', 'noinformado', 'noregistrado', 'desconocido', 'pendiente'])

function claveDeOpcion(valor: string) {
  return valor.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function CatalogoProcedimientosAdultos({ id }: { id: string }) {
  const { data: procedimientos } = useOpciones('PROCEDIMIENTOS_ADULTO')
  return (
    <datalist id={id}>
      {procedimientos?.filter(({ valor }) => valor !== 'Otro procedimiento quirúrgico').map(({ id: opcionId, valor }) => (
        <option key={opcionId} value={valor} />
      ))}
    </datalist>
  )
}

export function EditorBorradorFilaRevision({ fila, grupo, onConfirmarExistente }: {
  fila: FilaPendienteRevision
  grupo: GrupoActivo
  onConfirmarExistente: (numeroFila: number) => void
}) {
  const cliente = useQueryClient()
  const navigate = useNavigate()
  const { administrar } = usePermisos()
  const pediatria = grupo === 'pediatricos'
  const { data: diagnosticos } = useOpciones(DIAGNOSTICO, pediatria)
  const identificador = useId()
  const [version, setVersion] = useState(fila.borrador?.version ?? 0)
  const [base, setBase] = useState(fila.borrador?.campos ?? {})
  const [campos, setCampos] = useState(base)
  const [ocupado, setOcupado] = useState<'guardando' | 'cargando' | AccionRevision | null>(null)
  const [conflicto, setConflicto] = useState(false)
  const [aviso, setAviso] = useState('')
  const [error, setError] = useState<{ mensaje: string; campos?: Record<string, string>; confirmarIdentidad?: boolean } | null>(null)
  const cambio = Object.keys(campos).length !== Object.keys(base).length
    || Object.entries(campos).some(([campo, valor]) => base[campo] !== valor)
  const desactualizado = conflicto || (fila.borrador?.version ?? 0) > version
  const consulta = consultaFilasPendientesRevision(grupo)
  const ruta = `${rutaFilasPendientesRevision(grupo)}/${encodeURIComponent(fila.id)}`
  const puedeResolver = administrar
  const idCatalogo = `${identificador}-procedimientos`
  const idDiagnosticos = `${identificador}-diagnosticos`
  const { nombre, identificacion } = identidadFilaPendiente(fila, campos)
  const validacion = fila.validacion_revision
  const erroresGuardados = !desactualizado && validacion?.version === version ? validacion.campos : undefined
  const valorDe = (campo: string) => campos[campo] ?? String(fila.celdas[campo] ?? '')
  function diagnosticoDelCatalogo(valor: string) {
    const clave = claveDeOpcion(valor)
    return diagnosticos?.find((opcion) => clave === claveDeOpcion(opcion.valor)
      || (opcion.codigo && clave === claveDeOpcion(opcion.codigo)))
  }
  const admiteValvulopatia = diagnosticos
    ? diagnosticoDelCatalogo(valorDe(DIAGNOSTICO))?.codigo === 'VALVULOPATIAS'
    : claveDeOpcion(valorDe(DIAGNOSTICO)) === 'valvulopatias'
  const desactivarRiesgo2 = claveDeOpcion(valorDe(RIESGO_1)) === 'ninguno'
    && SIN_SEGUNDO_RIESGO.has(claveDeOpcion(valorDe(RIESGO_2)))
  const controles = fila.campos_editables.map((campo, indice) => {
    const deshabilitado = pediatria && ((campo === VALVULOPATIA && !admiteValvulopatia) || (campo === RIESGO_2 && desactivarRiesgo2))
    return {
      campo,
      id: `${identificador}-campo-${indice}`,
      deshabilitado,
      motivo: deshabilitado ? undefined : error?.campos?.[campo] ?? (campos[campo] === base[campo] ? erroresGuardados?.[campo] : undefined),
    }
  })
  const controlesConAviso = controles.filter(({ motivo }) => motivo)

  function cambiar(campo: string, valor: string) {
    setAviso('')
    setError(null)
    const cambios = { [campo]: valor }
    if (pediatria && campo === RIESGO_1 && claveDeOpcion(valor) === 'ninguno') cambios[RIESGO_2] = ''
    if (pediatria && campo === DIAGNOSTICO) {
      const diagnostico = diagnosticoDelCatalogo(valor)
      if (diagnostico && diagnostico.codigo !== 'VALVULOPATIAS') cambios[VALVULOPATIA] = ''
    }
    setCampos((previos) => {
      const siguientes = { ...previos }
      for (const [clave, correccion] of Object.entries(cambios)) {
        if (correccion === String(fila.celdas[clave] ?? '')) delete siguientes[clave]
        else siguientes[clave] = correccion
      }
      return siguientes
    })
  }

  function usarBorrador(borrador: BorradorFilaRevision | null) {
    setVersion(borrador?.version ?? 0)
    const guardados = borrador?.campos ?? {}
    setBase(guardados)
    setCampos(guardados)
    setConflicto(false)
  }

  async function guardarCambios() {
    const { borrador } = await api.patch<{ borrador: BorradorFilaRevision }>(ruta, { version, campos })
    usarBorrador(borrador)
    cliente.setQueryData(consulta.queryKey, (filas) => filas?.map((actual) => (
      actual.id === fila.id && (actual.borrador?.version ?? 0) < borrador.version ? { ...actual, borrador } : actual
    )))
    return borrador.version
  }

  async function guardar(evento: FormEvent) {
    evento.preventDefault()
    if (!cambio || desactualizado || ocupado) return
    setOcupado('guardando')
    setAviso('')
    setError(null)
    try {
      await guardarCambios()
      setAviso(puedeResolver
        ? 'Borrador guardado. Cuando los datos estén verificados, finaliza el registro de la fila.'
        : 'Borrador guardado. La fila sigue pendiente de revisión.')
    } catch (causa) {
      if (causa instanceof ErrorApi && causa.codigo === 'BORRADOR_DESACTUALIZADO') setConflicto(true)
      else setError({ mensaje: mensajeDe(causa, 'No se pudo guardar el borrador. Los cambios siguen en el formulario.') })
    } finally {
      setOcupado(null)
    }
  }

  async function resolverFila(accion: AccionRevision) {
    if (!puedeResolver || desactualizado || ocupado) return
    setOcupado(accion)
    setAviso('')
    setError(null)
    let cambiosGuardados = false
    try {
      const versionVerificada = cambio ? await guardarCambios() : version
      cambiosGuardados = cambio
      const { paciente_id: pacienteId } = await api.post<{ paciente_id: string }>(`${ruta}/${accion}`, { version: versionVerificada, verificada: true })
      cliente.setQueryData(consulta.queryKey, (filas) => filas?.filter((actual) => actual.id !== fila.id))
      if (accion === 'registrar') navigate(`/${grupo === 'adultos' ? 'adultos' : 'pacientes'}/${encodeURIComponent(pacienteId)}`)
      else onConfirmarExistente(fila.numero_fila)
    } catch (causa) {
      if (cambiosGuardados) setAviso('Los cambios quedaron guardados como borrador. La fila sigue pendiente.')
      if (causa instanceof ErrorApi && causa.codigo === 'BORRADOR_DESACTUALIZADO') setConflicto(true)
      else setError({
        mensaje: causa instanceof ErrorApi ? causa.message : 'No se pudo finalizar. Revisa el estado de la fila para continuar.',
        campos: causa instanceof ErrorApi ? causa.campos : undefined,
        confirmarIdentidad: causa instanceof ErrorApi && causa.codigo === 'REAUTENTICACION_REQUERIDA',
      })
    } finally {
      setOcupado(null)
    }
  }

  async function cargarGuardado() {
    setOcupado('cargando')
    setAviso('')
    setError(null)
    try {
      const filas = await cliente.fetchQuery({ ...consulta, staleTime: 0 })
      const actual = filas.find((registro) => registro.id === fila.id)
      if (!actual) throw new Error()
      usarBorrador(actual.borrador)
      setAviso('Se cargó la última versión guardada.')
    } catch (causa) {
      setError({ mensaje: mensajeDe(causa, 'No se pudo cargar la versión guardada. Los cambios siguen en el formulario.') })
    } finally {
      setOcupado(null)
    }
  }

  return (
    <form onSubmit={guardar} aria-labelledby={identificador} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4">
      <h3 id={identificador} className="text-sm font-semibold text-slate-900">Editar borrador de revisión</h3>
      <p className="text-xs text-slate-600">
        Corrige los campos señalados con datos verificados. Guarda un borrador si necesitas continuar después.
        {puedeResolver && ' Si ya verificaste todo lo necesario, puedes guardar y finalizar la fila en el mismo paso.'}
      </p>
      {controlesConAviso.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-700">Ir a los campos por revisar</p>
          <ul className="flex flex-wrap gap-2">
            {controlesConAviso.map(({ campo, id }) => (
              <li key={id}>
                <button
                  type="button"
                  disabled={Boolean(ocupado)}
                  className={claseBotonTexto}
                  onClick={() => {
                    const entrada = document.getElementById(id)
                    entrada?.focus({ preventScroll: true })
                    entrada?.scrollIntoView({ block: 'center' })
                  }}
                >
                  Ir a {campo}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {grupo === 'adultos' && <CatalogoProcedimientosAdultos id={idCatalogo} />}
      {pediatria && diagnosticos && <datalist id={idDiagnosticos}>
        {diagnosticos.map(({ id, valor }) => <option key={id} value={valor} />)}
      </datalist>}
      <fieldset disabled={Boolean(ocupado)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <legend className="sr-only">Campos corregibles de la fila</legend>
        {controles.map(({ campo, id, deshabilitado, motivo }) => {
          const valor = valorDe(campo)
          const esTraslado = campo === 'FECHA DE TRASLADO A INTERMEDIO'
          const trasladoNoAplica = esTraslado && ['na', 'noaplica'].includes(valor.toLowerCase().replace(/[^a-z0-9]/g, ''))
          const lista = pediatria && campo === DIAGNOSTICO ? idDiagnosticos
            : grupo === 'adultos' && campo.startsWith('PROCEDIMIENTO ') ? idCatalogo : undefined
          return (
            <div key={campo} className="min-w-0">
              <Campo etiqueta={campo}>
                <input
                  id={id}
                  type="text"
                  autoComplete="off"
                  aria-invalid={Boolean(motivo)}
                  aria-describedby={motivo ? `${id}-aviso` : undefined}
                  list={lista}
                  maxLength={255}
                  value={deshabilitado && campo === RIESGO_2 ? '' : trasladoNoAplica || deshabilitado ? 'N/A' : valor}
                  placeholder={deshabilitado && campo === RIESGO_2 ? 'N/A' : undefined}
                  disabled={deshabilitado}
                  readOnly={trasladoNoAplica}
                  onChange={(evento) => cambiar(campo, evento.target.value)}
                  className={cn(claseInput, motivo && 'bg-red-50')}
                  style={motivo ? { borderColor: 'var(--color-red-500)' } : undefined}
                />
              </Campo>
              {esTraslado && <OpcionTrasladoNoAplica marcado={trasladoNoAplica} deshabilitado={Boolean(valor.trim()) && !trasladoNoAplica}
                onCambiar={(marcado) => cambiar(campo, marcado ? 'N/A' : '')} />}
              {motivo && <p id={`${id}-aviso`} className="mt-1 text-xs text-red-700">{motivo}</p>}
            </div>
          )
        })}
      </fieldset>
      {desactualizado && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
          <p role="alert" className="text-sm text-slate-900">Se guardó otra versión de esta fila. Carga la última versión para seguir editando.</p>
          <button type="button" onClick={() => void cargarGuardado()} disabled={Boolean(ocupado)} className={claseBotonSecundario}>
            {ocupado === 'cargando' ? 'Cargando…' : cambio ? 'Descartar mis cambios y cargar la versión guardada' : 'Cargar la versión guardada'}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error.mensaje}
          {error.campos && ` Campos por revisar: ${Object.keys(error.campos).join(', ')}.`}
          {error.confirmarIdentidad && (
            <>
              {' '}
              <Link to="/seguridad" target="_blank" rel="noopener noreferrer" className="underline">Abrir Seguridad de mi cuenta en otra pestaña</Link>
            </>
          )}
        </p>
      )}
      {aviso && !desactualizado && <p role="status" className="text-sm text-emerald-800">{aviso}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!cambio || Boolean(ocupado) || desactualizado} className={claseBotonPrimario}>
          {ocupado === 'guardando' ? 'Guardando…' : 'Guardar borrador'}
        </button>
        {puedeResolver && ACCIONES_REVISION.map((accion) => (
          <AlertDialog key={accion.ruta}>
            <AlertDialogTrigger asChild>
              <button type="button" disabled={Boolean(ocupado) || desactualizado} className={claseBotonSecundario}>
                {ocupado === accion.ruta ? accion.procesando : cambio ? accion.etiquetaConCambios : accion.etiqueta}
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
              <AlertDialogTitle>{accion.ruta === 'registrar' ? `${accion.titulo} en ${grupo === 'adultos' ? 'Adultos' : 'Pediatría'}` : accion.titulo}</AlertDialogTitle>
                <AlertDialogDescription>
                  Confirma que verificaste los datos de la fila {fila.numero_fila}
                  {nombre ? ` (${nombre}${identificacion ? ` · ${identificacion}` : ''})` : ''}.
                  {cambio && ' Se guardarán primero las correcciones de esta fila.'}
                  {' '}{accion.descripcion}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Volver a revisar</AlertDialogCancel>
                <AlertDialogAction onClick={() => void resolverFila(accion.ruta)}>{accion.confirmar}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ))}
      </div>
    </form>
  )
}
