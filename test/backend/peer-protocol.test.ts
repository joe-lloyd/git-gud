import { describe, it, expect } from 'vitest'
import * as shared from '@gitgud/peer-protocol'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  methodAccess,
  refusalMessage,
  makePeerRepoPath,
  parsePeerRepoPath,
  isPeerRepoPath,
  parseHostPort,
  encodeBeacon,
  parseBeacon,
  SseParser,
  encodeSseEvent,
  PairRateLimiter,
  generatePairingCode,
  hashToken,
  pairingProof,
  safeEqual,
  rpcActivityKind,
  READ_METHODS,
  WRITE_METHODS,
  isIpLiteral,
  RESULT_SHAPED_METHODS,
} from '../../src/main/peer-protocol'

describe('peer-protocol: method access', () => {
  it('serves reads, runs writes on the host, denies the unknown', () => {
    expect(methodAccess('getLog')).toBe('read')
    expect(methodAccess('getStatus')).toBe('read')
    for (const m of ['pull', 'push', 'fetch', 'stage', 'discardChanges', 'applyPatch', 'commit', 'commitStreaming', 'reset', 'rebaseTo', 'clean', 'squashCommits', 'writeFileContent', 'setConfig']) {
      expect(methodAccess(m), m).toBe('write')
    }
    for (const m of ['git', 'constructor', 'getRepoPath', 'resolveLinearRange', 'nope']) {
      expect(methodAccess(m), m).toBe('denied')
    }
  })

  it('never lets a method be both read and write', () => {
    for (const m of READ_METHODS) expect(WRITE_METHODS.has(m), m).toBe(false)
  })

  it('covers every public GitService method (except getRepoPath, which the proxy answers locally)', () => {
    const src = readFileSync(join(__dirname, '../../src/main/git-service.ts'), 'utf8')
    const publicMethods = [...src.matchAll(/^  (?:async )?([a-zA-Z]\w*)\(/gm)].map((m) => m[1]).filter((m) => m !== 'constructor')
    const missing = publicMethods.filter((m) => m !== 'getRepoPath' && !READ_METHODS.has(m) && !WRITE_METHODS.has(m))
    expect(missing).toEqual([])
    const stale = [...READ_METHODS, ...WRITE_METHODS].filter((m) => !publicMethods.includes(m))
    expect(stale).toEqual([])
  })

  it('result-shaped methods are never reads', () => {
    for (const m of RESULT_SHAPED_METHODS) expect(READ_METHODS.has(m), m).toBe(false)
  })

  it('explains refusals differently for read-only shares', () => {
    expect(refusalMessage('pull', true)).toMatch(/read-only/)
    expect(refusalMessage('nope', false)).toMatch(/can't be run on a remote repository/)
    expect(refusalMessage('nope', true)).toMatch(/can't be run/) // unknown is denied regardless
  })

  it('classifies console activity for mirrored RPCs', () => {
    expect(rpcActivityKind('getLog')).toBe('read')
    expect(rpcActivityKind('pull')).toBe('write')
  })
})

describe('peer-protocol: peer repo URIs', () => {
  it('round-trips POSIX paths', () => {
    const uri = makePeerRepoPath('abcd1234', '/Users/joe/Projects/app')
    expect(uri).toBe('gitgud-peer://abcd1234/Users/joe/Projects/app')
    expect(isPeerRepoPath(uri)).toBe(true)
    expect(parsePeerRepoPath(uri)).toEqual({ peerId: 'abcd1234', remotePath: '/Users/joe/Projects/app' })
  })

  it('round-trips Windows paths and normalizes backslashes', () => {
    const uri = makePeerRepoPath('abcd1234', 'C:\\Users\\joe\\proj')
    expect(uri).toBe('gitgud-peer://abcd1234/C:/Users/joe/proj')
    expect(parsePeerRepoPath(uri)).toEqual({ peerId: 'abcd1234', remotePath: 'C:/Users/joe/proj' })
  })

  it('keeps the folder name as the last segment (what tabs display)', () => {
    const uri = makePeerRepoPath('id', 'D:\\code\\git-gud')
    expect(uri.split(/[/\\]/).filter(Boolean).pop()).toBe('git-gud')
  })

  it('round-trips a Windows network path, such as a WSL repository', () => {
    const uri = makePeerRepoPath('abcd1234', String.raw`\\wsl$\Ubuntu\home\joe\app`)
    expect(uri).toBe('gitgud-peer://abcd1234//wsl$/Ubuntu/home/joe/app')
    expect(parsePeerRepoPath(uri)).toEqual({ peerId: 'abcd1234', remotePath: '//wsl$/Ubuntu/home/joe/app' })
  })

  it('rejects non-peer and malformed inputs', () => {
    expect(isPeerRepoPath('/Users/joe/app')).toBe(false)
    expect(isPeerRepoPath(null)).toBe(false)
    expect(parsePeerRepoPath('gitgud-peer://')).toBeNull()
    expect(parsePeerRepoPath('gitgud-peer://onlyid')).toBeNull()
    expect(parsePeerRepoPath('gitgud-peer://id/')).toBeNull()
    expect(parsePeerRepoPath('/local')).toBeNull()
  })
})

describe('peer-protocol: host:port parsing', () => {
  it('defaults the port', () => {
    expect(parseHostPort('192.168.1.20')).toEqual({ host: '192.168.1.20', port: 47831 })
    expect(parseHostPort('my-pc.local')).toEqual({ host: 'my-pc.local', port: 47831 })
  })
  it('accepts explicit ports, urls and IPv6 brackets', () => {
    expect(parseHostPort('10.0.0.5:47835')).toEqual({ host: '10.0.0.5', port: 47835 })
    expect(parseHostPort('http://box:47831/')).toEqual({ host: 'box', port: 47831 })
    expect(parseHostPort('[fe80::1]:5000')).toEqual({ host: 'fe80::1', port: 5000 })
    expect(parseHostPort('[fe80::1]')).toEqual({ host: 'fe80::1', port: 47831 })
  })
  it('rejects garbage', () => {
    expect(parseHostPort('')).toBeNull()
    expect(parseHostPort('a:b:c')).toBeNull()
    expect(parseHostPort('host:99999')).toBeNull()
    expect(parseHostPort(':47831')).toBeNull()
  })
})

describe('peer-protocol: discovery beacon', () => {
  it('round-trips', () => {
    const buf = encodeBeacon({ peerId: 'deadbeefcafe', name: 'Joe’s Mac', port: 47831, version: '1.10.0' })
    expect(parseBeacon(buf)).toEqual({ t: 'gitgud-peer', v: 1, peerId: 'deadbeefcafe', name: 'Joe’s Mac', port: 47831, version: '1.10.0' })
  })
  it('rejects foreign / malformed datagrams', () => {
    expect(parseBeacon('not json')).toBeNull()
    expect(parseBeacon(JSON.stringify({ t: 'other' }))).toBeNull()
    expect(parseBeacon(JSON.stringify({ t: 'gitgud-peer', v: 1, peerId: 'ZZZ', name: 'x', port: 1 }))).toBeNull()
    expect(parseBeacon(JSON.stringify({ t: 'gitgud-peer', v: 1, peerId: 'deadbeef', name: 'x', port: 70000 }))).toBeNull()
  })
  it('clamps absurd names', () => {
    const b = parseBeacon(JSON.stringify({ t: 'gitgud-peer', v: 1, peerId: 'deadbeef', name: 'x'.repeat(500), port: 1 }))
    expect(b?.name.length).toBe(64)
  })
})

describe('peer-protocol: SSE framing', () => {
  it('parses events split across arbitrary chunk boundaries', () => {
    const frames = encodeSseEvent({ type: 'repo-changed', repoPath: '/a' }) + encodeSseEvent({ type: 'ping' }) + encodeSseEvent({ type: 'activity', record: { id: '1' } })
    const p = new SseParser()
    const out: unknown[] = []
    for (let i = 0; i < frames.length; i += 7) out.push(...p.feed(frames.slice(i, i + 7)))
    expect(out).toEqual([
      { type: 'repo-changed', repoPath: '/a' },
      { type: 'ping' },
      { type: 'activity', record: { id: '1' } },
    ])
  })
  it('tolerates CRLF, comments and malformed data', () => {
    const split = new SseParser()
    expect(['data: {"type":"ping"}\r', '\n\r', '\n'].flatMap((chunk) => split.feed(chunk))).toEqual([{ type: 'ping' }])
    const p = new SseParser()
    expect(p.feed(':ok\r\n\r\nevent: x\r\ndata: {bad\r\n\r\ndata: {"type":"ping"}\r\n\r\n')).toEqual([{ type: 'ping' }])
  })
})

describe('peer-protocol: pairing + tokens', () => {
  it('generates six-digit codes', () => {
    for (let i = 0; i < 50; i++) expect(generatePairingCode()).toMatch(/^\d{6}$/)
  })
  it('hashes tokens deterministically and compares safely', () => {
    expect(hashToken('abc')).toBe(hashToken('abc'))
    expect(hashToken('abc')).not.toBe(hashToken('abd'))
    expect(safeEqual('123456', '123456')).toBe(true)
    expect(safeEqual('123456', '123457')).toBe(false)
    expect(safeEqual('12345', '123456')).toBe(false)
  })
  it('pairing proof depends on both the code and the certificate fingerprint', () => {
    const fp = 'AA:BB:CC'
    expect(pairingProof('123456', fp)).toMatch(/^[0-9a-f]{64}$/)
    expect(pairingProof('123456', fp)).toBe(pairingProof('123456', 'aa:bb:cc'))
    expect(pairingProof('123456', fp)).not.toBe(pairingProof('123457', fp))
    expect(pairingProof('123456', fp)).not.toBe(pairingProof('123456', 'AA:BB:CD'))
  })

  it('locks pairing after repeated failures and recovers', () => {
    const l = new PairRateLimiter(3, 1000, 5000)
    let now = 0
    l.recordFailure(now); l.recordFailure(now += 10)
    expect(l.isLocked(now)).toBe(false)
    l.recordFailure(now += 10)
    expect(l.isLocked(now)).toBe(true)
    expect(l.isLocked(now + 4999)).toBe(true)
    expect(l.isLocked(now + 5001)).toBe(false)
  })
  it('forgets failures outside the window', () => {
    const l = new PairRateLimiter(2, 1000, 5000)
    l.recordFailure(0)
    l.recordFailure(2000) // first one aged out
    expect(l.isLocked(2000)).toBe(false)
  })
})

describe('peer-protocol: isIpLiteral', () => {
  it('tells IP literals from names', () => {
    for (const ip of ['192.168.1.20', '100.101.102.103', '::1', 'fe80::1%en0', '[fe80::1]', '2001:db8::5']) expect(isIpLiteral(ip), ip).toBe(true)
    for (const name of ['studio-pc.tail1234.ts.net', 'my-pc.local', 'localhost', 'box', 'git.example.com']) expect(isIpLiteral(name), name).toBe(false)
  })
})

describe('shared package parity', () => {
  it('main re-exports the pure package unchanged (desktop, daemon and phone agree)', () => {
    expect([...READ_METHODS].sort()).toEqual([...shared.READ_METHODS].sort())
    expect([...WRITE_METHODS].sort()).toEqual([...shared.WRITE_METHODS].sort())
    expect(shared.PROTOCOL_VERSION).toBe(1)
    expect(shared.parseHostPort('nas.tail1234.ts.net')).toEqual({ host: 'nas.tail1234.ts.net', port: 47831 })
    expect(Object.keys(shared)).not.toContain('pairingProof') // node-only, deliberately not in the pure package
  })
})

describe('addresses & limiter (M4)', () => {
  it('matches CIDRs incl. IPv4-mapped IPv6 and classifies transports', () => {
    expect(shared.ipInCidr('100.101.5.9', '100.64.0.0/10')).toBe(true)
    expect(shared.ipInCidr('::ffff:192.168.1.7', '192.168.0.0/16')).toBe(true)
    expect(shared.ipInCidr('8.8.8.8', '10.0.0.0/8')).toBe(false)
    expect(shared.ipInCidr('192.168.1.5', '192.168.1.5')).toBe(true)
    expect(shared.isPublicAddress('203.0.113.4')).toBe(true)
    expect(shared.isPublicAddress('0.0.0.0')).toBe(true)
    expect(shared.isPublicAddress('127.0.0.1')).toBe(false)
    expect(shared.isPublicAddress('100.70.1.1')).toBe(false)
    expect(shared.isPublicAddress('192.168.0.9')).toBe(false)
    expect(shared.classifyTransport('127.0.0.1')).toBe('tunnel')
    expect(shared.classifyTransport('nas.tail1234.ts.net')).toBe('tailnet')
    expect(shared.classifyTransport('100.64.3.3')).toBe('tailnet')
    expect(shared.classifyTransport('192.168.1.20')).toBe('lan')
    expect(shared.classifyTransport('my-pc.local')).toBe('lan')
    expect(shared.classifyTransport('git.example.com')).toBe('wan')
    expect(shared.classifyTransport('relay://r.example.com/abc')).toBe('relay')
  })
  it('escalates lockouts 1→2→4… minutes up to an hour and resets on success', () => {
    const l = new shared.PairRateLimiter(2, 60_000, 60_000)
    let now = 1_000_000
    l.recordFailure(now); l.recordFailure(now)
    expect(l.lockedFor(now)).toBe(60_000)
    now += 61_000; l.recordFailure(now); l.recordFailure(now)
    expect(l.lockedFor(now)).toBe(120_000)
    for (let i = 0; i < 10; i++) { now += 10_000_000; l.recordFailure(now); l.recordFailure(now) }
    expect(l.lockedFor(now)).toBe(shared.PAIR_LOCKOUT_MAX_MS)
    l.reset(); l.recordFailure(now); l.recordFailure(now)
    expect(l.lockedFor(now)).toBe(60_000)
  })
})
