// The global keyboard layer's single source of truth. PURE: zero imports, no
// React, no Dexie, no DOM-listener side effects. `GlobalKeys.tsx` drives the
// behaviour from the constants here; `ShortcutHelp.tsx` renders the `?` overlay
// straight from KEYMAP — there is no runtime shortcut registry to drift against.
//
// A test (`keysModuleImportsNothing`) asserts this file has no `import`.

// The route kinds KEYMAP.screen must cover. Duplicated from routes.ts on purpose
// — importing the type would break the zero-import rule. `everyRouteKindHasAHelpEntry`
// pins the two lists together at compile time.
export type RouteKind =
  | 'app'
  | 'capture'
  | 'share'
  | 'inbox'
  | 'clarify'
  | 'engage'
  | 'engageItem'
  | 'engageToProject'
  | 'projects'
  | 'newProject'
  | 'project'
  | 'more'
  | 'templates'
  | 'newTemplate'
  | 'template'

export type KeyAction =
  | 'navigate'
  | 'focus'
  | 'overlay'
  | 'move'
  | 'complete'
  | 'promote'
  | 'delete'
  | 'add'
  | 'skip'
  | 'undo'
  | 'back'
  | 'decompose'
  | 'classify'
  | 'toggle'

export interface KeyHelp {
  keys: string // display form: a chord ("g c"), a single key ("?"), or a range ("1–9")
  label: string
  action: KeyAction
}

// The g-chord prefix and its window. `g` then one of these within CHORD_WINDOW_MS
// navigates; anything else cancels silently.
export const CHORD_PREFIX = 'g'
export const CHORD_WINDOW_MS = 1200
export const CHORD_TARGETS: Readonly<Record<string, string>> = {
  c: '/',
  i: '/inbox',
  e: '/engage',
  p: '/projects',
  m: '/more',
}

// `/` deliberately appears in BOTH `global` and `screen.engage`: the global
// handler is generic ("focus this screen's main input"), and the engage entry
// documents what that resolves to there (the filter bar). This is intentional,
// not a duplicate to "fix" — `noKeymapScopeBindsAKeyTwice` only checks for
// collisions WITHIN a scope.
export const KEYMAP: {
  global: KeyHelp[]
  screen: Record<RouteKind, KeyHelp[]>
} = {
  global: [
    { keys: 'g c', label: 'Go to Capture', action: 'navigate' },
    { keys: 'g i', label: 'Go to Inbox', action: 'navigate' },
    { keys: 'g e', label: 'Go to Engage', action: 'navigate' },
    { keys: 'g p', label: 'Go to Projects', action: 'navigate' },
    { keys: 'g m', label: 'Go to More', action: 'navigate' },
    { keys: '/', label: 'Focus this screen’s main input', action: 'focus' },
    { keys: '?', label: 'Show this help', action: 'overlay' },
    {
      keys: 'Esc',
      label: 'Close this help, or blur the focused field',
      action: 'overlay',
    },
  ],
  screen: {
    app: [],
    capture: [],
    share: [],
    inbox: [],
    more: [],
    templates: [],
    newTemplate: [],
    template: [],
    clarify: [
      { keys: 'a', label: 'Actionable', action: 'classify' },
      { keys: 's', label: 'Someday', action: 'classify' },
      { keys: 'r', label: 'Reference', action: 'classify' },
      { keys: 't', label: 'Trash', action: 'classify' },
      { keys: 'k', label: 'Skip (this session only)', action: 'skip' },
      { keys: 'u', label: 'Undo the last decision', action: 'undo' },
      { keys: 'd', label: 'Do it now', action: 'complete' },
      { keys: 'n', label: 'Next action', action: 'classify' },
      { keys: 'p', label: 'Project', action: 'classify' },
      { keys: 'w', label: 'Delegate', action: 'classify' },
      { keys: 'x', label: 'Decompose', action: 'decompose' },
      { keys: 'Backspace', label: 'Back to “is it actionable?”', action: 'back' },
    ],
    engage: [
      { keys: 'j', label: 'Move focus down', action: 'move' },
      { keys: 'k', label: 'Move focus up', action: 'move' },
      { keys: 'Enter', label: 'Complete the focused action', action: 'complete' },
      { keys: '/', label: 'Focus the filter bar', action: 'focus' },
      { keys: '1–9', label: 'Toggle context 1–9', action: 'toggle' },
      // M15: focuses the add-a-task field, the same precedent as the project
      // screen's `a` (Add an action).
      { keys: 'a', label: 'Add a task to this list', action: 'add' },
    ],
    // M18: the task editor. Escape leaves (asking first when there are unsaved
    // changes); while a field has focus the global layer blurs it instead.
    engageItem: [{ keys: 'Esc', label: 'Back to the list', action: 'back' }],
    // M21: an Engage task made a project — the M20 form, so no screen keys
    // (the same as newProject).
    engageToProject: [],
    projects: [],
    // M20: the new-project form. Enter in a title field creates; no screen keys.
    newProject: [],
    project: [
      { keys: 'a', label: 'Add an action', action: 'add' },
      { keys: '[', label: 'Move the focused action up', action: 'move' },
      { keys: ']', label: 'Move the focused action down', action: 'move' },
      { keys: 'j', label: 'Move focus down', action: 'move' },
      { keys: 'k', label: 'Move focus up', action: 'move' },
      {
        keys: 'Enter',
        label: 'Make it the next action (also un-waits, un-parks, reopens)',
        action: 'promote',
      },
      { keys: 'Space', label: 'Complete the focused action', action: 'complete' },
      { keys: '#', label: 'Delete the focused action', action: 'delete' },
      { keys: 'w', label: 'Waiting for someone', action: 'classify' },
      { keys: 's', label: 'Park as someday', action: 'classify' },
    ],
  },
}

// isTyping — the one predicate for "focus is in something the user types into",
// shared by GlobalKeys and every screen key handler. An `input`, `textarea`,
// `select`, or a contenteditable element counts. GlobalKeys lets nothing but
// `Escape` (which only blurs) through while this is true.
export function isTyping(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  const ce = el.getAttribute('contenteditable')
  if (ce === '' || ce === 'true') return true
  return false
}

// isControl — true when focus sits on an element that handles its own Enter
// and Space (a button, a summary, a link, or an ARIA control role). A screen
// verb bound to Enter or Space must yield to it (M11 §2.7): without this, Enter
// on ANY focused button — a `dates` expander, a menu item, a filter tab — used
// to fall through to the screen's own handler (e.g. Engage's "complete the
// highlighted row"), so `/` then Enter on Engage completed a task instead of
// focusing the filter bar. Text fields are isTyping's job, not this one.
const CONTROL_ROLES: ReadonlySet<string> = new Set([
  'button',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'menuitem',
  'option',
  'link',
])

export function isControl(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'BUTTON' || tag === 'SUMMARY') return true
  if (tag === 'A' && el.hasAttribute('href')) return true
  const role = el.getAttribute('role')
  return role !== null && CONTROL_ROLES.has(role)
}
