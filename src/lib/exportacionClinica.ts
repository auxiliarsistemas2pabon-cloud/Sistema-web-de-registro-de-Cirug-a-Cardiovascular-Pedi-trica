import type { GrupoActivo } from './grupoActivo'

type ValorClinico = string | number | boolean | null
export type FilaExportacion = Record<string, ValorClinico>
type ColumnaClinica = readonly [clave: string, etiqueta: string]

const FICHA = ['numero_paciente', 'N° paciente'] as const
const IDENTIDAD: readonly ColumnaClinica[] = [
  ['nombre_completo', 'Nombre completo'],
  ['identificacion', 'Identificación'],
  ['fecha_cirugia', 'Fecha de cirugía'],
  ['sexo', 'Sexo'],
  ['fecha_nacimiento', 'Fecha de nacimiento'],
  ['edad_cirugia', 'Edad en la cirugía'],
  ['eps', 'EPS'],
  ['telefonos', 'Teléfono(s)'],
  ['procedencia', 'Procedencia'],
  ['peso_kg', 'Peso (kg)'],
  ['talla_cm', 'Talla (cm)'],
  ['superficie_corporal', 'Superficie corporal (m²)'],
  ['diagnostico', 'Diagnóstico'],
  ['diagnosticos_adicionales', 'Diagnósticos adicionales'],
  ['valvulopatia', 'Tipo de valvulopatía'],
  ['riesgos', 'Factores de riesgo'],
]

const CIRUGIA_Y_POSTOPERATORIO: readonly ColumnaClinica[] = [
  ['procedimientos', 'Procedimientos e implantes'],
  ['uso_cec', 'Uso de CEC'],
  ['tiempo_cec_min', 'Tiempo de CEC (min)'],
  ['tiempo_clamp_min', 'Tiempo de clamp de aorta (min)'],
  ['complicacion_intraqx', 'Complicación intraquirúrgica'],
  ['cierre_esternal_diferido', 'Cierre esternal diferido'],
  ['extubacion_quirofano', 'Extubación en quirófano'],
  ['unidad_pop', 'Unidad postoperatoria'],
  ['horas_ventilacion_mecanica', 'Ventilación mecánica (h)'],
  ['complicacion_pop', 'Complicación postoperatoria'],
  ['fecha_traslado_intermedio', 'Fecha de traslado a intermedio'],
  ['dias_uci', 'Estancia en UCI (días)'],
  ['fecha_salida', 'Fecha de salida'],
  ['dias_hospitalizacion', 'Hospitalización (días)'],
  ['condicion_salida', 'Condición de salida'],
]

const SEGUIMIENTO: readonly ColumnaClinica[] = [
  ['tipo_control', 'Tipo de control'],
  ['control_realizado', '¿Se realizó el control?'],
  ['fecha_control_cirugia', 'Fecha de control'],
  ['fecha_llamada_15_dias', 'Fecha de llamada de los 15 días'],
  ['persona_recibe_llamada', 'Persona que recibe la llamada'],
  ['reingreso_30_dias', 'Reingreso en los primeros 30 días'],
  ['fecha_reingreso', 'Fecha de reingreso'],
  ['causa_reingreso', 'Causa de reingreso'],
  ['observaciones', 'Observaciones'],
]

const ANTES_DE_LA_LLAMADA: readonly ColumnaClinica[] = [
  ['rehabilitacion_cardiaca', 'Rehabilitación cardíaca'],
  ['estado_herida', 'Estado de la herida quirúrgica'],
]

export const columnasExportacionClinica: Record<GrupoActivo, readonly ColumnaClinica[]> = {
  pediatricos: [
    FICHA,
    ...IDENTIDAD,
    ['rachs', 'Escala RACHS-1'],
    ...CIRUGIA_Y_POSTOPERATORIO,
    ...ANTES_DE_LA_LLAMADA,
    ...SEGUIMIENTO,
  ],
  adultos: [
    FICHA,
    ['numero_episodio', 'N° intervención'],
    ...IDENTIDAD,
    ['euroscore', 'Escala EuroSCORE (%)'],
    ...CIRUGIA_Y_POSTOPERATORIO,
    ...ANTES_DE_LA_LLAMADA,
    ['llamado_15_dias', 'Llamado 15 días'],
    ...SEGUIMIENTO,
  ],
}

const RESPUESTAS = new Set([
  'uso_cec', 'cierre_esternal_diferido', 'extubacion_quirofano',
  'rehabilitacion_cardiaca', 'llamado_15_dias', 'reingreso_30_dias', 'control_realizado',
])
const TEXTO_RESPUESTA: Record<string, string> = { SI: 'Sí', NO: 'No', NA: 'No aplica' }
const TEXTO_CONTROL: Record<string, string> = {
  CIRUGIA_CARDIOVASCULAR: 'Cirugía cardiovascular',
  CARDIOLOGIA: 'Cardiología',
  PEDIATRIA: 'Pediatría',
}
const ESPECIFICACIONES = new Set(['sexo', 'eps', 'diagnostico', 'condicion_salida', 'estado_herida', 'causa_reingreso'])
const CAMPOS_SEGUIMIENTO = new Set([
  'tipo_control', 'control_realizado', 'fecha_control_cirugia', 'llamado_15_dias',
  ...ANTES_DE_LA_LLAMADA.map(([clave]) => clave),
  ...SEGUIMIENTO.map(([clave]) => clave),
])

function conEspecificacion(valor: ValorClinico, especificacion: ValorClinico): string | null {
  const etiqueta = String(valor ?? '').trim()
  const detalle = String(especificacion ?? '').trim()
  if (!etiqueta || !detalle || etiqueta === detalle) return etiqueta || detalle || null
  return `${etiqueta} (${detalle})`
}

function procedimientosDe(fila: FilaExportacion): string | null {
  const procedimientos: string[] = []
  for (const n of [1, 2, 3]) {
    const procedimiento = conEspecificacion(fila[`procedimiento_${n}`], fila[`procedimiento_${n}_otro`])
    if (!procedimiento) continue
    const implante = fila[`implante_${n}`]
    const tipo = fila[`tipo_implante_${n}`]
    const numero = fila[`numero_implante_${n}`]
    const partes = [`${n}. ${procedimiento}`]
    if (implante === 'NO') partes.push('Sin implante')
    else if (implante === 'NA') partes.push('Implante: no aplica')
    else if (implante === 'SI' || tipo || numero) {
      partes.push(tipo ? `Implante: ${tipo}` : 'Con implante')
      if (numero) partes.push(`N° de implante: ${numero}`)
    }
    procedimientos.push(partes.join(' · '))
  }
  return procedimientos.join('\n') || null
}

/** Proyecta los datos de la ficha clínica, sin claves internas ni columnas auxiliares. */
export function valorExportacionClinica(clave: string, fila: FilaExportacion): ValorClinico {
  if ((fila.seguimiento_no_aplica === true || fila.seguimiento_no_aplica === 1) && CAMPOS_SEGUIMIENTO.has(clave)) return null
  if ((clave === 'fecha_reingreso' || clave === 'causa_reingreso') && fila.reingreso_30_dias !== 'SI') return null
  if ((clave === 'tiempo_cec_min' || clave === 'tiempo_clamp_min') && fila.uso_cec !== 'SI') return null

  if (clave === 'procedimientos') return procedimientosDe(fila)
  if (clave === 'tipo_control') return TEXTO_CONTROL[String(fila[clave] ?? '')] ?? (fila[clave] as ValorClinico)
  if (clave === 'telefonos') {
    const telefono = fila.telefonos || fila.telefono
    return telefono ? String(telefono) : fila.sin_telefono ? 'No tiene' : null
  }
  if (clave === 'procedencia') {
    const procedencia = conEspecificacion(fila.procedencia, fila.procedencia_otro)
    return [procedencia, fila.municipio_narino].filter(Boolean).join(' · ') || null
  }

  const valor = fila[clave]
  if (ESPECIFICACIONES.has(clave)) return conEspecificacion(valor, fila[`${clave}_otro`])
  if (valor === null || valor === undefined || valor === '') return null
  if (clave === 'identificacion') return String(valor)
  if (typeof valor === 'boolean') return valor ? 'Sí' : 'No'
  if (RESPUESTAS.has(clave)) return TEXTO_RESPUESTA[String(valor)] ?? String(valor)
  return valor
}
