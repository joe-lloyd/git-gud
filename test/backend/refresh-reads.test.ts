// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import simpleGit, { type SimpleGit } from 'simple-git'
import { GitService, type GitActivity } from '../../src/main/git-service'

// The reads behind every refresh. They run on each window focus, so what they
// spawn is part of the contract along with what they return.
describe('refresh reads', () => {
  let root: string
  let repo: string
  let git: SimpleGit
  let activity: GitActivity[]
  let service: GitService

  const commitFile = async (g: SimpleGit, dir: string, name: string, text: string) => {
    writeFileSync(join(dir, name), text)
    await g.add(name)
    await g.commit(`${name}: ${text.trim()}`)
  }
  const identify = async (g: SimpleGit) => {
    await g.addConfig('user.name', 'T')
    await g.addConfig('user.email', 't@t.t')
  }
  const commands = () => activity.map((a) => a.args.join(' '))
  const settle = () => new Promise((r) => setTimeout(r, 50))

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'gg-reads-')))
    repo = join(root, 'repo')
    git = simpleGit(root)
    await git.init(['--initial-branch=main', repo])
    git = simpleGit(repo)
    await identify(git)
    await commitFile(git, repo, 'a.txt', 'one\n')
    activity = []
    service = new GitService(repo, undefined, (rec) => activity.push(rec))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads the status of a clean repo with three commands and no diff', async () => {
    const status = await service.getStatus()
    await settle()
    expect(status).toMatchObject({ staged: [], unstaged: [], untracked: [], branch: 'main', inBisect: false })
    expect(activity).toHaveLength(3)
    expect(commands().filter((c) => c.startsWith('diff'))).toEqual([])
  })

  it('still counts lines for staged and unstaged edits', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(repo, 'b.txt'), 'b\n')
    await git.add('b.txt')
    const status = await service.getStatus()
    expect(status.staged).toEqual([{ path: 'b.txt', status: 'A', add: 1, del: 0 }])
    expect(status.unstaged).toEqual([{ path: 'a.txt', status: 'M', add: 1, del: 0 }])
  })

  it('counts lines for a renamed file and for one with a non-ASCII name', async () => {
    await commitFile(git, repo, 'old.txt', '1\n2\n3\n4\n5\n')
    await commitFile(git, repo, '日本.txt', 'x\n')
    await git.mv('old.txt', 'new.txt')
    writeFileSync(join(repo, 'new.txt'), '1\n2\n3\n4\n5\n6\n')
    writeFileSync(join(repo, '日本.txt'), 'y\n')
    await git.add('.')
    expect((await service.getStatus()).staged).toEqual([
      { path: 'new.txt', status: 'R', add: 1, del: 0 },
      { path: '日本.txt', status: 'M', add: 1, del: 1 },
    ])
  })

  it('counts ahead and behind, and reports neither once the upstream is gone', async () => {
    const remote = join(root, 'remote.git')
    const other = join(root, 'other')
    await git.raw(['init', '--bare', '--initial-branch=main', remote])
    await git.addRemote('origin', remote)
    await git.push(['-u', 'origin', 'main'])
    await simpleGit(root).clone(remote, other)
    const otherGit = simpleGit(other)
    await identify(otherGit)
    await commitFile(otherGit, other, 'c.txt', 'c\n')
    await otherGit.push()
    await commitFile(git, repo, 'd.txt', 'd\n')
    await commitFile(git, repo, 'e.txt', 'e\n')
    await git.fetch()
    expect(await service.getStatus()).toMatchObject({ ahead: 2, behind: 1 })

    await git.raw(['update-ref', '-d', 'refs/remotes/origin/main'])
    expect(await service.getStatus()).toMatchObject({ ahead: 0, behind: 0 })
  })

  it('names a conflicted file with a non-ASCII path the way it is on disk', async () => {
    const name = '日本 語.txt'
    await commitFile(git, repo, name, 'base\n')
    await git.checkoutLocalBranch('topic')
    await commitFile(git, repo, name, 'topic\n')
    await git.checkout('main')
    await commitFile(git, repo, name, 'main\n')
    await git.raw(['merge', 'topic']).catch(() => {})

    expect((await service.getStatus()).conflict).toMatchObject({ op: 'merge', conflictedFiles: [name] })
    expect(await service.getConflictState()).toMatchObject({ op: 'merge', conflictedFiles: [name] })
  })

  it('sees a running bisect', async () => {
    await service.bisectStart()
    expect((await service.getStatus()).inBisect).toBe(true)
    expect(await service.isBisecting()).toBe(true)
  })

  it('shows what a merge brought in, without asking git for parents the log already gave', async () => {
    await git.checkoutLocalBranch('topic')
    await commitFile(git, repo, 'topic.txt', 'topic\n')
    await git.checkout('main')
    await commitFile(git, repo, 'main.txt', 'main\n')
    await git.raw(['merge', '--no-ff', '--no-edit', 'topic'])
    const [merge] = await service.getLog()
    await settle()
    activity.length = 0

    expect(await service.getCommitFiles(merge.sha)).toEqual([{ path: 'topic.txt', status: 'A' }])
    expect(await service.getCommitFileDiff(merge.sha, 'topic.txt')).toContain('+topic')
    await settle()
    expect(activity).toHaveLength(2)
  })

  it('sees a merge paused in a linked worktree whose path holds a line break', async () => {
    const odd = join(root, 'line\nbreak')
    await git.raw(['init', '--initial-branch=main', odd])
    const oddGit = simpleGit(odd)
    await identify(oddGit)
    await commitFile(oddGit, odd, 'f.txt', 'base\n')
    await oddGit.checkoutLocalBranch('topic')
    await commitFile(oddGit, odd, 'f.txt', 'topic\n')
    await oddGit.checkout('main')
    await commitFile(oddGit, odd, 'f.txt', 'main\n')
    const linked = join(root, 'linked')
    await oddGit.raw(['worktree', 'add', '-b', 'work', linked])
    await simpleGit(linked).raw(['merge', 'topic']).catch(() => {})

    expect(await new GitService(linked).getConflictState()).toMatchObject({ op: 'merge', conflictedFiles: ['f.txt'] })
  })

  it('aborting a stash re-apply leaves edits in files its names would match as a pattern', async () => {
    await commitFile(git, repo, '語[ab].txt', 'base\n')
    await commitFile(git, repo, '語a.txt', 'base\n')
    writeFileSync(join(repo, '語[ab].txt'), 'stashed\n')
    await git.stash()
    await commitFile(git, repo, '語[ab].txt', 'moved on\n')
    writeFileSync(join(repo, '語a.txt'), 'my edit\n')
    await git.raw(['stash', 'pop']).catch(() => {})
    expect((await service.getConflictState()).op).toBe('stash')

    expect(await service.operationAbort('stash')).toEqual({ success: true })
    expect(readFileSync(join(repo, '語[ab].txt'), 'utf8')).toBe('moved on\n')
    expect(readFileSync(join(repo, '語a.txt'), 'utf8')).toBe('my edit\n')
  })

  it('refuses a repo whose index is damaged', async () => {
    writeFileSync(join(repo, '.git', 'index'), 'garbage')
    expect(await service.isRepo()).toBe(false)
  })

  it('accepts a worktree and refuses a plain folder and a bare repo', async () => {
    const bare = join(root, 'bare.git')
    await git.raw(['init', '--bare', bare])
    expect(await service.isRepo()).toBe(true)
    expect(await new GitService(root).isRepo()).toBe(false)
    expect(await new GitService(bare).isRepo()).toBe(false)
  })
})
