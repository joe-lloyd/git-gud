// App-wide state: this phone's identity, paired machines, one PeerClient.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import * as Device from 'expo-device'
import { PeerClient, type Machine, type Self } from '../net/peerClient'
import { loadMachines, loadSelf, saveMachines } from './store'
import { createTransport } from '../net/nativeTransport'

type Ctx = {
  self: Self | null
  machines: Machine[]
  client: PeerClient | null
  addMachine(m: Machine): Promise<void>
  updateMachine(peerId: string, patch: Partial<Machine>): Promise<void>
  removeMachine(peerId: string): Promise<void>
}
const C = createContext<Ctx | null>(null)

export const AppStateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [self, setSelf] = useState<Self | null>(null)
  const [machines, setMachines] = useState<Machine[]>([])
  // Changes build on the newest list, not on the one a caller rendered with:
  // machines are checked side by side and each reports what it learned.
  const latest = useRef<Machine[]>([])
  const saving = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    loadSelf(Device.deviceName ?? 'Phone').then(setSelf)
    loadMachines().then((ms) => { latest.current = ms; setMachines(ms) })
  }, [])
  const client = useMemo(() => (self ? new PeerClient(createTransport(), self) : null), [self])
  const change = useCallback((fn: (ms: Machine[]) => Machine[]) => {
    const next = fn(latest.current)
    latest.current = next
    setMachines(next)
    saving.current = saving.current.catch(() => {}).then(() => saveMachines(next))
    return saving.current
  }, [])
  const addMachine = useCallback((m: Machine) => change((ms) => [...ms.filter((x) => x.peerId !== m.peerId), m]), [change])
  const updateMachine = useCallback((peerId: string, patch: Partial<Machine>) => change((ms) => ms.map((x) => (x.peerId === peerId ? { ...x, ...patch } : x))), [change])
  const removeMachine = useCallback((peerId: string) => change((ms) => ms.filter((x) => x.peerId !== peerId)), [change])
  const value = useMemo(() => ({ self, machines, client, addMachine, updateMachine, removeMachine }), [self, machines, client, addMachine, updateMachine, removeMachine])
  return <C.Provider value={value}>{children}</C.Provider>
}

export function useAppState(): Ctx {
  const c = useContext(C)
  if (!c) throw new Error('AppStateProvider missing')
  return c
}
