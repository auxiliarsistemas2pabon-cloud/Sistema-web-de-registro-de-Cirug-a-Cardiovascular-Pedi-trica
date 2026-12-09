import { hoyBogota, todas } from './db.mjs'
import { validacion } from './errores.mjs'
import { esTextoOtro, trasladoIntermedioNoAplica } from './servicios.mjs'
import { diasEntre, esFechaIso, esUsuarioNumerico } from './validar.mjs'

// Se conservan las claves que ya usan los borradores guardados de Pediatría.
const campos = {
  nombre: 'NOMBRE DEL PACIENTE',
  identificacion: 'IDENTIFICACIÓN',
  sexo: 'SEXO',
  nacimiento: 'FECHA DE NACIMIENTO',
  peso: 'PESO (Kg)',
  talla: 'TALLA (Cm)',
  procedencia: 'PROCEDENCIA',
  municipio: 'PROCEDENCIA MUNICIPIO DE NARIÑO',
  telefono: 'TELEFONO',
  eps: 'EPS',
  diagnostico: 'DIAGNOSTICO',
  valvulopatia: 'TIPO DE VALVULOPATIA',
  riesgo1: 'FACTORES DE RIESGO 1',
  riesgo2: 'FACTOR DE RIESGO 2',
  rachs: 'ESCALA RASCH-1',
  cirugia: 'FECHA DE CIRUGIA',
  procedimiento1: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 1',
  procedimiento2: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 2',
  procedimiento3: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 3',
  implante: 'TIPO DE IMPLANTE',
  cec: 'USO DE CIRCULACION EXTRACOROREA',
  tiempoCec: 'TIEMPO DE CIRCULACIÓN EXTRACORPOREA (MINUTOS)',
  tiempoClamp: 'TIEMPO DE CLAMP DE AORTA (MINUTOS)',
  complicacionIntraqx: 'COMPLICACION INTRAQUIRURGICA',
  cierreEsternal: 'CIERRE ESTERNAL DIFERIDO',
  extubacion: 'EXTUBACION EN QUIROFANO',
  unidad: 'UNIDAD POSTOPERATORIA',
  ventilacion: 'HORAS DE VENTILACION MECANICA',
  complicacionPop: 'COMPLICACION POSTOPERATORIA',
  traslado: 'FECHA DE TRASLADO A INTERMEDIO',
  diasUci: 'DIAS DE ESTANCIA EN UCI',
  salida: 'FECHA DE SALIDA',
  condicionSalida: 'CONDICIÓN EN QUE SALE EL PACIENTE',
  control: 'FECHA CONTROL POR CIRUGIA CARDIOVASCULAR',
  rehabilitacion: 'TERAPIA DE REHABILITACION CARDIACA',
  herida: 'ESTADO DE LA HERIDA QUIRURGICA',
  llamada: 'FECHA DE LLAMADA DE LOS 15 DIAS',
  contacto: 'PERSONA QUE RECIBE LA LLAMADA',
  reingreso: 'REINGRESO A LA INSTITUCION EN LOS PRIMEROS 30 DIAS',
  fechaReingreso: 'FECHA DE REINGRESO',
  causaReingreso: 'CAUSA DE REINGRESO',
  observaciones: 'OBSERVACIONES',
}

export const camposRevisionPediatria = Object.values(campos)

const alias = {
  [campos.nombre]: ['NOMBRE COMPLETO', 'NOMBRES Y APELLIDOS', 'PACIENTE'],
  [campos.identificacion]: ['DOCUMENTO', 'NÚMERO DE DOCUMENTO', 'CÉDULA'],
  [campos.nacimiento]: ['FECHA NACIMIENTO', 'NACIMIENTO'],
  [campos.municipio]: ['MUNICIPIO DE NARIÑO', 'MUNICIPIO'],
  [campos.telefono]: ['TELÉFONOS', 'CELULAR', 'CONTACTO'],
  [campos.riesgo1]: ['FACTOR DE RIESGO 1', 'FACTORES DE RIESGO', 'RIESGOS'],
  [campos.riesgo2]: ['FACTORES DE RIESGO 2'],
  [campos.rachs]: ['ESCALA RACHS-1', 'ESCALA RACHS', 'RACHS-1', 'RACHS'],
  [campos.procedimiento1]: ['PROCEDIMIENTO QUIRURGICO 1', 'PROCEDIMIENTO QUIRURGICO REALIZADO', 'PROCEDIMIENTOS QUIRURGICOS'],
  [campos.procedimiento2]: ['PROCEDIMIENTO QUIRURGICO 2'],
  [campos.procedimiento3]: ['PROCEDIMIENTO QUIRURGICO 3'],
  [campos.cec]: ['USO DE CIRCULACION EXTRACORPOREA', 'USO DE CEC', 'CEC'],
  [campos.tiempoCec]: ['TIEMPO DE CIRCULACION EXTRACOROREA MINUTOS', 'TIEMPO DE CEC', 'TIEMPO CEC MIN'],
  [campos.tiempoClamp]: ['TIEMPO DE CLAMPEO DE AORTA MINUTOS', 'TIEMPO DE CLAMP', 'TIEMPO CLAMP MIN'],
  [campos.complicacionIntraqx]: ['COMPLICACION INTRAQX'],
  [campos.unidad]: ['UNIDAD PACIENTE POSTOPERATORIO', 'UNIDAD POP', 'UCI'],
  [campos.complicacionPop]: ['COMPLICACION EN POSTOPERATORIO', 'COMPLICACION POP'],
  [campos.salida]: ['FECHA DE EGRESO'],
  [campos.condicionSalida]: ['CONDICION DE SALIDA'],
  [campos.control]: ['FECHA DE CONTROL POR CIRUGIA CARDIOVASCULAR', 'FECHA DE CONTROL POR CIRUGÍA CARDIOVASCULAR / CARDIOLOGÍA O PEDIÁTRICA'],
  [campos.herida]: ['ESTADO HERIDA', 'ESTADO DE HERIDA QUIRUGICA', 'ESTADO DE HERIDA QUIRURGICA'],
  [campos.llamada]: ['FECHA LLAMADA 15 DIAS', 'LLAMADO 15 DIAS', 'LLAMADO DE LOS 15 DIAS'],
  [campos.observaciones]: ['OBSERVACION'],
}

function clave(valor) {
  return String(valor ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function celdasRevisionPediatria(celdas) {
  const origen = celdas ?? {}
  const porClave = new Map(Object.entries(origen).map(([campo, valor]) => [clave(campo), valor]))
  return Object.fromEntries(camposRevisionPediatria.flatMap((campo) => {
    if (Object.hasOwn(origen, campo)) return [[campo, origen[campo]]]
    const reconocida = [campo, ...(alias[campo] ?? [])].map(clave).find((variante) => porClave.has(variante))
    return reconocida ? [[campo, porClave.get(reconocida)]] : []
  }))
}

const texto = (valor) => (typeof valor === 'string' || typeof valor === 'number' ? String(valor).trim() : '')
const sinDato = new Set(['', 'na', 'noaplica', 'sindato', 'sininformacion', 'noinformado', 'noregistrado', 'desconocido', 'pendiente'])
const vacio = (valor) => valor == null || (typeof valor === 'string' && sinDato.has(clave(valor)))

function fechaNormalizada(valor) {
  const cadena = texto(valor)
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T00:00:00(?:\.000)?Z)?$/.exec(cadena)
  const local = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(cadena)
  const partes = iso?.slice(1) ?? (local && [local[3], local[2], local[1]])
  const fecha = partes?.map((parte) => parte.padStart(2, '0')).join('-')
  return fecha >= '1000-01-01' && esFechaIso(fecha) ? fecha : null
}

export function identificacionRevisionPediatria(celdas) {
  const valor = celdasRevisionPediatria(celdas)[campos.identificacion]
  if (typeof valor === 'number' && !Number.isSafeInteger(valor)) return null
  const documento = texto(valor).replace(/\s/g, '')
  return esUsuarioNumerico(documento) ? documento : null
}

export function identidadRevisionPediatria(celdas) {
  const origen = celdasRevisionPediatria(celdas)
  const nombre = texto(origen[campos.nombre])
  return {
    identificacion: identificacionRevisionPediatria(origen),
    nombre: /\p{L}/u.test(nombre) && !vacio(nombre) && !['nn', 'sinnombre'].includes(clave(nombre)) && nombre.length <= 255 ? nombre : null,
    nacimiento: fechaNormalizada(origen[campos.nacimiento]),
    fechaCirugia: fechaNormalizada(origen[campos.cirugia]),
  }
}

const categorias = [
  'SEXO', 'PROCEDENCIA', 'MUNICIPIOS', 'EPS', 'DIAGNOSTICO', 'VALVULOPATIA', 'RIESGOS', 'RACHS',
  'PROCEDIMIENTOS', 'IMPLANTE', 'COMPLICACION_INTRAQX', 'UNIDAD_POP', 'COMPLICACION_POP', 'CONDICION_SALIDA',
  'ESTADO_HERIDA', 'CAUSA_REINGRESO',
]

const equivalencias = {
  SEXO: { f: 'Femenino', m: 'Masculino' },
  RACHS: { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V', 6: 'VI' },
  DIAGNOSTICO: {
    anomaliasdelarcoaorticohipoplasiaestenosisinterrupcion: 'Anomalías de la aorta ascendente, arco o descendente (hipoplasia, estenosis, interrupción)',
    anomaliasdelaaortaascendentearcodescendentehipoplasiaestenosisinterrupcion: 'Anomalías de la aorta ascendente, arco o descendente (hipoplasia, estenosis, interrupción)',
  },
}

export async function cargarCatalogoRevisionPediatria(conexion) {
  const opciones = await todas(conexion, `
    SELECT o.id, o.valor, o.codigo, c.codigo AS categoria
    FROM opciones_lista o JOIN categorias_lista c ON c.id = o.categoria_id
    WHERE o.activo = 1 AND c.codigo IN (?)`, [categorias])
  return Map.groupBy(opciones, ({ categoria }) => categoria)
}

export async function normalizarRevisionPediatria(conexion, celdas, catalogoPrecargado) {
  const origen = celdasRevisionPediatria(celdas)
  const errores = {}
  const catalogo = catalogoPrecargado ?? await cargarCatalogoRevisionPediatria(conexion)
  const hoy = hoyBogota()
  const { identificacion, nombre, nacimiento, fechaCirugia } = identidadRevisionPediatria(origen)

  function error(campo, mensaje) {
    errores[campo] ??= mensaje
    return null
  }

  function fecha(campo) {
    const valor = origen[campo]
    if (vacio(valor)) return null
    return fechaNormalizada(valor) ?? error(campo, 'Use una fecha válida en formato dd/mm/aaaa o aaaa-mm-dd.')
  }

  function numero(campo, min, max, entero = true) {
    if (vacio(origen[campo])) return null
    const valor = texto(origen[campo]).replace(',', '.')
    const patron = entero ? /^\d+(?:\.0+)?$/ : /^\d+(?:\.\d{1,2})?$/
    if (patron.test(valor) && Number(valor) >= min && Number(valor) <= max) return Number(valor)
    return error(campo, `Use ${entero ? 'un entero' : 'un número'} entre ${min} y ${max}.`)
  }

  function opcion(campo, categoria, valor = origen[campo], admiteOtro = false) {
    const noAplica = ['na', 'noaplica'].includes(clave(valor))
    if (vacio(valor) && !noAplica) return null
    const opciones = catalogo.get(categoria) ?? []
    const buscar = (entrada) => {
      const buscada = clave(equivalencias[categoria]?.[clave(entrada)] ?? entrada)
      return opciones.filter(({ codigo, valor: etiqueta }) => clave(etiqueta) === buscada || (codigo && clave(codigo) === buscada))
    }
    const coincidencias = buscar(noAplica ? 'N/A' : valor)
    if (coincidencias.length === 1) return coincidencias[0]
    if (noAplica && coincidencias.length === 0) return null
    const [prefijo, detalle] = texto(valor).split(/:(.*)/s)
    if (admiteOtro && detalle && coincidencias.length === 0) {
      const otras = buscar(prefijo).filter((op) => esTextoOtro(op.valor))
      if (otras.length === 1 && !vacio(detalle) && /\p{L}/u.test(detalle) && detalle.trim().length <= 255) {
        return { ...otras[0], especificacion: detalle.trim() }
      }
    }
    return error(campo, 'Escriba una opción exacta y vigente del catálogo.')
  }

  function lista(campo, categoria) {
    if (vacio(origen[campo])) return []
    return texto(origen[campo]).split(/[|;]/).map((valor) => opcion(campo, categoria, valor, true)).filter(Boolean)
  }

  const ids = (opciones) => opciones.map(({ id }) => id)
  const especificaciones = (opciones) => Object.fromEntries(opciones.filter((op) => op.especificacion).map((op) => [op.id, op.especificacion]))
  const incompleto = (opciones) => opciones.some((op) => op && esTextoOtro(op.valor) && !op.especificacion)
  function revisarLista(opciones, campo) {
    if (opciones.length !== new Set(ids(opciones)).size) error(campo, 'Quite las opciones repetidas.')
  }

  function siNo(campo, permiteNa = false) {
    const valor = origen[campo]
    if (valor === true || clave(valor) === 'si') return 'SI'
    if (valor === false || clave(valor) === 'no') return 'NO'
    if (permiteNa && ['na', 'noaplica'].includes(clave(valor))) return 'NA'
    return vacio(valor) ? null : error(campo, 'Registre Sí o No según el dato verificado.')
  }

  if (!nombre) error(campos.nombre, 'Registre el nombre completo verificado.')
  if (!identificacion) error(campos.identificacion, 'Registre la identificación verificada, solo con números.')
  if (!nacimiento) error(campos.nacimiento, 'Registre una fecha de nacimiento válida.')
  else if (nacimiento > hoy) error(campos.nacimiento, 'La fecha de nacimiento no puede ser futura.')
  if (!fechaCirugia) error(campos.cirugia, 'Registre una fecha de cirugía válida.')
  else if (fechaCirugia > hoy) error(campos.cirugia, 'La fecha de cirugía no puede ser futura.')
  if (nacimiento && fechaCirugia && fechaCirugia < nacimiento) {
    const motivo = 'La fecha de cirugía figura antes del nacimiento. Verifique ambas fechas en la fuente.'
    error(campos.nacimiento, motivo)
    error(campos.cirugia, motivo)
  }

  const sexo = opcion(campos.sexo, 'SEXO', origen[campos.sexo], true)
  const procedencia = opcion(campos.procedencia, 'PROCEDENCIA', origen[campos.procedencia], true)
  const municipio = opcion(campos.municipio, 'MUNICIPIOS')
  const eps = opcion(campos.eps, 'EPS', origen[campos.eps], true)
  if (procedencia?.codigo === 'NARINO' && !municipio) error(campos.municipio, 'Registre el municipio verificado de Nariño.')
  if (municipio && procedencia?.codigo !== 'NARINO') error(campos.procedencia, 'Verifique la procedencia y el municipio del paciente.')
  const contacto = origen[campos.telefono]
  const sinTelefono = ['notiene', 'notienetelefono', 'sintelefono', 'ninguno'].includes(clave(contacto))
  const telefonos = sinTelefono || vacio(contacto) ? [] : texto(contacto).split(/[|;]|\s+-\s+/).map(texto).filter(Boolean)
  if (!sinTelefono && !telefonos.length) error(campos.telefono, 'Registre un teléfono o escriba «Sin teléfono» si confirmó que no tiene.')
  if (telefonos.some((telefono) => !/\d/.test(telefono) || telefono.length > 255)) error(campos.telefono, 'Revise el número de contacto guardado.')

  const paciente = {
    nombre_completo: nombre, identificacion, fecha_nacimiento: nacimiento,
    sexo_id: sexo?.id ?? null, procedencia_id: procedencia?.id ?? null, municipio_narino_id: municipio?.id ?? null,
    peso_kg: numero(campos.peso, 0.5, 150, false), talla_cm: numero(campos.talla, 30, 220),
    telefonos, sin_telefono: sinTelefono, eps_id: eps?.id ?? null,
    sexo_otro: sexo?.especificacion ?? null, procedencia_otro: procedencia?.especificacion ?? null, eps_otro: eps?.especificacion ?? null,
    estado_modulo: incompleto([sexo, procedencia, eps]) ? 'pendiente' : 'completo',
  }

  const diagnostico = opcion(campos.diagnostico, 'DIAGNOSTICO', origen[campos.diagnostico], true)
  const requiereValvulopatia = diagnostico?.codigo === 'VALVULOPATIAS'
  const valvulopatia = requiereValvulopatia && !vacio(origen[campos.valvulopatia])
    ? opcion(campos.valvulopatia, 'VALVULOPATIA') : null
  if (requiereValvulopatia && !valvulopatia) error(campos.valvulopatia, 'Registre el tipo de valvulopatía verificado.')
  const rachs = opcion(campos.rachs, 'RACHS')
  const riesgos = []
  for (const campo of [campos.riesgo1, campos.riesgo2]) {
    for (const riesgo of lista(campo, 'RIESGOS')) {
      const ninguno = riesgo.codigo === 'NINGUNO'
      if (ninguno && riesgos.some(({ codigo }) => codigo === 'NINGUNO')) continue
      if (riesgos.some(({ id }) => id === riesgo.id)) {
        error(campo, 'Quite las opciones repetidas.')
      } else if (riesgos.some(({ codigo }) => (codigo === 'NINGUNO') !== ninguno)) {
        error(campo, '«Ninguno» no puede combinarse con otros factores de riesgo.')
      }
      riesgos.push(riesgo)
    }
  }

  const procedimientos = []
  for (const campo of [campos.procedimiento1, campos.procedimiento2, campos.procedimiento3]) {
    const entradas = texto(origen[campo]).split(/[|;]/)
    for (const valor of entradas) {
      const procedimiento = opcion(campo, 'PROCEDIMIENTOS', valor, true)
      if (!procedimiento) continue
      if (incompleto([procedimiento])) {
        error(campo, 'Escriba «Otro:» seguido del procedimiento verificado.')
      } else if (procedimientos.some(({ procedimiento_id }) => procedimiento_id === procedimiento.id)) {
        error(campo, 'Quite los procedimientos repetidos.')
      } else if (procedimientos.length >= 3) {
        error(campo, 'La ficha admite hasta tres procedimientos distintos.')
      } else {
        procedimientos.push({ procedimiento_id: procedimiento.id, especificacion: procedimiento.especificacion ?? null })
      }
    }
  }
  if (!procedimientos.length) error(campos.procedimiento1, 'Registre al menos un procedimiento verificado.')
  const implante = opcion(campos.implante, 'IMPLANTE')
  if (implante && procedimientos.length) {
    // El Excel trae un solo tipo de implante. La importación lo asigna al procedimiento 1.
    Object.assign(procedimientos[0], { implante: 'SI', tipo_implante_id: implante.id })
  }
  if (['na', 'noaplica'].includes(clave(origen[campos.implante]))) {
    for (const procedimiento of procedimientos) procedimiento.implante = 'NA'
  }
  const cec = siNo(campos.cec)
  const maximoEntero = 2_147_483_647 // Columnas INT de MySQL.
  const tiempoCec = numero(campos.tiempoCec, 0, maximoEntero)
  const tiempoClamp = numero(campos.tiempoClamp, 0, maximoEntero)
  if (cec !== 'SI' && tiempoCec !== null) error(campos.tiempoCec, 'El tiempo requiere Uso de CEC = Sí.')
  if (cec !== 'SI' && tiempoClamp !== null) error(campos.tiempoClamp, 'El tiempo requiere Uso de CEC = Sí.')
  if (cec === 'SI' && tiempoCec === null) error(campos.tiempoCec, 'Registre el tiempo de CEC verificado.')
  if (tiempoClamp !== null && tiempoCec !== null && tiempoClamp > tiempoCec) error(campos.tiempoClamp, 'El tiempo de clamp no puede exceder el tiempo de CEC.')
  const complicacionIntraqx = lista(campos.complicacionIntraqx, 'COMPLICACION_INTRAQX')
  revisarLista(complicacionIntraqx, campos.complicacionIntraqx)
  const cirugia = {
    fecha_cirugia: fechaCirugia, procedimientos, uso_cec: cec, tiempo_cec_min: tiempoCec, tiempo_clamp_min: tiempoClamp,
    complicacion_intraqx_ids: ids(complicacionIntraqx), complicacion_intraqx_especificaciones: especificaciones(complicacionIntraqx),
    cierre_esternal_diferido: siNo(campos.cierreEsternal), extubacion_quirofano: siNo(campos.extubacion),
    estado_modulo: incompleto(complicacionIntraqx) || implante ? 'pendiente' : 'completo',
  }

  const trasladoNoAplica = trasladoIntermedioNoAplica(origen[campos.traslado])
  const traslado = trasladoNoAplica ? null : fecha(campos.traslado)
  const salida = fecha(campos.salida)
  const unidad = opcion(campos.unidad, 'UNIDAD_POP')
  const ventilacion = numero(campos.ventilacion, 0, maximoEntero)
  const complicacionPop = lista(campos.complicacionPop, 'COMPLICACION_POP')
  revisarLista(complicacionPop, campos.complicacionPop)
  const condicion = opcion(campos.condicionSalida, 'CONDICION_SALIDA', origen[campos.condicionSalida], true)
  if (traslado && fechaCirugia && traslado < fechaCirugia) error(campos.traslado, 'El traslado no puede ser anterior a la cirugía.')
  if (salida && fechaCirugia && salida < fechaCirugia) error(campos.salida, 'La salida no puede ser anterior a la cirugía.')
  if (salida && traslado && salida < traslado) error(campos.salida, 'La salida no puede ser anterior al traslado.')
  const hayPostoperatorio = traslado || trasladoNoAplica || salida || unidad || ventilacion !== null || complicacionPop.length || condicion

  const control = fecha(campos.control)
  const rehabilitacion = siNo(campos.rehabilitacion, true)
  const herida = opcion(campos.herida, 'ESTADO_HERIDA', origen[campos.herida], true)
  const llamada = fecha(campos.llamada)
  const contactoLlamada = vacio(origen[campos.contacto]) ? null : texto(origen[campos.contacto])
  const reingreso = siNo(campos.reingreso, true)
  const fechaReingreso = fecha(campos.fechaReingreso)
  const causa = vacio(origen[campos.causaReingreso]) ? null : opcion(campos.causaReingreso, 'CAUSA_REINGRESO', origen[campos.causaReingreso], true)
  const observaciones = vacio(origen[campos.observaciones]) ? null : texto(origen[campos.observaciones])
  if (control && fechaCirugia && control < fechaCirugia) error(campos.control, 'El control no puede ser anterior a la cirugía.')
  if (control && salida && control < salida) error(campos.control, 'El control no puede ser anterior al egreso.')
  if (reingreso === 'SI') {
    if (!fechaReingreso) error(campos.fechaReingreso, 'Registre la fecha de reingreso verificada.')
    else if (salida && (fechaReingreso < salida || diasEntre(salida, fechaReingreso) > 30)) {
      error(campos.fechaReingreso, 'El reingreso debe estar dentro de los 30 días posteriores al egreso.')
    }
    if (!causa) error(campos.causaReingreso, 'Registre la causa de reingreso verificada.')
  } else if (fechaReingreso || causa) {
    error(campos.reingreso, 'Verifique si hubo reingreso antes de registrar su fecha y causa.')
  }
  const haySeguimiento = condicion?.codigo !== 'MUERTE'
    && (control || rehabilitacion || herida || llamada || contactoLlamada || reingreso || observaciones)
  if (haySeguimiento && !hayPostoperatorio) {
    error(campos.condicionSalida, 'Verifique el postoperatorio y el egreso antes de registrar datos de seguimiento.')
  }

  if (Object.keys(errores).length) throw validacion('Revise los campos señalados antes de registrar la ficha clínica.', errores)

  return {
    paciente,
    diagnostico: diagnostico || valvulopatia || rachs || riesgos.length ? {
      diagnostico_id: diagnostico?.id ?? null, valvulopatia_id: valvulopatia?.id ?? null, rachs_id: rachs?.id ?? null,
      diagnostico_otro: diagnostico?.especificacion ?? null, riesgo_ids: ids(riesgos), riesgo_especificaciones: especificaciones(riesgos),
      estado_modulo: diagnostico && rachs && riesgos.length && !incompleto([diagnostico, ...riesgos]) ? 'completo' : 'pendiente',
    } : null,
    cirugia,
    postoperatorio: hayPostoperatorio ? {
      unidad_pop_id: unidad?.id ?? null, horas_ventilacion_mecanica: ventilacion, complicacion_pop_ids: ids(complicacionPop),
      complicacion_pop_especificaciones: especificaciones(complicacionPop), fecha_traslado_intermedio: traslado, fecha_salida: salida,
      traslado_intermedio_no_aplica: trasladoNoAplica,
      condicion_salida_id: condicion?.id ?? null, condicion_salida_otro: condicion?.especificacion ?? null,
      estado_modulo: unidad && ventilacion !== null && complicacionPop.length && condicion && !incompleto([condicion, ...complicacionPop]) ? 'completo' : 'pendiente',
    } : null,
    seguimiento: haySeguimiento ? {
      fecha_control_cirugia: control, rehabilitacion_cardiaca: rehabilitacion, estado_herida_id: herida?.id ?? null,
      estado_herida_otro: herida?.especificacion ?? null, causa_reingreso_otro: causa?.especificacion ?? null,
      fecha_llamada_15_dias: llamada, persona_recibe_llamada: contactoLlamada, reingreso_30_dias: reingreso,
      fecha_reingreso: fechaReingreso, causa_reingreso_id: causa?.id ?? null, observaciones,
      estado_modulo: control && rehabilitacion && herida && llamada && contactoLlamada && reingreso && !incompleto([herida, causa]) ? 'completo' : 'pendiente',
    } : null,
  }
}
