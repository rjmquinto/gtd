// The boot-shell handoff. index.html paints a real focused <input id="gtd-boot-input">
// before any module loads; `readBootState` is called synchronously in main.tsx
// *before* the first React render so a fast keystroke cannot be clobbered, and
// `removeBootShell` runs in Capture's useLayoutEffect so the shell vanishes in
// the same frame the React input paints.

export interface BootState {
  value: string
  submitted: boolean
  hadFocus: boolean
}

export function readBootState(doc: Document = document): BootState {
  const input = doc.getElementById('gtd-boot-input') as HTMLInputElement | null
  if (!input) return { value: '', submitted: false, hadFocus: false }
  const view = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined)
  const submitted = Boolean(
    (view as unknown as { __gtdBootSubmit?: boolean } | undefined)?.__gtdBootSubmit,
  )
  return {
    value: input.value ?? '',
    submitted,
    hadFocus: doc.activeElement === input,
  }
}

// removeBootShell deletes the #boot node. Idempotent — safe to call when there
// is no shell (tests, hot reload) or twice.
export function removeBootShell(doc: Document = document): void {
  const boot = doc.getElementById('boot')
  boot?.parentNode?.removeChild(boot)
}
