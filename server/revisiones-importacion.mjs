import { createHash } from 'node:crypto'
import { registrarEvento } from './auditoria-seguridad.mjs'
import { conTransaccion, conTransaccionBloqueada, pool, todas, una } from './db.mjs'
import { ErrorApi, asincrono, noEncontrado, validacion } from './errores.mjs'
import { aplicarRevisionAdulto, conBloqueoImportacionAdulto, normalizarTexto, vincularRevisionAdultoExistente } from './importacion-adultos.mjs'
import { aplicarDatosPediatricos, bloqueoImportacionPediatrica } from './importacion-pediatria.mjs'
import {
  camposRevisionAdulto, cargarCatalogoRevisionAdulto, identificacionRevisionAdulto, identidadRevisionAdulto,
  normalizarCoincidenciaAdulto, normalizarRevisionAdulto,
} from './normalizar-revision-adulto.mjs'
import {
  camposRevisionPediatria, cargarCatalogoRevisionPediatria, celdasRevisionPediatria,
  identificacionRevisionPediatria, identidadRevisionPediatria, normalizarRevisionPediatria,
} from './normalizar-revision-pediatria.mjs'
import { obtenerCirugia } from './servicios.mjs'

const editables = { adultos: camposRevisionAdulto, pediatria: camposRevisionPediatria }
const esObjeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor)
const esId = (id) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)

async function origenMigracion(conexion) {
  return una(conexion, `
    SELECT JSON_UNQUOTE(JSON_EXTRACT(detalles, '$.ficha_pediatrica_id')) AS ficha_pediatrica_id
    FROM eventos_seguridad
    WHERE evento = 'migracion_filas_origen' AND recurso = 'archivo-filas-c846'
    ORDER BY fecha DESC, id DESC LIMIT 1`)
}

function idLoteAdulto(huella) {
  const h = createHash('sha256').update(`origen-excel-adultos-v1\0${huella}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

async function filasAdultos(conexion, id, { incluirResueltas = false, bloquear = id !== null } = {}) {
  const lotes = await todas(conexion, `
    SELECT DISTINCT lote_id, JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.sha256')) AS sha256
    FROM importaciones_filas
    WHERE numero_fila >= 3
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.registro')) = 'fila_excel'
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.grupo')) = 'adultos'
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.hoja')) = 'Hoja1'`)
  const validos = lotes.filter(({ lote_id, sha256 }) => /^[a-f0-9]{64}$/.test(sha256 ?? '') && idLoteAdulto(sha256) === lote_id)
  if (!validos.length) return []
  if (validos.length > 1) throw new ErrorApi(409, 'ORIGEN_AMBIGUO', 'Hay más de un archivo de origen para adultos.')
  const [{ lote_id: loteId, sha256 }] = validos
  return todas(conexion, `
    SELECT id, numero_fila, JSON_EXTRACT(datos_originales, '$.celdas') AS celdas, errores, revision_borrador,
      estado, JSON_EXTRACT(datos_normalizados, '$.registro_adulto') AS registro_adulto,
      JSON_EXTRACT(datos_normalizados, '$.revision_eliminada') AS revision_eliminada
    FROM importaciones_filas
    WHERE lote_id = ? AND numero_fila >= 3 AND paciente_id IS NULL
      AND ${incluirResueltas ? "estado IN ('con_errores', 'importado', 'descartado')" : "estado = 'con_errores'"}
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.registro')) = 'fila_excel'
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.grupo')) = 'adultos'
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.hoja')) = 'Hoja1'
      AND JSON_UNQUOTE(JSON_EXTRACT(datos_originales, '$.sha256')) = ?
      AND (? IS NULL OR id = ?)
    ORDER BY numero_fila ${bloquear ? 'FOR UPDATE' : ''}`, [loteId, sha256, id, id])
}

async function filasPediatria(conexion, fichaId, id, { incluirResueltas = false, bloquear = id !== null } = {}) {
  if (!esId(fichaId)) return []
  return todas(conexion, `
    SELECT f.id, f.lote_id, f.numero_fila, f.datos_originales AS celdas, f.errores, f.revision_borrador,
      f.estado, f.paciente_id, JSON_EXTRACT(f.datos_normalizados, '$.registro_pediatrico') AS registro_pediatrico,
      JSON_EXTRACT(f.datos_normalizados, '$.revision_eliminada') AS revision_eliminada
    FROM pacientes p JOIN importaciones_filas f ON f.lote_id = p.lote_importacion_id
    WHERE p.id = ? AND p.origen = 'importado'
      AND f.numero_fila >= 3
      AND ((f.estado = 'con_errores' AND f.paciente_id IS NULL)
        ${incluirResueltas ? `OR (f.estado IN ('importado', 'descartado')
          AND (JSON_EXTRACT(f.datos_normalizados, '$.registro_pediatrico') IS NOT NULL
            OR JSON_EXTRACT(f.datos_normalizados, '$.revision_eliminada') IS NOT NULL))` : ''})
      AND JSON_EXTRACT(f.datos_originales, '$.registro') IS NULL
      AND (? IS NULL OR f.id = ?)
    ORDER BY f.numero_fila ${bloquear ? 'FOR UPDATE' : ''}`, [fichaId, id, id])
}

async function filasPendientes(conexion, grupo, id = null, opciones) {
  const origen = await origenMigracion(conexion)
  if (!origen) return []
  return grupo === 'adultos' ? filasAdultos(conexion, id, opciones) : filasPediatria(conexion, origen.ficha_pediatrica_id, id, opciones)
}

function revisarFichaExistente(campos, identidad, fichas) {
  if (!fichas?.length) return
  if (fichas.length > 1) {
    campos.IDENTIFICACIÓN ??= 'El documento aparece en varias fichas. Verifica a cuál corresponde la cirugía.'
    return
  }

  const [ficha] = fichas
  if (ficha.eliminado) {
    campos.IDENTIFICACIÓN ??= 'El documento pertenece a una ficha archivada. Revisa la ficha antes de continuar.'
    return
  }
  if (identidad.nombre && normalizarTexto(identidad.nombre) !== normalizarTexto(ficha.nombre_completo)) {
    campos.IDENTIFICACIÓN ??= 'El documento coincide con una ficha que tiene otro nombre. Verifica la identidad en la historia clínica.'
    campos['NOMBRE DEL PACIENTE'] ??= 'El nombre de la fila difiere del nombre en la ficha existente.'
  }
  if (identidad.nacimiento && identidad.nacimiento !== ficha.fecha_nacimiento) {
    campos['FECHA DE NACIMIENTO'] ??= 'La fecha de nacimiento difiere de la ficha existente. Verifica cuál corresponde al paciente.'
  }
  if (!identidad.fechaCirugia || campos.IDENTIFICACIÓN || campos['FECHA DE NACIMIENTO']) return

  const fechas = ficha.fechas_cirugia ?? []
  const coincidencias = fechas.filter((fecha) => fecha === identidad.fechaCirugia).length
  if (coincidencias > 1) {
    campos['FECHA DE CIRUGIA'] ??= 'La ficha tiene varias intervenciones en esta fecha. Verifica cuál corresponde a la fila.'
  } else if (coincidencias === 1) {
    campos['FECHA DE CIRUGIA'] ??= 'Ya hay una cirugía en esta fecha. Compara los procedimientos y, si coinciden, confirma que ya está registrada.'
  } else if (fechas.includes(null)) {
    campos['FECHA DE CIRUGIA'] ??= 'Hay una intervención sin fecha en la ficha existente. Verifica si corresponde a esta cirugía.'
  }
}

async function validarFilasAdultas(filas) {
  if (!filas.length) return []

  const entradas = filas.map((fila) => {
    const celdas = { ...fila.celdas, ...fila.revision_borrador?.campos }
    return { celdas, identidad: identidadRevisionAdulto(celdas), version: fila.revision_borrador?.version ?? 0 }
  })
  const documentos = [...new Set(entradas.map(({ identidad }) => identidad.identificacion).filter(Boolean))]
  const [catalogo, fichas] = await Promise.all([
    cargarCatalogoRevisionAdulto(pool),
    documentos.length ? todas(pool, `
      SELECT p.identificacion, p.nombre_completo, p.fecha_nacimiento, p.eliminado,
        (SELECT JSON_ARRAYAGG(c.fecha_cirugia)
          FROM episodios_adultos e LEFT JOIN cirugias_adultos c ON c.episodio_id = e.id
          WHERE e.paciente_id = p.id) AS fechas_cirugia
      FROM pacientes_adultos p WHERE p.identificacion IN (?)`, [documentos]) : [],
  ])
  const fichasPorDocumento = new Map()
  for (const ficha of fichas) {
    const grupo = fichasPorDocumento.get(ficha.identificacion) ?? []
    grupo.push(ficha)
    fichasPorDocumento.set(ficha.identificacion, grupo)
  }

  return Promise.all(entradas.map(async ({ celdas, identidad, version }) => {
    let campos = {}
    try {
      await normalizarRevisionAdulto(pool, celdas, catalogo)
    } catch (error) {
      if (!(error instanceof ErrorApi) || error.codigo !== 'VALIDACION' || !error.campos) throw error
      campos = error.campos
    }
    revisarFichaExistente(campos, identidad, fichasPorDocumento.get(identidad.identificacion))
    return { version, campos }
  }))
}

export const pendientesRevision = (grupo) => asincrono(async (_req, res) => {
  const columnas = new Set(['NUMERO', 'ESCALA EURO SCORE', ...editables[grupo]])
  const filas = await filasPendientes(pool, grupo)
  const validaciones = await (grupo === 'adultos' ? validarFilasAdultas(filas) : validarFilasPediatricas(filas))
  res.json(filas.map(({ id, numero_fila, celdas, errores, revision_borrador }, indice) => ({
    id,
    numero_fila,
    hoja: 'Hoja1',
    celdas: Object.fromEntries(
      Object.entries(grupo === 'adultos' ? celdas ?? {} : { NUMERO: celdas?.NUMERO, 'ESCALA EURO SCORE': celdas?.['ESCALA EURO SCORE'], ...celdasRevisionPediatria(celdas ?? {}) }).filter(([campo, valor]) => columnas.has(campo)
        && (valor === null || ['string', 'number', 'boolean'].includes(typeof valor))),
    ),
    errores: Array.isArray(errores) ? errores.filter((error) => typeof error === 'string') : [],
    campos_editables: editables[grupo],
    borrador: revision_borrador,
    ...(validaciones[indice] && { validacion_revision: validaciones[indice] }),
  })))
})

function verificarVersionFila(fila, version) {
  if (!fila) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  if ((fila.revision_borrador?.version ?? 0) !== version) {
    throw new ErrorApi(409, 'BORRADOR_DESACTUALIZADO', 'El borrador cambió. Vuelva a cargar la fila para continuar.')
  }
}

export const guardarRevision = (grupo) => asincrono(async (req, res) => {
  const { id } = req.params
  if (!esId(id)) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  const cuerpo = req.body
  if (!esObjeto(cuerpo) || Object.keys(cuerpo).length !== 2
    || !Number.isSafeInteger(cuerpo.version) || cuerpo.version < 0 || cuerpo.version >= Number.MAX_SAFE_INTEGER
    || !esObjeto(cuerpo.campos)) throw validacion('Envíe la versión y los campos del borrador.')
  const { version, campos } = cuerpo
  if (Object.entries(campos).some(([campo, valor]) => !editables[grupo].includes(campo)
    || typeof valor !== 'string' || valor.length > 255 || /[\u0000-\u001f\u007f]/.test(valor))) {
    throw validacion('El borrador contiene campos o valores no válidos.')
  }

  const borrador = await conTransaccion(async (conexion) => {
    const [fila] = await filasPendientes(conexion, grupo, id)
    verificarVersionFila(fila, version)
    const actual = { version: version + 1, guardado_en: new Date().toISOString(), campos }
    await conexion.query('UPDATE importaciones_filas SET revision_borrador = ? WHERE id = ?', [JSON.stringify(actual), fila.id])
    await registrarEvento(req, 'borrador_revision_guardado', { version: actual.version }, conexion)
    return actual
  })
  res.json({ borrador })
})

export const eliminarFilaRevision = (grupo) => asincrono(async (req, res) => {
  const { id } = req.params
  if (!esId(id)) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  const cuerpo = req.body
  if (!esObjeto(cuerpo) || Object.keys(cuerpo).length !== 2 || cuerpo.confirmada !== true
    || !Number.isSafeInteger(cuerpo.version) || cuerpo.version < 0) {
    throw validacion('Confirme la eliminación de la fila e indique la versión guardada.')
  }
  const { version } = cuerpo

  await conTransaccion(async (conexion) => {
    const [fila] = await filasPendientes(conexion, grupo, id, { incluirResueltas: true })
    verificarVersionFila(fila, version)
    if (fila.estado === 'descartado' && fila.revision_eliminada?.version === version) return
    if (fila.estado !== 'con_errores') throw new ErrorApi(409, 'FILA_NO_PENDIENTE', 'La fila ya no está pendiente de revisión.')

    const eliminacion = { version, eliminada_en: new Date().toISOString() }
    const [cambio] = await conexion.query(`UPDATE importaciones_filas
      SET estado = 'descartado', datos_normalizados = JSON_SET(COALESCE(datos_normalizados, JSON_OBJECT()),
        '$.revision_eliminada', CAST(? AS JSON))
      WHERE id = ? AND estado = 'con_errores' AND paciente_id IS NULL`, [JSON.stringify(eliminacion), id])
    if (cambio.affectedRows !== 1) throw new ErrorApi(409, 'FILA_NO_PENDIENTE', 'La fila ya no está pendiente de revisión.')
    await registrarEvento(req, 'fila_revision_eliminada', { grupo, version }, conexion)
  })
  res.status(204).end()
})

const resolverFilaAdulto = (modo) => asincrono(async (req, res) => {
  const { id } = req.params
  if (!esId(id)) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  const cuerpo = req.body
  if (!esObjeto(cuerpo) || Object.keys(cuerpo).length !== 2 || cuerpo.verificada !== true
    || !Number.isSafeInteger(cuerpo.version) || cuerpo.version < 0) {
    throw validacion('Confirme la verificación de los datos e indique la versión guardada.')
  }
  const { version } = cuerpo
  if (!await origenMigracion(pool)) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  const existente = modo === 'existente'
  const estadoFinal = existente ? 'descartado' : 'importado'

  // Identifica el documento antes de adquirir el mismo candado que las demás importaciones de adultos.
  // La versión y las celdas se leen de nuevo bajo bloqueo antes de resolver la fila.
  const [previa] = await filasAdultos(pool, id, { incluirResueltas: true, bloquear: false })
  verificarVersionFila(previa, version)
  const identificacion = identificacionRevisionAdulto({ ...previa.celdas, ...previa.revision_borrador?.campos })
  if (!identificacion) {
    throw validacion('Revise la identificación antes de continuar.', { IDENTIFICACIÓN: 'Registre la identificación verificada, solo con números.' })
  }
  const { resultado, aplicado } = await conBloqueoImportacionAdulto(identificacion, async (conexion) => {
    const [fila] = await filasAdultos(conexion, id, { incluirResueltas: true })
    verificarVersionFila(fila, version)
    if (fila.estado !== 'con_errores') {
      const registro = fila.registro_adulto
      const modoGuardado = registro?.modo ?? (fila.estado === 'importado' ? 'nuevo' : null)
      if (fila.estado !== estadoFinal || modoGuardado !== modo || registro?.version !== version
        || !esId(registro.paciente_id) || !esId(registro.episodio_id)) {
        throw new ErrorApi(409, 'FILA_NO_PENDIENTE', 'La fila ya no está pendiente de revisión.')
      }
      const { paciente_id, episodio_id } = registro
      return { resultado: { paciente_id, episodio_id }, aplicado: false }
    }

    const celdas = { ...fila.celdas, ...fila.revision_borrador?.campos }
    const datos = await (existente ? normalizarCoincidenciaAdulto : normalizarRevisionAdulto)(conexion, celdas)
    const { paciente_id, episodio_id } = existente
      ? await vincularRevisionAdultoExistente(conexion, datos, identificacion)
      : await aplicarRevisionAdulto(conexion, req.usuario, datos, identificacion)
    const resultado = { paciente_id, episodio_id }
    // paciente_id de staging referencia a Pediatría. Conserva el vínculo adulto en el resultado de la fila.
    const [cambio] = await conexion.query(`UPDATE importaciones_filas
      SET estado = ?, datos_normalizados = JSON_SET(COALESCE(datos_normalizados, JSON_OBJECT()),
        '$.registro_adulto', CAST(? AS JSON))
      WHERE id = ? AND estado = 'con_errores'`, [estadoFinal, JSON.stringify({ ...resultado, version, modo }), id])
    if (cambio.affectedRows !== 1) throw new ErrorApi(409, 'FILA_NO_PENDIENTE', 'La fila ya no está pendiente de revisión.')
    const evento = existente ? 'fila_revision_adulto_confirmada_existente' : 'fila_revision_adulto_registrada'
    await registrarEvento(req, evento, { ...resultado, version }, conexion)
    return { resultado, aplicado: true }
  })
  res.status(aplicado && !existente ? 201 : 200).json(resultado)
})

export const registrarFilaAdulto = resolverFilaAdulto('nuevo')
export const confirmarFilaAdultoExistente = resolverFilaAdulto('existente')

async function fichasPediatricasPorDocumento(conexion, documentos, bloquear = false) {
  if (!documentos.length) return []
  return todas(conexion, `SELECT p.id, p.identificacion, p.nombre_completo, p.fecha_nacimiento, p.eliminado, c.fecha_cirugia
    FROM pacientes p LEFT JOIN cirugias c ON c.paciente_id = p.id
    WHERE p.identificacion IN (?)${bloquear ? ' FOR UPDATE' : ''}`, [documentos])
}

function revisarCoincidenciasPediatricas(campos, identidad, fichas) {
  const activas = fichas.filter((ficha) => !ficha.eliminado)
  const posibles = activas.filter((ficha) => ficha.fecha_cirugia === identidad.fechaCirugia && identidad.fechaCirugia)
  if (!activas.length && fichas.length) {
    campos.IDENTIFICACIÓN ??= 'El documento pertenece a una ficha archivada. Revisa esa ficha antes de continuar.'
  }
  if (activas.some((ficha) => identidad.nombre && normalizarTexto(identidad.nombre) !== normalizarTexto(ficha.nombre_completo))) {
    campos['NOMBRE DEL PACIENTE'] ??= 'El nombre difiere del registrado para ese documento. Verifica la identidad.'
  }
  if (activas.some((ficha) => identidad.nacimiento && identidad.nacimiento !== ficha.fecha_nacimiento)) {
    campos['FECHA DE NACIMIENTO'] ??= 'La fecha de nacimiento difiere de la registrada para ese documento.'
  }
  if (posibles.length > 1) campos['FECHA DE CIRUGIA'] ??= 'Hay varias fichas con la misma fecha. Identifica la intervención correcta.'
  else if (!posibles.length && activas.some((ficha) => !ficha.fecha_cirugia)) {
    campos['FECHA DE CIRUGIA'] ??= 'Hay una ficha sin fecha de cirugía para este documento. Revisa si corresponde a la misma intervención.'
  }
  return posibles
}

function celdasPediatricasGuardadas(fila) {
  return { ...celdasRevisionPediatria(fila.celdas ?? {}), ...fila.revision_borrador?.campos }
}

async function validarFilasPediatricas(filas) {
  if (!filas.length) return []
  const entradas = filas.map((fila) => {
    const celdas = celdasPediatricasGuardadas(fila)
    return { celdas, identidad: identidadRevisionPediatria(celdas), version: fila.revision_borrador?.version ?? 0 }
  })
  const documentos = [...new Set(entradas.map(({ identidad }) => identidad.identificacion).filter(Boolean))]
  const [catalogo, fichas] = await Promise.all([
    cargarCatalogoRevisionPediatria(pool),
    fichasPediatricasPorDocumento(pool, documentos),
  ])
  return Promise.all(entradas.map(async ({ celdas, identidad, version }) => {
    let campos = {}
    try {
      await normalizarRevisionPediatria(pool, celdas, catalogo)
    } catch (error) {
      if (!(error instanceof ErrorApi) || error.codigo !== 'VALIDACION' || !error.campos) throw error
      campos = error.campos
    }
    const posibles = revisarCoincidenciasPediatricas(campos, identidad, fichas.filter((ficha) => ficha.identificacion === identidad.identificacion))
    if (posibles.length === 1) campos['FECHA DE CIRUGIA'] ??= 'Ya hay una ficha para esta intervención. Verifícala y confirma la cirugía registrada.'
    return { version, campos }
  }))
}

const resolverFilaPediatrica = (modo) => asincrono(async (req, res) => {
  const { id } = req.params
  if (!esId(id)) throw noEncontrado('No se encontró la fila pendiente de revisión.')
  const cuerpo = req.body
  if (!esObjeto(cuerpo) || Object.keys(cuerpo).length !== 2 || cuerpo.verificada !== true
    || !Number.isSafeInteger(cuerpo.version) || cuerpo.version < 0) {
    throw validacion('Confirme la verificación de los datos e indique la versión guardada.')
  }
  const { version } = cuerpo
  const { ficha_pediatrica_id: origen } = await origenMigracion(pool) ?? {}
  const [previa] = await filasPediatria(pool, origen, id, { incluirResueltas: true, bloquear: false })
  verificarVersionFila(previa, version)
  const identificacion = identificacionRevisionPediatria(celdasPediatricasGuardadas(previa))
  if (!identificacion) {
    throw validacion('Revise la identificación antes de continuar.', { IDENTIFICACIÓN: 'Registre la identificación verificada, solo con números.' })
  }
  const existente = modo === 'existente'
  const estadoFinal = existente ? 'descartado' : 'importado'
  const { pacienteId, aplicado } = await conTransaccionBloqueada(bloqueoImportacionPediatrica(identificacion), async (conexion) => {
    const [fila] = await filasPediatria(conexion, origen, id, { incluirResueltas: true })
    verificarVersionFila(fila, version)
    if (fila.estado !== 'con_errores') {
      const registro = fila.registro_pediatrico
      if (fila.estado !== estadoFinal || registro?.modo !== modo || registro?.version !== version
        || !esId(fila.paciente_id) || registro.paciente_id !== fila.paciente_id) {
        throw new ErrorApi(409, 'FILA_NO_PENDIENTE', 'La fila ya no está pendiente de revisión.')
      }
      return { pacienteId: fila.paciente_id, aplicado: false }
    }

    const celdas = celdasPediatricasGuardadas(fila)
    const identidad = identidadRevisionPediatria(celdas)
    const datos = await normalizarRevisionPediatria(conexion, celdas)
    const fichas = await fichasPediatricasPorDocumento(conexion, [identificacion], true)
    const campos = {}
    const posibles = revisarCoincidenciasPediatricas(campos, identidad, fichas)
    if (Object.keys(campos).length) throw validacion('Verifique la identidad y la fecha de cirugía.', campos)
    if (!existente && posibles.length) {
      throw validacion('Ya existe una ficha para esta cirugía.', { 'FECHA DE CIRUGIA': 'Verifica y confirma la cirugía registrada para retirar la fila de pendientes.' })
    }
    if (existente && !posibles.length) {
      throw validacion('No se encontró la cirugía.', { 'FECHA DE CIRUGIA': 'Comprueba la fecha de la intervención en la ficha que vas a vincular.' })
    }
    let pacienteId
    if (existente) {
      pacienteId = posibles[0].id
      const guardada = await obtenerCirugia(conexion, pacienteId)
      const procedimientos = datos.cirugia?.procedimientos ?? []
      const porId = new Map(guardada?.procedimientos.map(({ procedimiento_id, especificacion }) => [procedimiento_id, normalizarTexto(especificacion ?? '')]))
      if (!procedimientos.length || porId.size !== procedimientos.length
        || procedimientos.some(({ procedimiento_id, especificacion }) => porId.get(procedimiento_id) !== normalizarTexto(especificacion ?? ''))) {
        throw validacion('Los procedimientos de ambas cirugías deben coincidir para cerrar la fila.', {
          'PROCEDIMIENTO  QUIRURGICO REALIZADO 1': 'Verifica todos los procedimientos frente a la ficha que vas a vincular.',
        })
      }
    } else {
      pacienteId = await aplicarDatosPediatricos(conexion, req.usuario, datos, fila.lote_id)
    }
    await conexion.query(`UPDATE importaciones_filas SET estado = ?, paciente_id = ?,
      datos_normalizados = JSON_SET(COALESCE(datos_normalizados, JSON_OBJECT()), '$.registro_pediatrico', CAST(? AS JSON))
      WHERE id = ?`, [estadoFinal, pacienteId, JSON.stringify({ paciente_id: pacienteId, version, modo }), id])
    const evento = existente ? 'fila_revision_pediatrica_confirmada_existente' : 'fila_revision_pediatrica_registrada'
    await registrarEvento(req, evento, { paciente_id: pacienteId, version }, conexion)
    return { pacienteId, aplicado: true }
  })
  res.status(aplicado && !existente ? 201 : 200).json({ paciente_id: pacienteId })
})

export const registrarFilaPediatrica = resolverFilaPediatrica('nuevo')
export const confirmarFilaPediatricaExistente = resolverFilaPediatrica('existente')
