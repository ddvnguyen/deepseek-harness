import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * The browser-use-obscura suite runs twice at different costs.
 *
 * `tests/provider.spec.ts` is pure configuration and runs from the repo root
 * (it resolves workspace packages through the root tsconfig paths).
 * `tests/obscura.e2e.ts` spawns the real `obscura` binary and a Playwright MCP
 * bridge per case, so it is deliberately outside the root include glob: it
 * needs `/mnt/workspace/bin/obscura` (or `DSH_OBSCURA_EXECUTABLE`) and a built
 * `node_modules`. Run it with this config when the engine is present:
 *
 *   npx vitest run --config packages/experimental/browser-use-obscura/tests/vitest.config.ts
 */
export default defineConfig({
  // The repo root config is what vitest picks up from here; pin the suite to
  // this package so `tests/obscura.e2e.ts` is in scope and nothing else is.
  root: join(import.meta.dirname, '..'),
  test: {
    include: ['tests/**/*.e2e.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})
