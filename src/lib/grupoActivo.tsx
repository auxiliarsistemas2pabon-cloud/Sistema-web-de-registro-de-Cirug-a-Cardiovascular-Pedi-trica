import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { matchPath, useLocation } from 'react-router-dom'

export type GrupoActivo = 'pediatricos' | 'adultos'

interface GrupoActivoState {
  grupo: GrupoActivo
  grupoIndicadores: GrupoActivo
  setGrupo: (grupo: GrupoActivo) => void
}

const GrupoActivoContext = createContext<GrupoActivoState | null>(null)

/** Conserva el grupo al navegar entre fichas, alertas, indicadores y exportación.
 * Un enlace de Indicadores puede elegir el grupo. Sin grupo previo abre Adultos. */
export function GrupoActivoProvider({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation()
  const [ultimoGrupo, setGrupo] = useState<GrupoActivo | null>(null)
  let grupoEnRuta: GrupoActivo | null = null

  if (matchPath('/adultos/*', pathname)) grupoEnRuta = 'adultos'
  else if (matchPath('/pacientes/*', pathname)) grupoEnRuta = 'pediatricos'
  else if (matchPath('/indicadores', pathname)) {
    const grupoDelEnlace = new URLSearchParams(search).get('grupo')
    grupoEnRuta = grupoDelEnlace === 'adultos' || grupoDelEnlace === 'pediatricos'
      ? grupoDelEnlace
      : ultimoGrupo ?? 'adultos'
  }

  useEffect(() => {
    if (grupoEnRuta) setGrupo(grupoEnRuta)
  }, [grupoEnRuta])

  const seleccionado = grupoEnRuta ?? ultimoGrupo
  const grupo = seleccionado ?? 'pediatricos'
  const grupoIndicadores = seleccionado ?? 'adultos'
  return <GrupoActivoContext.Provider value={{ grupo, grupoIndicadores, setGrupo }}>{children}</GrupoActivoContext.Provider>
}

export function useGrupoActivo() {
  const ctx = use(GrupoActivoContext)
  if (!ctx) throw new Error('useGrupoActivo debe usarse dentro de GrupoActivoProvider')
  return ctx
}
