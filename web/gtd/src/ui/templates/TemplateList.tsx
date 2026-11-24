// TemplateList — /templates, reached from More (M23). Every live project
// template by name, each with its action count and a named Edit control (the
// row contract: a row body is never a control), plus New template. Reads
// through queries.ts only; writes nothing.

import { useLiveQuery } from 'dexie-react-hooks'
import { liveTemplates } from '../../db/queries'
import { navigate } from '../../nav'

function actionCount(n: number): string {
  return n === 1 ? '1 action' : `${n} actions`
}

export function TemplateList() {
  const templates = useLiveQuery(() => liveTemplates(), [], undefined)

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Project templates</h1>
        <button
          type="button"
          className="min-h-[44px] rounded border px-3 py-2 text-sm"
          onClick={() => navigate('/more')}
        >
          Back
        </button>
      </div>

      <p className="text-sm text-gray-600">
        A template is a project you start often. Pick one when you make an inbox item a
        project and its actions are filled in for you.
      </p>

      <button
        type="button"
        className="min-h-[44px] rounded bg-black px-3 py-2 text-sm text-white"
        onClick={() => navigate('/templates/new', { state: { fromList: true } })}
      >
        New template
      </button>

      {templates !== undefined && templates.length === 0 && (
        <p className="text-sm text-gray-500">No templates yet.</p>
      )}

      {templates !== undefined && templates.length > 0 && (
        <ul aria-label="Templates" className="divide-y rounded border">
          {templates.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{t.name}</p>
                <p className="text-xs text-gray-500">{actionCount(t.actions.length)}</p>
              </div>
              <button
                type="button"
                aria-label={`Edit ${t.name}`}
                className="min-h-[44px] min-w-[44px] shrink-0 rounded border px-3 text-sm"
                onClick={() =>
                  navigate('/templates/' + encodeURIComponent(t.id), { state: { fromList: true } })
                }
              >
                Edit
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
