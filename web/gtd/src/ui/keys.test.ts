import { describe, expect, it } from 'vitest'
import keysSource from './keys.ts?raw'
import { CHORD_TARGETS, KEYMAP, isControl, isTyping } from './keys'
import type { Route } from '../routes'

// §10.5 — the keymap is pure data (no imports, no React, no Dexie). These pin its
// shape so the `?` overlay, the g-chord handler and the per-screen verb tables
// cannot drift apart.

const ALL_KINDS = [
  'app',
  'capture',
  'share',
  'inbox',
  'clarify',
  'engage',
  'engageItem',
  'engageToProject',
  'projects',
  'newProject',
  'project',
  'more',
  'templates',
  'newTemplate',
  'template',
] as const

describe('keys — the keymap', () => {
  it('everyRouteKindHasAHelpEntry', () => {
    // Compile-time exhaustiveness: adding a Route kind without listing it here
    // (and in KEYMAP.screen, which is a Record<RouteKind, …>) fails to typecheck.
    type Check = Route['kind'] extends (typeof ALL_KINDS)[number] ? true : never
    const exhaustive: Check = true
    expect(exhaustive).toBe(true)

    for (const kind of ALL_KINDS) {
      expect(KEYMAP.screen[kind], `KEYMAP.screen missing "${kind}"`).toBeDefined()
      expect(Array.isArray(KEYMAP.screen[kind])).toBe(true)
    }
    expect(Object.keys(KEYMAP.screen).sort()).toEqual([...ALL_KINDS].sort())
  })

  it('globalKeymapHasNoBareLetter', () => {
    for (const e of KEYMAP.global) {
      const ok =
        /^g [ciepm]$/.test(e.keys) || e.keys === '?' || e.keys === '/' || e.keys === 'Esc'
      expect(ok, `global entry "${e.keys}" is not a chord, ?, / or Esc`).toBe(true)
    }
  })

  it('globalKeymapHasNoMutatingAction', () => {
    for (const e of KEYMAP.global) {
      expect(['navigate', 'focus', 'overlay']).toContain(e.action)
    }
  })

  it('chordPrefixDoesNotCollideWithAnyScreenKey', () => {
    for (const [kind, rows] of Object.entries(KEYMAP.screen)) {
      for (const e of rows) {
        const tokens = e.keys.split(/[\s/]+/).filter(Boolean)
        expect(
          tokens,
          `${kind}: "${e.keys}" contains the chord prefix "g"`,
        ).not.toContain('g')
      }
    }
    // the g-chord second-press letters are never "g" either
    expect(Object.keys(CHORD_TARGETS)).not.toContain('g')
  })

  it('keysModuleImportsNothing', () => {
    expect(keysSource).not.toMatch(/^\s*import\s/m)
    expect(keysSource).not.toMatch(/\brequire\s*\(/)
    expect(keysSource).not.toMatch(/import\s*\(/)
  })

  // Extra coverage called out in the pass brief.

  it('isTypingRecognisesEditableTargetsAndRejectsTheRest', () => {
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    const editableEmptyAttr = document.createElement('div')
    editableEmptyAttr.setAttribute('contenteditable', '')
    const plainDiv = document.createElement('div')
    const button = document.createElement('button')

    expect(isTyping(input)).toBe(true)
    expect(isTyping(textarea)).toBe(true)
    expect(isTyping(select)).toBe(true)
    expect(isTyping(editable)).toBe(true)
    expect(isTyping(editableEmptyAttr)).toBe(true)

    expect(isTyping(plainDiv)).toBe(false)
    expect(isTyping(button)).toBe(false)
    expect(isTyping(null)).toBe(false)
  })

  it('projectKeymapIncludesWaitingAndSomeday', () => {
    const project = KEYMAP.screen.project
    const w = project.find((e) => e.keys === 'w')
    const s = project.find((e) => e.keys === 's')
    expect(w?.action).toBe('classify')
    expect(s?.action).toBe('classify')
  })

  it('noKeymapScopeBindsAKeyTwice', () => {
    const scopes: [string, { keys: string }[]][] = [
      ['global', KEYMAP.global],
      ...Object.entries(KEYMAP.screen),
    ]
    for (const [name, rows] of scopes) {
      const seen = rows.map((r) => r.keys)
      expect(new Set(seen).size, `${name} has a duplicate binding`).toBe(
        seen.length,
      )
    }
  })

  it('keymapIsUnchangedByM8', () => {
    // M8 adds no keyboard verb — not even `u`. The reported bug is a thumb bug;
    // the fix must be reachable by tapping (design §5.8).
    for (const kind of ['engage', 'project'] as const) {
      expect(KEYMAP.screen[kind].some((e) => e.keys === 'u')).toBe(false)
    }
    // No scope gained a key — the engage and project binding sets are exactly
    // what M7 left them.
    expect(KEYMAP.screen.engage.map((e) => e.keys).sort()).toEqual(
      ['/', '1–9', 'Enter', 'a', 'j', 'k'].sort(), // M15 added 'a'
    )
    expect(KEYMAP.screen.project.map((e) => e.keys).sort()).toEqual(
      ['#', '[', ']', 'Enter', 'Space', 'a', 'j', 'k', 's', 'w'].sort(),
    )
  })

  it('keymapIsUnchangedByM11', () => {
    // M11 adds isControl (§2.7) and a row Edit panel, but no KEYMAP entry and
    // no `e`/`c`/`Esc` verb anywhere.
    expect(KEYMAP.screen.engage.map((e) => e.keys).sort()).toEqual(
      ['/', '1–9', 'Enter', 'a', 'j', 'k'].sort(), // M15 added 'a'
    )
    expect(KEYMAP.screen.project.map((e) => e.keys).sort()).toEqual(
      ['#', '[', ']', 'Enter', 'Space', 'a', 'j', 'k', 's', 'w'].sort(),
    )
    for (const kind of ['engage', 'project'] as const) {
      for (const bad of ['e', 'c', 'Esc']) {
        expect(KEYMAP.screen[kind].some((e) => e.keys === bad)).toBe(false)
      }
    }
  })

  it('isControlRecognisesElementsThatOwnEnterAndSpace', () => {
    const button = document.createElement('button')
    const summary = document.createElement('summary')
    const linkWithHref = document.createElement('a')
    linkWithHref.setAttribute('href', '/x')
    const linkWithoutHref = document.createElement('a')
    const div = document.createElement('div')
    const span = document.createElement('span')
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')

    expect(isControl(button)).toBe(true)
    expect(isControl(summary)).toBe(true)
    expect(isControl(linkWithHref)).toBe(true)
    for (const role of [
      'button',
      'tab',
      'checkbox',
      'radio',
      'switch',
      'menuitem',
      'option',
      'link',
    ]) {
      const el = document.createElement('div')
      el.setAttribute('role', role)
      expect(isControl(el), `role="${role}"`).toBe(true)
    }

    expect(isControl(linkWithoutHref)).toBe(false)
    expect(isControl(div)).toBe(false)
    expect(isControl(span)).toBe(false)
    expect(isControl(document.body)).toBe(false)
    expect(isControl(null)).toBe(false)
    expect(isControl(input)).toBe(false)
    expect(isControl(textarea)).toBe(false)
    expect(isControl(select)).toBe(false)
  })

  it('keymapIsUnchangedByM10', () => {
    // M10 adds and removes no KEYMAP entry — the organize panel's `d`/`r`
    // (and the deleted `u`) were never in KEYMAP.screen.clarify to begin
    // with, so there is nothing here for the removal to touch.
    for (const kind of ['engage', 'project'] as const) {
      expect(KEYMAP.screen[kind].some((e) => e.keys === 'u')).toBe(false)
    }
    expect(KEYMAP.screen.engage.map((e) => e.keys).sort()).toEqual(
      ['/', '1–9', 'Enter', 'a', 'j', 'k'].sort(), // M15 added 'a'
    )
    expect(KEYMAP.screen.project.map((e) => e.keys).sort()).toEqual(
      ['#', '[', ']', 'Enter', 'Space', 'a', 'j', 'k', 's', 'w'].sort(),
    )
  })

  it('keymapIsUnchangedByM13', () => {
    // M13 adds the None chip and the Engage row menu, but no KEYMAP entry —
    // the status verbs are reachable by thumb through the menu, not by a new
    // key, and there is no `0` binding for the None chip.
    expect(KEYMAP.screen.engage.map((e) => e.keys).sort()).toEqual(
      ['/', '1–9', 'Enter', 'a', 'j', 'k'].sort(), // M15 added 'a'
    )
    expect(KEYMAP.screen.project.map((e) => e.keys).sort()).toEqual(
      ['#', '[', ']', 'Enter', 'Space', 'a', 'j', 'k', 's', 'w'].sort(),
    )
    for (const kind of ['engage', 'project'] as const) {
      expect(KEYMAP.screen[kind].some((e) => e.keys === '0')).toBe(false)
    }
  })

  it('keymapEngageGainedOnlyTheAddKeyInM15', () => {
    // K5 — the one KEYMAP change since M6: 'a' focuses Engage's add-a-task
    // field. Every other scope, engage's own non-key assertions included, is
    // untouched.
    expect(KEYMAP.screen.engage.map((e) => e.keys).sort()).toEqual(
      ['/', '1–9', 'Enter', 'a', 'j', 'k'].sort(),
    )
    expect(KEYMAP.screen.engage.filter((e) => e.keys === 'a')).toHaveLength(1)
    expect(KEYMAP.screen.project.map((e) => e.keys).sort()).toEqual(
      ['#', '[', ']', 'Enter', 'Space', 'a', 'j', 'k', 's', 'w'].sort(),
    )
    for (const kind of ALL_KINDS) {
      if (kind === 'engage') continue
      if (kind === 'engageItem') continue // M18's scope — see engageItemBindsOnlyEscape
      const before: Record<string, string[]> = {
        app: [],
        capture: [],
        share: [],
        inbox: [],
        clarify: [
          'a', 's', 'r', 't', 'k', 'u', 'd', 'n', 'p', 'w', 'x', 'Backspace',
        ],
        projects: [],
        newProject: [],
        engageToProject: [], // M21: the M20 form, no screen keys
        templates: [], // M23: screens with no keys of their own
        newTemplate: [],
        template: [],
        project: ['a', '[', ']', 'j', 'k', 'Enter', 'Space', '#', 'w', 's'],
        more: [],
      }
      expect(KEYMAP.screen[kind].map((e) => e.keys).sort()).toEqual(
        before[kind].sort(),
      )
    }
  })

  it('engageItemBindsOnlyEscape', () => {
    // M18: the task editor screen's one verb is Esc (back, asking first when
    // there are unsaved changes). Engage's own bindings are untouched.
    expect(KEYMAP.screen.engageItem.map((e) => e.keys)).toEqual(['Esc'])
    expect(KEYMAP.screen.engageItem[0].action).toBe('back')
  })
})
