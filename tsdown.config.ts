/**
 * tsdown build config for dsh-plugin-deepeye.
 *
 * Bundles src/index.ts (and all local modules) into a single lib/index.js so
 * the published/git-installed package runs under plain Node. Framework
 * packages (@deepseek-ai/*) stay external — they resolve from the dsh
 * profile's own dependency tree at runtime.
 */
import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  dts: true,
  clean: true,
})
