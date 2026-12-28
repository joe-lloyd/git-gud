export interface Store<T> {
  subscribe: (listener: () => void) => () => void
  state: () => T
  update: (change: Partial<T>) => void
}

export function createStore<T extends object>(initial: T): Store<T> {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    state: () => current,
    update: (change) => {
      current = { ...current, ...change }
      for (const listener of listeners) listener()
    },
  }
}
