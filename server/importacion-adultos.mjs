import { createHash } from 'node:crypto'
import { config } from './config.mjs'
import { conTransaccionBloqueada, todas, una } from './db.mjs'
import { ErrorApi, validacion } from './errores.mjs'
import {
  crearEpisodioAdulto, crearPacienteAdulto, guardarCirugiaAdulto, guardarDiagnosticoAdulto, guardarPostoperatorioAdulto,
  guardarSeguimientoAdulto,
} from './servicios-adultos.mjs'
import { esFechaIso } from './validar.mjs'

const esObjeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)
const modulosPermitidos = new Set(['paciente', 'diagnostico', 'cirugia', 'postoperatorio', 'seguimiento'])

export const normalizarTexto = (texto) => texto.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()

export function conBloqueoImportacionAdulto(identificacion, fn) {
  if (!/^[0-9]{1,50}$/.test(identificacion)) throw validacion('La identificación de la fila no es válida.')
  const bloqueo = createHash('sha256').update(`${config.db.database}\0adultos\0${identificacion}`).digest('hex')
  return conTransaccionBloqueada(bloqueo, fn)
}

function verificarImportacionAdulto(datos) {
  if (!esObjeto(datos) || Object.entries(datos).some(([modulo, valor]) => !modulosPermitidos.has(modulo) || !esObjeto(valor))) {
    throw validacion('Módulos de importación no válidos.')
  }
  if (Buffer.byteLength(JSON.stringify(datos)) > 128*1024) throw validacion('Una fila de importación es demasiado extensa.')

  const { paciente, cirugia } = datos
  const identificacion = typeof paciente?.identificacion === 'string' ? paciente.identificacion.trim() : ''
  const nombre = typeof paciente?.nombre_completo === 'string' ? normalizarTexto(paciente.nombre_completo) : ''
  const nacimiento = paciente?.fecha_nacimiento
  const fechaCirugia = cirugia?.fecha_cirugia ?? null
  if (!/^[0-9]{1,50}$/.test(identificacion) || !nombre || !esFechaIso(nacimiento)
    || (fechaCirugia !== null && !esFechaIso(fechaCirugia))) {
    throw validacion('La identificación, el nombre o las fechas de la fila no son válidos.')
  }
  return { identificacion, nombre, nacimiento, fechaCirugia }
}

/** Conserva juntos los módulos de una intervención histórica de adultos. */
export async function aplicarImportacionAdulto(usuario, datos) {
  const identidad = verificarImportacionAdulto(datos)
  return conBloqueoImportacionAdulto(identidad.identificacion, (conexion) => escribirImportacionAdulto(conexion, usuario, datos, identidad, false))
}

function identidadRevision(datos, identificacionBloqueada) {
  const identidad = verificarImportacionAdulto(datos)
  if (identidad.identificacion !== identificacionBloqueada) throw validacion('La identificación de la fila cambió. Vuelva a cargarla y verifíquela de nuevo.')
  return identidad
}

export async function aplicarRevisionAdulto(conexion, usuario, datos, identificacionBloqueada) {
  return escribirImportacionAdulto(conexion, usuario, datos, identidadRevision(datos, identificacionBloqueada), true)
}

async function buscarPacienteAdulto(conexion, { identificacion, nombre, nacimiento }, desdeRevision) {
  const pacientes = await todas(conexion, `
    SELECT id, nombre_completo, fecha_nacimiento, eliminado
    FROM pacientes_adultos WHERE identificacion = ? ${desdeRevision ? '' : 'AND eliminado = 0'} FOR UPDATE`, [identificacion])
  const existente = pacientes[0]
  if (pacientes.length > 1 || (existente
    && (existente.fecha_nacimiento !== nacimiento || normalizarTexto(existente.nombre_completo) !== nombre))) {
    throw new ErrorApi(409, 'IDENTIDAD_ADULTO_AMBIGUA', desdeRevision
      ? 'El documento ya pertenece a una ficha con otros datos de identidad, o aparece en varias fichas. Revise la identificación, el nombre y el nacimiento.'
      : 'Revise la identidad de esta fila frente a la ficha existente.')
  }
  if (existente?.eliminado) {
    throw new ErrorApi(409, 'FICHA_ADULTO_ARCHIVADA', 'El documento pertenece a una ficha archivada. Revise esa ficha antes de cerrar la fila.')
  }
  return existente
}

function intervencionesAdulto(conexion, pacienteId) {
  return todas(conexion, `
    SELECT e.id, c.id AS cirugia_id, c.fecha_cirugia FROM episodios_adultos e
    LEFT JOIN cirugias_adultos c ON c.episodio_id = e.id
    WHERE e.paciente_id = ? FOR UPDATE`, [pacienteId])
}

export async function vincularRevisionAdultoExistente(conexion, datos, identificacionBloqueada) {
  const identidad = identidadRevision(datos, identificacionBloqueada)
  const paciente = await buscarPacienteAdulto(conexion, identidad, true)
  const fecha = identidad.fechaCirugia
  if (!paciente || !fecha) {
    throw new ErrorApi(409, 'CIRUGIA_ADULTO_NO_ENCONTRADA', 'No se encontró una cirugía registrada con la identidad y la fecha indicadas.')
  }
  const episodios = await intervencionesAdulto(conexion, paciente.id)
  const coincidencias = episodios.filter(({ fecha_cirugia }) => fecha_cirugia === fecha)
  if (coincidencias.length === 0) {
    throw new ErrorApi(409, 'CIRUGIA_ADULTO_NO_ENCONTRADA', 'No se encontró una cirugía registrada con la identidad y la fecha indicadas.')
  }
  if (coincidencias.length > 1) {
    throw new ErrorApi(409, 'EPISODIO_ADULTO_AMBIGUO', 'La ficha tiene varias intervenciones en esa fecha. Revise cuál corresponde antes de cerrar la fila.')
  }

  const [episodio] = coincidencias
  const registrados = await todas(conexion, `
    SELECT procedimiento_id, especificacion FROM cirugias_adultos_procedimientos
    WHERE cirugia_id = ? FOR UPDATE`, [episodio.cirugia_id])
  const porId = new Map(registrados.map(({ procedimiento_id, especificacion }) => [procedimiento_id, normalizarTexto(especificacion ?? '')]))
  const procedimientos = datos.cirugia.procedimientos
  if (!procedimientos.length || registrados.length !== procedimientos.length || porId.size !== procedimientos.length
    || procedimientos.some(({ procedimiento_id, especificacion }) => porId.get(procedimiento_id) !== normalizarTexto(especificacion ?? ''))) {
    throw new ErrorApi(409, 'PROCEDIMIENTOS_ADULTO_DISTINTOS', 'Los procedimientos de la fila y de la cirugía registrada no coinciden. Compare ambas antes de confirmar.')
  }
  return { paciente_id: paciente.id, episodio_id: episodio.id }
}

async function escribirImportacionAdulto(conexion, usuario, datos, identidad, desdeRevision) {
  const { paciente, diagnostico, cirugia, postoperatorio, seguimiento } = datos
  const { identificacion, fechaCirugia } = identidad
  const existente = await buscarPacienteAdulto(conexion, identidad, desdeRevision)

  let pacienteId, episodioId
  if (existente) {
    pacienteId = existente.id
    const episodios = await intervencionesAdulto(conexion, pacienteId)
    const coincidencias = episodios.filter((episodio) => episodio.fecha_cirugia === fechaCirugia)
    if (coincidencias.length === 1) {
      if (desdeRevision) throw new ErrorApi(409, 'CIRUGIA_ADULTO_DUPLICADA', 'Esta ficha ya tiene una cirugía en la misma fecha. Compare los procedimientos y use «Confirmar cirugía ya registrada» si coinciden.')
      return { paciente_id: pacienteId, episodio_id: coincidencias[0].id, duplicada: true }
    }
    if (coincidencias.length > 1 || !fechaCirugia || episodios.some((episodio) => episodio.fecha_cirugia === null)) {
      throw new ErrorApi(409, 'EPISODIO_ADULTO_AMBIGUO', 'Revise las fechas de las intervenciones antes de agregar esta fila.')
    }
    episodioId = await crearEpisodioAdulto(conexion, usuario, pacienteId)
  } else {
    pacienteId = await crearPacienteAdulto(conexion, usuario, { ...paciente, identificacion }, { origen: 'importado' })
    const episodio = await una(conexion, 'SELECT id FROM episodios_adultos WHERE paciente_id = ? AND numero_episodio = 1', [pacienteId])
    episodioId = episodio.id
  }

  if (diagnostico) await guardarDiagnosticoAdulto(conexion, usuario, episodioId, diagnostico)
  if (cirugia) await guardarCirugiaAdulto(conexion, usuario, episodioId, cirugia)
  if (postoperatorio) await guardarPostoperatorioAdulto(conexion, usuario, episodioId, postoperatorio)
  if (seguimiento) await guardarSeguimientoAdulto(conexion, usuario, episodioId, seguimiento)
  return { paciente_id: pacienteId, episodio_id: episodioId, duplicada: false }
}
