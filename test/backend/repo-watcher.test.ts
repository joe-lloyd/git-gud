// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import simpleGit, { type SimpleGit } from 'simple-git'
import { GitService } from '../../src/main/git-service'
import { createRepoWatcher } from '../../src/main/peer-host-core'

describe('createRepoWatcher', () => {
  let root: string
  let repo: string
  let git: SimpleGit
  let events: number
  let stop: () => void

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const until = async (n: number) => {
    for (let i = 0; i < 100 && events < n; i++) await wait(50)
    return events
  }
  const commit = (g: SimpleGit, message: string) => g.raw(['commit', '-q', '--allow-empty', '-m', message])
  const watch = async (path: string, opts?: { worktree?: boolean }) => {
    stop = createRepoWatcher(path, (kind) => { if (kind === 'repo') events++ }, opts)
    await wait(300) // let the OS watcher settle, or it reports the setup
  }

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'gg-watch-')))
    repo = join(root, 'repo')
    await simpleGit(root).init(['--initial-branch=main', repo])
    git = simpleGit(repo)
    await git.addConfig('user.name', 'T')
    await git.addConfig('user.email', 't@t.t')
    await commit(git, 'first')
    await wait(300)
    events = 0
    stop = () => {}
  })
  afterEach(() => { stop(); rmSync(root, { recursive: true, force: true }) })

  it('reports a change that lands right after another one was reported', async () => {
    await watch(repo)
    await commit(git, 'second')
    expect(await until(1)).toBe(1)
    await commit(git, 'third')
    expect(await until(2)).toBe(2)
  })

  it('reports commits and branches made in a linked worktree', async () => {
    const linked = join(root, 'linked')
    await git.raw(['worktree', 'add', '-q', '-b', 'topic', linked])
    await wait(300)
    await watch(linked)
    await commit(simpleGit(linked), 'on topic')
    expect(await until(1)).toBe(1)
    await simpleGit(linked).raw(['switch', '-q', '--detach'])
    expect(await until(2)).toBe(2)
  })

  it('stays quiet while the app reads the repo, or every refresh would cause the next', async () => {
    await watch(repo, { worktree: true })
    writeFileSync(join(repo, 'a.txt'), 'a\n')
    expect(await until(1)).toBe(1)
    const service = new GitService(repo)
    await Promise.all([
      service.getLog(), service.getBranches(), service.getTags(), service.getStashes(),
      service.getStatus(), service.getWorktrees(), service.getRemotes(), service.getOtherRefNamespaces(),
    ])
    await wait(2500)
    expect(events).toBe(1)
  })
})
