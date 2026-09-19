// WhoChip — the "who" of a waiting-for row, on the title line (M12 §3.5). It
// replaced StatusBadge's waiting_for branch: dates and contexts used to push
// `waiting · <who>` off a phone's meta line, so the who now rides the title
// line instead, where it has a protected floor.
//
// Inert like StatusBadge: no handler, no title, no role, no tab stop. The
// hourglass mark, not colour, is what tells it from a context chip — no
// context chip ever sits on the title line.

import type { ItemRow } from '../../db/schema'

export function WhoChip({ item }: { item: ItemRow }): JSX.Element | null {
  if (item.status !== 'waiting_for') return null
  const who = item.delegated_to.trim()
  return (
    <span className="relative flex h-4 min-w-[3.5rem] max-w-[7rem] shrink-[100000] items-center gap-0.5 rounded bg-gray-200 px-1 text-xs">
      {/* Icon path: Lucide "hourglass", ISC License, Copyright (c) Lucide Contributors */}
      <svg
        viewBox="0 0 24 24"
        className="h-3 w-3 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M5 22h14" />
        <path d="M5 2h14" />
        <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
        <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
      </svg>
      {who && <span className="sr-only">Waiting for </span>}
      <span className="min-w-0 truncate">{who || 'waiting'}</span>
    </span>
  )
}
