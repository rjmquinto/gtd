// Renames this session (M42): old title key → new title. A rename saved
// after the user left the page (a click on a link, or leaving with Back)
// leaves its old title in history, and that entry would open an empty
// virtual page. On Back or forward only (never a link or "New page", so the
// old title can still be opened and written), PageView asks renamedTo() for
// a virtual page with no blocks and, if the new title is a written page,
// replaces the entry with it. In memory only: a reload forgets. An undone
// rename needs no clearing: its old page is live again, so it is not
// virtual and never redirects.

import { titleKey } from '../domain/links'

const renames = new Map<string, string>()

// noteRename records from → to and repoints every earlier rename that led
// to from, so A → B → C resolves A to C in one step. A title renamed back
// to (to) is no longer an old title.
export function noteRename(from: string, to: string): void {
  const key = titleKey(from)
  for (const [k, v] of renames) if (titleKey(v) === key) renames.set(k, to)
  renames.set(key, to)
  renames.delete(titleKey(to))
}

export function renamedTo(title: string): string | undefined {
  return renames.get(titleKey(title))
}

export function __resetRenamesForTests(): void {
  renames.clear()
}
