import { hoyBogota, todas } from './db.mjs'
import { validacion } from './errores.mjs'
import { trasladoIntermedioNoAplica } from './servicios.mjs'
import { esFechaIso, esUsuarioNumerico } from './validar.mjs'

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
  euroscore: 'ESCALA EURO SCORE',
  cirugia: 'FECHA DE CIRUGIA',
  procedimiento1: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 1',
  procedimiento2: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 2',
  procedimiento3: 'PROCEDIMIENTO  QUIRURGICO REALIZADO 3',
  cec: 'USO DE CIRCULACION EXTRACOROREA',
  traslado: 'FECHA DE TRASLADO A INTERMEDIO',
  diasUci: 'DIAS DE ESTANCIA EN UCI',
  salida: 'FECHA DE SALIDA',
  condicionSalida: 'CONDICIÓN EN QUE SALE EL PACIENTE',
  control: 'FECHA CONTROL POR CIRUGIA CARDIOVASCULAR',
}

export const camposRevisionAdulto = Object.values(campos)

function clave(valor) {
  return (typeof valor === 'string' ? valor : '').normalize('NFD')
    .replace(/\p{M}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function leer(celdas, campo) {
  if (Object.hasOwn(celdas, campo)) return celdas[campo]
  // Excel puede variar las tildes o los espacios de los encabezados.
  return Object.entries(celdas).find(([nombre]) => clave(nombre) === clave(campo))?.[1]
}

const sinDato = new Set([
  '', 'na', 'n/a', 'n.a.', 'no aplica', 'sin dato', 'sin informacion', 'no informado', 'no registrado',
  'desconocido', 'pendiente', 'n.n.', 'nn',
])
const aliasSexo = new Map([['m', 'masculino'], ['f', 'femenino']])

function vacio(valor) {
  return valor == null || (typeof valor === 'string' && (sinDato.has(clave(valor)) || /^[-–—]+$/.test(valor.trim())))
}

function texto(valor, max = 255) {
  const cadena = typeof valor === 'string' ? valor.trim() : Number.isSafeInteger(valor) ? String(valor) : ''
  return cadena && cadena.length <= max && !/[\u0000-\u001f\u007f]/.test(cadena) ? cadena : null
}

export function identificacionRevisionAdulto(celdas) {
  const documento = texto(leer(celdas, campos.identificacion), 50)
  return esUsuarioNumerico(documento) ? documento : null
}

function nombreRevisionAdulto(celdas) {
  const nombre = texto(leer(celdas, campos.nombre))
  return /\p{L}/u.test(nombre ?? '') && !vacio(nombre) ? nombre : null
}

function fechaIso(valor) {
  const entrada = typeof valor === 'string' ? valor.trim() : ''
  const ymd = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:T00:00:00(?:\.000)?Z)?$/.exec(entrada)
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(entrada)
  const partes = ymd?.slice(1) ?? (dmy && [dmy[3], dmy[2], dmy[1]])
  const iso = partes?.map((parte) => parte.padStart(2, '0')).join('-')
  return iso >= '1000-01-01' && esFechaIso(iso) ? iso : null
}

export function identidadRevisionAdulto(celdas) {
  return {
    identificacion: identificacionRevisionAdulto(celdas),
    nombre: nombreRevisionAdulto(celdas),
    nacimiento: fechaIso(leer(celdas, campos.nacimiento)),
    fechaCirugia: fechaIso(leer(celdas, campos.cirugia)),
  }
}

const categoriasCirugia = ['PROCEDIMIENTOS_ADULTO']
const categoriasRevision = [
  ...categoriasCirugia, 'SEXO', 'PROCEDENCIA', 'MUNICIPIOS', 'EPS', 'DIAGNOSTICO_ADULTO', 'CONDICION_SALIDA',
]

async function cargarCatalogo(conexion, categorias) {
  const opciones = await todas(conexion, `
    SELECT o.id, o.valor, o.codigo, c.codigo AS categoria
    FROM opciones_lista o JOIN categorias_lista c ON c.id = o.categoria_id
    WHERE o.activo = 1 AND c.codigo IN (?)`, [categorias])
  const catalogo = new Map(categorias.map((categoria) => [categoria, []]))
  for (const opcion of opciones) catalogo.get(opcion.categoria)?.push(opcion)
  return catalogo
}

export function cargarCatalogoRevisionAdulto(conexion) {
  return cargarCatalogo(conexion, categoriasRevision)
}

export function normalizarRevisionAdulto(conexion, celdas, catalogoPrecargado) {
  return normalizarAdulto(conexion, celdas, false, catalogoPrecargado)
}

export function normalizarCoincidenciaAdulto(conexion, celdas, catalogoPrecargado) {
  return normalizarAdulto(conexion, celdas, true, catalogoPrecargado)
}

async function normalizarAdulto(conexion, celdas, soloCoincidencia, catalogoPrecargado) {
  const errores = {}
  function error(campo, mensaje) {
    errores[campo] ??= mensaje
    return null
  }

  function fecha(campo, obligatoria = false) {
    const original = leer(celdas, campo)
    if (vacio(original)) return obligatoria ? error(campo, 'Registre la fecha verificada.') : null
    return fechaIso(original) ?? error(campo, 'Use una fecha válida en formato dd/mm/aaaa o aaaa-mm-dd.')
  }

  function numero(campo, min, max, { entero = false, porcentaje = false } = {}) {
    const original = leer(celdas, campo)
    if (vacio(original)) return null
    const textoNumero = String(original).trim().replace(',', '.')
    const entrada = porcentaje ? textoNumero.replace(/\s*%$/, '') : textoNumero
    const patron = entero ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/
    const valor = Number(entrada)
    if (patron.test(entrada) && valor >= min && valor <= max) return valor
    return error(campo, entero
      ? `Use un número entero de ${min} a ${max}.`
      : `Use un número de ${min} a ${max} con hasta dos decimales.`)
  }

  const opciones = catalogoPrecargado ?? await cargarCatalogo(conexion, soloCoincidencia ? categoriasCirugia : categoriasRevision)

  function opcion(campo, categoria, otra) {
    const original = leer(celdas, campo)
    if (vacio(original)) return null
    const valor = texto(original)
    if (!valor) return error(campo, 'Registre el texto verificado.')
    const valorClave = clave(valor)
    const buscado = categoria === 'SEXO' ? aliasSexo.get(valorClave) ?? valorClave : valorClave
    const catalogo = opciones.get(categoria) ?? []
    const encontradas = catalogo.filter((op) => clave(op.valor) === buscado || clave(op.codigo) === buscado)
    if (encontradas.length === 1) {
      if (otra && clave(encontradas[0].valor) === clave(otra)) return error(campo, 'Especifique el dato clínico verificado.')
      return encontradas[0]
    }
    const alternativa = otra && catalogo.find((op) => op.valor === otra)
    const separador = valor.indexOf(':')
    if (encontradas.length === 0 && alternativa && separador > 0) {
      const prefijo = clave(valor.slice(0, separador))
      if (['otro', 'otra', clave(otra)].includes(prefijo)) {
        const especificacion = valor.slice(separador + 1).trim()
        if (!vacio(especificacion) && /\p{L}/u.test(especificacion)
          && !/^(?:si|no|ningun[oa]?|otro|otra)$/.test(clave(especificacion))) {
          return { ...alternativa, especificacion }
        }
        return error(campo, 'Especifique el dato clínico verificado.')
      }
    }
    if (encontradas.length > 1) return error(campo, 'El texto coincide con varias opciones. Escriba el nombre exacto del catálogo.')
    if (alternativa) return error(campo, 'Escriba una opción del catálogo o use «Otro:» seguido del dato verificado.')
    return error(campo, 'Escriba una opción válida del catálogo.')
  }

  const hoy = hoyBogota()
  const nombre = nombreRevisionAdulto(celdas)
  if (!nombre) error(campos.nombre, 'Registre el nombre completo verificado.')
  const identificacion = identificacionRevisionAdulto(celdas)
  if (!identificacion) error(campos.identificacion, 'Registre la identificación verificada, solo con números.')
  const nacimiento = fecha(campos.nacimiento, true)
  const fechaCirugia = fecha(campos.cirugia, true)
  if (nacimiento && fechaCirugia) {
    if (fechaCirugia < nacimiento) {
      const motivo = 'La fecha de cirugía figura antes del nacimiento. Coteje ambas fechas con el registro original.'
      error(campos.nacimiento, motivo)
      error(campos.cirugia, motivo)
    } else {
      const [anio, mes, dia] = fechaCirugia.split('-')
      const limiteEdad = `${String(Number(anio) - 18).padStart(4, '0')}-${mes}-${dia}`
      if (nacimiento > limiteEdad) error(campos.nacimiento, 'Verifique las fechas. El paciente debe tener 18 años cumplidos en la fecha de cirugía.')
    }
  }
  if (fechaCirugia && fechaCirugia > hoy) error(campos.cirugia, 'La fecha de cirugía no puede ser futura.')

  const procedimientos = []
  for (const campo of [campos.procedimiento1, campos.procedimiento2, campos.procedimiento3]) {
    const procedimiento = opcion(campo, 'PROCEDIMIENTOS_ADULTO', 'Otro procedimiento quirúrgico')
    if (!procedimiento) continue
    if (procedimientos.some(({ procedimiento_id }) => procedimiento_id === procedimiento.id)) {
      error(campo, 'Los procedimientos deben corresponder a opciones distintas.')
    } else {
      procedimientos.push({ procedimiento_id: procedimiento.id, especificacion: procedimiento.especificacion ?? null })
    }
  }
  if (procedimientos.length === 0) error(campos.procedimiento1, 'Registre al menos un procedimiento confirmado.')

  const identidad = { nombre_completo: nombre, identificacion, fecha_nacimiento: nacimiento }
  const cirugiaConfirmada = { fecha_cirugia: fechaCirugia, procedimientos }
  if (soloCoincidencia) {
    if (Object.keys(errores).length) throw validacion('Revise los campos indicados antes de confirmar la coincidencia.', errores)
    return { paciente: identidad, cirugia: cirugiaConfirmada }
  }

  const sexo = opcion(campos.sexo, 'SEXO')
  const procedencia = opcion(campos.procedencia, 'PROCEDENCIA')
  const municipio = opcion(campos.municipio, 'MUNICIPIOS')
  if (municipio && procedencia?.codigo !== 'NARINO') error(campos.procedencia, 'Verifique la procedencia. El municipio registrado corresponde a Nariño.')
  const eps = opcion(campos.eps, 'EPS', 'Otra')
  const telefono = leer(celdas, campos.telefono)
  const sinTelefono = /^(?:no tiene(?: telefono)?|sin telefono|ninguno)$/.test(clave(telefono))
  const paciente = {
    ...identidad,
    peso_kg: numero(campos.peso, 30, 300),
    talla_cm: numero(campos.talla, 90, 300, { entero: true }),
    sexo_id: sexo?.id ?? null,
    procedencia_id: procedencia?.id ?? null,
    municipio_narino_id: municipio?.id ?? null,
    telefono: vacio(telefono) || sinTelefono ? null : texto(telefono, 50) ?? error(campos.telefono, 'Use texto de hasta 50 caracteres.'),
    eps_id: eps?.id ?? null,
    eps_otro: eps?.especificacion ?? null,
  }

  const opcionDiagnostico = opcion(campos.diagnostico, 'DIAGNOSTICO_ADULTO', 'Otro diagnóstico')
  const euroscore = numero(campos.euroscore, 0, 100, { porcentaje: true })

  const cec = leer(celdas, campos.cec)
  let usoCec = null
  if (cec === true || clave(cec) === 'si') usoCec = 'SI'
  else if (cec === false || clave(cec) === 'no') usoCec = 'NO'
  else if (!vacio(cec)) error(campos.cec, 'Registre Sí o No según el dato verificado.')

  const trasladoNoAplica = trasladoIntermedioNoAplica(leer(celdas, campos.traslado))
  const traslado = trasladoNoAplica ? null : fecha(campos.traslado)
  const salida = fecha(campos.salida)
  const condicion = opcion(campos.condicionSalida, 'CONDICION_SALIDA', 'Otro')
  const control = fecha(campos.control)
  if (fechaCirugia && traslado && traslado < fechaCirugia) error(campos.traslado, 'El traslado no puede ser anterior a la cirugía.')
  if (salida && fechaCirugia && salida < fechaCirugia) error(campos.salida, 'La salida no puede ser anterior a la cirugía.')
  if (salida && traslado && salida < traslado) error(campos.salida, 'La salida no puede ser anterior al traslado.')
  if (control && fechaCirugia && control < fechaCirugia) error(campos.control, 'El control posterior no puede ser anterior a la cirugía.')
  if (control && salida && control < salida) error(campos.control, 'El control posterior no puede ser anterior a la salida.')
  if (control && condicion?.codigo === 'MUERTE') error(campos.control, 'Verifique la fecha de control. El seguimiento no aplica cuando la condición de salida es Muerte.')
  if (Object.keys(errores).length) throw validacion('Revise los campos indicados antes de registrar la ficha clínica.', errores)

  const datos = { paciente, cirugia: { ...cirugiaConfirmada, uso_cec: usoCec } }
  if (opcionDiagnostico || euroscore !== null) datos.diagnostico = {
    diagnostico_id: opcionDiagnostico?.id ?? null,
    diagnostico_otro: opcionDiagnostico?.especificacion ?? null,
    euroscore,
  }
  if (traslado || trasladoNoAplica || salida || condicion || control) datos.postoperatorio = {
    fecha_traslado_intermedio: traslado,
    traslado_intermedio_no_aplica: trasladoNoAplica,
    fecha_salida: salida,
    condicion_salida_id: condicion?.id ?? null,
    condicion_salida_otro: condicion?.especificacion ?? null,
  }
  if (control) datos.seguimiento = { fecha_control_cirugia: control }
  // Los días históricos quedan en el Excel. El sistema calcula la estancia a partir de las fechas.
  return datos
}
