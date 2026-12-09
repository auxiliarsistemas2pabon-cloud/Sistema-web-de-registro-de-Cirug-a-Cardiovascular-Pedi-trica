import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { after, test } from 'node:test'
import bcrypt from 'bcryptjs'

if (process.env.SECURITY_TEST_DB !== '1' || process.env.DB_NAME !== 'cardio_pruebas'
  || process.env.AUTHENTICATOR_ENABLED !== 'false') {
  throw new Error('Ejecute node scripts/probar-mysql.mjs password para usar una base aislada.')
}

const { pool, una } = await import('../db.mjs')
const { nuevoTotp, cifrarSecreto } = await import('../mfa.mjs')
const API = process.env.API_URL + '/api'
after(() => pool.end())

async function pedir(ruta, { cookie, cuerpo, base = API } = {}) {
  const headers = { 'X-Cardio-Request': '1' }
  if (cookie) headers.Cookie = cookie
  if (cuerpo !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(base + ruta, {
    method: cuerpo === undefined ? 'GET' : 'POST',
    headers,
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const nuevaCookie = res.headers.getSetCookie().find((valor) => !valor.includes('Expires='))?.split(';')[0]
  return { estado: res.status, datos: res.status === 204 ? null : await res.json(), cookie: nuevaCookie }
}

async function cuenta({ rol = 'administrador', temporal = false, conMfa = false } = {}) {
  const id = randomUUID()
  const email = id + '@example.test'
  const password = `Prueba1!${randomBytes(16).toString('hex')}`
  const secreto = conMfa ? cifrarSecreto(nuevoTotp(email).secret.base32) : null
  await pool.query('INSERT INTO usuarios (id, email, nombre_completo, password_hash, rol, clave_temporal, mfa_secret) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, email, 'Cuenta ficticia', await bcrypt.hash(password, 4), rol, temporal, secreto])
  return { id, email, password, secreto }
}

async function ingresar(usuario, base) {
  return pedir('/auth/login', { base, cuerpo: { email: usuario.email, password: usuario.password } })
}

function requiereConfirmacion(respuesta) {
  assert.equal(respuesta.estado, 403)
  assert.equal(respuesta.datos.error.codigo, 'REAUTENTICACION_REQUERIDA')
}

test('la sesión por contraseña habilita lectura y exige una confirmación reciente para operaciones sensibles', async () => {
  const admin = await cuenta({ conMfa: true })
  const inicio = await ingresar(admin)
  assert.equal(inicio.estado, 200)
  assert.equal(inicio.datos.paso, 'completo')
  assert.equal(inicio.datos.autenticador_requerido, false)
  const estadoSesion = await pedir('/auth/me', { cookie: inicio.cookie })
  assert.equal(estadoSesion.datos.paso, 'completo')
  assert.equal(estadoSesion.datos.autenticador_requerido, false)
  assert.equal((await pedir('/pacientes', { cookie: inicio.cookie })).estado, 200)

  const lote = { archivo_nombre: 'ficticio.xlsx', filas: [] }
  const filaAdulta = `/pacientes-adultos/pendientes-revision/${randomUUID()}`
  const accionesFilaAdulta = ['registrar', 'confirmar-existente']
  const aplicarAccion = (accion, cookie) => pedir(`${filaAdulta}/${accion}`, { cookie, cuerpo: { version: 0, verificada: true } })
  const nuevoUsuario = {
    email: randomUUID() + '@example.test', nombre_completo: 'Registro ficticio', password: 'PruebaNueva456', rol: 'consulta',
  }
  requiereConfirmacion(await pedir('/importaciones/lotes', { cookie: inicio.cookie, cuerpo: lote }))
  for (const accion of accionesFilaAdulta) requiereConfirmacion(await aplicarAccion(accion, inicio.cookie))
  requiereConfirmacion(await pedir('/exportacion/pacientes', { cookie: inicio.cookie }))
  requiereConfirmacion(await pedir('/admin/usuarios', { cookie: inicio.cookie, cuerpo: nuevoUsuario }))

  const incorrecta = await pedir('/auth/reauth', { cookie: inicio.cookie, cuerpo: { password: 'ContraseñaIncorrecta' } })
  assert.equal(incorrecta.estado, 401)
  assert.equal(incorrecta.datos.error.codigo, 'CREDENCIALES_INVALIDAS')
  requiereConfirmacion(await pedir('/importaciones/lotes', { cookie: inicio.cookie, cuerpo: lote }))

  const confirmada = await pedir('/auth/reauth', { cookie: inicio.cookie, cuerpo: { password: admin.password } })
  assert.equal(confirmada.estado, 200)
  assert.notEqual(confirmada.cookie, inicio.cookie)
  assert.equal((await pedir('/auth/me', { cookie: inicio.cookie })).estado, 401)
  assert.equal((await pedir('/importaciones/lotes', { cookie: confirmada.cookie, cuerpo: lote })).estado, 201)
  for (const accion of accionesFilaAdulta) assert.equal((await aplicarAccion(accion, confirmada.cookie)).estado, 404)
  assert.equal((await pedir('/exportacion/pacientes', { cookie: confirmada.cookie })).estado, 200)
  assert.equal((await pedir('/admin/usuarios', { cookie: confirmada.cookie, cuerpo: nuevoUsuario })).estado, 201)
  const sesion = await una(pool, 'SELECT mfa_verificada FROM sesiones WHERE usuario_id = ?', [admin.id])
  assert.equal(Boolean(sesion.mfa_verificada), false)
  await pool.query('UPDATE sesiones SET mfa_verificada_en = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 11 MINUTE) WHERE usuario_id = ?', [admin.id])
  requiereConfirmacion(await pedir('/importaciones/lotes', { cookie: confirmada.cookie, cuerpo: lote }))
  for (const accion of accionesFilaAdulta) requiereConfirmacion(await aplicarAccion(accion, confirmada.cookie))
})

test('las altas con contraseña temporal requieren cambiarla y conservan los límites de su rol', async () => {
  const usuario = await cuenta({ rol: 'consulta', temporal: true })
  const inicio = await ingresar(usuario)
  assert.equal(inicio.datos.paso, 'clave')
  assert.equal((await pedir('/pacientes', { cookie: inicio.cookie })).estado, 403)
  const nueva = 'PruebaDefinitiva456'
  const cambio = await pedir('/auth/clave', { cookie: inicio.cookie, cuerpo: { password_actual: usuario.password, password_nueva: nueva } })
  assert.equal(cambio.estado, 200)
  assert.ok(cambio.cookie)
  assert.equal((await pedir('/auth/me', { cookie: cambio.cookie })).datos.paso, 'completo')
  assert.equal((await ingresar(usuario)).estado, 401)
  assert.equal((await ingresar({ ...usuario, password: nueva })).datos.paso, 'completo')
  assert.equal((await pedir('/pacientes', { cookie: cambio.cookie })).estado, 200)
  const confirmada = await pedir('/auth/reauth', { cookie: cambio.cookie, cuerpo: { password: nueva } })
  assert.equal(confirmada.estado, 200)
  const importar = await pedir('/importaciones/lotes', {
    cookie: confirmada.cookie, cuerpo: { archivo_nombre: 'ficticio.xlsx', filas: [] },
  })
  assert.equal(importar.estado, 403)
  assert.equal(importar.datos.error.codigo, 'SIN_PERMISO')
})

test('las rutas del autenticador quedan desactivadas y conservan el enrolamiento anterior', async () => {
  const admin = await cuenta({ conMfa: true })
  const sesion = await ingresar(admin)
  for (const ruta of ['enrolar', 'activar', 'verificar', 'recuperacion', 'reiniciar']) {
    const respuesta = await pedir('/auth/mfa/' + ruta, { cookie: sesion.cookie, cuerpo: {} })
    assert.equal(respuesta.estado, 403)
    assert.equal(respuesta.datos.error.codigo, 'MFA_DESACTIVADO')
  }
  const usuario = await una(pool, 'SELECT mfa_secret FROM usuarios WHERE id = ?', [admin.id])
  assert.equal(usuario.mfa_secret, admin.secreto)
})

test('la confirmación de contraseña permite cerrar otra sesión y mantiene el vencimiento absoluto', async () => {
  const usuario = await cuenta()
  const actual = await ingresar(usuario)
  const otra = await ingresar(usuario)
  const sesiones = (await pedir('/auth/sesiones', { cookie: actual.cookie })).datos
  const destino = sesiones.find((sesion) => !sesion.actual)
  const limite = sesiones.find((sesion) => sesion.actual).limite_en
  const ruta = '/auth/sesiones/' + destino.id + '/revocar'
  requiereConfirmacion(await pedir(ruta, { cookie: actual.cookie, cuerpo: {} }))
  const confirmada = await pedir('/auth/reauth', { cookie: actual.cookie, cuerpo: { password: usuario.password } })
  const cerrada = await pedir(ruta, { cookie: confirmada.cookie, cuerpo: {} })
  assert.equal(cerrada.estado, 200)
  assert.equal(cerrada.datos.cerradas, 1)
  assert.equal((await pedir('/auth/me', { cookie: otra.cookie })).estado, 401)
  assert.equal((await pedir('/auth/sesiones', { cookie: cerrada.cookie })).datos[0].limite_en, limite)
  assert.equal((await pedir('/auth/logout', { cookie: cerrada.cookie, cuerpo: {} })).estado, 204)
  assert.equal((await pedir('/auth/me', { cookie: cerrada.cookie })).estado, 401)
})

test('reactivar el autenticador rechaza sesiones creadas con contraseña sola', async () => {
  const usuario = await cuenta({ conMfa: true })
  const inicio = await ingresar(usuario)
  const confirmada = await pedir('/auth/reauth', { cookie: inicio.cookie, cuerpo: { password: usuario.password } })
  assert.equal(confirmada.estado, 200)
  const codigo = [
    "import { app } from './server/app.mjs'",
    "import { pool } from './server/db.mjs'",
    "const servidor = app.listen(0, '127.0.0.1', () => process.send(servidor.address().port))",
    "process.on('disconnect', () => servidor.close(async () => { await pool.end() }))",
  ].join('\n')
  const servidor = spawn(process.execPath, ['--input-type=module', '-e', codigo], {
    env: { ...process.env, AUTHENTICATOR_ENABLED: 'true' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
  })
  try {
    const [puerto] = await once(servidor, 'message', { signal: AbortSignal.timeout(15_000) })
    const base = 'http://127.0.0.1:' + puerto + '/api'
    assert.equal((await pedir('/auth/me', { base, cookie: confirmada.cookie })).estado, 401)
    const conMfa = await ingresar(usuario, base)
    assert.equal(conMfa.datos.autenticador_requerido, true)
    assert.equal(conMfa.datos.paso, 'mfa')
    assert.equal((await pedir('/pacientes', { base, cookie: conMfa.cookie })).estado, 403)
    assert.equal((await pedir('/auth/me', { cookie: conMfa.cookie })).estado, 401)
  } finally {
    if (servidor.exitCode === null) {
      const salida = once(servidor, 'exit')
      if (servidor.connected) servidor.disconnect()
      else servidor.kill()
      await salida
    }
  }
})
