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
    expect(refusalMessage('pull', true)).toMatch(/this share is read-only/)
    expect(refusalMessage('pull', true, 'device')).toMatch(/this device is read-only/)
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
    expect(parsePeerRepoPath(makePeerRepoPath('abcd1234', '/srv/a:/b'))?.remotePath).toBe('/srv/a:/b')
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
    expect(parsePeerRepoPath('/a/longer/local/path')).toBeNull()
    expect(parsePeerRepoPath('gitgud-peer:///no/id')).toBeNull()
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
    expect(parseHostPort(' box:1 ')).toEqual({ host: 'box', port: 1 })
  })
  it('rejects garbage', () => {
    const bad = ['', 'a:b:c', 'a:1:2', 'host:99999', 'host:0', 'host:1.5', ':47831', 'xhttp://box', 'x[::1]:80', '[::1]:80x']
    expect(bad.filter((text) => parseHostPort(text) !== null)).toEqual([])
  })
})

describe('peer-protocol: discovery beacon', () => {
  it('round-trips', () => {
    const buf = encodeBeacon({ peerId: 'deadbeefcafe', name: 'Joe’s Mac', port: 47831, version: '1.10.0' })
    expect(parseBeacon(buf)).toEqual({ t: 'gitgud-peer', v: 1, peerId: 'deadbeefcafe', name: 'Joe’s Mac', port: 47831, version: '1.10.0' })
  })
  it('rejects foreign / malformed datagrams', () => {
    const beacon = { t: 'gitgud-peer', v: 1, peerId: 'deadbeef', name: 'x', port: 65_535, version: '1.0.0' }
    expect(parseBeacon(JSON.stringify(beacon))).toEqual(beacon)
    expect(parseBeacon('not json')).toBeNull()
    const wrong = [
      { t: 'other' }, { v: '1' }, { peerId: 'ZZZ' }, { peerId: 12_345_678 }, { peerId: 'xdeadbeef' }, { peerId: 'deadbeefx' },
      { name: 7 }, { port: '1' }, { port: 0 }, { port: 1.5 }, { port: 65_536 },
    ]
    expect(wrong.filter((field) => parseBeacon(JSON.stringify({ ...beacon, ...field })) !== null)).toEqual([])
  })
  it('accepts a beacon without a version', () => {
    expect(parseBeacon(JSON.stringify({ t: 'gitgud-peer', v: 1, peerId: 'deadbeef', name: 'x', port: 1 }))?.version).toBe('')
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
    expect(p.feed('data: {"type":7}\n\ndata: null\n\n')).toEqual([])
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
    expect(l.isLocked(now + 5000)).toBe(false)
  })
  it('forgets failures outside the window', () => {
    const l = new PairRateLimiter(2, 1000, 5000)
    l.recordFailure(0)
    l.recordFailure(1000) // first one aged out
    expect(l.isLocked(1000)).toBe(false)
  })
})

describe('peer-protocol: isIpLiteral', () => {
  it('tells IP literals from names', () => {
    for (const ip of ['192.168.1.20', '100.101.102.103', ' 10.0.0.1 ', '::1', 'fe80::1%en0', '[fe80::1]', '2001:db8::5']) expect(isIpLiteral(ip), ip).toBe(true)
    for (const name of ['studio-pc.tail1234.ts.net', 'my-pc.local', 'localhost', 'box', 'cafe', 'git.example.com', 'v10.0.0.1', '10.0.0.1.example.com', 'box::1', '::1.example.com', '::1]0', '0[::1']) expect(isIpLiteral(name), name).toBe(false)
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
  it('matches CIDRs incl. IPv4-mapped IPv6 and tells public addresses from private ones', () => {
    expect(shared.ipInCidr('100.101.5.9', '100.64.0.0/10')).toBe(true)
    expect(shared.ipInCidr('::ffff:192.168.1.7', '192.168.0.0/16')).toBe(true)
    expect(shared.ipInCidr('8.8.8.8', '10.0.0.0/8')).toBe(false)
    expect(shared.ipInCidr('192.168.1.5', '192.168.1.5')).toBe(true)
    expect(shared.ipInCidr(' 10.0.0.1 ', ' 10.0.0.0/8 ')).toBe(true)
    expect(shared.ipInCidr('FD7A::1', ' fd7a::1 ')).toBe(true)
    expect(shared.ipInCidr('fd7a::2', 'fd7a::1')).toBe(false)
    expect(shared.ipInCidr('::1', '0.0.0.0/0')).toBe(false)
    expect(shared.ipInCidr('1::ffff:10.0.0.1', '110.0.0.0/8')).toBe(false)
    const badAddresses = ['1.2.3.4.5', 'x1.2.3.4', '1.2.3.4x', '1.2.3.300', 'box']
    expect(badAddresses.filter((bad) => shared.ipInCidr(bad, '0.0.0.0/1'))).toEqual([])
    expect(badAddresses.filter((bad) => shared.ipInCidr('0.0.0.0', bad))).toEqual([])
    expect(['33', '-1', '8.5', 'x'].filter((bits) => shared.ipInCidr('10.0.0.0', `10.0.0.0/${bits}`))).toEqual([])
    const open = ['203.0.113.4', '0.0.0.0', '::', '::ffff:8.8.8.8', '2001:db8::1', '2001:fc::1']
    const closed = ['127.0.0.1', '100.70.1.1', '10.1.1.1', '172.16.0.1', '192.168.0.9', '169.254.1.1', '::1', '::ffff:10.0.0.1', 'FE80::1', 'fc00::1', 'fd00::1', 'git.example.com']
    expect([...open, ...closed].filter((address) => shared.isPublicAddress(address))).toEqual(open)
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

describe('peer-protocol: relay', () => {
  const id = 'ab'.repeat(8)
  const print = 'CD'.repeat(32)

  it('builds the route clients dial, replacing a machine that is already in it', () => {
    expect(shared.relayRouteFor(` relay://r.example.com:1#${print} `, id)).toBe(`relay://r.example.com:1/${id}#${print}`)
    expect(shared.relayRouteFor('relay://r.example.com//', id)).toBe(`relay://r.example.com/${id}`)
    expect(shared.relayRouteFor(`relay://r.example.com/${'0'.repeat(16)}#${print}`, id)).toBe(`relay://r.example.com/${id}#${print}`)
    expect(shared.relayRouteFor(`relay://${'0'.repeat(16)}/more`, id)).toBe(`relay://${'0'.repeat(16)}/more/${id}`)
    expect([undefined, null, '', '  '].filter((none) => shared.relayRouteFor(none, id) !== undefined)).toEqual([])
  })

  it('reads a relay address, with or without machine and fingerprint', () => {
    expect(shared.parseRelayUrl(' relay://r.example.com ')).toEqual({ host: 'r.example.com', port: 47833, peerId: undefined, fingerprint: undefined })
    expect(shared.parseRelayUrl(`relay://r:5/${id}#${'cd:'.repeat(31)}cd`)).toEqual({ host: 'r', port: 5, peerId: id, fingerprint: print })
    const bad = ['', 'r.example.com', 'xrelay://r', 'relay://r:0', `relay://r/${id}/more`, 'relay://r#short']
    expect(bad.filter((text) => shared.parseRelayUrl(text) !== null)).toEqual([])
  })

  it('tells a relay address from any other', () => {
    expect(shared.isRelayAddress('relay://r')).toBe(true)
    expect(['r.example.com', 'see relay://', '', null, undefined].filter((other) => shared.isRelayAddress(other))).toEqual([])
  })

  it('ignores control lines that are not frames', () => {
    expect(['not json', 'null', '{"t":7}', '{}'].filter((line) => shared.parseRelayFrame(line) !== null)).toEqual([])
  })
})

it.each([
  ['tunnel', ['127.0.0.1', 'localhost', '::1', ' LOCALHOST ']],
  ['tailnet', ['nas.tail1234.ts.net', '100.64.3.3']],
  ['lan', ['192.168.1.20', 'my-pc.local', 'printer.lan', 'box.home', 'nas']],
  ['wan', ['git.example.com', '8.8.8.8', '2001:db8::5']],
  ['relay', ['relay://r.example.com/abc']],
])('knows that a %s address is one', (kind, hosts) => {
  expect(hosts.filter((host) => shared.classifyTransport(host) !== kind)).toEqual([])
})
