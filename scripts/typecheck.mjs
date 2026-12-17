/**
 * npm run typecheck
 *
 * tsconfig includes Next's generated route types (.next/types), which check
 * that every page and route exports what Next expects. Those files are written
 * by `next build` / `next dev` and are never cleaned up, so after a route is
 * deleted a plain `tsc` fails on a validator that still imports it - an error
 * about the cache, not the code.
 *
 * So: throw the generated types away, regenerate them from the routes that
 * exist now (`next typegen`, no build needed), then type-check everything.
 */
import { rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

for (const dir of ['.next/types', '.next/dev/types']) {
  rmSync(dir, { recursive: true, force: true })
}

// The installed binaries, run by this same Node: no shell, no npx lookup.
function run(bin, args) {
  const result = spawnSync(process.execPath, [require.resolve(bin), ...args], { stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run('next/dist/bin/next', ['typegen'])
run('typescript/bin/tsc', ['--noEmit', '--incremental', 'false'])
