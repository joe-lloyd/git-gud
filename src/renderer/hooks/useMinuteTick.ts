import { useEffect, useState } from 'react'

/** Re-renders the caller every minute, for labels such as "5m ago". */
export function useMinuteTick(): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 60_000)
    return () => window.clearInterval(id)
  }, [])
}
