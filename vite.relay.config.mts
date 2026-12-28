import { defineConfig } from 'vite'
import { builtinModules } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
// Single-file rendezvous/relay service: src/relay/main.ts → out/relay/main.js
export default defineConfig({
  resolve: { alias: { '@gitgud/peer-protocol': resolve(import.meta.dirname, 'packages/peer-protocol/src/index.ts') } },
  define: { __RELAY_VERSION__: JSON.stringify(pkg.version) },
  build: {
    ssr: 'src/relay/main.ts', outDir: 'out/relay', emptyOutDir: true, target: 'node20', minify: false, sourcemap: false,
    rolldownOptions: { output: { format: 'cjs', entryFileNames: 'main.js', codeSplitting: false }, external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)] },
  },
  ssr: { noExternal: true, target: 'node' },
})
