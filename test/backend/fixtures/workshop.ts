import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { onTestFinished, vi } from 'vitest'

const START = 1_766_000_000

export interface Workshop {
  git: (args: string[]) => Promise<string>
  run: (...args: string[]) => string
  write: (file: string, text: string) => void
  commit: (message: string, files: Record<string, string>) => string
  rebaseWith: (todo: string[], message?: string) => void
  side: (branch: string) => Workshop
  wait: () => void
}

interface Bench {
  folder: string
  spare: string
  clock: { now: number }
}

function workshopIn({ folder, spare, clock }: Bench): Workshop {
  const execute = (args: string[]): string => {
    for (const name of ['GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE']) vi.stubEnv(name, `@${String(clock.now)} +0100`)
    return execFileSync('git', args, { cwd: folder, stdio: 'pipe' }).toString().trim()
  }
  const write = (file: string, text: string) => {
    const place = path.join(folder, file)
    mkdirSync(path.dirname(place), { recursive: true })
    writeFileSync(place, text)
  }
  return {
    git: (args) => new Promise((resolve) => { resolve(execute(args)) }),
    run: (...args) => execute(args),
    write,
    commit: (message, files) => {
      for (const [file, text] of Object.entries(files)) write(file, text)
      execute(['add', '-A'])
      execute(['commit', '-qm', message])
      return execute(['rev-parse', 'HEAD'])
    },
    rebaseWith: (todo, message = '') => {
      const [plan, words] = [path.join(spare, 'todo'), path.join(spare, 'message')]
      writeFileSync(plan, `${todo.join('\n')}\n`)
      writeFileSync(words, message)
      vi.stubEnv('GIT_SEQUENCE_EDITOR', `cp '${plan}'`)
      vi.stubEnv('GIT_EDITOR', `cp '${words}'`)
      execute(['rebase', '-qi', 'main'])
    },
    side: (branch) => {
      const other = path.join(spare, branch)
      execute(['worktree', 'add', '-q', '-b', branch, other])
      return workshopIn({ folder: other, spare, clock })
    },
    wait: () => { clock.now += 60 },
  }
}

export function openWorkshop(): Workshop {
  const [folder, spare] = [path.join(tmpdir(), 'gg-workshop-'), path.join(tmpdir(), 'gg-spare-')].map((prefix) => mkdtempSync(prefix))
  if (folder === undefined || spare === undefined) throw new Error('No room for a repository')
  onTestFinished(() => {
    vi.unstubAllEnvs()
    for (const place of [folder, spare]) rmSync(place, { recursive: true, force: true })
  })
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  const workshop = workshopIn({ folder, spare, clock: { now: START } })
  workshop.run('init', '-qb', 'main')
  workshop.run('config', 'user.name', 'Joe')
  workshop.run('config', 'user.email', 'joe@example.com')
  return workshop
}
