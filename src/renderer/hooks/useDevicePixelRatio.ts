import { useEffect, useState } from 'react'

/** Current devicePixelRatio; follows zoom changes and moves between displays. */
export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1)
  useEffect(() => {
    const query = window.matchMedia?.(`(resolution: ${dpr}dppx)`)
    const onChange = () => setDpr(window.devicePixelRatio || 1)
    onChange()
    query?.addEventListener('change', onChange)
    return () => query?.removeEventListener('change', onChange)
  }, [dpr])
  return dpr
}
