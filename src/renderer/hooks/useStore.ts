import { useSyncExternalStore } from 'react'
import type { Store } from '../lib/store'

export function useStore<T, V>({ subscribe, state }: Pick<Store<T>, 'state' | 'subscribe'>, pick: (current: T) => V): V {
  return useSyncExternalStore(subscribe, () => pick(state()))
}
