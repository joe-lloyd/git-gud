import { defineConfig, type Plugin } from 'vite'
import { builtinModules } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Bundles src/headless/main.ts → out/headless/main.js: one file, every npm
// dependency inlined (simple-git and friends), Node built-ins external.
// A build-time guard fails the build if anything drags Electron in.
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }

const noElectron = (): Plugin => ({
  name: 'headless-no-electron',
  resolveId(id) {
    if (id === 'electron') throw new Error(`headless bundle must not import "electron" (imported somewhere in the graph)`)
    return null
  },
})

export default defineConfig({
  plugins: [noElectron()],
  resolve: { alias: { '@gitgud/peer-protocol': resolve(import.meta.dirname, 'packages/peer-protocol/src/index.ts') } },
  define: { __HEADLESS_VERSION__: JSON.stringify(pkg.version) },
  build: {
    ssr: 'src/headless/main.ts',
    outDir: 'out/headless',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    sourcemap: false,
    rolldownOptions: {
      output: { format: 'cjs', entryFileNames: 'main.js', codeSplitting: false },
      external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
    },
  },
  ssr: { noExternal: true, target: 'node' },
})
