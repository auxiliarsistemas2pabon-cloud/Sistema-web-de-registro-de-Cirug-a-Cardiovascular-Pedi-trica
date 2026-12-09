import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { conTransaccion, pool, una } from './db.mjs'
import { noAutenticado } from './errores.mjs'
import { puedeUsarSesionLocal } from './seguridad.mjs'
import { registrarEvento } from './auditoria-seguridad.mjs'
import { claveIntentos } from './limites-auth.mjs'

const cookieSegura = config.produccion || config.httpsLocal
export const nombreCookie = cookieSegura ? '__Host-cardio_session' : 'cardio_session'
const opcionesCookie = { httpOnly: true, secure: cookieSegura, sameSite: 'strict', path: '/' }
const PREFIJO_SESION_LOCAL = 'p.'
const PREFIJO_SIN_AUTENTICADOR = 'c.'
export function nombreDispositivo(userAgent = '') {
  const ua = String(userAgent).slice(0, 512)
  const navegador = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador'
  const sistema = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Sistema no identificado'
  return `${navegador} · ${sistema}`
}
export const hashToken = (token) => createHash('sha256').update(token).digest('hex')

function tokenPeticion(req) {
  const valores = (req.headers.cookie ?? '').split(';').map((parte) => parte.trim())
    .filter((parte) => parte.startsWith(`${nombreCookie}=`))
  if (valores.length !== 1) return null
  const token = valores[0].slice(nombreCookie.length + 1)
  return /^(?:[pc]\.)?[a-f0-9]{64}$/.test(token) ? token : null
}

export async function revocarSesion(req, res) {
  const token = tokenPeticion(req)
  if (token) await pool.query('DELETE FROM sesiones WHERE token_hash = ?', [hashToken(token)])
  res.clearCookie(nombreCookie, opcionesCookie)
}

export async function crearSesion(req, res, credenciales) {
  // Una autenticación nueva nunca reutiliza una sesión aportada por el cliente.
  await revocarSesion(req, res)
  await pool.query('DELETE FROM sesiones WHERE expira_en <= UTC_TIMESTAMP() OR limite_en <= UTC_TIMESTAMP()')
  const aceptaSesionLocal = puedeUsarSesionLocal(req)
  const { token, estadoAuth } = await conTransaccion(async (conexion) => {
    // Revalida bajo bloqueo: una desactivación durante bcrypt tampoco deja una sesión recuperable.
    const usuario = await una(conexion, `SELECT activo, password_hash, clave_temporal, (mfa_secret IS NOT NULL) AS mfa_activo
      FROM usuarios WHERE id = ? FOR UPDATE`, [credenciales.id])
    if (!usuario?.activo || usuario.password_hash !== credenciales.password_hash) throw noAutenticado()
    const sesionLocal = aceptaSesionLocal && !usuario.clave_temporal && Boolean(usuario.mfa_activo)
    const sesionSinAutenticador = !config.autenticadorRequerido
    const accesoCompleto = !usuario.clave_temporal && (sesionLocal || sesionSinAutenticador)
    // El modo de la sesión queda incluido en el hash. Cambiar el prefijo invalida la cookie.
    const prefijo = sesionSinAutenticador ? PREFIJO_SIN_AUTENTICADOR : sesionLocal ? PREFIJO_SESION_LOCAL : ''
    const token = prefijo + randomBytes(32).toString('hex')
    await conexion.query(`INSERT INTO sesiones (token_hash, sesion_id, usuario_id, creado_en, actividad_en, dispositivo, expira_en, limite_en)
      VALUES (?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))`,
    [hashToken(token), randomUUID(), credenciales.id, nombreDispositivo(req.get('User-Agent')),
      accesoCompleto ? config.minutosSesion : 5, accesoCompleto ? config.horasSesionMaximas * 60 : 5])
    if (accesoCompleto) {
      if (sesionSinAutenticador) {
        await registrarEvento(req, 'login_exitoso', { metodo: 'password' }, conexion, credenciales.id)
      } else {
        await registrarEvento(req, 'login_local_sin_mfa', {}, conexion, credenciales.id)
      }
      // El inicio con contraseña jamás restablece el contador del segundo factor.
      await conexion.query('DELETE FROM intentos_auth WHERE clave = ?', [claveIntentos('login', credenciales.email)])
    }
    return { token, estadoAuth: { clave_temporal: usuario.clave_temporal, mfa_activo: usuario.mfa_activo, sesionLocal } }
  })
  // Cookie de sesión: no se persiste con Max-Age; los dos vencimientos se comprueban en MySQL.
  res.cookie(nombreCookie, token, opcionesCookie)
  return estadoAuth
}

export async function leerSesion(req) {
  const token = tokenPeticion(req)
  if (!token) return null
  const sesionLocal = token.startsWith(PREFIJO_SESION_LOCAL)
  const sesionSinAutenticador = token.startsWith(PREFIJO_SIN_AUTENTICADOR)
  // Las sesiones del modo anterior requieren volver a iniciar sesión al cambiar la configuración.
  if (sesionSinAutenticador === config.autenticadorRequerido) return null
  if (sesionLocal && !puedeUsarSesionLocal(req)) return null
  const tokenHash = hashToken(token)
  const usuario = await una(pool, `SELECT u.id, u.email, u.nombre_completo, u.activo, u.rol, u.clave_temporal,
    (u.mfa_secret IS NOT NULL) AS mfa_activo, s.mfa_verificada,
    (s.mfa_verificada_en > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)) AS reautenticacion_reciente FROM sesiones s
    JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.token_hash = ? AND s.expira_en > UTC_TIMESTAMP() AND s.limite_en > UTC_TIMESTAMP() AND u.activo = 1`, [tokenHash])
  if (!usuario) return null
  if (sesionLocal && (usuario.clave_temporal || !usuario.mfa_activo)) return null
  // El UPDATE condicional impide resucitar una sesión vencida o revocada concurrentemente.
  const [resultado] = await pool.query(`UPDATE sesiones
    SET actividad_en = UTC_TIMESTAMP(), expira_en = IF(mfa_verificada OR ?, LEAST(limite_en, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)), expira_en)
    WHERE token_hash = ? AND expira_en > UTC_TIMESTAMP() AND limite_en > UTC_TIMESTAMP()`,
  [sesionLocal || (sesionSinAutenticador && !usuario.clave_temporal), config.minutosSesion, tokenHash])
  if (!resultado.affectedRows) return null
  req.sesionHash = tokenHash
  req.sesionLocal = sesionLocal
  req.sesionSinAutenticador = sesionSinAutenticador
  return usuario
}

export async function rotarSesion(conexion, req, res, {
  completarMfa = false, conservarSesionLocal = true, completarClaveTemporal = false,
  confirmarClave = false, invalidarConfirmacion = false,
} = {}) {
  const sesionLocal = Boolean(req.sesionLocal)
  const prefijo = req.sesionSinAutenticador ? PREFIJO_SIN_AUTENTICADOR
    : sesionLocal && !completarMfa && conservarSesionLocal ? PREFIJO_SESION_LOCAL : ''
  const token = prefijo + randomBytes(32).toString('hex')
  const iniciarSesionCompleta = completarMfa || completarClaveTemporal
  // MySQL evalúa las asignaciones de izquierda a derecha: calcula límites ANTES de cambiar el estado MFA.
  // Completar el acceso inicial abre una sesión completa. Reautenticarse no extiende su máximo.
  // La fecha en sesiones sin autenticador registra la confirmación de contraseña. El prefijo
  // impide reconocer esas sesiones en modo MFA y el indicador de verificación MFA sigue en false.
  const [resultado] = await conexion.query(`UPDATE sesiones SET
    expira_en = LEAST(IF(mfa_verificada OR ? OR NOT ?, limite_en, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR)), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE)),
    limite_en = IF(mfa_verificada OR ? OR NOT ?, limite_en, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR)),
    token_hash = ?, mfa_verificada = IF(?, true, mfa_verificada),
    mfa_pendiente = IF(?, NULL, mfa_pendiente),
    mfa_verificada_en = CASE WHEN ? THEN NULL WHEN ? THEN UTC_TIMESTAMP() ELSE mfa_verificada_en END
    WHERE token_hash = ? AND usuario_id = ? AND expira_en > UTC_TIMESTAMP() AND limite_en > UTC_TIMESTAMP()`,
  [sesionLocal, iniciarSesionCompleta, config.horasSesionMaximas, config.minutosSesion,
    sesionLocal, iniciarSesionCompleta, config.horasSesionMaximas,
    hashToken(token), completarMfa, completarMfa, invalidarConfirmacion, completarMfa || confirmarClave, req.sesionHash, req.usuario.id])
  if (!resultado.affectedRows) throw noAutenticado()
  // Se establece después del commit por el llamador.
  return () => res.cookie(nombreCookie, token, opcionesCookie)
}

export const completarSesion = (conexion, req, res) => rotarSesion(conexion, req, res, { completarMfa: true })
