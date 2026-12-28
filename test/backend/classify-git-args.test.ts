import { describe, it, expect } from 'vitest'
import { classifyGitArgs, classifyPullError, isMissingRemoteRef, parseOverwrittenFiles } from '../../src/main/git-service'

// The git-activity console hides `read` commands by default (routine refresh
// polling) and always shows `write` commands (mutations). Anything unknown
// must default to `write` so a new mutation is never silently hidden.

describe('classifyGitArgs', () => {
  it('classifies the refresh-polling commands as reads', () => {
    const reads: string[][] = [
      ['log', '--all', '--parents'],
      ['status', '--porcelain', '-b'],
      ['for-each-ref', '--format=%(refname)', 'refs/heads'],
      ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      ['stash', 'list', '--format=%H'],
      ['worktree', 'list', '--porcelain'],
      ['rev-list', '--left-right', '--count', 'main...@{u}'],
      ['diff', '--cached', '--numstat'],
      ['show', '-s', '--format=%P', 'abc123'],
      ['remote', '-v'],
      ['config', '--get', 'user.name'],
      ['rerere', 'status'],
      ['clean', '-n', '-d'],
      ['branch', '--list', 'feature'],
      ['tag'],
    ]
    for (const args of reads) {
      expect(classifyGitArgs(args), args.join(' ')).toBe('read')
    }
  })

  it('classifies mutations as writes', () => {
    const writes: string[][] = [
      ['commit', '-m', 'msg'],
      ['rebase', '--autostash', 'main'],
      ['reset', '--hard', 'abc123'],
      ['cherry-pick', 'abc123'],
      ['revert', '--no-edit', 'abc123'],
      ['merge', 'feature'],
      ['pull', '--rebase'],
      ['push', '-u', 'origin', 'main'],
      ['checkout', 'main'],
      ['stash', 'push', '--include-untracked'],
      ['branch', '-D', 'old'],
      ['tag', 'v1.0', 'abc123'],
      ['remote', 'add', 'origin', 'url'],
      ['clean', '-f', '-d'],
      ['config', 'user.name', 'Joe'],
      ['worktree', 'add', '/tmp/wt', 'branch'],
    ]
    for (const args of writes) {
      expect(classifyGitArgs(args), args.join(' ')).toBe('write')
    }
  })

  it('sees through leading -c / -C global flags to the real subcommand', () => {
    expect(classifyGitArgs(['-c', 'http.x.extraheader=…', 'push'])).toBe('write')
    expect(classifyGitArgs(['-c', 'a=b', '-c', 'c=d', 'fetch'])).toBe('write')
    expect(classifyGitArgs(['-C', '/repo', 'status'])).toBe('read')
    expect(classifyGitArgs(['-c', 'a=b', 'log', '--all'])).toBe('read')
  })

  it('defaults unknown commands to write (never hide a possible mutation)', () => {
    expect(classifyGitArgs(['frobnicate'])).toBe('write')
    expect(classifyGitArgs([])).toBe('write')
  })
})

// Pull error classification — ff-only refusals get their own kind so the UI
// can explain instead of offering merge/rebase recovery.
describe('classifyPullError', () => {
  it('classifies the refusals the runner can fix', () => {
    expect(classifyPullError('error: Your local changes to the following files would be overwritten by merge:\n\ta.txt')).toBe('dirty')
    expect(classifyPullError('error: Your local changes would be overwritten by cherry-pick.')).toBe('dirty')
    expect(classifyPullError('error: cannot pull with rebase: You have unstaged changes.')).toBe('dirty')
    expect(classifyPullError('error: The following untracked working tree files would be overwritten by checkout:\n\tn.txt')).toBe('untracked')
  })
  it('ignores the "pulling without specifying" warning git 2.27 to 2.33 print on every pull', () => {
    const warning = 'warning: Pulling without specifying how to reconcile divergent branches is\ndiscouraged. You can squelch this message by running one of the following\ncommands sometime before your next pull:\n'
    expect(classifyPullError(`${warning}\nerror: The following untracked working tree files would be overwritten by merge:\n\tnotes.txt\nAborting`)).toBe('untracked')
    expect(classifyPullError(`${warning}\nerror: Your local changes to the following files would be overwritten by merge:\n\ta.txt`)).toBe('dirty')
    expect(classifyPullError('fatal: Need to specify how to reconcile divergent branches.')).toBe('diverged')
  })
  it('classifies paused operations and conflicts', () => {
    expect(classifyPullError('error: You have not concluded your merge (MERGE_HEAD exists).')).toBe('in-progress')
    expect(classifyPullError('error: cherry-pick is already in progress')).toBe('in-progress')
    expect(classifyPullError('CONFLICT (content): Merge conflict in a.txt\nAutomatic merge failed; fix conflicts and then commit the result.')).toBe('conflict')
    expect(classifyPullError('error: could not apply 1234567... msg\nhint: After resolving the conflicts, mark them with')).toBe('conflict')
  })
  it('extracts every path from a would-be-overwritten message', () => {
    const msg = 'Error: error: The following untracked working tree files would be overwritten by merge:\n\tnotes.txt\n\tdocs/a b.md\nPlease move or remove them before you merge.\nAborting'
    expect(parseOverwrittenFiles(msg)).toEqual(['notes.txt', 'docs/a b.md'])
    expect(parseOverwrittenFiles('nothing here')).toEqual([])
  })
  it('classifies a refused fast-forward', () => {
    expect(classifyPullError('fatal: Not possible to fast-forward, aborting.')).toBe('not-ff')
  })
  it('keeps diverged distinct from not-ff', () => {
    expect(classifyPullError('You have divergent branches and need to specify how to reconcile them.')).toBe('diverged')
  })
})

describe('isMissingRemoteRef', () => {
  it('classifies only the missing-ref error', () => {
    expect(isMissingRemoteRef("error: unable to delete 'master': remote ref does not exist")).toBe(true)
    expect(isMissingRemoteRef('error: failed to push some refs')).toBe(false)
    expect(isMissingRemoteRef('fatal: Authentication failed')).toBe(false)
  })
})
