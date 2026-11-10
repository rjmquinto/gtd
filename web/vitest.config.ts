import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
    clearMocks: true,
    // The 5 s testTimeout stays the default. A test over 1.5 s is flagged in
    // the run's output: on a slow CI runner it is the next "timed out in
    // 5000ms". Make it cheaper (paste long text, it.each per case) instead of
    // raising its timeout. See web/DOX.md.
    slowTestThreshold: 1500,
  },
})
