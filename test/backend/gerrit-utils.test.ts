import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  parseGitReview,
  urlLooksLikeGerrit,
  parseRemoteUrl,
  projectFromRemoteUrl,
  hostFromRemoteUrl,
  detectGerrit,
  buildReviewRefspec,
  buildCreateRefRequest,
  classifyReviewPushError,
  stripXssiPrefix,
  mapGerritChange,
  cookieHeaderForHost,
  canonicalGerritRestHost,
  buildChangeRefFetchSpecs,
  changeRefKeepSet,
  gerritPatchsetRef,
} from '../../src/main/gerrit-utils'

describe('parseGitReview', () => {
  it('parses the [gerrit] section', () => {
    const content = [
      '# review config',
      '[gerrit]',
      'host=review.example.org',
      'port=29418',
      'project=tools/git-gud.git',
      'defaultbranch=main',
    ].join('\n')
    expect(parseGitReview(content)).toEqual({
      host: 'review.example.org',
      port: '29418',
      project: 'tools/git-gud',
      defaultBranch: 'main',
    })
  })

  it('ignores keys outside the [gerrit] section', () => {
    const content = ['project=stray', '[ Gerrit ]', 'host=yes.example.org', '[other]', 'host=nope.example.org'].join('\n')
    expect(parseGitReview(content)).toMatchObject({ host: 'yes.example.org', project: undefined })
  })

  it('tolerates spaces, comments and lines without a value', () => {
    const content = ['  [gerrit]  ', ' host = a.example.org ', '#port=1', ';port=2', '[other] x', '#[other]', 'project=a.github/b', 'projects'].join('\r\n')
    expect(parseGitReview(content)).toEqual({ host: 'a.example.org', port: undefined, project: 'a.github/b', defaultBranch: undefined })
  })

  it('handles an empty file', () => {
    expect(parseGitReview('')).toEqual({
      host: undefined, port: undefined, project: undefined, defaultBranch: undefined,
    })
  })
})

describe('urlLooksLikeGerrit', () => {
  it.each([
    'ssh://jdoe@review.example.org:29418/tools/repo',
    'jdoe@gerrit.example.org:tools/repo.git',
    'https://gerrit.wikimedia.org/r/mediawiki/core',
    'https://example.org/gerrit/tools/repo',
    'https://review.example.org/a/tools/repo',
    // Google-hosted Gerrit and the review.* naming convention
    'https://myproject.googlesource.com/apps/frontend',
    'https://chromium.googlesource.com/chromium/src',
    'https://review.opendev.org/openstack/nova',
    'https://android-review.googlesource.com/platform/build',
    'https://googlesource.com/project',
    'https://code-review.example.org/tools/repo',
    'https://my.gerrit/tools/repo',
    'https://example.org/gerrit',
    'https://example.org/a/tools/repo',
    ' ssh://example.org:29418 ',
  ])('matches %s', (url) => {
    expect(urlLooksLikeGerrit(url)).toBe(true)
  })

  it.each([
    'git@github.com:owner/repo.git',
    'https://gitlab.com/group/project.git',
    'ssh://git@bitbucket.org:7999/proj/repo.git',
    'https://example.org/owner/gerrit-tools-name', // "gerrit" only inside a segment name
    'https://googlesource.com.example.org/repo',
    'https://preview.example.org/tools/repo',
    'https://mygerrit.example.org/tools/repo',
    'https://example.org/b/a/tools/repo',
    'ssh://example.org/a/tools/repo',
    '/srv/git/repo',
  ])('does not match %s', (url) => {
    expect(urlLooksLikeGerrit(url)).toBe(false)
  })
})

describe('parseRemoteUrl / derivations', () => {
  it('parses ssh:// URLs with port', () => {
    expect(parseRemoteUrl('ssh://jdoe@review.example.org:29418/tools/repo')).toEqual({
      protocol: 'ssh', host: 'review.example.org', port: '29418', path: '/tools/repo',
    })
  })

  it('parses scp-like URLs', () => {
    expect(parseRemoteUrl('git@host.example.org:group/repo.git')).toEqual({
      protocol: 'ssh', host: 'host.example.org', port: undefined, path: '/group/repo.git',
    })
  })

  it('parses what is left out, and refuses what is not a remote', () => {
    expect(parseRemoteUrl(' https://example.org ')).toEqual({ protocol: 'https', host: 'example.org', port: undefined, path: '/' })
    expect(parseRemoteUrl('host.example.org:repo')).toEqual({ protocol: 'ssh', host: 'host.example.org', path: '/repo' })
    const others = ['/srv/git/repo', './repo', './a/b:c', 'https://', 'https://example.org:port/x', 'see https://example.org/x']
    expect(others.filter((other) => parseRemoteUrl(other) !== null)).toEqual([])
  })

  it('derives the project name, stripping /a/ and .git', () => {
    expect(projectFromRemoteUrl('host:/srv/a/b.github/')).toBe('srv/a/b.github')
    expect(projectFromRemoteUrl('https://example.org//')).toBeUndefined()
    expect(projectFromRemoteUrl('https://example.org//tools//')).toBe('tools')
    expect(projectFromRemoteUrl('/srv/git/repo')).toBeUndefined()
    expect(projectFromRemoteUrl('https://review.example.org/a/tools/repo.git')).toBe('tools/repo')
    expect(projectFromRemoteUrl('ssh://jdoe@review.example.org:29418/tools/repo')).toBe('tools/repo')
  })

  it('derives an https host only from http(s) remotes', () => {
    expect(hostFromRemoteUrl('https://review.example.org/tools/repo')).toBe('https://review.example.org')
    expect(hostFromRemoteUrl('https://review.example.org:8443/tools/repo')).toBe('https://review.example.org:8443')
    expect(hostFromRemoteUrl('ssh://jdoe@review.example.org:29418/tools/repo')).toBeUndefined()
  })
})

describe('detectGerrit', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'gerrit-detect-'))
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
  })
  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('reports nothing for a plain GitHub repo, with or without a hook of its own', () => {
    writeFileSync(join(repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\nexit 0\n')
    writeFileSync(join(repo, '.gitreview'), '[other]\nhost=x\n')
    const github = { name: 'origin', url: 'https://github.com/owner/repo.git' }
    expect(detectGerrit(repo, [github])).toEqual({
      likely: false, signals: [], remote: 'origin', host: 'https://github.com', project: 'owner/repo', defaultBranch: undefined,
    })
    expect(detectGerrit(repo, []).remote).toBeUndefined()
  })

  it('pushes to the Gerrit remote, else to origin, else to the first one', () => {
    const [fork, origin, review] = [
      { name: 'fork', url: 'https://github.com/me/repo' }, { name: 'origin', url: 'https://github.com/owner/repo' }, { name: 'review', url: 'https://review.example.org/repo' },
    ]
    expect(detectGerrit(repo, [fork, origin, review]).remote).toBe('review')
    expect(detectGerrit(repo, [fork, origin]).remote).toBe('origin')
    expect(detectGerrit(repo, [fork]).remote).toBe('fork')
  })

  it('takes a project without a host from .gitreview', () => {
    writeFileSync(join(repo, '.gitreview'), '[gerrit]\nproject=tools/repo\n')
    expect(detectGerrit(repo, [])).toMatchObject({ likely: true, host: undefined, project: 'tools/repo' })
  })

  it('flags .gitreview and harvests host/project/branch from it', () => {
    writeFileSync(
      join(repo, '.gitreview'),
      '[gerrit]\nhost=review.example.org\nproject=tools/repo\ndefaultbranch=stable',
    )
    const d = detectGerrit(repo, [{ name: 'origin', url: 'git@github.com:owner/repo.git' }])
    expect(d.likely).toBe(true)
    expect(d.signals).toContain('.gitreview')
    expect(d.host).toBe('https://review.example.org')
    expect(d.project).toBe('tools/repo')
    expect(d.defaultBranch).toBe('stable')
  })

  it('flags a Gerrit-looking remote URL and derives project/host from it', () => {
    const d = detectGerrit(repo, [
      { name: 'origin', url: 'https://review.example.org/a/tools/repo' },
    ])
    expect(d.likely).toBe(true)
    expect(d.signals).toContain('remote-url:origin')
    expect(d.remote).toBe('origin')
    expect(d.host).toBe('https://review.example.org')
    expect(d.project).toBe('tools/repo')
  })

  it('flags a commit-msg hook that inserts Change-Id', () => {
    writeFileSync(join(repo, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\n# add Change-Id\n')
    const d = detectGerrit(repo, [{ name: 'origin', url: 'git@github.com:owner/repo.git' }])
    expect(d.likely).toBe(true)
    expect(d.signals).toContain('commit-msg-hook')
  })
})

describe('buildReviewRefspec', () => {
  const base = { remote: 'origin', targetBranch: 'main' }

  it('builds the bare refspec', () => {
    expect(buildReviewRefspec(base)).toBe('HEAD:refs/for/main')
  })

  it('appends single options', () => {
    expect(buildReviewRefspec({ ...base, wip: true })).toBe('HEAD:refs/for/main%wip')
    expect(buildReviewRefspec({ ...base, ready: true })).toBe('HEAD:refs/for/main%ready')
    expect(buildReviewRefspec({ ...base, private: true })).toBe('HEAD:refs/for/main%private')
    expect(buildReviewRefspec({ ...base, topic: 'login-fix' })).toBe('HEAD:refs/for/main%topic=login-fix')
  })

  it('joins multiple options with commas, topic first', () => {
    expect(buildReviewRefspec({ ...base, topic: 't1', wip: true, private: true })).toBe(
      'HEAD:refs/for/main%topic=t1,wip,private',
    )
  })

  it('ignores a blank topic and trims whitespace', () => {
    expect(buildReviewRefspec({ ...base, topic: '   ' })).toBe('HEAD:refs/for/main')
    expect(buildReviewRefspec({ ...base, topic: ' t ' })).toBe('HEAD:refs/for/main%topic=t')
  })

  it('targets other branches', () => {
    expect(buildReviewRefspec({ remote: 'gerrit', targetBranch: 'stable-3.9' })).toBe(
      'HEAD:refs/for/stable-3.9',
    )
  })
})

describe('classifyReviewPushError', () => {
  it('classifies missing Change-Id', () => {
    expect(
      classifyReviewPushError('remote: ERROR: commit 1234: missing Change-Id in message footer'),
    ).toBe('missing-change-id')
  })
  it('classifies no new changes', () => {
    expect(classifyReviewPushError('! [remote rejected] HEAD -> refs/for/main (no new changes)')).toBe(
      'no-new-changes',
    )
  })
  it('falls through to unknown', () => {
    expect(classifyReviewPushError('fatal: unable to access host')).toBe('unknown')
  })
})

describe('REST plumbing', () => {
  it('strips the XSSI prefix', () => {
    expect(stripXssiPrefix(")]}'\n[{\"a\":1}]")).toBe('[{"a":1}]')
    expect(stripXssiPrefix('[{"a":1}]')).toBe('[{"a":1}]')
    expect(stripXssiPrefix(")]}'[]")).toBe('[]')
    expect(stripXssiPrefix("[\")]}'\"]")).toBe("[\")]}'\"]")
  })

  it('maps a Gerrit change entry', () => {
    const change = mapGerritChange('https://review.example.org/', {
      change_id: 'I' + 'a'.repeat(40),
      _number: 4711,
      subject: 'Fix the thing',
      project: 'tools/repo',
      branch: 'main',
      updated: '2026-08-01 10:00:00.000000000',
      work_in_progress: true,
      owner: { display_name: 'Ann Author' },
      current_revision: 'deadbeef',
      revisions: {
        deadbeef: { _number: 3, ref: 'refs/changes/11/4711/3', created: '2026-08-01 10:00:00.000000000', kind: 'REWORK' },
        cafe0001: { _number: 1, created: '2026-07-28 09:00:00.000000000', kind: 'REWORK' },
        cafe0002: { _number: 2, created: '2026-07-30 09:00:00.000000000', kind: 'TRIVIAL_REBASE' },
      },
    })
    expect(change).toEqual({
      id: 'I' + 'a'.repeat(40),
      number: 4711,
      subject: 'Fix the thing',
      owner: 'Ann Author',
      branch: 'main',
      patchset: 3,
      wip: true,
      updated: '2026-08-01 10:00:00.000000000',
      url: 'https://review.example.org/c/tools%2Frepo/+/4711',
      currentSha: 'deadbeef',
      currentRef: 'refs/changes/11/4711/3',
      patchsets: [
        { sha: 'deadbeef', number: 3, created: '2026-08-01 10:00:00.000000000', kind: 'REWORK', ref: 'refs/changes/11/4711/3' },
        { sha: 'cafe0002', number: 2, created: '2026-07-30 09:00:00.000000000', kind: 'TRIVIAL_REBASE' },
        { sha: 'cafe0001', number: 1, created: '2026-07-28 09:00:00.000000000', kind: 'REWORK' },
      ],
    })
  })

  it('survives missing optional fields', () => {
    const none = { id: '', number: 0, subject: '', owner: 'unknown', branch: '', patchset: 0, wip: false, updated: '', currentSha: undefined, currentRef: undefined }
    expect(mapGerritChange(' https://review.example.org// ', {})).toEqual({ ...none, url: 'https://review.example.org/c//+/', patchsets: [] })
    expect(mapGerritChange('https://r', { current_revision: 'a' })).toMatchObject({ patchset: 0, currentSha: 'a', currentRef: undefined })
    expect(mapGerritChange('https://r', { revisions: { a: null, b: { ref: '' }, c: { ref: 7 } } }).patchsets).toEqual(
      ['a', 'b', 'c'].map((sha) => ({ sha, number: 0, created: '', kind: '' })),
    )
  })
})

describe('canonicalGerritRestHost', () => {
  it('maps googlesource clone hosts to the -review host (REST lives there)', () => {
    expect(canonicalGerritRestHost('https://myproject.googlesource.com'))
      .toBe('https://myproject-review.googlesource.com')
    expect(canonicalGerritRestHost('https://chromium.googlesource.com/chromium/src'))
      .toBe('https://chromium-review.googlesource.com/chromium/src')
    expect(canonicalGerritRestHost('HTTP://x.googlesource.com:80')).toBe('HTTP://x-review.googlesource.com:80')
  })

  it('leaves -review hosts and non-googlesource hosts alone', () => {
    expect(canonicalGerritRestHost('https://android-review.googlesource.com'))
      .toBe('https://android-review.googlesource.com')
    expect(canonicalGerritRestHost('https://review.example.org'))
      .toBe('https://review.example.org')
    expect(canonicalGerritRestHost('')).toBe('')
    expect(canonicalGerritRestHost('see https://x.googlesource.com')).toBe('see https://x.googlesource.com')
  })

  it('does not rewrite lookalike domains', () => {
    expect(canonicalGerritRestHost('https://foo.googlesource.com.evil.net'))
      .toBe('https://foo.googlesource.com.evil.net')
  })
})

describe('buildChangeRefFetchSpecs', () => {
  it('builds force refspecs into refs/gitgud/changes/<number>', () => {
    expect(buildChangeRefFetchSpecs([
      { number: 1234, currentRef: 'refs/changes/34/1234/5' },
      { number: 7, currentRef: 'refs/changes/07/7/2' },
    ])).toEqual([
      '+refs/changes/34/1234/5:refs/gitgud/changes/1234',
      '+refs/changes/07/7/2:refs/gitgud/changes/7',
    ])
  })

  it('skips entries without a proper change ref', () => {
    expect(buildChangeRefFetchSpecs([
      { number: 1, currentRef: undefined },
      { number: 0, currentRef: 'refs/changes/01/1/1' },
      { number: 2, currentRef: 'refs/heads/main' },
    ])).toEqual([])
  })

  it('mirrors older patchsets into refs/gitgud/patchsets/<n>/<ps>, never the current one twice', () => {
    expect(buildChangeRefFetchSpecs([
      {
        number: 1234,
        currentRef: 'refs/changes/34/1234/3',
        patchsets: [
          { number: 3, ref: 'refs/changes/34/1234/3' },
          { number: 2, ref: 'refs/changes/34/1234/2' },
          { number: 1 }, // server omitted the ref → derived
        ],
      },
    ])).toEqual([
      '+refs/changes/34/1234/3:refs/gitgud/changes/1234',
      '+refs/changes/34/1234/2:refs/gitgud/patchsets/1234/2',
      '+refs/changes/34/1234/1:refs/gitgud/patchsets/1234/1',
    ])
  })

  it('skips patchsets without a number or a change ref', () => {
    const patchsets = [{ number: 0, ref: 'refs/changes/01/1/0' }, { number: 1, ref: 'refs/heads/main' }]
    expect(buildChangeRefFetchSpecs([{ number: 1, currentRef: 'refs/changes/01/1/2', patchsets }])).toEqual(['+refs/changes/01/1/2:refs/gitgud/changes/1'])
    expect(buildChangeRefFetchSpecs([{ number: 1, currentRef: 'refs/changes/01/1/2' }])).toHaveLength(1)
  })

  it('derives Gerrit\'s sharded change ref', () => {
    expect(gerritPatchsetRef(1234, 5)).toBe('refs/changes/34/1234/5')
    expect(gerritPatchsetRef(7, 1)).toBe('refs/changes/07/7/1')
    expect(gerritPatchsetRef(100, 2)).toBe('refs/changes/00/100/2')
  })

  it('keep set covers the current mirror plus every older patchset', () => {
    const keep = changeRefKeepSet([
      { number: 9, currentRef: 'refs/changes/09/9/2', patchsets: [{ number: 2 }, { number: 1 }] },
      { number: 3, currentRef: 'refs/changes/03/3/1' },
      { number: 0, currentRef: 'refs/changes/00/0/1' },
    ])
    expect([...keep].sort()).toEqual([
      'refs/gitgud/changes/3',
      'refs/gitgud/changes/9',
      'refs/gitgud/patchsets/9/1',
    ])
  })
})

const line = (domain: string, expires: string, ...nameAndValue: string[]) => [domain, 'TRUE', '/', 'TRUE', expires, ...nameAndValue].join('\t')

describe('cookieHeaderForHost', () => {
  const NOW = 1_800_000_000_000 // fixed "now" (ms)
  const FILE = [
    '# Netscape HTTP Cookie File',
    '.googlesource.com\tTRUE\t/\tTRUE\t2147483647\to\tgit-user.example.com=1//abc',
    'other.example.org\tFALSE\t/\tTRUE\t2147483647\tsession\txyz',
    '#HttpOnly_.httponly.example.org\tTRUE\t/\tTRUE\t2147483647\tsecret\tvalue',
    '.expired.example.org\tTRUE\t/\tTRUE\t1000000000\told\tgone', // expired long ago
  ].join('\n')

  it('matches subdomains against a dot-prefixed cookie domain', () => {
    expect(cookieHeaderForHost(FILE, 'https://chromium.googlesource.com', NOW))
      .toBe('o=git-user.example.com=1//abc')
  })

  it('matches an exact host entry', () => {
    expect(cookieHeaderForHost(FILE, 'https://other.example.org', NOW)).toBe('session=xyz')
  })

  it('does not leak cookies to unrelated hosts', () => {
    expect(cookieHeaderForHost(FILE, 'https://evil-googlesource.com', NOW)).toBeUndefined()
    expect(cookieHeaderForHost(FILE, 'https://sub.other.example.org.evil.net', NOW)).toBeUndefined()
  })

  it('reads curl #HttpOnly_ lines', () => {
    expect(cookieHeaderForHost(FILE, 'https://www.httponly.example.org', NOW)).toBe('secret=value')
  })

  it('skips expired cookies', () => {
    expect(cookieHeaderForHost(FILE, 'https://www.expired.example.org', NOW)).toBeUndefined()
  })

  it('reads every matching line, whatever its spacing, and skips broken ones', () => {
    const file = [
      line(' A.example.org ', '0', ' one ', 'x', 'y '), line('.example.org', 'never', 'two', '2'), line('example.org', String(NOW / 1000), 'three', '3'),
      line('example.org', '0', '', 'nameless'), line('', '0', 'homeless', 'v'), 'example.org\tTRUE\t/', line('#example.org', '0', 'comment', 'v'), '',
    ].join('\n')
    expect(cookieHeaderForHost(file, 'https://a.example.org:8443/path?x=http://y', NOW)).toBe('one=x\ty; two=2; three=3')
    expect(cookieHeaderForHost(line('a.org#HttpOnly_', '0', 'n', 'v'), 'a.org', NOW)).toBeUndefined()
  })

  it('handles empty files and comments', () => {
    expect(cookieHeaderForHost('', 'https://any.example.org', NOW)).toBeUndefined()
    expect(cookieHeaderForHost('# just comments\n', 'https://any.example.org', NOW)).toBeUndefined()
  })
})

describe('buildCreateRefRequest', () => {
  const SHA = 'adb5b782e2681c68aaed2aedecf0a0b47ae7d872'

  it('builds the tag PUT with the project and tag name URL-encoded', () => {
    expect(buildCreateRefRequest('tag', 'apps/Boba2', 'v2.1.4', SHA)).toEqual({
      path: '/projects/apps%2FBoba2/tags/v2.1.4',
      body: { revision: SHA },
    })
  })

  it('adds a message for annotated tags only', () => {
    expect(buildCreateRefRequest('tag', 'p', 'v1', SHA, '  Release 1  ').body).toEqual({ revision: SHA, message: 'Release 1' })
    expect(buildCreateRefRequest('tag', 'p', 'v1', SHA, '   ').body).toEqual({ revision: SHA })
    expect(buildCreateRefRequest('branch', 'p', 'b', SHA, 'ignored').body).toEqual({ revision: SHA })
  })

  it('encodes slashes in branch names', () => {
    expect(buildCreateRefRequest('branch', 'apps/Boba2', 'release/v2.1.4', SHA).path)
      .toBe('/projects/apps%2FBoba2/branches/release%2Fv2.1.4')
  })
})
