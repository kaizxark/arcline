import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const overridesRoot = resolve(here, 'overrides/@deepseek-ai')

rmSync(overridesRoot, { recursive: true, force: true })
mkdirSync(overridesRoot, { recursive: true })

const packageDirs = []

// All client packages
for (const entry of readdirSync(resolve(repoRoot, 'packages/client'), { withFileTypes: true })) {
  if (entry.isDirectory()) {
    packageDirs.push(resolve(repoRoot, 'packages/client', entry.name))
  }
}

// All API packages (client faces)
for (const entry of readdirSync(resolve(repoRoot, 'packages/api'), { withFileTypes: true })) {
  if (entry.isDirectory()) {
    packageDirs.push(resolve(repoRoot, 'packages/api', entry.name))
  }
}

// Additional backend/client packages updated for ARCline
const extraPackages = [
  'packages/core/system-prompt',
  'packages/context/harness-dev-context',
  'packages/llm/llm',
  'packages/acp/acp',
  'packages/sdk/server',
  'packages/bundle/sdk-app',
  'packages/subagent/subagent-acp',
  'packages/subagent/subagent-codex',
  'packages/web/web-fetch-http',
  'packages/web/web-search-exa',
  'packages/web/web-search-perplexity',
  'packages/experimental/claude-code-mods',
  'packages/extensions/ui-cordis',
  'packages/session/message-quotes',
  'packages/session-query/session-log-export',
]

for (const rel of extraPackages) {
  packageDirs.push(resolve(repoRoot, rel))
}

let copied = 0
for (const pkgDir of packageDirs) {
  const pkgJsonPath = join(pkgDir, 'package.json')
  const libDir = join(pkgDir, 'lib')
  if (!existsSync(pkgJsonPath) || !existsSync(libDir)) continue
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
  if (!pkg.name?.startsWith('@deepseek-ai/')) continue
  const unscoped = pkg.name.slice('@deepseek-ai/'.length)
  const destLib = join(overridesRoot, unscoped, 'lib')
  cpSync(libDir, destLib, {
    recursive: true,
    filter: (src) => {
      if (src.endsWith('.map') || src.endsWith('.tsbuildinfo')) return false
      if (src.endsWith('/types') || src.includes('/types/')) return false
      return true
    },
  })
  copied++
}

console.log(`Synced ${copied} package overrides into ${overridesRoot}`)
