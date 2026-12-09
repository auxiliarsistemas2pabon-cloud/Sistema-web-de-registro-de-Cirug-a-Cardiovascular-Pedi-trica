import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createHash, randomUUID, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import * as OTPAuth from 'otpauth'
if (process.env.SECURITY_TEST_DB !== '1' || process.env.DB_NAME !== 'cardio_pruebas') throw new Error('Use la base aislada de pruebas.')
const { pool, una } = await import('../db.mjs')
const { nuevoTotp, cifrarSecreto } = await import('../mfa.mjs')
const base = process.env.API_URL + '/api'
let cookie
async function pedir(ruta, body, { method = 'POST', sesion = cookie } = {}) {
  const r = await fetch(base + ruta, { method, headers: { Cookie: sesion ?? '', 'Content-Type': 'application/json', 'X-Cardio-Request': '1' }, body: JSON.stringify(body) })
  return { estado: r.status, datos: await r.json(), cookie: r.headers.getSetCookie().find((c) => !c.includes('Expires='))?.split(';')[0] }
}
async function sesionDe(rol) {
  const id = randomUUID(), email = id + '@example.test', secreto = nuevoTotp(email).secret.base32
  const password = 'Cc1' + randomBytes(16).toString('hex')
  await pool.query("INSERT INTO usuarios (id,email,nombre_completo,password_hash,rol,clave_temporal,mfa_secret) VALUES (?,?,'Importación de prueba',?,?,false,?)",
    [id, email, await bcrypt.hash(password, 4), rol, cifrarSecreto(secreto)])
  const iniciada = await pedir('/auth/login', { email, password }, { sesion: null })
  assert.equal(iniciada.estado, 200)
  const verificada = await pedir('/auth/mfa/verificar', { codigo: OTPAuth.TOTP.generate({ secret: secreto }) }, { sesion: iniciada.cookie })
  assert.equal(verificada.estado, 200)
  return { id, cookie: verificada.cookie }
}
before(async () => { cookie = (await sesionDe('administrador')).cookie })
after(async () => pool.end())
async function lote(identificacion, nombre = 'Ficticio importación') {
  return pedir('/importaciones/lotes', { archivo_nombre: 'ficticio.xlsx', filas: [{ numero_fila: 2, estado: 'valido',
    datos_normalizados: { paciente: { nombre_completo: nombre, identificacion, fecha_nacimiento: '2020-01-01', sin_telefono: true } } }] })
}
test('aplicar simultáneamente una misma fila es idempotente y conserva su estado importado', async () => {
  const identificacion = '8' + Date.now() + randomBytes(2).readUInt16BE().toString()
  const l = await lote(identificacion); assert.equal(l.estado, 201)
  const ruta = `/importaciones/filas/${l.datos.filas[0].id}/aplicar`
  const resultados = await Promise.all([pedir(ruta, {}), pedir(ruta, {}), pedir(ruta, {})])
  assert.ok(resultados.every((r) => r.estado === 200), JSON.stringify(resultados))
  assert.equal(new Set(resultados.map((r) => r.datos.paciente_id)).size, 1)
  assert.equal((await una(pool, 'SELECT COUNT(*) AS n FROM pacientes WHERE identificacion = ?', [identificacion])).n, 1)
  const otra = await pedir(ruta, {}); assert.equal(otra.estado, 200)
  assert.equal((await una(pool, 'SELECT estado FROM importaciones_filas WHERE id = ?', [l.datos.filas[0].id])).estado, 'importado')
})
test('dos archivos concurrentes no duplican el mismo documento y cirugía', async () => {
  const identificacion = '9' + Date.now() + randomBytes(2).readUInt16BE().toString()
  const a = await lote(identificacion), b = await lote(identificacion)
  const r = await Promise.all([a,b].map((l) => pedir(`/importaciones/filas/${l.datos.filas[0].id}/aplicar`, {})))
  assert.deepEqual(r.map((x) => x.estado).sort(), [200,409])
  assert.equal((await una(pool, 'SELECT COUNT(*) AS n FROM pacientes WHERE identificacion = ?', [identificacion])).n, 1)
})
test('rechaza objetos como identificación sin interpolarlos en consultas', async () => {
  const l = await lote({ identificacion: '1' })
  assert.equal(l.estado, 400)
  assert.equal(l.datos.error.codigo, 'VALIDACION')
})
test('rechaza lotes manipulados sin dejar filas o lotes parciales', async()=>{
  const antes=(await una(pool,'SELECT COUNT(*) n FROM importaciones_lote')).n
  const fila={numero_fila:2,estado:'valido',datos_normalizados:{paciente:{identificacion:'123',nombre_completo:'Ficticio'}}}
  for(const body of [
    {archivo_nombre:'../secretos.xlsx',filas:[fila]}, {archivo_nombre:'x\n.xlsx',filas:[fila]},
    {archivo_nombre:'x.xlsx',filas:Array(5001).fill(fila)}, {archivo_nombre:'x.xlsx',filas:[fila,fila]},
    {archivo_nombre:'x.xlsx',filas:[{...fila,numero_fila:-1}]},
    {archivo_nombre:'x.xlsx',filas:[{...fila,errores:{length:3}}]},
    {archivo_nombre:'x.xlsx',filas:[{...fila,datos_normalizados:{paciente:[],rol:'administrador'}}]},
    {archivo_nombre:'x.xlsx',filas:[{...fila,datos_originales:{observaciones:'x'.repeat(140000)}}]},
  ])assert.equal((await pedir('/importaciones/lotes',body)).estado,400)
  assert.equal((await una(pool,'SELECT COUNT(*) n FROM importaciones_lote')).n,antes)
})
test('no acepta prototipos, profundidad excesiva ni cuerpos de más de 15 MB',async()=>{
  const headers={Cookie:cookie,'Content-Type':'application/json','X-Cardio-Request':'1'}
  for(const body of ['{"__proto__":{"admin":true}}',JSON.stringify({datos:JSON.parse('{"a":'.repeat(20)+'0'+'}'.repeat(20))}), '[]']){
    assert.equal((await fetch(base+'/importaciones/lotes',{method:'POST',headers,body})).status,400)
  }
  assert.equal((await fetch(base+'/importaciones/lotes',{method:'POST',headers,body:JSON.stringify({datos:'x'.repeat(16*1024*1024)})})).status,413)
  assert.equal((await pedir('/importaciones/identificaciones-existentes',{identificaciones:[]})).estado,200)
  assert.equal({}.admin,undefined)
})
test('una fecha manipulada revierte la ficha completa y las escrituras de módulos',async()=>{
  const identificacion='7'+Date.now()
  const r=await pedir('/importaciones/lotes',{archivo_nombre:'ficticio.xlsx',filas:[{numero_fila:2,estado:'valido',datos_normalizados:{paciente:{identificacion,nombre_completo:'Ficticio',fecha_nacimiento:'2020-01-01',sin_telefono:true},cirugia:{fecha_cirugia:'2026-02-31'}}}]})
  assert.equal(r.estado,201)
  assert.equal((await pedir('/importaciones/filas/'+r.datos.filas[0].id+'/aplicar',{})).estado,400)
  assert.equal((await una(pool,'SELECT COUNT(*) n FROM pacientes WHERE identificacion=?',[identificacion])).n,0)
})

test('la revisión conserva el origen y registra fichas tras la verificación explícita', async (t) => {
  const pediatria = '/pacientes/pendientes-revision'
  const adultos = '/pacientes-adultos/pendientes-revision'
  assert.equal((await fetch(base + pediatria)).status, 401)
  assert.equal((await fetch(base + adultos)).status, 401)

  async function pendientes(ruta, sesion = cookie) {
    const respuesta = await fetch(base + ruta, { headers: { Cookie: sesion } })
    assert.equal(respuesta.status, 200)
    assert.equal(respuesta.headers.get('cache-control'), 'no-store')
    return respuesta.json()
  }
  assert.deepEqual(await pendientes(pediatria), [])
  assert.deepEqual(await pendientes(adultos), [])

  const creado = await lote('6' + Date.now())
  const aplicado = await pedir(`/importaciones/filas/${creado.datos.filas[0].id}/aplicar`, {})
  assert.equal(aplicado.estado, 200)
  const lotePediatrico = creado.datos.lote_id
  const { cargado_por: usuarioId } = await una(pool, 'SELECT cargado_por FROM importaciones_lote WHERE id=?', [lotePediatrico])
  const original = { 'NOMBRE DEL PACIENTE': 'Caso ficticio', 'FECHA DE CIRUGIA': '2020-05-01', campo_privado: 'excluido' }
  const sha256 = '9'.repeat(64)
  const h = createHash('sha256').update(`origen-excel-adultos-v1\0${sha256}`).digest('hex')
  const loteAdulto = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
  const registroAdulto = { registro: 'fila_excel', grupo: 'adultos', hoja: 'Hoja1', sha256, celdas: original }
  const otroLote = randomUUID()
  await pool.query("INSERT INTO importaciones_lote (id, archivo_nombre, cargado_por) VALUES (?,'ficticio.xlsx',?),(?,'externo.xlsx',?)",
    [loteAdulto, usuarioId, otroLote, usuarioId])
  async function guardarFila(idLote, numero, datos, estado = 'con_errores') {
    const id = randomUUID()
    await pool.query("INSERT INTO importaciones_filas (id,lote_id,numero_fila,datos_originales,errores,estado) VALUES (?,?,?,?,?,?)",
      [id, idLote, numero, JSON.stringify(datos), JSON.stringify(['Revise la fila.']), estado])
    return id
  }
  const filaPediatricaId = await guardarFila(lotePediatrico, 7, original)
  await guardarFila(lotePediatrico, 1, { registro: 'libro_original_cifrado', contenido: 'archivo ficticio' })
  const filaArchivoId = await guardarFila(lotePediatrico, 8, { registro: 'libro_original_cifrado', contenido: 'archivo ficticio' })
  const filaAdultaId = await guardarFila(loteAdulto, 12, registroAdulto)
  const filaEnOtroEstadoId = await guardarFila(loteAdulto, 14, registroAdulto, 'pendiente')
  await guardarFila(loteAdulto, 16, { ...registroAdulto, hoja: 'Hoja2' })
  const filaExternaId = await guardarFila(otroLote, 21, registroAdulto)
  await pool.query("INSERT INTO eventos_seguridad (evento,usuario_id,recurso,detalles) VALUES ('migracion_filas_origen',?,'archivo-filas-c846',?)",
    [usuarioId, JSON.stringify({ ficha_pediatrica_id: aplicado.datos.paciente_id })])

  const celdas = { 'NOMBRE DEL PACIENTE': 'Caso ficticio', 'FECHA DE CIRUGIA': '2020-05-01' }
  const guardar = (ruta, id, version, campos, sesion) => pedir(ruta + '/' + id, { version, campos }, { method: 'PATCH', sesion })
  const snapshot = (id) => una(pool, 'SELECT datos_originales, datos_normalizados, errores, estado, paciente_id FROM importaciones_filas WHERE id=?', [id])
  const conteo = () => una(pool, 'SELECT (SELECT COUNT(*) FROM pacientes) AS pediatria, (SELECT COUNT(*) FROM pacientes_adultos) AS adultos')
  const originalPediatrica = await snapshot(filaPediatricaId)
  const originalAdulta = await snapshot(filaAdultaId)
  const pacientesAntes = await conteo()

  await t.test('lista el archivo autorizado con campos editables y audita la lectura', async () => {
    for (const [ruta, id, numero] of [[pediatria, filaPediatricaId, 7], [adultos, filaAdultaId, 12]]) {
      const filas = await pendientes(ruta)
      assert.equal(filas.length, 1)
      const [{ campos_editables: editables, validacion_revision: validacion, ...fila }] = filas
      assert.deepEqual(fila, { id, numero_fila: numero, hoja: 'Hoja1', celdas, errores: ['Revise la fila.'], borrador: null })
      if (ruta === adultos) {
        assert.equal(validacion.version, 0)
        assert.deepEqual(Object.keys(validacion.campos).sort(), [
          'FECHA DE NACIMIENTO', 'IDENTIFICACIÓN', 'PROCEDIMIENTO  QUIRURGICO REALIZADO 1',
        ])
      } else {
        assert.equal(validacion.version, 0)
        for (const campo of ['IDENTIFICACIÓN', 'FECHA DE NACIMIENTO']) assert.ok(validacion.campos[campo])
      }
      for (const nombre of ['NOMBRE DEL PACIENTE', 'IDENTIFICACIÓN', 'TELEFONO', 'FECHA CONTROL POR CIRUGIA CARDIOVASCULAR']) {
        assert.ok(editables.includes(nombre))
      }
      assert.ok(!editables.includes('NUMERO'))
      const evento = await una(pool, "SELECT detalles FROM eventos_seguridad WHERE evento='acceso_autorizado' AND usuario_id=? AND recurso=? ORDER BY id DESC LIMIT 1",
        [usuarioId, '/api' + ruta])
      assert.deepEqual(evento?.detalles, { metodo: 'GET' })
    }
  })

  await t.test('consulta puede leer y los perfiles con permiso guardan ajustes parciales en ambos grupos', async () => {
    const consulta = await sesionDe('consulta')
    const registrador = await sesionDe('registrador')
    const cambios = { 'NOMBRE DEL PACIENTE': 'Corrección ficticia' }
    assert.equal((await pendientes(pediatria, consulta.cookie))[0].id, filaPediatricaId)
    assert.equal((await guardar(pediatria, filaPediatricaId, 0, cambios, null)).estado, 401)
    assert.equal((await guardar(pediatria, filaPediatricaId, 0, cambios, consulta.cookie)).estado, 403)

    const borrador = await guardar(pediatria, filaPediatricaId, 0, cambios, registrador.cookie)
    assert.equal(borrador.estado, 200)
    const { version, guardado_en: guardadoEn, campos } = borrador.datos.borrador
    assert.equal(version, 1)
    assert.ok(Number.isFinite(Date.parse(guardadoEn)))
    assert.deepEqual(campos, cambios)
    const [recargada] = await pendientes(pediatria, consulta.cookie)
    assert.deepEqual(recargada.celdas, celdas)
    assert.deepEqual(recargada.borrador, borrador.datos.borrador)

    const parcialAdultos = { 'FECHA CONTROL POR CIRUGIA CARDIOVASCULAR': '', TELEFONO: '003012345678' }
    const guardadoAdultos = await guardar(adultos, filaAdultaId, 0, parcialAdultos)
    assert.equal(guardadoAdultos.estado, 200)
    assert.deepEqual(guardadoAdultos.datos.borrador.campos, parcialAdultos)
    assert.deepEqual((await pendientes(adultos))[0].borrador, guardadoAdultos.datos.borrador)

    const evento = await una(pool, "SELECT detalles FROM eventos_seguridad WHERE evento='borrador_revision_guardado' AND usuario_id=? ORDER BY id DESC LIMIT 1",
      [registrador.id])
    assert.deepEqual(evento?.detalles, { version: 1 })
  })

  await t.test('un borrador obsoleto o simultáneo queda en conflicto, sin sobrescribir el último guardado', async () => {
    const obsoleto = await guardar(pediatria, filaPediatricaId, 0, { SEXO: 'No informado' })
    assert.equal(obsoleto.estado, 409)
    assert.equal(obsoleto.datos.error.codigo, 'BORRADOR_DESACTUALIZADO')
    const resultados = await Promise.all([
      guardar(pediatria, filaPediatricaId, 1, { IDENTIFICACIÓN: '001234' }),
      guardar(pediatria, filaPediatricaId, 1, { IDENTIFICACIÓN: '005678' }),
    ])
    assert.deepEqual(resultados.map(({ estado }) => estado).sort(), [200, 409])
    const ultimo = resultados.find(({ estado }) => estado === 200).datos.borrador
    assert.equal(ultimo.version, 2)
    assert.equal(Object.keys(ultimo.campos).length, 1)
    assert.deepEqual((await pendientes(pediatria))[0].borrador, ultimo)
  })

  await t.test('rechaza cambios fuera de los campos permitidos y filas fuera de la revisión', async () => {
    for (const cuerpo of [
      { version: 1, campos: { NUMERO: '3' } },
      { version: 1, campos: { IDENTIFICACIÓN: 123 } },
      { version: 1, campos: {}, estado: 'importado' },
      { version: -1, campos: {} },
    ]) assert.equal((await pedir(adultos + '/' + filaAdultaId, cuerpo, { method: 'PATCH' })).estado, 400)

    for (const [ruta, id] of [
      [pediatria, creado.datos.filas[0].id], [pediatria, filaArchivoId], [adultos, filaEnOtroEstadoId],
      [adultos, filaExternaId], [adultos, filaPediatricaId], [pediatria, filaAdultaId],
    ]) assert.equal((await guardar(ruta, id, 0, { SEXO: 'No informado' })).estado, 404)
    assert.deepEqual(await snapshot(filaPediatricaId), originalPediatrica)
    assert.deepEqual(await snapshot(filaAdultaId), originalAdulta)
    assert.deepEqual(await conteo(), pacientesAntes)
  })

  const procedimiento = await una(pool, `SELECT o.id, o.valor FROM opciones_lista o
    JOIN categorias_lista c ON c.id = o.categoria_id
    WHERE c.codigo = 'PROCEDIMIENTOS_ADULTO' AND o.valor = 'Reemplazo valvular aórtico' AND o.activo = 1`)
  assert.ok(procedimiento)
  const campoProcedimiento = 'PROCEDIMIENTO  QUIRURGICO REALIZADO 1'
  const identificacionAdulto = '64' + Date.now()
  const nombreVerificado = 'Paciente ficticio verificado'
  const filaVerificada = {
    'NOMBRE DEL PACIENTE': nombreVerificado,
    IDENTIFICACIÓN: identificacionAdulto,
    'FECHA DE NACIMIENTO': '1988-09-23',
    'FECHA DE CIRUGIA': '2023-08-07',
    [campoProcedimiento]: procedimiento.valor,
  }
  const sembrarAdulta = (numeroFila, celdas, idLote = loteAdulto) =>
    guardarFila(idLote, numeroFila, { ...registroAdulto, celdas })
  const registrar = (id, version, sesion = cookie) =>
    pedir(`${adultos}/${id}/registrar`, { version, verificada: true }, { sesion })
  const pacientesConDocumento = async (documento) =>
    (await una(pool, 'SELECT COUNT(*) n FROM pacientes_adultos WHERE identificacion=?', [documento])).n
  const fichasDelPanel = async (incluirFechas = true) => {
    const parametros = new URLSearchParams({ busqueda: identificacionAdulto })
    if (incluirFechas) parametros.set('incluirFechas', '1')
    const resultado = await pedir(`/pacientes-adultos?${parametros}`, undefined, { method: 'GET' })
    assert.equal(resultado.estado, 200)
    return resultado.datos
  }
  const totalDelTablero = async () => {
    const resultado = await pedir('/indicadores/adultos?desde=2023-08-07&hasta=2024-03-06', undefined, { method: 'GET' })
    assert.equal(resultado.estado, 200)
    return resultado.datos.resumen.total_cirugias
  }

  await t.test('muestra ambos motivos de fechas invertidas y recalcula los motivos al guardar el borrador', async () => {
    const id = await sembrarAdulta(56, {
      ...filaVerificada,
      IDENTIFICACIÓN: '',
      'FECHA DE NACIMIENTO': '2023-08-08',
      [campoProcedimiento]: '',
    })
    const inicial = await snapshot(id)
    const pendiente = () => pendientes(adultos).then((filas) => filas.find((fila) => fila.id === id))
    const { version, campos } = (await pendiente()).validacion_revision
    assert.equal(version, 0)
    assert.match(campos['FECHA DE CIRUGIA'], /cirugía figura antes del nacimiento/)
    assert.equal(campos['FECHA DE CIRUGIA'], campos['FECHA DE NACIMIENTO'])
    assert.ok(campos.IDENTIFICACIÓN)
    assert.ok(campos[campoProcedimiento])

    const documento = '66' + Date.now()
    const cambiosVerificados = {
      IDENTIFICACIÓN: documento,
      'FECHA DE NACIMIENTO': filaVerificada['FECHA DE NACIMIENTO'],
      [campoProcedimiento]: procedimiento.valor,
    }
    const guardado = await guardar(adultos, id, 0, cambiosVerificados)
    assert.equal(guardado.estado, 200)
    const actualizada = await pendiente()
    assert.deepEqual(actualizada.validacion_revision, { version: 1, campos: {} })
    assert.deepEqual(actualizada.borrador.campos, cambiosVerificados)
    assert.deepEqual(actualizada.errores, ['Revise la fila.'])
    assert.deepEqual(await snapshot(id), inicial)
    assert.equal(await pacientesConDocumento(documento), 0)
  })

  await t.test('requiere permiso de administración, confirmación explícita y la versión vigente', async () => {
    const id = await sembrarAdulta(31, filaVerificada)
    assert.equal((await registrar(id, 0, null)).estado, 401)
    for (const rol of ['consulta', 'registrador']) {
      const usuario = await sesionDe(rol)
      assert.equal((await registrar(id, 0, usuario.cookie)).estado, 403)
    }
    for (const cuerpo of [{ version: 0 }, { version: 0, verificada: false }, { version: 0, verificada: true, paciente: {} }]) {
      assert.equal((await pedir(`${adultos}/${id}/registrar`, cuerpo)).estado, 400)
    }
    const externo = await sembrarAdulta(32, filaVerificada, otroLote)
    assert.equal((await registrar(externo, 0)).estado, 404)

    const resultado = await guardar(adultos, id, 0, { 'TALLA (Cm)': '104' })
    assert.equal(resultado.estado, 200)
    const obsoleto = await registrar(id, 0)
    assert.equal(obsoleto.estado, 409)
    assert.equal(obsoleto.datos.error.codigo, 'BORRADOR_DESACTUALIZADO')
    assert.equal(await pacientesConDocumento(identificacionAdulto), 0)
    assert.equal((await snapshot(id)).estado, 'con_errores')
  })

  await t.test('registra una sola vez con las correcciones guardadas y conserva el origen', async () => {
    const totalAntes = await totalDelTablero()
    assert.deepEqual(await fichasDelPanel(), [])
    const id = await sembrarAdulta(33, {
      ...filaVerificada,
      'NOMBRE DEL PACIENTE': 'Paciente ficticio por verificar',
      [campoProcedimiento]: '',
    })
    const anterior = await snapshot(id)
    const borrador = await guardar(adultos, id, 0, {
      'NOMBRE DEL PACIENTE': nombreVerificado,
      [campoProcedimiento]: procedimiento.valor,
      'TALLA (Cm)': '104',
    })
    assert.equal(borrador.estado, 200)
    const respuestas = await Promise.all([registrar(id, 1), registrar(id, 1), registrar(id, 1)])
    assert.deepEqual(respuestas.map(({ estado }) => estado).sort(), [200, 200, 201], JSON.stringify(respuestas))
    const { paciente_id: pacienteId, episodio_id: episodioId } = respuestas[0].datos
    assert.ok(pacienteId && episodioId)
    for (const respuesta of respuestas) {
      assert.equal(respuesta.datos.paciente_id, pacienteId)
      assert.equal(respuesta.datos.episodio_id, episodioId)
    }
    const registrada = await snapshot(id)
    assert.equal(registrada.estado, 'importado')
    assert.equal(registrada.paciente_id, null)
    assert.deepEqual(registrada.datos_originales, anterior.datos_originales)
    assert.deepEqual((await una(pool, 'SELECT revision_borrador FROM importaciones_filas WHERE id=?', [id])).revision_borrador,
      borrador.datos.borrador)
    assert.ok((await pendientes(adultos)).every((fila) => fila.id !== id))
    assert.equal(await pacientesConDocumento(identificacionAdulto), 1)
    assert.deepEqual(await una(pool, `SELECT nombre_completo, talla_cm, peso_kg, telefono, origen FROM pacientes_adultos WHERE id=?`, [pacienteId]), {
      nombre_completo: nombreVerificado, talla_cm: 104, peso_kg: null, telefono: null, origen: 'importado',
    })
    assert.deepEqual(await una(pool, `SELECT e.paciente_id, c.fecha_cirugia, p.procedimiento_id
      FROM episodios_adultos e JOIN cirugias_adultos c ON c.episodio_id = e.id
      JOIN cirugias_adultos_procedimientos p ON p.cirugia_id = c.id WHERE e.id=?`, [episodioId]), {
      paciente_id: pacienteId, fecha_cirugia: '2023-08-07', procedimiento_id: procedimiento.id,
    })
    const fichas = await fichasDelPanel()
    assert.equal(fichas.length, 1)
    assert.equal(fichas[0].paciente_id, pacienteId)
    assert.deepEqual(fichas[0].fechas_cirugia, [filaVerificada['FECHA DE CIRUGIA']])
    assert.equal(await totalDelTablero(), totalAntes + 1)
  })

  await t.test('advierte que el documento corresponde a otra identidad y no registra la fila', async () => {
    const id = await sembrarAdulta(57, {
      ...filaVerificada,
      'NOMBRE DEL PACIENTE': '',
      'FECHA DE CIRUGIA': '2023-08-09',
    })
    const anterior = await snapshot(id)
    const guardado = await guardar(adultos, id, 0, { 'NOMBRE DEL PACIENTE': 'Otra identidad de prueba' })
    assert.equal(guardado.estado, 200)
    const { validacion_revision: validacion, borrador } = (await pendientes(adultos)).find((fila) => fila.id === id)
    assert.equal(validacion.version, borrador.version)
    assert.equal(validacion.version, 1)
    assert.match(validacion.campos.IDENTIFICACIÓN, /otro nombre/)
    assert.match(validacion.campos['NOMBRE DEL PACIENTE'], /difiere/)
    assert.ok(!Object.values(validacion.campos).some((motivo) => motivo.includes(nombreVerificado)))

    const resultado = await registrar(id, 1)
    assert.equal(resultado.estado, 409)
    assert.equal(resultado.datos.error.codigo, 'IDENTIDAD_ADULTO_AMBIGUA')
    assert.deepEqual(await snapshot(id), anterior)
    assert.equal(await pacientesConDocumento(identificacionAdulto), 1)
  })

  await t.test('rechaza datos sin confirmar, identidad contradictoria o cirugía ya registrada', async () => {
    const otroDocumento = '65' + Date.now()
    const ejemplos = [
      { celdas: { IDENTIFICACIÓN: otroDocumento, 'FECHA DE CIRUGIA': '' }, estados: [400, 422] },
      { celdas: { IDENTIFICACIÓN: otroDocumento, [campoProcedimiento]: '' }, estados: [400, 422] },
      { celdas: { IDENTIFICACIÓN: otroDocumento, [campoProcedimiento]: 'Procedimiento ficticio fuera del catálogo' }, estados: [400, 422] },
      { celdas: { IDENTIFICACIÓN: otroDocumento, 'FECHA DE CIRUGIA': '1987-08-07' }, estados: [400, 422] },
      { celdas: { IDENTIFICACIÓN: otroDocumento, 'FECHA DE NACIMIENTO': '2007-08-07' }, estados: [400, 422] },
      { celdas: { 'NOMBRE DEL PACIENTE': 'Otra persona ficticia' }, estados: [409] },
      { celdas: {}, estados: [409] },
    ]
    for (const [indice, { celdas, estados }] of ejemplos.entries()) {
      const id = await sembrarAdulta(34 + indice, { ...filaVerificada, ...celdas })
      const antes = await snapshot(id)
      const intento = await registrar(id, 0)
      assert.ok(estados.includes(intento.estado), JSON.stringify(intento))
      assert.deepEqual(await snapshot(id), antes)
      assert.ok((await pendientes(adultos)).some((fila) => fila.id === id))
    }
    assert.equal(await pacientesConDocumento(otroDocumento), 0)
    assert.equal(await pacientesConDocumento(identificacionAdulto), 1)
  })

  await t.test('agrega una intervención con fecha distinta a la ficha existente', async () => {
    const existente = await una(pool, 'SELECT id FROM pacientes_adultos WHERE identificacion=?', [identificacionAdulto])
    const totalAntes = await totalDelTablero()
    const cirugiaNueva = '2024-03-06'
    const id = await sembrarAdulta(41, { ...filaVerificada, 'FECHA DE CIRUGIA': cirugiaNueva })
    const registro = await registrar(id, 0)
    assert.equal(registro.estado, 201, JSON.stringify(registro))
    assert.equal(registro.datos.paciente_id, existente.id)
    assert.equal(await pacientesConDocumento(identificacionAdulto), 1)
    assert.equal((await una(pool, 'SELECT COUNT(*) n FROM episodios_adultos WHERE paciente_id=?', [existente.id])).n, 2)
    assert.equal((await una(pool, 'SELECT fecha_cirugia FROM cirugias_adultos WHERE episodio_id=?', [registro.datos.episodio_id])).fecha_cirugia,
      cirugiaNueva)
    assert.ok((await pendientes(adultos)).every((fila) => fila.id !== id))
    const fichas = await fichasDelPanel()
    assert.equal(fichas.length, 1)
    assert.equal(fichas[0].paciente_id, existente.id)
    assert.deepEqual(fichas[0].fechas_cirugia.toSorted(), [filaVerificada['FECHA DE CIRUGIA'], cirugiaNueva])
    assert.equal(await totalDelTablero(), totalAntes + 1)
  })

  await t.test('excluye fechas vacías y fichas archivadas del conteo de cirugías', async () => {
    const [ficha] = await fichasDelPanel()
    const totalAntes = await totalDelTablero()
    const ruta = `/pacientes-adultos/${ficha.paciente_id}`
    const episodio = await pedir(`${ruta}/episodios`, {})
    assert.equal(episodio.estado, 201)
    const guardada = await pedir(`${ruta}/episodios/${episodio.datos.id}/cirugia`, { fecha_cirugia: null }, { method: 'PUT' })
    assert.equal(guardada.estado, 200)

    const [conFechas] = await fichasDelPanel()
    assert.deepEqual(conFechas.fechas_cirugia.toSorted(), ficha.fechas_cirugia.toSorted())
    const [sinFechas] = await fichasDelPanel(false)
    assert.equal(sinFechas.fecha_cirugia, null)
    assert.equal(Object.hasOwn(sinFechas, 'fechas_cirugia'), false)
    assert.equal(await totalDelTablero(), totalAntes)

    const cambiarArchivo = (eliminado) => pedir(`${ruta}/eliminado`, { eliminado }, { method: 'PUT' })
    assert.equal((await cambiarArchivo(true)).estado, 200)
    try {
      assert.deepEqual(await fichasDelPanel(), [])
      assert.equal(await totalDelTablero(), totalAntes - ficha.fechas_cirugia.length)
    } finally {
      assert.equal((await cambiarArchivo(false)).estado, 200)
    }
  })

  await t.test('serializa dos filas que señalan la misma identidad y cirugía', async () => {
    const documento = '66' + Date.now()
    const celdas = { ...filaVerificada, IDENTIFICACIÓN: documento }
    const ids = [await sembrarAdulta(42, celdas), await sembrarAdulta(43, celdas)]
    const resultados = await Promise.all(ids.map((id) => registrar(id, 0)))
    assert.deepEqual(resultados.map(({ estado }) => estado).sort(), [201, 409], JSON.stringify(resultados))
    const aprobada = resultados.find(({ estado }) => estado === 201)
    assert.equal(await pacientesConDocumento(documento), 1)
    assert.equal((await una(pool, 'SELECT COUNT(*) n FROM episodios_adultos WHERE paciente_id=?', [aprobada.datos.paciente_id])).n, 1)
    const filas = await pendientes(adultos)
    assert.equal(filas.filter((fila) => ids.includes(fila.id)).length, 1)
  })

  const confirmarExistente = (id, version, sesion = cookie) =>
    pedir(`${adultos}/${id}/confirmar-existente`, { version, verificada: true }, { sesion })
  const campoProcedimiento2 = 'PROCEDIMIENTO  QUIRURGICO REALIZADO 2'
  const cirugiaExacta = {
    ...filaVerificada,
    IDENTIFICACIÓN: '67' + Date.now(),
    [campoProcedimiento2]: 'Otro: Procedimiento adicional ficticio confirmado',
  }
  const semillaExistente = await sembrarAdulta(44, cirugiaExacta)
  const registroExistente = await registrar(semillaExistente, 0)
  assert.equal(registroExistente.estado, 201, JSON.stringify(registroExistente))
  const { paciente_id: pacienteExistente, episodio_id: episodioExistente } = registroExistente.datos
  const auditoriaClinica = () => una(pool, 'SELECT COUNT(*) n, MAX(id) ultimo FROM auditoria')

  await t.test('reconoce la cirugía exacta con el conjunto de procedimientos, preservando la ficha clínica', async () => {
    const id = await sembrarAdulta(45, {
      ...cirugiaExacta,
      'NOMBRE DEL PACIENTE': 'Nombre ficticio pendiente de verificar',
      [campoProcedimiento]: cirugiaExacta[campoProcedimiento2],
      [campoProcedimiento2]: procedimiento.valor,
      'TALLA (Cm)': 'incorrecta',
      'FECHA DE SALIDA': 'fecha opcional sin verificar',
    })
    const anterior = await snapshot(id)
    const cambios = await guardar(adultos, id, 0, { 'NOMBRE DEL PACIENTE': nombreVerificado, TELEFONO: '1234' })
    assert.equal(cambios.estado, 200)

    assert.equal((await confirmarExistente(id, 1, null)).estado, 401)
    for (const rol of ['consulta', 'registrador']) {
      const usuario = await sesionDe(rol)
      assert.equal((await confirmarExistente(id, 1, usuario.cookie)).estado, 403)
    }
    const sinVerificar = await pedir(`${adultos}/${id}/confirmar-existente`, { version: 1, verificada: false })
    assert.equal(sinVerificar.estado, 400)
    const obsoleta = await confirmarExistente(id, 0)
    assert.equal(obsoleta.estado, 409)
    assert.equal(obsoleta.datos.error.codigo, 'BORRADOR_DESACTUALIZADO')
    assert.deepEqual(await snapshot(id), anterior)

    const fichaAntes = await una(pool, 'SELECT * FROM pacientes_adultos WHERE id=?', [pacienteExistente])
    const auditoriaAntes = await auditoriaClinica()
    const resultados = await Promise.all([confirmarExistente(id, 1), confirmarExistente(id, 1)])
    for (const resultado of [...resultados, await confirmarExistente(id, 1)]) {
      assert.equal(resultado.estado, 200, JSON.stringify(resultado))
      assert.deepEqual(resultado.datos, { paciente_id: pacienteExistente, episodio_id: episodioExistente })
    }

    const reconocida = await snapshot(id)
    assert.equal(reconocida.estado, 'descartado')
    assert.equal(reconocida.paciente_id, null)
    assert.deepEqual(reconocida.datos_originales, anterior.datos_originales)
    assert.deepEqual(reconocida.errores, anterior.errores)
    assert.deepEqual((await una(pool, 'SELECT revision_borrador FROM importaciones_filas WHERE id=?', [id])).revision_borrador,
      cambios.datos.borrador)
    const vinculo = reconocida.datos_normalizados.registro_adulto
    assert.equal(vinculo.modo, 'existente')
    assert.equal(vinculo.paciente_id, pacienteExistente)
    assert.equal(vinculo.episodio_id, episodioExistente)
    assert.equal(vinculo.version, 1)
    const auditoriaVinculo = await una(pool, `SELECT COUNT(*) n FROM eventos_seguridad
      WHERE evento = 'fila_revision_adulto_confirmada_existente' AND recurso = ?`, [`/api${adultos}/${id}/confirmar-existente`])
    assert.equal(auditoriaVinculo.n, 1)
    assert.equal((await registrar(id, 1)).estado, 409)
    assert.deepEqual(await auditoriaClinica(), auditoriaAntes)
    assert.deepEqual(await una(pool, 'SELECT * FROM pacientes_adultos WHERE id=?', [pacienteExistente]), fichaAntes)
    assert.equal(await pacientesConDocumento(cirugiaExacta.IDENTIFICACIÓN), 1)
    assert.equal((await una(pool, 'SELECT COUNT(*) n FROM episodios_adultos WHERE paciente_id=?', [pacienteExistente])).n, 1)
    assert.ok((await pendientes(adultos)).every((fila) => fila.id !== id))
  })

  await t.test('deja pendientes las filas sin coincidencia comprobable', async () => {
    const ejemplos = [
      [{ 'NOMBRE DEL PACIENTE': 'Otra persona ficticia' }, 409, 'IDENTIDAD_ADULTO_AMBIGUA'],
      [{ 'FECHA DE NACIMIENTO': '1987-08-07' }, 409, 'IDENTIDAD_ADULTO_AMBIGUA'],
      [{ IDENTIFICACIÓN: '68' + Date.now() }, 409, 'CIRUGIA_ADULTO_NO_ENCONTRADA'],
      [{ 'FECHA DE CIRUGIA': '2022-08-07' }, 409, 'CIRUGIA_ADULTO_NO_ENCONTRADA'],
      [{ 'FECHA DE CIRUGIA': '' }, 400, 'VALIDACION'],
      [{ [campoProcedimiento]: '', [campoProcedimiento2]: '' }, 400, 'VALIDACION'],
      [{ [campoProcedimiento2]: '' }, 409, 'PROCEDIMIENTOS_ADULTO_DISTINTOS'],
      [{ [campoProcedimiento2]: 'Reemplazo valvular mitral' }, 409, 'PROCEDIMIENTOS_ADULTO_DISTINTOS'],
      [{ [campoProcedimiento2]: 'Otro: Procedimiento ficticio diferente' }, 409, 'PROCEDIMIENTOS_ADULTO_DISTINTOS'],
    ]
    const auditoriaAntes = await auditoriaClinica()
    const conteoAntes = await conteo()
    for (const [indice, [celdas, estado, codigo]] of ejemplos.entries()) {
      const id = await sembrarAdulta(46 + indice, { ...cirugiaExacta, ...celdas })
      const anterior = await snapshot(id)
      const respuesta = await confirmarExistente(id, 0)
      assert.equal(respuesta.estado, estado, JSON.stringify(respuesta))
      assert.equal(respuesta.datos.error.codigo, codigo)
      assert.deepEqual(await snapshot(id), anterior)
      assert.ok((await pendientes(adultos)).some((fila) => fila.id === id))
    }
    assert.deepEqual(await conteo(), conteoAntes)
    assert.deepEqual(await auditoriaClinica(), auditoriaAntes)
  })

  await t.test('rehúsa archivar la fila cuando la ficha está eliminada o la fecha es ambigua', async () => {
    const id = await sembrarAdulta(55, cirugiaExacta)
    const anterior = await snapshot(id)
    await pool.query('UPDATE pacientes_adultos SET eliminado = 1 WHERE id=?', [pacienteExistente])
    try {
      const archivada = await confirmarExistente(id, 0)
      assert.equal(archivada.estado, 409, JSON.stringify(archivada))
      assert.equal(archivada.datos.error.codigo, 'FICHA_ADULTO_ARCHIVADA')
      assert.deepEqual(await snapshot(id), anterior)
    } finally {
      await pool.query('UPDATE pacientes_adultos SET eliminado = 0 WHERE id=?', [pacienteExistente])
    }

    const rutaFicha = `/pacientes-adultos/${pacienteExistente}`
    const nueva = await pedir(`${rutaFicha}/episodios`, {})
    assert.equal(nueva.estado, 201)
    const escrita = await pedir(`${rutaFicha}/episodios/${nueva.datos.id}/cirugia`, {
      fecha_cirugia: cirugiaExacta['FECHA DE CIRUGIA'],
      procedimiento_ids: [procedimiento.id],
    }, { method: 'PUT' })
    assert.equal(escrita.estado, 200, JSON.stringify(escrita))
    const auditoriaAntes = await auditoriaClinica()
    const ambigua = await confirmarExistente(id, 0)
    assert.equal(ambigua.estado, 409, JSON.stringify(ambigua))
    assert.equal(ambigua.datos.error.codigo, 'EPISODIO_ADULTO_AMBIGUO')
    assert.deepEqual(await snapshot(id), anterior)
    assert.deepEqual(await auditoriaClinica(), auditoriaAntes)
    assert.ok((await pendientes(adultos)).some((fila) => fila.id === id))
  })

  await t.test('Pediatría guarda avances, registra correcciones verificadas y vincula coincidencias sin duplicar', async () => {
    const opcion = await una(pool, `SELECT o.valor FROM opciones_lista o JOIN categorias_lista c ON c.id=o.categoria_id
      WHERE c.codigo='PROCEDIMIENTOS' AND o.activo=1 AND o.valor='Cierre de ductus arterioso persistente'`)
    assert.ok(opcion)
    const documento = '67' + Date.now()
    const fuente = {
      'NOMBRE DEL PACIENTE': 'Pediatría caso ficticio', IDENTIFICACIÓN: documento,
      'FECHA DE CIRUGIA': '2025-11-15', TELEFONO: '3000123456',
      'PROCEDIMIENTO  QUIRURGICO REALIZADO 1': opcion.valor,
      DIAGNOSTICO: 'Persistencia del conducto arterioso (PCA)', 'TIPO DE VALVULOPATIA': 'Dato de origen sin correspondencia',
      'FACTORES DE RIESGO 1': 'Ninguno', 'FACTOR DE RIESGO 2': 'Ninguno',
      'CAUSA DE REINGRESO': 'N/A', 'FECHA DE REINGRESO': 'N/A',
      'CONDICIÓN EN QUE SALE EL PACIENTE': 'Muerte', 'TERAPIA DE REHABILITACION CARDIACA': 'N/A',
    }
    const fila = await guardarFila(lotePediatrico, 27, fuente)
    const enviar = (accion, id, version, sesion = cookie) =>
      pedir(`${pediatria}/${id}/${accion}`, { version, verificada: true }, { sesion })
    const cantidad = async () => (await una(pool, 'SELECT COUNT(*) n FROM pacientes WHERE identificacion=?', [documento])).n
    assert.equal(await cantidad(), 0)
    assert.equal((await enviar('registrar', fila, 0)).estado, 400)
    assert.ok((await pendientes(pediatria)).find(({ id }) => id === fila).validacion_revision.campos['FECHA DE NACIMIENTO'])

    const cambio = { 'FECHA DE NACIMIENTO': '2020-01-01' }
    assert.equal((await guardar(pediatria, fila, 0, cambio)).estado, 200)
    const actual = (await pendientes(pediatria)).find(({ id }) => id === fila)
    assert.deepEqual(actual.validacion_revision, { version: 1, campos: {} })
    const registrador = await sesionDe('registrador')
    assert.equal((await enviar('registrar', fila, 1, registrador.cookie)).estado, 403)
    assert.equal((await enviar('registrar', fila, 0)).estado, 409)
    const respuestas = await Promise.all([enviar('registrar', fila, 1), enviar('registrar', fila, 1)])
    assert.deepEqual(respuestas.map(({ estado }) => estado).sort(), [200, 201], JSON.stringify(respuestas))
    const pacienteId = respuestas[0].datos.paciente_id
    assert.equal(respuestas[1].datos.paciente_id, pacienteId)
    assert.equal(await cantidad(), 1)
    assert.ok(!(await pendientes(pediatria)).some(({ id }) => id === fila))
    const guardada = await snapshot(fila)
    assert.equal(guardada.estado, 'importado')
    assert.deepEqual(guardada.datos_originales, fuente)
    assert.equal((await una(pool, 'SELECT no_aplica FROM seguimientos WHERE paciente_id=?', [pacienteId])).no_aplica, 1)
    const diagnostico = await una(pool, `SELECT v.codigo AS valvulopatia, o.valor FROM diagnosticos d JOIN opciones_lista o ON o.id=d.diagnostico_id
      LEFT JOIN opciones_lista v ON v.id=d.valvulopatia_id WHERE d.paciente_id=?`, [pacienteId])
    assert.deepEqual(diagnostico, { valvulopatia: 'NA', valor: fuente.DIAGNOSTICO })
    const [riesgos] = await pool.query(`SELECT o.codigo FROM diagnosticos d JOIN diagnosticos_riesgos r ON r.diagnostico_id=d.id
      JOIN opciones_lista o ON o.id=r.riesgo_id WHERE d.paciente_id=?`, [pacienteId])
    assert.deepEqual(riesgos, [{ codigo: 'NINGUNO' }])

    const repetida = await guardarFila(lotePediatrico, 30, { ...fuente, ...cambio })
    assert.equal((await enviar('registrar', repetida, 0)).estado, 400)
    const vinculada = await enviar('confirmar-existente', repetida, 0)
    assert.equal(vinculada.estado, 200, JSON.stringify(vinculada))
    assert.equal(vinculada.datos.paciente_id, pacienteId)
    assert.equal((await enviar('confirmar-existente', repetida, 0)).estado, 200)
    assert.equal((await snapshot(repetida)).estado, 'descartado')
    assert.ok(!(await pendientes(pediatria)).some(({ id }) => id === repetida))
    assert.equal(await cantidad(), 1)

    const porVerificar = await guardarFila(lotePediatrico, 31, {
      ...fuente, ...cambio, IDENTIFICACIÓN: documento + '1', DIAGNOSTICO: 'Valvulopatías',
      'TIPO DE VALVULOPATIA': '', 'FACTOR DE RIESGO 2': 'Hipertensión pulmonar',
    })
    const camposPendientes = (await pendientes(pediatria)).find(({ id }) => id === porVerificar).validacion_revision.campos
    assert.ok(camposPendientes['TIPO DE VALVULOPATIA'])
    assert.ok(camposPendientes['FACTOR DE RIESGO 2'])

    const incompleta = await guardarFila(lotePediatrico, 37, { 'DIAS DE ESTANCIA EN UCI': 2 })
    assert.equal((await enviar('registrar', incompleta, 0)).estado, 400)
    const porRevisar = (await pendientes(pediatria)).find(({ id }) => id === incompleta)
    for (const campo of ['IDENTIFICACIÓN', 'NOMBRE DEL PACIENTE', 'FECHA DE NACIMIENTO', 'FECHA DE CIRUGIA']) {
      assert.ok(porRevisar.validacion_revision.campos[campo], campo)
    }
  })

  await t.test('elimina solo filas pendientes confirmadas con permiso y deja un único rastro al reintentar', async () => {
    const registrador = await sesionDe('registrador')
    const adminAntiguo = await sesionDe('administrador')
    await pool.query('UPDATE sesiones SET mfa_verificada_en = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 11 MINUTE) WHERE usuario_id = ?', [adminAntiguo.id])
    const antes = await conteo()
    const filaSinIdentidad = { 'DIAS DE ESTANCIA EN UCI': 2 }
    const ped = await guardarFila(lotePediatrico, 41, filaSinIdentidad)
    const adu = await guardarFila(loteAdulto, 62, { ...registroAdulto, celdas: {} })
    const enviar = async (ruta, id, cuerpo, sesion = cookie) => {
      const respuesta = await fetch(`${base}${ruta}/${id}/eliminar`, {
        method: 'POST',
        headers: { Cookie: sesion ?? '', 'Content-Type': 'application/json', 'X-Cardio-Request': '1' },
        body: JSON.stringify(cuerpo),
      })
      return { estado: respuesta.status, datos: respuesta.status === 204 ? null : await respuesta.json() }
    }
    const respaldoPediatrico = await snapshot(ped)
    const respaldoAdulto = await snapshot(adu)
    const { estado, datos: borrador } = await guardar(pediatria, ped, 0, { 'NOMBRE DEL PACIENTE': 'Borrador ficticio' })
    assert.equal(estado, 200)
    const versionConfirmada = { version: 1, confirmada: true }
    assert.equal((await enviar(pediatria, ped, versionConfirmada, null)).estado, 401)
    assert.equal((await enviar(pediatria, ped, versionConfirmada, registrador.cookie)).estado, 403)
    assert.equal((await enviar(pediatria, ped, versionConfirmada, adminAntiguo.cookie)).datos.error.codigo, 'REAUTENTICACION_REQUERIDA')
    assert.equal((await enviar(pediatria, ped, { version: 1, confirmada: false })).estado, 400)
    assert.equal((await enviar(pediatria, ped, { version: 0, confirmada: true })).datos.error.codigo, 'BORRADOR_DESACTUALIZADO')
    assert.equal((await enviar(adultos, ped, versionConfirmada)).estado, 404)
    assert.equal((await enviar(pediatria, aplicado.datos.paciente_id, versionConfirmada)).estado, 404)
    assert.equal((await snapshot(ped)).estado, 'con_errores')

    const intentos = await Promise.all([enviar(pediatria, ped, versionConfirmada), enviar(pediatria, ped, versionConfirmada)])
    assert.deepEqual(intentos.map(({ estado }) => estado), [204, 204], JSON.stringify(intentos))
    assert.equal((await enviar(adultos, adu, { version: 0, confirmada: true })).estado, 204)
    for (const [ruta, id, respaldo, version] of [[pediatria, ped, respaldoPediatrico, 1], [adultos, adu, respaldoAdulto, 0]]) {
      const retirada = await snapshot(id)
      assert.equal(retirada.estado, 'descartado')
      assert.equal(retirada.paciente_id, null)
      assert.deepEqual(retirada.datos_originales, respaldo.datos_originales)
      assert.deepEqual(retirada.errores, respaldo.errores)
      assert.equal(retirada.datos_normalizados.revision_eliminada.version, version)
      assert.ok(Number.isFinite(Date.parse(retirada.datos_normalizados.revision_eliminada.eliminada_en)))
      assert.ok(!(await pendientes(ruta)).some((fila) => fila.id === id))
      const recurso = `/api${ruta}/${id}/eliminar`
      assert.equal((await una(pool, "SELECT COUNT(*) n FROM eventos_seguridad WHERE evento='fila_revision_eliminada' AND recurso=?", [recurso])).n, 1)
    }
    const relectura = await una(pool, 'SELECT revision_borrador FROM importaciones_filas WHERE id = ?', [ped])
    assert.deepEqual(relectura.revision_borrador, borrador.borrador)

    const vinculada = await una(pool, `SELECT id FROM importaciones_filas WHERE lote_id = ? AND estado = 'descartado'
      AND JSON_EXTRACT(datos_normalizados, '$.registro_pediatrico') IS NOT NULL`, [lotePediatrico])
    assert.equal((await enviar(pediatria, vinculada.id, { version: 0, confirmada: true })).datos.error.codigo, 'FILA_NO_PENDIENTE')
    assert.deepEqual(await conteo(), antes)
  })
})
