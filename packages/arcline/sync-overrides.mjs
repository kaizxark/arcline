import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const overridesRoot = resolve(here, 'overrides/@deepseek-ai')

rmSync(overridesRoot, { recursive: true, force: true })
mkdirSync(overridesRoot, { recursive: true })

const packageDirs = []

for (const group of readdirSync(resolve(repoRoot, 'packages'), { withFileTypes: true })) {
  if (!group.isDirectory()) continue
  if (group.name === 'arcline' || group.name === 'test-support') continue
  const groupDir = resolve(repoRoot, 'packages', group.name)
  for (const pkg of readdirSync(groupDir, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    packageDirs.push(resolve(groupDir, pkg.name))
  }
}
packageDirs.push(resolve(repoRoot, 'apps/cli'))

const fullManifestPackages = new Set([
  '@deepseek-ai/dsh-message-quotes',
  '@deepseek-ai/dsh-client-ui-file-drag',
  '@deepseek-ai/dsh-deliverable-file-references',
  '@deepseek-ai/dsh-official-bundles',
  '@deepseek-ai/dsh-plugin-detail',
  '@deepseek-ai/dsh-web-app',
])

const skipPackages = new Set([
  '@deepseek-ai/dsh-ptc-runtime-node',
])

let copied = 0
for (const pkgDir of packageDirs) {
  const pkgJsonPath = join(pkgDir, 'package.json')
  const libDir = join(pkgDir, 'lib')
  if (!existsSync(pkgJsonPath) || !existsSync(libDir)) continue
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
  if (!pkg.name?.startsWith('@deepseek-ai/')) continue
  if (skipPackages.has(pkg.name)) continue
  const unscoped = pkg.name.slice('@deepseek-ai/'.length)
  const destPkg = join(overridesRoot, unscoped)
  const destLib = join(destPkg, 'lib')
  cpSync(libDir, destLib, {
    recursive: true,
    filter: (src) => {
      if (src.endsWith('.map') || src.endsWith('.tsbuildinfo')) return false
      if (src.endsWith('/types') || src.includes('/types/')) return false
      return true
    },
  })
  if (fullManifestPackages.has(pkg.name)) {
    cpSync(pkgJsonPath, join(destPkg, 'package.json'))
    for (const extra of ['cordis.patch.yml', 'presets', 'locale']) {
      const extraSrc = join(pkgDir, extra)
      if (existsSync(extraSrc)) {
        cpSync(extraSrc, join(destPkg, extra), { recursive: true })
      }
    }
  }
  copied++
}

console.log(`Synced ${copied} package overrides into ${overridesRoot}`)
