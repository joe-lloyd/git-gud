import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

const PAGE_TESTS = 'test/frontend/**/*.test.{ts,tsx}'

export default defineConfig({
  resolve: { alias: { '@gitgud/peer-protocol': resolve(import.meta.dirname, 'packages/peer-protocol/src/index.ts') } },
  test: {
    expect: { requireAssertions: true },
    // Integration tests spin up real git repos and run history-rewriting ops
    // (rebase, commit-tree) that exceed the 5s default when files run in
    // parallel and contend for CPU.
    testTimeout: 20000,
    hookTimeout: 20000,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['{src,packages,apps,test}/**/*.test.ts'],
          exclude: ['**/node_modules/**', PAGE_TESTS],
        },
      },
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'page',
          environment: 'jsdom',
          globals: true,
          setupFiles: ['./src/renderer/test/setup.ts'],
          include: [PAGE_TESTS],
        },
      },
    ],
  },
})
