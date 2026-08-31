import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// M2: no vite-plugin-pwa, no service worker, no manifest — that is M3.
// Build output goes to web/dist and is committed so `go build ./...` works
// with no node toolchain present.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
})
