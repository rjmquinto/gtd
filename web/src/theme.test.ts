import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import indexHtml from '../index.html?raw'

// Read the stylesheet off disk rather than importing it: Vitest resolves a
// `.css` import to an empty stub, and neither `?raw` nor `import.meta.glob`
// escapes it, so every assertion below would pass vacuously. The path is
// relative to the Vitest root (web/); a wrong one throws here rather than
// quietly asserting nothing. See src/test/node-fs.d.ts for why there is no
// @types/node.
const indexCss = readFileSync('src/index.css', 'utf8')

// The app is light-only. That is a decision, not an oversight, and these tests
// pin the two halves of it that silently contradict each other:
//
//   - `color-scheme` tells the UA which form-control palette to paint with.
//   - every color in src/ is a light-mode color.
//
// Declaring "light dark" while shipping only light colors is exactly what put
// #111111 text on a UA-darkened <input> — black on black on the login screen
// and in every text box. If a real dark theme is ever added, these tests are
// the ones to change, deliberately, alongside it.

// Every component source, for the utility-class scans below.
const tsxSources = Object.entries(
  import.meta.glob('./**/*.tsx', { query: '?raw', import: 'default', eager: true }),
) as [string, string][]

function componentSources(): [string, string][] {
  return tsxSources.filter(([path]) => !path.includes('.test.'))
}

describe('theme and contrast', () => {
  it('TestIndexHtmlDeclaresLightColorSchemeOnly', () => {
    const meta = indexHtml.match(/<meta\s+name="color-scheme"\s+content="([^"]+)"/)
    expect(meta, 'index.html must declare a color-scheme').not.toBeNull()
    expect(meta![1].trim()).toBe('light')
  })

  it('TestCriticalCssPinsTheLightColorScheme', () => {
    // The meta tag alone does not stop Chrome for Android's "Auto dark theme"
    // from force-darkening the page; the CSS property does.
    expect(indexHtml).toMatch(/html\s*\{[^}]*color-scheme:\s*light/)
    expect(indexCss).toMatch(/html\s*\{[^}]*color-scheme:\s*light/)
  })

  it('TestBootInputPaintsItsOwnColors', () => {
    // The boot input is painted before Tailwind's stylesheet lands, so it
    // cannot rely on the base layer below. It must carry its own background
    // and color in BOTH copies of the critical CSS, or the pre-React capture
    // field — the one on the 500 ms path — is the one that goes black on black.
    for (const [name, css] of [
      ['index.html', indexHtml],
      ['index.css', indexCss],
    ] as const) {
      const rule = css.match(/#gtd-boot-input\s*\{([^}]*)\}/)
      expect(rule, `${name} must style #gtd-boot-input`).not.toBeNull()
      expect(rule![1], name).toMatch(/background:\s*#ffffff/)
      expect(rule![1], name).toMatch(/color:\s*#111111/)
    }
  })

  it('TestFormControlsGetExplicitColors', () => {
    // ~30 <input>/<textarea>/<select> across the app carry no bg/text class of
    // their own — Tailwind's preflight leaves them at `color: inherit`. One
    // base-layer rule is what makes them all legible; without it the fix would
    // have to be repeated at every call site and would be forgotten at the next.
    const base = indexCss.match(/input,\s*\n?\s*textarea,\s*\n?\s*select\s*\{([^}]*)\}/)
    expect(base, 'index.css must style form controls in the base layer').not.toBeNull()
    expect(base![1]).toMatch(/background-color:\s*#ffffff/)
    expect(base![1]).toMatch(/color:\s*#111111/)
  })

  it('TestNoLowContrastTextUtility', () => {
    // text-gray-400 (#9ca3af) is 2.5:1 on white — under the 4.5:1 AA floor, and
    // every use of it in this app was on text-xs. text-gray-500 (#6b7280) is
    // 4.8:1 and reads as de-emphasised just as well.
    const offenders = componentSources()
      .filter(([, src]) => /\btext-gray-400\b/.test(src))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('TestNoDarkVariantsWhileTheSchemeIsLightOnly', () => {
    // The guard that keeps the two halves honest: a `dark:` variant only takes
    // effect under a scheme this app does not declare, so it would be dead code
    // AND a signal that someone started a dark theme without finishing it.
    // Adding one means revisiting TestIndexHtmlDeclaresLightColorSchemeOnly.
    const offenders = componentSources()
      .filter(([, src]) => /className=[^\n]*\bdark:/.test(src))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })
})
