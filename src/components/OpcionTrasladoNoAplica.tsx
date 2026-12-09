export function OpcionTrasladoNoAplica({ marcado, deshabilitado, onCambiar }: {
  marcado: boolean
  deshabilitado: boolean
  onCambiar: (marcado: boolean) => void
}) {
  return (
    <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
      <input
        type="checkbox"
        checked={marcado}
        disabled={deshabilitado}
        onChange={(evento) => onCambiar(evento.target.checked)}
        className="h-4 w-4 accent-[var(--pabon-azul-oscuro)]"
      />
      N/A · No hubo traslado a intermedio
    </label>
  )
}
