import { queryOptions, useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { ACTUALIZACION_PERIODICA } from '../lib/clienteConsultas'
import type { GrupoActivo } from '../lib/grupoActivo'

type CeldaOriginal = string | number | boolean | null

export interface BorradorFilaRevision {
  version: number
  guardado_en: string
  campos: Record<string, string>
}

export interface FilaPendienteRevision {
  id: string
  numero_fila: number
  hoja: string
  celdas: Record<string, CeldaOriginal>
  errores: string[]
  campos_editables: string[]
  borrador: BorradorFilaRevision | null
  validacion_revision?: { version: number; campos: Record<string, string> }
}

function normalizar(texto: string) {
  return texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase()
}

function identidad(celdas: FilaPendienteRevision['celdas']) {
  let nombre = ''
  let identificacion = ''
  for (const [campo, valor] of Object.entries(celdas)) {
    const clave = normalizar(campo)
    if (clave === 'nombre del paciente' && typeof valor === 'string') nombre = valor.trim()
    if (clave === 'identificacion' && (typeof valor === 'string' || typeof valor === 'number')) {
      identificacion = String(valor).trim()
    }
  }
  return { nombre, identificacion }
}

export function identidadFilaPendiente(fila: FilaPendienteRevision, cambios = fila.borrador?.campos) {
  return identidad({ ...fila.celdas, ...cambios })
}

export function rutaFilasPendientesRevision(grupo: GrupoActivo) {
  const ruta = grupo === 'adultos' ? 'pacientes-adultos' : 'pacientes'
  return `/${ruta}/pendientes-revision`
}

export function consultaFilasPendientesRevision(grupo: GrupoActivo) {
  const ruta = rutaFilasPendientesRevision(grupo)
  return queryOptions({
    queryKey: [grupo === 'adultos' ? 'pacientes-adultos' : 'pacientes', 'pendientes-revision'],
    queryFn: () => api.get<FilaPendienteRevision[]>(ruta),
  })
}

export function useFilasPendientesRevision(grupo: GrupoActivo, busqueda: string) {
  const { data, isLoading, isError } = useQuery({
    ...ACTUALIZACION_PERIODICA,
    ...consultaFilasPendientesRevision(grupo),
  })
  const terminos = normalizar(busqueda).split(/\s+/).filter(Boolean)
  const coincidencias = data?.filter((fila) => {
    if (!terminos.length) return true
    const original = identidad(fila.celdas)
    const actual = identidadFilaPendiente(fila)
    const identificadores = [original.nombre, original.identificacion, actual.nombre, actual.identificacion].map(normalizar)
    return terminos.every((termino) => identificadores.some((valor) => valor.includes(termino)))
  }) ?? []
  return { data, isLoading, isError, coincidencias }
}
