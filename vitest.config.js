import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Every test file builds its own database on one local server; parallel files can be slow on a laptop.
  test: { include: ['tests/**/*.test.js'], testTimeout: 30_000, hookTimeout: 30_000 },
});
