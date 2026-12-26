// Renames this session (M42): old title key → new title. A rename leaves its
// old title in history (a rename saved by a click on a link, or by leaving
// with Back), and that entry would open an empty virtual page. PageView asks
// renamedTo() for a virtual page with no blocks and, if the new title is a
// written page, replaces the entry with it. In memory only: a reload forgets.
// An undone rename needs no clearing: its old page is live again, so it is
// not virtual and never redirects.

import { titleKey } from '../domain/links'

const renames = new Map<string, string>()

export function noteRename(from: string, to: string): void {
  renames.set(titleKey(from), to)
}

export function renamedTo(title: string): string | undefined {
  return renames.get(titleKey(title))
}

export function __resetRenamesForTests(): void {
  renames.clear()
}
