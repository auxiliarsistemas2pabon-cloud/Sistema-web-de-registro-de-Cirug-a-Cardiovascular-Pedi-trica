// Pruebas de integración de la API. Requieren el servidor en marcha (npm run server) y MySQL disponible.
// Ejecutar: npm run test:api  (usa INITIAL_ADMIN_EMAIL / INITIAL_ADMIN_PASSWORD del .env)
import 'dotenv/config'
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import * as OTPAuth from 'otpauth'

const BASE = process.env.API_URL || `http://localhost:${process.env.PORT || 3001}`
const sufijo = Date.now().toString().slice(-8)

async function api(metodo, ruta, { token, cuerpo } = {}) {
  const res = await fetch(`${BASE}/api${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', 'X-Cardio-Request': '1', ...(token ? { Cookie: token } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const texto = await res.text()
  return { estado: res.status, datos: texto ? JSON.parse(texto) : null, cookie: res.headers.getSetCookie().find((c) => !c.includes('Expires='))?.split(';')[0] }
}

async function login(email, password) {
  const r = await api('POST', '/auth/login', { cuerpo: { email, password } })
  assert.equal(r.estado, 200, JSON.stringify(r.datos))
  assert.ok(r.cookie)
  if (r.datos.paso !== 'mfa' || !process.env.TEST_MFA_SECRET) throw new Error('Use una base exclusiva de pruebas con doble factor configurado; ejecute npm run test:security:mysql.')
  const verificacion = await api('POST', '/auth/mfa/verificar', { token: r.cookie, cuerpo: { codigo: OTPAuth.TOTP.generate({ secret: process.env.TEST_MFA_SECRET }) } })
  assert.equal(verificacion.estado, 200, JSON.stringify(verificacion.datos))
  return verificacion.cookie
}

describe('API cirugía cardiovascular pediátrica', () => {
  // Se usa el administrador ficticio del entorno aislado; los permisos de los otros perfiles se
  // comprueban en seguridad-mysql.test.mjs.
  let admin, perfil
  const op = {}

  before(async () => {
    admin = await login(process.env.INITIAL_ADMIN_EMAIL, process.env.INITIAL_ADMIN_PASSWORD)
    perfil = (await api('GET', '/auth/me', { token: admin })).datos.perfil
    const todas = (await api('GET', '/listas/opciones', { token: admin })).datos
    for (const o of todas) (op[o.categoria_codigo] ??= []).push(o)
  })

  const porCodigo = (cat, codigo) => op[cat].find((o) => o.codigo === codigo).id
  const porValor = (cat, valor) => op[cat].find((o) => o.valor === valor).id

  it('exige autenticación y rechaza credenciales inválidas', async () => {
    assert.equal((await api('GET', '/pacientes')).estado, 401)
    const r = await api('POST', '/auth/login', { cuerpo: { email: 'nadie@x.co', password: 'Incorrecta123' } })
    assert.equal(r.estado, 401)
    assert.equal(r.datos.error.codigo, 'CREDENCIALES_INVALIDAS')
  })

  it('rechaza contraseñas débiles al crear usuarios', async () => {
    const r = await api('POST', '/admin/usuarios', { token: admin, cuerpo: { email: `x${sufijo}@p.local`, nombre_completo: 'X', password: 'corta' } })
    assert.equal(r.estado, 400)
    assert.ok(r.datos.error.campos.password)
  })

  it('expone permisos y protege al último administrador activo', async () => {
    assert.equal(perfil.rol, 'administrador')
    const usuarios = (await api('GET', '/admin/usuarios', { token: admin })).datos
    assert.ok(usuarios.length >= 1 && usuarios.every((u) => ['administrador', 'registrador', 'consulta'].includes(u.rol)))
    // Solo se comprueba la regla si el administrador de las pruebas es el único activo: si no, la
    // petición lo desactivaría de verdad.
    if (usuarios.filter((u) => u.activo).length === 1) {
      const r = await api('PATCH', `/admin/usuarios/${perfil.id}`, { token: admin, cuerpo: { activo: false } })
      assert.equal(r.estado, 422)
    }
  })

  it('siembra las 19 listas (16 del módulo pediátrico y 3 propias de adultos) y los códigos estables', async () => {
    assert.equal(Object.keys(op).length, 19)
    assert.ok(porCodigo('PROCEDENCIA', 'NARINO'))
    assert.ok(porCodigo('CONDICION_SALIDA', 'MUERTE'))
  })

  describe('paciente y módulos', () => {
    let id

    it('crea paciente, valida y limpia el municipio si no es Nariño', async () => {
      const malo = await api('POST', '/pacientes', { token: admin, cuerpo: { nombre_completo: 'A', identificacion: '12ab', fecha_nacimiento: '2999-01-01', peso_kg: 900 } })
      assert.equal(malo.estado, 400)
      assert.ok(malo.datos.error.campos.identificacion && malo.datos.error.campos.fecha_nacimiento && malo.datos.error.campos.peso_kg)

      const r = await api('POST', '/pacientes', {
        token: admin,
        cuerpo: { nombre_completo: `Paciente Prueba ${sufijo}`, identificacion: `9${sufijo}`, fecha_nacimiento: '2023-01-10', procedencia_id: porValor('PROCEDENCIA', 'Antioquia'), municipio_narino_id: porValor('MUNICIPIOS', 'Pasto'), sin_telefono: true, estado_modulo: 'completo' },
      })
      assert.equal(r.estado, 201, JSON.stringify(r.datos))
      id = r.datos.id
      const detalle = (await api('GET', `/pacientes/${id}`, { token: admin })).datos
      assert.equal(detalle.municipio_narino_id, null)
      assert.equal(detalle.sin_telefono, true)
      assert.equal(detalle.eliminado, false)
      // Un reingreso se registra como paciente nuevo con la misma identificación: otra ficha, otro número.
      const reingreso = await api('POST', '/pacientes', { token: admin, cuerpo: { nombre_completo: 'Reingreso', identificacion: `9${sufijo}`, fecha_nacimiento: '2023-01-10' } })
      assert.equal(reingreso.estado, 201, JSON.stringify(reingreso.datos))
      assert.notEqual(reingreso.datos.id, id)
      // Se elimina para que las pruebas siguientes (que buscan por esta identificación) vean una sola ficha.
      assert.equal((await api('PUT', `/pacientes/${reingreso.datos.id}/eliminado`, { token: admin, cuerpo: { eliminado: true } })).estado, 200)
    })

    it('Módulo 2: valvulopatía a N/A y "Ninguno" exclusivo', async () => {
      const cuerpo = { diagnostico_id: porValor('DIAGNOSTICO', 'Coartación de aorta'), valvulopatia_id: porValor('VALVULOPATIA', 'Estenosis'), rachs_id: porValor('RACHS', 'II'), riesgo_ids: [porCodigo('RIESGOS', 'NINGUNO'), porValor('RIESGOS', 'Obesidad')], estado_modulo: 'completo' }
      const malo = await api('PUT', `/pacientes/${id}/diagnostico`, { token: admin, cuerpo })
      assert.equal(malo.estado, 422)
      const ok = await api('PUT', `/pacientes/${id}/diagnostico`, { token: admin, cuerpo: { ...cuerpo, riesgo_ids: [porValor('RIESGOS', 'Obesidad')] } })
      assert.equal(ok.estado, 200, JSON.stringify(ok.datos))
      const d = (await api('GET', `/pacientes/${id}/diagnostico`, { token: admin })).datos
      assert.equal(d.valvulopatia_id, porCodigo('VALVULOPATIA', 'NA'))
      assert.deepEqual(d.riesgo_ids, [porValor('RIESGOS', 'Obesidad')])
    })

    it('Módulo 2: diagnósticos adicionales y especificación de las opciones "Otro…"', async () => {
      const otras = porValor('DIAGNOSTICO', 'Otras cardiopatías congénitas')
      const valvulopatias = porCodigo('DIAGNOSTICO', 'VALVULOPATIAS')
      const otraCondicion = porValor('RIESGOS', 'Otra condición relevante')
      const obesidad = porValor('RIESGOS', 'Obesidad')
      const base = { diagnostico_id: valvulopatias, rachs_id: porValor('RACHS', 'II'), riesgo_ids: [otraCondicion, obesidad], estado_modulo: 'completo' }
      const estenosis = porValor('VALVULOPATIA', 'Estenosis')
      const insuficiencia = porValor('VALVULOPATIA', 'Insuficiencia')
      const adicional = (diagnostico_id, especificacion = null, valvulopatia_id = null) => ({ diagnostico_id, especificacion, valvulopatia_id })
      const guardar = (cuerpo) => api('PUT', `/pacientes/${id}/diagnostico`, { token: admin, cuerpo: { ...base, ...cuerpo } })
      const leer = async () => (await api('GET', `/pacientes/${id}/diagnostico`, { token: admin })).datos
      // Los adicionales no pueden ir sin diagnóstico principal.
      assert.equal((await guardar({ diagnostico_id: null, diagnosticos_adicionales: [adicional(otras)] })).estado, 422)
      // Sí pueden repetir un diagnóstico: dos valvulopatías, cada una con su propio tipo. El tipo de un
      // diagnóstico que no es valvulopatía se descarta.
      const ok = await guardar({
        diagnostico_otro: 'no aplica: no es un "Otro…"',
        valvulopatia_id: estenosis,
        diagnosticos_adicionales: [adicional(valvulopatias, null, insuficiencia), adicional(otras, 'Síndrome de Shone', estenosis)],
        riesgo_especificaciones: { [otraCondicion]: 'Hipotiroidismo', [obesidad]: 'se descarta' },
      })
      assert.equal(ok.estado, 200, JSON.stringify(ok.datos))
      const d = await leer()
      assert.equal(d.diagnostico_otro, null)
      assert.equal(d.valvulopatia_id, estenosis)
      assert.deepEqual(d.diagnosticos_adicionales, [adicional(valvulopatias, null, insuficiencia), adicional(otras, 'Síndrome de Shone')])
      assert.deepEqual(d.riesgo_especificaciones, { [otraCondicion]: 'Hipotiroidismo' })
      // Quien no envía las especificaciones ni los adicionales (p. ej. la importación) no borra los guardados.
      await guardar({ valvulopatia_id: estenosis })
      const sinCambios = await leer()
      assert.deepEqual(sinCambios.riesgo_especificaciones, { [otraCondicion]: 'Hipotiroidismo' })
      assert.equal(sinCambios.diagnosticos_adicionales.length, 2)
      // Cada tipo es de su diagnóstico: con un principal que no es valvulopatía, el suyo queda en N/A
      // aunque un adicional sí lo sea.
      await guardar({
        diagnostico_id: otras, diagnostico_otro: 'Síndrome de Shone', valvulopatia_id: estenosis,
        diagnosticos_adicionales: [adicional(valvulopatias, null, insuficiencia)],
      })
      const final = await leer()
      assert.equal(final.valvulopatia_id, porCodigo('VALVULOPATIA', 'NA'))
      assert.deepEqual(final.diagnosticos_adicionales, [adicional(valvulopatias, null, insuficiencia)])
    })

    it('Módulo 3: fechas, CEC y procedimientos', async () => {
      const base = { fecha_cirugia: '2023-06-01', uso_cec: 'SI', tiempo_cec_min: 80, tiempo_clamp_min: 40, procedimiento_ids: [porValor('PROCEDIMIENTOS', 'Cirugía de coartación de aorta')], estado_modulo: 'completo' }
      assert.equal((await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...base, fecha_cirugia: '2022-01-01' } })).estado, 422)
      assert.equal((await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...base, tiempo_clamp_min: 200 } })).estado, 422)
      const p = porValor('PROCEDIMIENTOS', 'Otro')
      assert.equal((await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...base, procedimiento_ids: [p, p] } })).estado, 422)
      assert.equal((await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: base })).estado, 200)
      const sinCec = await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...base, uso_cec: 'NO' } })
      assert.equal(sinCec.estado, 200)
      const c = (await api('GET', `/pacientes/${id}/cirugia`, { token: admin })).datos
      assert.equal(c.tiempo_cec_min, null)
      assert.equal(c.procedimiento_ids.length, 1)
    })

    it('Módulo 3: los procedimientos adicionales van con la fecha de cirugía (sin fecha propia)', async () => {
      const base = { fecha_cirugia: '2023-06-01', procedimiento_ids: [porValor('PROCEDIMIENTOS', 'Cirugía de coartación de aorta'), porValor('PROCEDIMIENTOS', 'Otro')], estado_modulo: 'pendiente' }
      // Un segundo procedimiento ya no pide fecha propia; si llega una, se ignora y no se devuelve.
      const ok = await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...base, fecha_procedimiento_2: '2023-05-01' } })
      assert.equal(ok.estado, 200, JSON.stringify(ok.datos))
      const c = (await api('GET', `/pacientes/${id}/cirugia`, { token: admin })).datos
      assert.equal(c.procedimiento_ids.length, 2)
      assert.equal('fecha_procedimiento_2' in c, false)
      const sinP2 = await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { fecha_cirugia: '2023-06-01', procedimiento_ids: [base.procedimiento_ids[0]], estado_modulo: 'completo' } })
      assert.equal(sinP2.estado, 200, JSON.stringify(sinP2.datos))
    })

    it('Módulo 3: implante y especificación por procedimiento', async () => {
      const coartacion = porValor('PROCEDIMIENTOS', 'Cirugía de coartación de aorta')
      const otro = porValor('PROCEDIMIENTOS', 'Otro')
      const mecanico = porValor('IMPLANTE', 'Mecánico')
      const cuerpo = {
        fecha_cirugia: '2023-06-01', estado_modulo: 'completo',
        procedimientos: [
          { procedimiento_id: coartacion, implante: 'NA', tipo_implante_id: mecanico, especificacion: 'se descarta', numero_implante: 'se descarta' },
          { procedimiento_id: otro, implante: 'SI', tipo_implante_id: mecanico, especificacion: 'Plastia de arco', numero_implante: 'LOTE-123' },
        ],
      }
      assert.equal((await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { ...cuerpo, procedimientos: [{ implante: 'SI' }] } })).estado, 400)
      const ok = await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo })
      assert.equal(ok.estado, 200, JSON.stringify(ok.datos))
      const c = (await api('GET', `/pacientes/${id}/cirugia`, { token: admin })).datos
      assert.deepEqual(c.procedimientos, [
        { procedimiento_id: coartacion, especificacion: null, implante: 'NA', tipo_implante_id: null, numero_implante: null, numero_implante_no_aplica: false },
        { procedimiento_id: otro, especificacion: 'Plastia de arco', implante: 'SI', tipo_implante_id: mecanico, numero_implante: 'LOTE-123', numero_implante_no_aplica: false },
      ])
      // Con "No aplica" en el número de implante, el número escrito se descarta.
      await api('PUT', `/pacientes/${id}/cirugia`, {
        token: admin,
        cuerpo: { ...cuerpo, procedimientos: [cuerpo.procedimientos[0], { ...cuerpo.procedimientos[1], numero_implante_no_aplica: true }] },
      })
      const sinNumero = (await api('GET', `/pacientes/${id}/cirugia`, { token: admin })).datos.procedimientos[1]
      assert.equal(sinNumero.numero_implante, null)
      assert.equal(sinNumero.numero_implante_no_aplica, true)
      await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo })
      // La forma anterior (solo los ids) conserva el implante y la especificación de cada procedimiento.
      await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { fecha_cirugia: '2023-06-01', procedimiento_ids: [coartacion, otro], estado_modulo: 'completo' } })
      assert.deepEqual((await api('GET', `/pacientes/${id}/cirugia`, { token: admin })).datos.procedimientos, c.procedimientos)
      // Deja la cirugía como la esperan las pruebas siguientes: un solo procedimiento.
      await api('PUT', `/pacientes/${id}/cirugia`, { token: admin, cuerpo: { fecha_cirugia: '2023-06-01', procedimientos: [{ procedimiento_id: coartacion, implante: 'NA' }], estado_modulo: 'completo' } })
    })

    it('Módulo 5 exige Módulo 4; Muerte bloquea el Módulo 5 y se revierte', async () => {
      const seg = { fecha_control_cirugia: '2023-06-20', rehabilitacion_cardiaca: 'NO', reingreso_30_dias: 'NO', persona_recibe_llamada: 'Madre', estado_modulo: 'pendiente' }
      const antes = await api('PUT', `/pacientes/${id}/seguimiento`, { token: admin, cuerpo: seg })
      assert.equal(antes.estado, 409)
      assert.equal(antes.datos.error.codigo, 'POSTOPERATORIO_REQUERIDO')

      const pop = { unidad_pop_id: porValor('UNIDAD_POP', 'UCI Pediátrica'), horas_ventilacion_mecanica: 5, complicacion_pop_ids: [porCodigo('COMPLICACION_POP', 'NO')], fecha_salida: '2023-06-08', estado_modulo: 'completo' }
      assert.equal((await api('PUT', `/pacientes/${id}/postoperatorio`, { token: admin, cuerpo: { ...pop, fecha_salida: '2023-05-01' } })).estado, 422)
      const muerte = await api('PUT', `/pacientes/${id}/postoperatorio`, { token: admin, cuerpo: { ...pop, condicion_salida_id: porCodigo('CONDICION_SALIDA', 'MUERTE') } })
      assert.equal(muerte.estado, 200, JSON.stringify(muerte.datos))
      const s1 = (await api('GET', `/pacientes/${id}/seguimiento`, { token: admin })).datos
      assert.equal(s1.no_aplica, true)
      assert.equal(s1.estado_modulo, 'no_aplica')
      assert.equal((await api('PUT', `/pacientes/${id}/seguimiento`, { token: admin, cuerpo: seg })).estado, 422)

      await api('PUT', `/pacientes/${id}/postoperatorio`, { token: admin, cuerpo: { ...pop, condicion_salida_id: porValor('CONDICION_SALIDA', 'Estable') } })
      const s2 = (await api('GET', `/pacientes/${id}/seguimiento`, { token: admin })).datos
      assert.equal(s2.no_aplica, false)
      assert.equal(s2.estado_modulo, 'pendiente')
      const fuera = { ...seg, reingreso_30_dias: 'SI', fecha_reingreso: '2023-08-30', causa_reingreso_id: porValor('CAUSA_REINGRESO', 'Sangrado') }
      assert.equal((await api('PUT', `/pacientes/${id}/seguimiento`, { token: admin, cuerpo: fuera })).estado, 422)
      assert.equal((await api('PUT', `/pacientes/${id}/seguimiento`, { token: admin, cuerpo: seg })).estado, 200)
    })

    it('resumen calcula edad y días; el listado filtra; un eliminado sale del listado y se restaura', async () => {
      const r = (await api('GET', `/pacientes/${id}/resumen`, { token: admin })).datos
      assert.equal(r.estado_m2, 'completo')
      assert.equal(r.dias_hospitalizacion_posqx, 7)
      assert.ok(r.edad_dias > 365)
      const buscar = async (extra = '') => (await api('GET', `/pacientes?busqueda=${encodeURIComponent('prueba ' + sufijo)}${extra}`, { token: admin })).datos
      assert.equal((await buscar()).length, 1)
      assert.equal((await api('PUT', `/pacientes/${id}/eliminado`, { token: admin, cuerpo: { eliminado: true } })).estado, 200)
      // Eliminado: no aparece en el listado normal, sí al pedir los eliminados, y su ficha sigue abriendo.
      assert.equal((await buscar()).length, 0)
      assert.equal((await buscar('&eliminados=1')).length, 1)
      assert.equal((await api('GET', `/pacientes/${id}`, { token: admin })).estado, 200)
      assert.equal((await api('PUT', `/pacientes/${id}/eliminado`, { token: admin, cuerpo: { eliminado: false } })).estado, 200)
      assert.equal((await buscar()).length, 1)
    })

    it('la auditoría registra los cambios con el usuario real', async () => {
      const filas = (await api('GET', '/admin/auditoria?tabla=pacientes', { token: admin })).datos
      const propia = filas.filter((f) => f.registro_id === id)
      assert.ok(propia.some((f) => f.operacion === 'INSERT' && f.usuario_nombre === perfil.nombre_completo))
      assert.ok(propia.some((f) => f.operacion === 'UPDATE' && f.valores_anteriores && f.valores_nuevos))
    })
  })

  it('alertas e indicadores responden con la forma acordada', async () => {
    assert.ok(Array.isArray((await api('GET', '/alertas', { token: admin })).datos))
    const i = (await api('GET', '/indicadores?desde=2000-01-01&hasta=2100-01-01', { token: admin })).datos
    assert.ok(i.resumen.total_cirugias >= 1)
    for (const k of ['por_mes', 'tasas_por_mes', 'por_procedimiento', 'por_rachs', 'por_eps', 'por_procedencia',
      'por_sexo', 'por_peso', 'por_talla', 'por_superficie_corporal', 'por_dias_uci', 'por_horas_vm', 'por_estado_herida']) assert.ok(Array.isArray(i[k]), k)
    // Diagnóstico (principal y adicional) e implante (por procedimiento): un paciente puede contar en varios.
    for (const k of ['por_diagnostico', 'por_implante', 'por_factor_riesgo']) assert.ok(Array.isArray(i[k].conteo) && Number.isInteger(i[k].pacientes), k)
    // Las tasas mensuales suman las mismas cirugías que el total.
    assert.equal(i.tasas_por_mes.reduce((suma, m) => suma + m.total_cirugias, 0), i.resumen.total_cirugias)
    assert.ok(i.tasas_por_mes.every((m) => /^\d{4}-\d{2}$/.test(m.mes)))
    assert.ok(i.procedimiento_por_mes.filas.some((f) => f.tipo === 'Cirugía de coartación de aorta' && f.por_mes['2023-06'] > 0))
    // Las distribuciones por rango traen todos los rangos (también los vacíos) y suman el total de cirugías.
    const sumaPeso = i.por_peso.reduce((suma, r) => suma + r.total_cirugias, 0)
    assert.equal(sumaPeso, i.resumen.total_cirugias)
    // Matriz de resumen: cada variable numérica trae n, mediana, RIC y rango; RACHS trae sus fallecidos.
    for (const k of ['peso', 'talla', 'superficie_corporal', 'dias_uci', 'horas_vm']) {
      for (const medida of ['n', 'promedio', 'mediana', 'q1', 'q3', 'minimo', 'maximo']) assert.ok(medida in i.estadisticas[k], `${k}.${medida}`)
    }
    assert.ok(i.por_rachs.every((r) => Number.isInteger(r.fallecidos) && r.fallecidos <= r.total_cirugias))
    // La dona de la herida agrupa a los mismos pacientes que su distribución.
    const suma = (lista, clave) => lista.reduce((total, x) => total + x[clave], 0)
    assert.equal(suma(i.por_herida_grupo, 'total'), suma(i.por_estado_herida, 'total_cirugias'))
    // Filtro con un clic: el total baja a esos pacientes y el gráfico de su propio campo sigue completo.
    const sexo = i.por_sexo[0]
    const filtros = encodeURIComponent(JSON.stringify([{ campo: 'sexo', valor: sexo.categoria }]))
    const filtrado = (await api('GET', `/indicadores?desde=2000-01-01&hasta=2100-01-01&filtros=${filtros}`, { token: admin })).datos
    assert.equal(filtrado.resumen.total_cirugias, sexo.total_cirugias)
    assert.deepEqual(filtrado.por_sexo, i.por_sexo)
    assert.equal(suma(filtrado.por_peso, 'total_cirugias'), sexo.total_cirugias)
    assert.equal((await api('GET', '/indicadores?desde=2000-01-01&hasta=2100-01-01&filtros=no-es-json', { token: admin })).estado, 400)
    // Matriz de resumen: una fila por paciente operado, con los mismos filtros.
    const { pacientes } = (await api('GET', '/indicadores/pacientes?desde=2000-01-01&hasta=2100-01-01', { token: admin })).datos
    assert.equal(pacientes.length, i.resumen.total_cirugias)
    // Cada fila trae el documento del paciente, para el buscador de la matriz.
    assert.ok(pacientes.every((p) => /^\d+$/.test(p.identificacion)))
    const filtradas = (await api('GET', `/indicadores/pacientes?desde=2000-01-01&hasta=2100-01-01&filtros=${filtros}`, { token: admin })).datos.pacientes
    assert.ok(filtradas.length === sexo.total_cirugias && filtradas.every((p) => p.etiquetas.sexo === sexo.categoria))
    assert.equal((await api('GET', '/indicadores', { token: admin })).estado, 400)
    // Detalle de un indicador: los casos son los que cuenta su tasa, con todos sus datos.
    const casos = (await api('GET', '/indicadores/casos?desde=2000-01-01&hasta=2100-01-01&indicador=mortalidad', { token: admin })).datos
    assert.equal(casos.total, i.resumen.total_cirugias)
    assert.equal(casos.casos.length, i.resumen.fallecidos)
    assert.ok(casos.casos.every((c) => c.fallecido && 'nombre_completo' in c && Array.isArray(c.procedimientos)))
    assert.equal((await api('GET', '/indicadores/casos?desde=2000-01-01&hasta=2100-01-01&indicador=otro', { token: admin })).estado, 400)
    // La matriz en Excel trae todos los campos de los mismos pacientes que la matriz.
    const exportados = (await api('GET', '/indicadores/exportar?desde=2000-01-01&hasta=2100-01-01', { token: admin })).datos.filas
    assert.equal(exportados.length, pacientes.length)
    assert.ok(exportados.every((f) => 'nombre_completo' in f && 'procedimiento_1' in f && 'dias_uci' in f))
  })

  it('adultos: guarda 104 cm y valida tallas enteras entre 90 y 300 cm', async () => {
    const paciente = { nombre_completo: 'Paciente de prueba de talla', identificacion: `82${sufijo}`, fecha_nacimiento: '1970-03-01' }
    const creado = await api('POST', '/pacientes-adultos', { token: admin, cuerpo: { ...paciente, talla_cm: 104 } })
    assert.equal(creado.estado, 201, JSON.stringify(creado.datos))
    const ruta = `/pacientes-adultos/${creado.datos.id}`
    assert.equal((await api('GET', ruta, { token: admin })).datos.talla_cm, 104)

    for (const talla_cm of [90, 300, 104]) {
      const guardado = await api('PUT', ruta, { token: admin, cuerpo: { ...paciente, talla_cm } })
      assert.equal(guardado.estado, 200, JSON.stringify(guardado.datos))
      assert.equal((await api('GET', ruta, { token: admin })).datos.talla_cm, talla_cm)
    }

    for (const talla_cm of [89, 301, 104.5]) {
      const rechazado = await api('PUT', ruta, { token: admin, cuerpo: { ...paciente, talla_cm } })
      assert.equal(rechazado.estado, 400, JSON.stringify(rechazado.datos))
      assert.ok(rechazado.datos.error.campos.talla_cm)
    }
  })

  it('adultos: cuenta los procedimientos de cada intervención en su mes y agrupa los reemplazos valvulares', async () => {
    const nuevo = await api('POST', '/pacientes-adultos', {
      token: admin,
      cuerpo: { nombre_completo: `Paciente Prueba ${sufijo}`, identificacion: `81${sufijo}`, fecha_nacimiento: '1970-03-01', estado_modulo: 'completo' },
    })
    assert.equal(nuevo.estado, 201, JSON.stringify(nuevo.datos))
    const ruta = `/pacientes-adultos/${nuevo.datos.id}/episodios`
    const [primera] = (await api('GET', ruta, { token: admin })).datos
    const otra = await api('POST', ruta, { token: admin })
    assert.equal(otra.estado, 201, JSON.stringify(otra.datos))

    const aortico = 'Reemplazo valvular aórtico'
    const mitral = 'Reemplazo valvular mitral'
    const revascularizacion = 'Revascularización coronaria'
    for (const [episodioId, fecha_cirugia, tipos] of [
      [primera.id, '2024-11-28', [aortico, mitral, revascularizacion]],
      [otra.datos.id, '2025-01-02', [revascularizacion]],
    ]) {
      const procedimiento_ids = tipos.map((tipo) => porValor('PROCEDIMIENTOS_ADULTO', tipo))
      const guardada = await api('PUT', `${ruta}/${episodioId}/cirugia`, { token: admin, cuerpo: { fecha_cirugia, procedimiento_ids } })
      assert.equal(guardada.estado, 200, JSON.stringify(guardada.datos))
    }

    const consulta = '/indicadores/adultos?desde=2024-11-28&hasta=2025-01-02'
    const resultados = await api('GET', consulta, { token: admin })
    assert.equal(resultados.estado, 200)
    const mensual = resultados.datos.procedimiento_por_mes
    assert.deepEqual(mensual.meses, ['2024-11', '2025-01'])
    assert.deepEqual(mensual.cirugias_por_mes, { '2024-11': 1, '2025-01': 1 })
    assert.deepEqual(mensual.reemplazos_valvulares_por_mes, { '2024-11': 1 })
    assert.deepEqual(mensual.filas, [
      { tipo: revascularizacion, total: 2, por_mes: { '2024-11': 1, '2025-01': 1 } },
      { tipo: aortico, total: 1, por_mes: { '2024-11': 1 } },
      { tipo: mitral, total: 1, por_mes: { '2024-11': 1 } },
    ])

    const filtros = encodeURIComponent(JSON.stringify([{ campo: 'mes', valor: '2025-01' }]))
    const filtrado = await api('GET', `${consulta}&filtros=${filtros}`, { token: admin })
    assert.equal(filtrado.estado, 200)
    assert.deepEqual(filtrado.datos.procedimiento_por_mes, {
      meses: ['2025-01'],
      cirugias_por_mes: { '2025-01': 1 },
      filas: [{ tipo: revascularizacion, total: 1, por_mes: { '2025-01': 1 } }],
      reemplazos_valvulares_por_mes: {},
    })
  })

  it('adultos: ordena la matriz y su exportación por fecha, ficha e intervención', async () => {
    const paciente = { nombre_completo: `Paciente de prueba ${sufijo}`, identificacion: `83${sufijo}`, fecha_nacimiento: '1970-03-01' }
    const primeraFicha = await api('POST', '/pacientes-adultos', { token: admin, cuerpo: paciente })
    const segundaFicha = await api('POST', '/pacientes-adultos', { token: admin, cuerpo: paciente })
    assert.equal(primeraFicha.estado, 201)
    assert.equal(segundaFicha.estado, 201)
    const rutaPrimera = `/pacientes-adultos/${primeraFicha.datos.id}/episodios`
    const rutaSegunda = `/pacientes-adultos/${segundaFicha.datos.id}/episodios`
    const [primeraIntervencion] = (await api('GET', rutaPrimera, { token: admin })).datos
    const [intervencionSegundaFicha] = (await api('GET', rutaSegunda, { token: admin })).datos
    const segundaIntervencion = await api('POST', rutaPrimera, { token: admin })
    assert.equal(segundaIntervencion.estado, 201)
    const terceraIntervencion = await api('POST', rutaPrimera, { token: admin })
    assert.equal(terceraIntervencion.estado, 201)

    // Las cirugías del mismo día se ordenan por ficha y, dentro de una ficha, por intervención.
    const fechaReciente = '2025-02-12'
    const fechaAnterior = '2025-02-10'
    const cirugias = []
    const procedimiento = porValor('PROCEDIMIENTOS_ADULTO', 'Revascularización coronaria')
    for (const [ruta, id, fecha_cirugia] of [
      [rutaPrimera, primeraIntervencion.id, fechaReciente],
      [rutaPrimera, segundaIntervencion.datos.id, fechaAnterior],
      [rutaPrimera, terceraIntervencion.datos.id, fechaAnterior],
      [rutaSegunda, intervencionSegundaFicha.id, fechaAnterior],
    ]) {
      const guardada = await api('PUT', `${ruta}/${id}/cirugia`, { token: admin, cuerpo: { fecha_cirugia, procedimiento_ids: [procedimiento] } })
      assert.equal(guardada.estado, 200, JSON.stringify(guardada.datos))
      cirugias.push(guardada.datos.id)
    }

    const periodo = '?desde=2025-02-10&hasta=2025-02-12'
    const resumen = await api('GET', `/indicadores/adultos${periodo}`, { token: admin })
    assert.equal(resumen.estado, 200)
    assert.equal(resumen.datos.resumen.total_cirugias, 4)
    const matriz = await api('GET', `/indicadores/adultos/pacientes${periodo}`, { token: admin })
    assert.equal(matriz.estado, 200)
    const filas = matriz.datos.pacientes
    const ordenEsperado = [cirugias[1], cirugias[2], cirugias[3], cirugias[0]]
    assert.deepEqual(filas.map((fila) => fila.cirugia_id), ordenEsperado)
    assert.deepEqual(filas.map((fila) => fila.numero_episodio), [2, 3, 1, 1])
    assert.deepEqual(filas.map((fila) => fila.fecha_cirugia), [fechaAnterior, fechaAnterior, fechaAnterior, fechaReciente])
    assert.equal(filas[0].numero_paciente, filas[1].numero_paciente)
    assert.ok(filas[1].numero_paciente < filas[2].numero_paciente)
    assert.ok(filas.every((fila) => fila.identificacion === paciente.identificacion))

    const exportacion = await api('GET', `/indicadores/adultos/exportar${periodo}`, { token: admin })
    assert.equal(exportacion.estado, 200)
    assert.deepEqual(exportacion.datos.filas.map((fila) => fila.cirugia_id), ordenEsperado)
  })

  it('pediatría: ordena la matriz y su exportación por fecha y ficha', async () => {
    const cirugias = []
    for (const [indice, fecha_cirugia] of ['2025-02-12', '2025-02-10', '2025-02-10'].entries()) {
      const ficha = await api('POST', '/pacientes', {
        token: admin,
        cuerpo: { nombre_completo: `Paciente de prueba ${sufijo}`, identificacion: `84${indice}${sufijo}`, fecha_nacimiento: '2023-01-10', sin_telefono: true },
      })
      assert.equal(ficha.estado, 201)
      const guardada = await api('PUT', `/pacientes/${ficha.datos.id}/cirugia`, { token: admin, cuerpo: { fecha_cirugia } })
      assert.equal(guardada.estado, 200)
      cirugias.push(guardada.datos.id)
    }

    const periodo = '?desde=2025-02-10&hasta=2025-02-12'
    const matriz = await api('GET', `/indicadores/pacientes${periodo}`, { token: admin })
    assert.equal(matriz.estado, 200)
    const ordenEsperado = [cirugias[1], cirugias[2], cirugias[0]]
    assert.deepEqual(matriz.datos.pacientes.map((fila) => fila.cirugia_id), ordenEsperado)
    const exportacion = await api('GET', `/indicadores/exportar${periodo}`, { token: admin })
    assert.equal(exportacion.estado, 200)
    assert.deepEqual(exportacion.datos.filas.map((fila) => fila.cirugia_id), ordenEsperado)
  })

  it('adultos: la fecha de la llamada de los 15 días solo va si la llamada se hizo, y no puede ser futura', async () => {
    const r = await api('POST', '/pacientes-adultos', {
      token: admin,
      cuerpo: { nombre_completo: `Paciente Prueba ${sufijo}`, identificacion: `8${sufijo}`, fecha_nacimiento: '1970-03-01', estado_modulo: 'completo' },
    })
    assert.equal(r.estado, 201, JSON.stringify(r.datos))
    const [episodio] = (await api('GET', `/pacientes-adultos/${r.datos.id}/episodios`, { token: admin })).datos
    const ruta = `/pacientes-adultos/${r.datos.id}/episodios/${episodio.id}`
    assert.equal((await api('PUT', `${ruta}/cirugia`, { token: admin, cuerpo: { fecha_cirugia: '2026-01-05', estado_modulo: 'pendiente' } })).estado, 200)
    const pop = await api('PUT', `${ruta}/postoperatorio`, { token: admin, cuerpo: { fecha_traslado_intermedio: '2026-01-08', fecha_salida: '2026-01-12', condicion_salida_id: porValor('CONDICION_SALIDA', 'Estable'), estado_modulo: 'pendiente' } })
    assert.equal(pop.estado, 200, JSON.stringify(pop.datos))
    const seg = { llamado_15_dias: 'SI', fecha_llamada_15_dias: '2026-01-27', persona_recibe_llamada: 'Hija', reingreso_30_dias: 'NO', estado_modulo: 'pendiente' }
    assert.equal((await api('PUT', `${ruta}/seguimiento`, { token: admin, cuerpo: { ...seg, fecha_llamada_15_dias: '2026-01-10' } })).estado, 422)
    assert.equal((await api('PUT', `${ruta}/seguimiento`, { token: admin, cuerpo: { ...seg, fecha_llamada_15_dias: '2999-01-01' } })).estado, 422)
    assert.equal((await api('PUT', `${ruta}/seguimiento`, { token: admin, cuerpo: seg })).estado, 200)
    assert.equal((await api('GET', `${ruta}/seguimiento`, { token: admin })).datos.fecha_llamada_15_dias, '2026-01-27')
    await api('PUT', `${ruta}/seguimiento`, { token: admin, cuerpo: { ...seg, llamado_15_dias: 'NO' } })
    const sinLlamada = (await api('GET', `${ruta}/seguimiento`, { token: admin })).datos
    assert.equal(sinLlamada.fecha_llamada_15_dias, null)
    assert.equal(sinLlamada.persona_recibe_llamada, null)
    // Los días de UCI y de hospitalización salen de las fechas: 3 días hasta el traslado y 7 hasta la salida.
    const resumen = (await api('GET', `/pacientes-adultos/${r.datos.id}/resumen`, { token: admin })).datos
    assert.equal(resumen.dias_uci, 3)
    assert.equal(resumen.dias_hospitalizacion_posqx, 7)
  })

  it('traslado a intermedio distingue una fecha, N/A confirmado y un dato sin registrar en ambos grupos', async () => {
    const muerte = porCodigo('CONDICION_SALIDA', 'MUERTE')
    const periodo = '?desde=2024-11-15&hasta=2024-11-15'
    const postoperatorio = { condicion_salida_id: muerte, fecha_salida: '2024-11-19' }
    for (const [adulto, grupo, nacimiento, prefijo] of [
      [false, 'pacientes', '2019-10-24', '201'], [true, 'pacientes-adultos', '1984-10-24', '202'],
    ]) {
      const paciente = await api('POST', `/${grupo}`, {
        token: admin,
        cuerpo: { identificacion: prefijo + sufijo, nombre_completo: 'Paciente de prueba de traslado', fecha_nacimiento: nacimiento, sin_telefono: true },
      })
      assert.equal(paciente.estado, 201)
      let ruta = `/${grupo}/${paciente.datos.id}`
      if (adulto) {
        const [episodio] = (await api('GET', `${ruta}/episodios`, { token: admin })).datos
        ruta += `/episodios/${episodio.id}`
      }
      const cirugia = await api('PUT', `${ruta}/cirugia`, { token: admin, cuerpo: { fecha_cirugia: '2024-11-15' } })
      assert.equal(cirugia.estado, 200)
      const guardar = (cambios) => api('PUT', `${ruta}/postoperatorio`, { token: admin, cuerpo: { ...postoperatorio, ...cambios } })
      const cargar = async () => (await api('GET', `${ruta}/postoperatorio`, { token: admin })).datos
      assert.equal((await guardar({})).estado, 200)
      assert.equal((await cargar()).traslado_intermedio_no_aplica, false)

      assert.equal((await guardar({ fecha_traslado_intermedio: '2024-11-16' })).estado, 200)
      assert.equal((await cargar()).fecha_traslado_intermedio, '2024-11-16')
      assert.equal((await guardar({ fecha_traslado_intermedio: '2024-11-16', traslado_intermedio_no_aplica: true })).estado, 400)
      assert.equal((await cargar()).fecha_traslado_intermedio, '2024-11-16')

      assert.equal((await guardar({ traslado_intermedio_no_aplica: true })).estado, 200)
      assert.equal((await guardar({})).estado, 200)
      assert.equal((await cargar()).traslado_intermedio_no_aplica, true)
      assert.equal((await cargar()).fecha_traslado_intermedio, null)
      const indicadores = adulto ? '/indicadores/adultos' : '/indicadores'
      const detalle = (await api('GET', `${indicadores}/pacientes/${cirugia.datos.id}`, { token: admin })).datos
      assert.equal(detalle.traslado_intermedio_no_aplica, true)
      assert.equal(detalle.dias_uci, 4)
      const exportacion = (await api('GET', `${indicadores}/exportar${periodo}`, { token: admin })).datos
      const fila = exportacion.filas.find(({ cirugia_id }) => cirugia_id === cirugia.datos.id)
      assert.equal(fila.fecha_traslado_intermedio, 'N/A')
      assert.equal(Boolean(fila.seguimiento_no_aplica), true)
      assert.equal(fila.traslado_intermedio_no_aplica, undefined)

      assert.equal((await guardar({ fecha_traslado_intermedio: '2024-11-16' })).estado, 200)
      assert.equal((await cargar()).traslado_intermedio_no_aplica, false)
      assert.equal((await cargar()).fecha_traslado_intermedio, '2024-11-16')
    }
  })

  it('protege el código de las opciones al editar listas', async () => {
    assert.equal((await api('PATCH', `/admin/listas/opciones/${porCodigo('RIESGOS', 'NINGUNO')}`, { token: admin, cuerpo: { codigo: 'OTRO' } })).estado, 422)
    assert.equal((await api('PATCH', `/admin/listas/opciones/${porCodigo('RIESGOS', 'NINGUNO')}`, { token: admin, cuerpo: { orden: 150 } })).estado, 200)
  })

  it('exportación plana', async () => {
    const filas = (await api('GET', '/exportacion/pacientes', { token: admin })).datos
    assert.ok(filas.length >= 1)
    assert.ok('nombre_completo' in filas[0] && 'procedimiento_1' in filas[0] && 'implante_1' in filas[0] && 'dias_hospitalizacion' in filas[0])
  })
})
