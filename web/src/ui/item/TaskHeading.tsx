// TaskHeading — a sticky task-name heading, the first child of every panel
// that sets dates or contexts without already showing the name (M12 §3.1):
// the clarify organize panel, the clarify delegate form, and InlineDateEditor
// (Engage and the project row's Dates panel). The row Edit panel is exempt —
// its own first control, the Title field, already shows the name.
//
// Presentational only: zero imports beyond React's JSX, no handler, no tab
// stop, no `title` attribute (the full name is one tap away via `edit`, and a
// `title` would create a second match for `getByTitle` beside the row's own
// title span).

export function TaskHeading({ title }: { title: string }): JSX.Element {
  return (
    <h2 className="sticky top-0 z-10 -mx-3 -mt-3 line-clamp-2 break-words rounded-t border-b bg-white px-3 py-2 text-base font-semibold">
      {title}
    </h2>
  )
}
