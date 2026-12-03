import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const esbuildBin = resolve(repoRoot, 'node_modules/.bin/esbuild')
const outDir = resolve(here, 'plugins')

mkdirSync(outDir, { recursive: true })

const plugins = [
  { name: 'memory-embedder', entry: 'packages/memory/memory-embedder/src/index.ts' },
  { name: 'memory-sqlite', entry: 'packages/memory/memory-sqlite/src/index.ts' },
  { name: 'memory-ingestor', entry: 'packages/memory/memory-ingestor/src/index.ts' },
  { name: 'tool-memory', entry: 'packages/memory/tool-memory/src/index.ts' },
  { name: 'command-check', entry: 'packages/memory/command-check/src/index.ts' },
]

const external = [
  'node:*',
  '@deepseek-ai/cordis',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/dsh-agent',
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-commands',
  '@deepseek-ai/dsh-commands/brand',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
  '@deepseek-ai/dsh-session/types',
  '@deepseek-ai/dsh-system-prompt',
  '@deepseek-ai/dsh-tools',
]

const aliases = {
  '@deepseek-ai/dsh-memory': resolve(repoRoot, 'packages/memory/memory/src/index.ts'),
  '@deepseek-ai/dsh-memory/types': resolve(repoRoot, 'packages/memory/memory/src/types.ts'),
  '@deepseek-ai/dsh-memory/brand': resolve(repoRoot, 'packages/memory/memory/src/brand.ts'),
  '@deepseek-ai/dsh-memory-ingestor': resolve(repoRoot, 'packages/memory/memory-ingestor/src/index.ts'),
  '@deepseek-ai/dsh-memory-ingestor/chunker': resolve(repoRoot, 'packages/memory/memory-ingestor/src/chunker.ts'),
}

const aliasArgs = Object.entries(aliases).map(([k, v]) => `--alias:${k}=${v}`)
const externalArgs = external.map((e) => `--external:${e}`)

for (const plugin of plugins) {
  execFileSync(
    esbuildBin,
    [
      resolve(repoRoot, plugin.entry),
      '--bundle',
      '--format=esm',
      '--platform=node',
      '--target=node24',
      `--outfile=${resolve(outDir, `${plugin.name}.mjs`)}`,
      ...externalArgs,
      ...aliasArgs,
    ],
    { stdio: 'inherit' },
  )
}

console.log(`Built ${plugins.length} ARCline memory plugin bundles into ${outDir}`)
