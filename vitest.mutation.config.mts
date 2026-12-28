import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

const GIT_AND_PEER_LOGIC = 'change-feed,change-scene,change-story,classify-git-args,forge-guards,forge-protocol,gerrit-utils,parse-raw-log,peer-access,peer-protocol,qr,rebase-plan,redact-auth,replay-player,update-channel'

// Only the tests that need no repository, server or page: Stryker runs them
// once for every mutant.
export default defineConfig({
  resolve: { alias: { '@gitgud/peer-protocol': resolve(import.meta.dirname, 'packages/peer-protocol/src/index.ts') } },
  test: {
    environment: 'node',
    expect: { requireAssertions: true },
    include: [
      '{src,test}/**/*.properties.test.ts',
      'src/renderer/test/*.test.ts',
      'apps/companion/test/*.test.ts',
      'test/frontend/conflict-diff.test.ts',
      `test/backend/{${GIT_AND_PEER_LOGIC}}.test.ts`,
    ],
  },
})
