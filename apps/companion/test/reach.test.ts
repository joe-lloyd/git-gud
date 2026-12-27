import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { PeerClient, addressesFor, relayAddress, withRelay, machineFromPairing, machinePatch, type Address } from '../src/net/peerClient'
import { liveStream, type StreamHandlers } from '../src/net/liveStream'
import { TransportError } from '../src/net/transport'

const peer = { peerId: 'a0a0a0a0a0a0a0a0', name: 'Host', version: '1.15.0', platform: 'darwin', protocol: 1, fingerprint: 'AB:CD', relay: 'relay://r.example.com:47833/a0a0a0a0a0a0a0a0#' + 'FE'.repeat(32) }

describe('reachability addresses', () => {
  it('turns a relay route into an SNI-routed address (TCP to the relay, name = <peerId>.gitgud-relay)', () => {
    expect(relayAddress(peer.relay, peer.peerId)).toEqual({ host: 'a0a0a0a0a0a0a0a0.gitgud-relay', port: 47833, relay: { host: 'r.example.com', port: 47833 } })
    expect(relayAddress(undefined, peer.peerId)).toBeNull()
    expect(relayAddress('nonsense', peer.peerId)).toMatchObject({ relay: { host: 'nonsense' } }) // bare host = relay on the default port
  })
  it('orders direct addresses first and the relay last', () => {
    const a = addressesFor({ host: '192.168.1.5', port: 47831, alts: ['mac.tail1.ts.net'] }, peer)
    expect(a.map((x) => x.host)).toEqual(['192.168.1.5', 'mac.tail1.ts.net', 'a0a0a0a0a0a0a0a0.gitgud-relay'])
    expect(a[2].relay).toEqual({ host: 'r.example.com', port: 47833 })
  })
  it('a host that later gets a relay is learned from /info; unchanged routes are a no-op', () => {
    const m = machineFromPairing({ host: '10.0.0.2', port: 47831, fingerprint: 'AB:CD' }, { ...peer, relay: undefined }, 'tok', true)
    expect(m.addresses.some((x) => x.relay)).toBe(false)
    const merged = withRelay(m.addresses, peer.relay, peer.peerId)!
    expect(merged.map((x) => x.host)).toEqual(['10.0.0.2', 'a0a0a0a0a0a0a0a0.gitgud-relay'])
    expect(withRelay(merged, peer.relay, peer.peerId)).toBeNull()
    expect(withRelay(merged, 'relay://other.example.com:1', peer.peerId)!.at(-1)!.relay).toEqual({ host: 'other.example.com', port: 1 })
  })
})

describe('what a check learns about a machine', () => {
  const m = machineFromPairing({ host: '10.0.0.2', port: 47831, fingerprint: 'AB:CD' }, { ...peer, relay: undefined }, 'tok', true)
  it('picks up a new address, new features and a relay the host got later, and nothing when all is as stored', () => {
    expect(machinePatch(m, m.addresses[0], { ...peer, relay: undefined })).toBeNull()
    const other = { host: 'mac.tail1.ts.net', port: 47831 }
    const patch = machinePatch(m, other, { ...peer, features: ['forge'] })!
    expect(patch).toMatchObject({ lastGood: other, features: ['forge'] })
    expect(patch.addresses!.map((a) => a.host)).toEqual(['10.0.0.2', 'a0a0a0a0a0a0a0a0.gitgud-relay'])
  })
})

describe('with a controlled clock', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // Each host answers after its delay; `null` never answers, 'tls' is a wrong certificate.
  const clientFor = (hosts: Record<string, number | null | 'tls'>, asked: string[] = []) => new PeerClient({
    request: (url, o) => {
      const host = new URL(url).hostname, d = hosts[host]
      asked.push(host)
      return new Promise((resolve, reject) => {
        if (d === 'tls') reject(new TransportError('pin', 'tls'))
        else setTimeout(() => (d === null ? reject(new TransportError('timeout', 'timeout')) : resolve({ status: 200, body: JSON.stringify(peer) })), d ?? o.timeoutMs)
      })
    },
    stream: () => () => {},
  }, { peerId: 'aa', name: 'Phone' })
  const at = (...hosts: string[]): Address[] => hosts.map((host) => ({ host, port: 1 }))
  const settled = async (p: Promise<{ address: Address }>) => {
    const started = Date.now()
    const done = p.then((r) => ({ host: r.address.host, ms: Date.now() - started }), (e) => ({ failed: e.code, ms: Date.now() - started }))
    await vi.advanceTimersByTimeAsync(20_000)
    return done
  }

  it('takes the preferred address and asks nobody else when it answers', async () => {
    const asked: string[] = []
    expect(await settled(clientFor({ lan: 300, relay: 10 }, asked).probeAny(at('lan', 'relay'), 'AB:CD'))).toEqual({ host: 'lan', ms: 300 })
    expect(asked).toEqual(['lan'])
  })
  it('reaches the relay without waiting out the dead addresses before it', async () => {
    expect(await settled(clientFor({ lan: null, tail: null, relay: 200 }).probeAny(at('lan', 'tail', 'relay'), 'AB:CD'))).toEqual({ host: 'relay', ms: 1200 })
  })
  it('fails when nothing answers, and at once on a wrong certificate', async () => {
    expect(await settled(clientFor({ lan: null, tail: null }).probeAny(at('lan', 'tail'), 'AB:CD'))).toEqual({ failed: 'timeout', ms: 5500 })
    expect(await settled(clientFor({ lan: 'tls', relay: 10 }).probeAny(at('lan', 'relay'), 'AB:CD'))).toEqual({ failed: 'tls', ms: 0 })
  })

  it('reopens a dropped stream, and never after it was stopped', async () => {
    const streams: StreamHandlers[] = [], log: string[] = []
    const s = liveStream((h) => { streams.push(h); return () => { log.push('closed'); h.onClose() } }, { onOpen: () => log.push('open'), onClose: () => log.push('down') }, 5000)
    s.start(); streams[0].onOpen(); streams[0].onClose()
    await vi.advanceTimersByTimeAsync(5000)
    expect(streams).toHaveLength(2)
    streams[1].onOpen(); s.stop() // the transport reports the close we asked for
    await vi.advanceTimersByTimeAsync(60_000)
    expect(streams).toHaveLength(2)
    expect(log).toEqual(['open', 'down', 'open', 'closed'])
    s.start(); streams[2].onClose(); s.stop() // stopped while waiting to retry
    await vi.advanceTimersByTimeAsync(60_000)
    expect(streams).toHaveLength(3)
  })
})
