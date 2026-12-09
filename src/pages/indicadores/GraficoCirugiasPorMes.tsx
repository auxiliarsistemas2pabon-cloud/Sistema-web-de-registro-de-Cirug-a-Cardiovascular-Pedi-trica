import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { claseInput } from '../../components/Campo'
import { AlternarTabla, SinDatosGrafico } from '../../components/GraficoComun'
import { claveDe, type Dato } from '../../lib/graficos'

export type ProcedimientosPorMes = {
  meses: string[]
  filas: { tipo: string; por_mes: Record<string, number> }[]
  reemplazos_valvulares_por_mes: Record<string, number>
}

const REVASCULARIZACION = 'Revascularización coronaria'
const TEXTO_EJE = { fontSize: 12, fill: 'var(--chart-texto-secundario)' }

export function GraficoCirugiasPorMes({ datos, meses, adultos }: {
  datos: ProcedimientosPorMes | undefined
  meses: Dato[]
  adultos: boolean
}) {
  const [tipo, setTipo] = useState('')
  const [comparar, setComparar] = useState<string | null>(null)
  const [modoTabla, setModoTabla] = useState(false)

  if (!datos || !meses.length) return <SinDatosGrafico />

  const valvulares = { clave: 'valvulares', nombre: 'Reemplazos valvulares', conteos: datos.reemplazos_valvulares_por_mes }
  const procedimientos = datos.filas.map((fila) => ({
    clave: `procedimiento:${fila.tipo}`,
    nombre: fila.tipo,
    conteos: fila.por_mes,
  }))
  const revascularizacion = procedimientos.find((p) => p.nombre === REVASCULARIZACION)
    ?? (adultos ? { clave: `procedimiento:${REVASCULARIZACION}`, nombre: REVASCULARIZACION, conteos: {} } : undefined)
  const tipos = [
    valvulares,
    ...(revascularizacion ? [revascularizacion] : []),
    ...procedimientos.filter((p) => p.nombre !== REVASCULARIZACION),
  ]
  const principalPorDefecto = adultos || Object.keys(valvulares.conteos).length
    ? valvulares
    : procedimientos[0] ?? valvulares
  const principal = tipos.find((p) => p.clave === tipo) ?? principalPorDefecto
  const comparacion = tipos.find((p) => p.clave !== principal.clave
    && p.clave === (comparar ?? (adultos ? revascularizacion?.clave : '')))
  const conteos = meses.map((mes) => ({
    clave: claveDe(mes),
    mes: mes.etiqueta,
    principal: principal.conteos[claveDe(mes)] ?? 0,
    comparacion: comparacion?.conteos[claveDe(mes)] ?? 0,
  }))

  return (
    <div>
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium text-slate-700">
          Tipo de cirugía
          <select className={claseInput} value={principal.clave} onChange={(e) => setTipo(e.target.value)}>
            {tipos.map((p) => <option key={p.clave} value={p.clave}>{p.nombre}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Comparar con
          <select className={claseInput} value={comparacion?.clave ?? ''} onChange={(e) => setComparar(e.target.value)}>
            <option value="">Sin comparación</option>
            {tipos.filter((p) => p.clave !== principal.clave)
              .map((p) => <option key={p.clave} value={p.clave}>{p.nombre}</option>)}
          </select>
        </label>
      </div>
      <AlternarTabla modoTabla={modoTabla} onCambiar={setModoTabla} />
      {modoTabla ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-2">Mes</th>
                <th scope="col" className="px-3 py-2 text-right">{principal.nombre}</th>
                {comparacion && <th scope="col" className="px-3 py-2 text-right">{comparacion.nombre}</th>}
              </tr>
            </thead>
            <tbody>
              {conteos.map((fila) => (
                <tr key={fila.clave} className="border-b border-slate-100">
                  <th scope="row" className="whitespace-nowrap px-3 py-2 font-normal">{fila.mes}</th>
                  <td className="px-3 py-2 text-right tabular-nums">{fila.principal}</td>
                  {comparacion && <td className="px-3 py-2 text-right tabular-nums">{fila.comparacion}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={conteos} margin={{ top: 12, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis dataKey="mes" interval="preserveStartEnd" minTickGap={18} tickLine={false} tick={TEXTO_EJE} />
            <YAxis allowDecimals={false} domain={[0, (max: number) => Math.max(1, max)]} width={32} tick={TEXTO_EJE} />
            <Tooltip cursor={{ fill: 'var(--chart-grid)', opacity: 0.4 }} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="principal" name={principal.nombre} fill="var(--chart-azul)" maxBarSize={32} radius={[4, 4, 0, 0]} />
            {comparacion && <Bar dataKey="comparacion" name={comparacion.nombre} fill="var(--chart-verde)" maxBarSize={32} radius={[4, 4, 0, 0]} />}
          </BarChart>
        </ResponsiveContainer>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Una cirugía puede aparecer en varios tipos. En reemplazos valvulares, las cirugías con varias válvulas
        cuentan una sola vez.
      </p>
    </div>
  )
}
