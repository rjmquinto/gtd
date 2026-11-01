interface ClarifyTextProps {
  title: string
  note: string
  error: string
  onTitle: (title: string) => void
  onNote: (note: string) => void
}

// ClarifyText — the item's title and note as LIVE fields, on every Clarify step
// that keeps the item (M19). Clarify.tsx owns the values and flushes them before
// any verb that moves forward; there is no separate "Edit" mode or button.
//
// A fragment, deliberately: the sticky title needs Clarify's whole section to
// travel in, so a long organize panel never scrolls the name away (M12's
// requirement). And it must stay outside the Who? form, or Enter in the title
// would submit it.
export function ClarifyText({ title, note, error, onTitle, onNote }: ClarifyTextProps) {
  return (
    <>
      <input
        aria-label="Title"
        className="sticky top-0 z-10 w-full rounded border bg-white px-2 py-1 text-xl font-semibold"
        value={title}
        onChange={(e) => onTitle(e.target.value)}
      />
      <textarea
        aria-label="Note"
        placeholder="Note (optional)"
        className="w-full rounded border px-2 py-1 text-base text-gray-600"
        value={note}
        onChange={(e) => onNote(e.target.value)}
      />
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </>
  )
}
