import { columnasExportacionClinica, valorExportacionClinica, type FilaExportacion } from './exportacionClinica'
import type { GrupoActivo } from './grupoActivo'

export type { FilaExportacion } from './exportacionClinica'

export interface HojaClinica {
  nombre: string
  grupo: GrupoActivo
  filas: FilaExportacion[]
  titulo?: string
  subtitulo?: string
  condiciones?: string[]
}

const ANCHOS: Record<string, number> = {
  numero_paciente: 13,
  numero_episodio: 14,
  nombre_completo: 34,
  identificacion: 18,
  procedimientos: 56,
  diagnostico: 34,
  diagnosticos_adicionales: 36,
  observaciones: 46,
}

/** Una tabla por hoja. Las fechas son fechas de Excel y los identificadores siguen siendo texto. */
export async function descargarExcelClinico(nombreArchivo: string, hojas: HojaClinica[]) {
  const [{ default: ExcelJS }, { saveAs }] = await Promise.all([import('exceljs'), import('file-saver')])
  const libro = new ExcelJS.Workbook()

  for (const { nombre, grupo, filas, titulo, subtitulo, condiciones } of hojas) {
    const columnas = columnasExportacionClinica[grupo]
    const anchos = columnas.map(([clave, etiqueta]) => ANCHOS[clave] ?? Math.min(Math.max(etiqueta.length + 2, 14), 36))
    const notas = [titulo, subtitulo, condiciones?.join(' · ')].filter((nota): nota is string => Boolean(nota))
    const filaEncabezado = notas.length + 1
    const hoja = libro.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: filaEncabezado }] })
    hoja.columns = anchos.map((width) => ({ width }))

    for (const nota of notas) {
      const filaNota = hoja.addRow([nota])
      hoja.mergeCells(filaNota.number, 1, filaNota.number, 7)
      filaNota.font = { name: 'Calibri', size: nota === titulo ? 14 : 10, bold: nota === titulo }
    }

    const encabezado = hoja.addRow(columnas.map(([, etiqueta]) => etiqueta))
    encabezado.height = 30
    encabezado.eachCell((celda) => {
      celda.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF103758' } }
      celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5EFF8' } }
      celda.alignment = { vertical: 'middle', wrapText: true }
    })
    hoja.autoFilter = {
      from: { row: filaEncabezado, column: 1 },
      to: { row: filaEncabezado + filas.length, column: columnas.length },
    }

    for (const fila of filas) {
      const valores = columnas.map(([clave]) => {
        const valor = valorExportacionClinica(clave, fila)
        if (clave.startsWith('fecha_') && typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor)) {
          return new Date(`${valor}T00:00:00Z`)
        }
        return valor
      })
      const filaExcel = hoja.addRow(valores)
      let lineas = 1
      filaExcel.eachCell((celda, numero) => {
        const clave = columnas[numero - 1][0]
        celda.font = { name: 'Calibri', size: 11 }
        celda.alignment = { vertical: 'top', wrapText: true }
        if (celda.value instanceof Date) celda.numFmt = 'dd/mm/yyyy'
        else if (clave === 'superficie_corporal') celda.numFmt = '0.00'
        else if (typeof celda.value === 'string') {
          const ancho = Math.floor(anchos[numero - 1] * 0.85)
          const ocupadas = celda.value.split('\n').reduce((total, linea) => total + Math.max(1, Math.ceil(linea.length / ancho)), 0)
          lineas = Math.max(lineas, ocupadas)
        }
      })
      if (lineas > 1) filaExcel.height = Math.min(400, 15 * lineas + 4)
    }
  }

  const contenido = await libro.xlsx.writeBuffer()
  saveAs(new Blob([contenido], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), nombreArchivo)
}

export function descargarMatrizExcel({ nombreArchivo, ...datos }: Omit<HojaClinica, 'nombre'> & { nombreArchivo: string }) {
  return descargarExcelClinico(nombreArchivo, [{ nombre: 'Matriz por paciente', ...datos }])
}
