import { saveAs } from 'file-saver'
import { useEffect, useState, type ReactNode } from 'react'
import { Campo, claseBotonPrimario, claseBotonSecundario, claseInput } from '../components/Campo'
import { useExportacionProtegida } from '../components/ConfirmarExportacion'
import { EncabezadoPagina } from '../components/EncabezadoPagina'
import { MensajeAdvertencia, MensajeError, MensajeExito } from '../components/Estados'
import { Tarjeta } from '../components/Tarjeta'
import { IconoAdultos, IconoBajar, IconoDocumento, IconoPacientes } from '../components/iconos'
import { api, consulta } from '../lib/api'
import { useGrupoActivo, type GrupoActivo } from '../lib/grupoActivo'
import { escaparCsv } from '../lib/csv'
import { columnasExportacionClinica, valorExportacionClinica, type FilaExportacion } from '../lib/exportacionClinica'
import { descargarExcelClinico, type HojaClinica } from '../lib/excelMatriz'

/** Casilla grande (tarjeta seleccionable) para elegir un grupo de pacientes. */
function OpcionGrupo({
  marcado,
  onCambiar,
  icono,
  titulo,
  detalle,
}: {
  marcado: boolean
  onCambiar: (marcado: boolean) => void
  icono: ReactNode
  titulo: string
  detalle: string
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-xl border bg-white p-4 transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-[var(--pabon-azul-claro)]/40 ${
        marcado ? 'border-[var(--pabon-azul-oscuro)] bg-sky-50/50 ring-1 ring-[var(--pabon-azul-oscuro)]' : 'border-slate-200 hover:border-slate-300'
      }`}
    >
      <input
        type="checkbox"
        checked={marcado}
        onChange={(e) => onCambiar(e.target.checked)}
        className="mt-0.5 h-4 w-4 flex-none accent-[var(--pabon-azul-oscuro)]"
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <span className="text-[var(--pabon-azul-oscuro)]">{icono}</span>
          {titulo}
        </span>
        <span className="mt-1 block text-xs text-slate-500">{detalle}</span>
      </span>
    </label>
  )
}

function fechaArchivo(): string {
  return new Date().toLocaleDateString('en-CA')
}

async function obtenerFilas(grupo: GrupoActivo, desde: string, hasta: string) {
  if (desde && hasta) {
    const ruta = grupo === 'adultos' ? '/indicadores/adultos/exportar' : '/indicadores/exportar'
    const { filas } = await api.get<{ filas: FilaExportacion[] }>(`${ruta}${consulta({ desde, hasta })}`)
    return filas
  }
  const ruta = grupo === 'adultos' ? '/exportacion/pacientes-adultos' : '/exportacion/pacientes'
  return api.get<FilaExportacion[]>(ruta)
}

export function ImportacionExportacionPage() {
  // Las casillas se ponen solas según el grupo activo del menú (Pediátricos o Adultos) — no solo
  // al entrar a la página, sino cada vez que ese grupo cambia — pero se pueden ajustar a mano (o
  // marcar los dos) antes de exportar, sin que ese ajuste manual se pierda mientras el grupo activo
  // no vuelva a cambiar.
  const { grupo } = useGrupoActivo()
  const [incluirPediatricos, setIncluirPediatricos] = useState(grupo === 'pediatricos')
  const [incluirAdultos, setIncluirAdultos] = useState(grupo === 'adultos')

  useEffect(() => {
    setIncluirPediatricos(grupo === 'pediatricos')
    setIncluirAdultos(grupo === 'adultos')
  }, [grupo])
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState('')
  const [mensaje, setMensaje] = useState<string | null>(null)
  const { descargando, esperandoConfirmacion, errorDescarga, confirmarDescarga, solicitarDescarga } = useExportacionProtegida()

  const ningunGrupo = !incluirPediatricos && !incluirAdultos
  const ambosGrupos = incluirPediatricos && incluirAdultos
  const rangoInvalido = Boolean(desde || hasta) && (!desde || !hasta || desde > hasta)
  const periodoArchivo = desde && hasta ? `${desde}-a-${hasta}` : fechaArchivo()
  const exportacionBloqueada = descargando || esperandoConfirmacion
  const deshabilitarDescarga = exportacionBloqueada || ningunGrupo || rangoInvalido

  function iniciarDescarga(generarArchivo: () => Promise<void>) {
    setMensaje(null)
    void solicitarDescarga(generarArchivo)
  }

  async function descargarExcel() {
    const hojas: HojaClinica[] = []
    if (incluirPediatricos) {
      const filas = await obtenerFilas('pediatricos', desde, hasta)
      hojas.push({ nombre: 'Pediatría', grupo: 'pediatricos', filas })
    }
    if (incluirAdultos) {
      const filas = await obtenerFilas('adultos', desde, hasta)
      hojas.push({ nombre: 'Adultos', grupo: 'adultos', filas })
    }
    const sufijoArchivo = ambosGrupos ? '' : incluirAdultos ? '-adultos' : '-pediatricos'
    await descargarExcelClinico(`cirugia-cardiovascular${sufijoArchivo}-${periodoArchivo}.xlsx`, hojas)
    const resumen = hojas.map(({ nombre, filas }) => `${filas.length} ${filas.length === 1 ? 'fila' : 'filas'} de ${nombre}`)
    setMensaje(`Excel generado con ${resumen.join(' y ')}.`)
  }

  async function descargarCsv() {
    // El botón solo está habilitado con exactamente un grupo marcado (ver JSX): un CSV es una
    // sola tabla plana y pediátricos/adultos no comparten columnas (RACHS-1 vs EuroSCORE, etc.),
    // mezclarlos dejaría la mitad de las columnas vacías según la fila. Para los dos grupos a la
    // vez, Excel sí tiene sentido porque cada uno va en sus propias hojas.
    const grupoExportado = incluirAdultos ? 'adultos' : 'pediatricos'
    const filas = await obtenerFilas(grupoExportado, desde, hasta)
    const columnas = columnasExportacionClinica[grupoExportado]
    const contenido = [
      columnas.map(([, etiqueta]) => escaparCsv(etiqueta)).join(','),
      ...filas.map((fila) => columnas.map(([clave]) => escaparCsv(valorExportacionClinica(clave, fila))).join(',')),
    ].join('\r\n')
    const sufijoArchivo = incluirAdultos ? '-adultos' : '-pediatricos'
    saveAs(new Blob([`﻿${contenido}`], { type: 'text/csv;charset=utf-8' }), `cirugia-cardiovascular${sufijoArchivo}-${periodoArchivo}.csv`)
    setMensaje(`CSV generado con ${filas.length} ${filas.length === 1 ? 'fila' : 'filas'}.`)
  }

  return (
    <div>
      <EncabezadoPagina
        icono={<IconoDocumento className="h-5 w-5" />}
        titulo="Exportar datos"
        subtitulo="Descarga los datos de las fichas de Pediatría y Adultos en Excel o CSV."
      />

      {/* En pantalla ancha, al lado va qué trae el archivo: antes la tarjeta dejaba un tercio vacío. */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="space-y-6">
        <Tarjeta titulo="Exportar registros" icono={<IconoBajar />}>
          <p className="text-sm text-slate-500">
            El Excel reúne los datos clínicos en una hoja por grupo.
          </p>

          <fieldset className="mt-5" disabled={exportacionBloqueada}>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">¿Qué pacientes exportar?</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <OpcionGrupo
                marcado={incluirPediatricos}
                onCambiar={setIncluirPediatricos}
                icono={<IconoPacientes className="h-4 w-4" />}
                titulo="Pacientes pediátricos"
                detalle={'Cirugía cardiovascular pediátrica, con escala RACHS\u20111.' /* guion que no se parte */}
              />
              <OpcionGrupo
                marcado={incluirAdultos}
                onCambiar={setIncluirAdultos}
                icono={<IconoAdultos className="h-4 w-4" />}
                titulo="Pacientes adultos"
                detalle="Pacientes de 18 años o más, con escala EuroSCORE."
              />
            </div>
          </fieldset>
          {ningunGrupo && (
            <div className="mt-3">
              <MensajeAdvertencia>Seleccione al menos un grupo para exportar.</MensajeAdvertencia>
            </div>
          )}

          <fieldset className="mt-5" disabled={exportacionBloqueada}>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Fecha de cirugía</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Campo etiqueta="Desde"><input type="date" className={claseInput} value={desde} max={hasta || undefined} onChange={(e) => setDesde(e.target.value)} /></Campo>
              <Campo etiqueta="Hasta"><input type="date" className={claseInput} value={hasta} min={desde || undefined} onChange={(e) => setHasta(e.target.value)} /></Campo>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {rangoInvalido ? 'Complete las dos fechas y asegúrese de que Desde sea anterior o igual a Hasta.' : 'Deje ambas fechas vacías para exportar todos los registros activos.'}
            </p>
          </fieldset>

          {confirmarDescarga && <div className="mt-5">{confirmarDescarga}</div>}

          <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-100 pt-5">
            <button type="button" onClick={() => iniciarDescarga(descargarExcel)} disabled={deshabilitarDescarga} className={claseBotonPrimario}>
              <IconoBajar className="h-4 w-4" /> {descargando ? 'Generando…' : 'Descargar Excel'}
            </button>
            <button
              type="button"
              onClick={() => iniciarDescarga(descargarCsv)}
              disabled={deshabilitarDescarga || ambosGrupos}
              title={ambosGrupos ? 'El CSV es una sola tabla: elija solo pediátricos o solo adultos (o use Excel para los dos).' : undefined}
              className={claseBotonSecundario}
            >
              <IconoBajar className="h-4 w-4" /> Descargar CSV
            </button>
          </div>
          {ambosGrupos && (
            <p className="mt-2 text-xs text-slate-500">
              Con los dos grupos marcados, el CSV queda deshabilitado (pediátricos y adultos no comparten las mismas columnas); use Excel, que los exporta en hojas separadas.
            </p>
          )}
        </Tarjeta>

        {mensaje && <MensajeExito>{mensaje}</MensajeExito>}
        {errorDescarga && <MensajeError>{errorDescarga}</MensajeError>}
      </div>

      <Tarjeta titulo="Qué trae el archivo" icono={<IconoDocumento />}>
        <ul className="space-y-3 text-sm text-slate-700">
          {CONTENIDO_ARCHIVO.map(([titulo, texto]) => (
            <li key={titulo} className="flex gap-3">
              <span aria-hidden className="mt-1.5 h-1.5 w-1.5 flex-none rounded-full bg-[var(--pabon-azul-oscuro)]" />
              <span>
                <span className="font-medium text-slate-900">{titulo}.</span> {texto}
              </span>
            </li>
          ))}
        </ul>
      </Tarjeta>
      </div>
    </div>
  )
}

const CONTENIDO_ARCHIVO: [titulo: string, texto: string][] = [
  ['Datos clínicos', 'Incluye los datos de la ficha y las especificaciones junto al dato al que corresponden.'],
  ['Cirugías', 'Cada intervención se muestra en su propia fila con el número original de paciente.'],
  ['Solo fichas activas', 'La descarga incluye los registros activos que coinciden con el periodo elegido.'],
]
