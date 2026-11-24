import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

describe('install', () => {
  it('manifestIdIsSlashAndNameIsStrata', () => {
    const m = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'))
    // "id" is permanent: changing it makes an installed app a different app.
    expect(m.id).toBe('/')
    expect(m.name).toBe('Strata')
    expect(m.start_url).toBe('/')
    expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true)
    const html = readFileSync('index.html', 'utf8')
    expect(html).toContain(`<meta name="theme-color" content="${m.theme_color}" />`)
  })

  it('serviceWorkerCachesNoApiResponse', () => {
    const cfg = readFileSync('vite.config.ts', 'utf8')
    expect(cfg).toMatch(/runtimeCaching:\s*\[\]/)
    expect(cfg).toContain('navigateFallbackDenylist: [/^\\/api\\//, /^\\/healthz$/]')
  })
})
