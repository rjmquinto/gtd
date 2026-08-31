import { describe, expect, it } from 'vitest'
import rawManifest from '../public/manifest.webmanifest?raw'
import indexHtml from '../index.html?raw'

// Every file under public/ that the manifest might point at.
const publicFiles = import.meta.glob('../public/**/*', { query: '?url', eager: true })
function publicFileExists(src: string): boolean {
  const key = '../public' + (src.startsWith('/') ? src : '/' + src)
  return key in publicFiles
}

interface Icon {
  src: string
  sizes?: string
  type?: string
  purpose?: string
}
interface Manifest {
  name: string
  short_name: string
  id: string
  start_url: string
  scope: string
  display: string
  theme_color: string
  background_color: string
  icons: Icon[]
  share_target: { method: string; action: string; params: Record<string, string> }
  shortcuts: { name: string; url: string; icons?: Icon[] }[]
  launch_handler: { client_mode: string[] }
}

describe('manifest.webmanifest', () => {
  it('TestManifestParsesAsJSON', () => {
    expect(() => JSON.parse(rawManifest)).not.toThrow()
  })

  const m = JSON.parse(rawManifest) as Manifest
  const hex = /^#[0-9a-fA-F]{3,8}$/

  it('TestManifestRequiredMembers', () => {
    expect(m.name).toBeTruthy()
    expect(m.short_name).toBeTruthy()
    expect(m.id).toBe('/')
    expect(m.start_url).toBe('/')
    expect(m.scope).toBe('/')
    expect(m.display).toBe('standalone')
    expect(m.theme_color).toMatch(hex)
    expect(m.background_color).toMatch(hex)
  })

  it('TestManifestHasMaskableIcon', () => {
    const maskable = m.icons.find(
      (i) =>
        i.sizes === '512x512' &&
        i.type === 'image/png' &&
        (i.purpose ?? '').includes('maskable'),
    )
    expect(maskable).toBeDefined()
    const any192 = m.icons.find(
      (i) => i.sizes === '192x192' && (i.purpose ?? 'any').includes('any'),
    )
    expect(any192).toBeDefined()
  })

  it('TestManifestShareTarget', () => {
    expect(m.share_target.method).toBe('GET')
    expect(m.share_target.action).toBe('/share')
    expect(m.share_target.params).toEqual({ title: 'title', text: 'text', url: 'url' })
  })

  it('TestManifestShortcutQuickCapture', () => {
    const sc = m.shortcuts.find((s) => s.url === '/capture')
    expect(sc).toBeDefined()
    expect(sc!.name).toBeTruthy()
    expect((sc!.icons ?? []).length).toBeGreaterThan(0)
  })

  it('TestManifestLaunchHandler', () => {
    expect(m.launch_handler.client_mode).toContain('navigate-existing')
  })

  it('TestManifestIconFilesExist', () => {
    const srcs = [
      ...m.icons.map((i) => i.src),
      ...m.shortcuts.flatMap((s) => (s.icons ?? []).map((i) => i.src)),
    ]
    for (const src of srcs) {
      expect(publicFileExists(src), src).toBe(true)
    }
  })

  it('TestIndexHtmlWiring', () => {
    expect(indexHtml).toMatch(/rel="manifest"\s+href="\/manifest\.webmanifest"/)
    const themeColor = indexHtml.match(/<meta\s+name="theme-color"\s+content="([^"]+)"/)
    expect(themeColor).not.toBeNull()
    expect(themeColor![1]).toBe(m.theme_color)
    expect(indexHtml).toContain('id="boot"')
    expect(indexHtml).toContain('id="gtd-boot-input"')
    expect(indexHtml).toContain('id="root"')
  })
})
