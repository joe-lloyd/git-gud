import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * An event handler whose identity never changes but which always runs the
 * latest `fn`. Lets a memoized child skip renders while the handler still sees
 * current state. For handlers only: do not call the result during render.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn)
  useLayoutEffect(() => { latest.current = fn })
  return useCallback((...args: A) => latest.current(...args), [])
}
