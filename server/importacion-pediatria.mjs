import { createHash } from 'node:crypto'
import { config } from './config.mjs'
import { una } from './db.mjs'
import { crearPaciente, guardarCirugia, guardarDiagnostico, guardarPostoperatorio, guardarSeguimiento } from './servicios.mjs'

export function bloqueoImportacionPediatrica(identificacion) {
  return createHash('sha256').update(`${config.db.database}\0${identificacion.trim()}`).digest('hex')
}

export async function aplicarDatosPediatricos(conexion, usuario, datos, loteId) {
  const id = await crearPaciente(conexion, usuario, datos.paciente, { origen: 'importado', lote_importacion_id: loteId })
  if (datos.diagnostico) await guardarDiagnostico(conexion, usuario, id, datos.diagnostico)
  if (datos.cirugia) await guardarCirugia(conexion, usuario, id, datos.cirugia)
  if (datos.postoperatorio) await guardarPostoperatorio(conexion, usuario, id, datos.postoperatorio)
  if (datos.seguimiento) {
    const seguimiento = await una(conexion, 'SELECT no_aplica FROM seguimientos WHERE paciente_id = ?', [id])
    if (seguimiento && !seguimiento.no_aplica) await guardarSeguimiento(conexion, usuario, id, datos.seguimiento)
  }
  return id
}
