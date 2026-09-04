import { useEffect, useRef, useState } from 'react'
import { captureShared } from '../db/mutate'
import { sharedItemFields, type SharePayload } from '../routes'

// Three defences against a double-fire (StrictMode double effect, Android
// delivering the intent twice, back/forward re-entering /share?…):
//   1. this module-scope guard;
//   2. captureShared's meta.last_share 60 s window, keyed on the raw payload;
//   3. history.replaceState after ingest, below.
let ingestedKey: string | null = null

export interface ShareTargetProps {
  payload: SharePayload
}

// ShareTarget renders BESIDE the live capture input, never instead of it and
// never behind a spinner — a second thought must be typeable immediately.
export function ShareTarget({ payload }: ShareTargetProps) {
  const [savedTitle, setSavedTitle] = useState<string | null>(null)
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true

    const fields = sharedItemFields(payload)
    if (!fields) return

    if (ingestedKey === fields.sourceKey) {
      setSavedTitle(fields.title)
      return
    }
    ingestedKey = fields.sourceKey

    void (async () => {
      await captureShared(fields)
      try {
        history.replaceState(null, '', '/')
      } catch {
        // no History API (non-browser test env) — the other two guards hold
      }
      setSavedTitle(fields.title)
    })()
  }, [payload])

  if (savedTitle === null) return null
  return (
    <p role="status" className="text-sm text-green-700">
      Saved · {savedTitle}
    </p>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function __resetShareTargetForTests(): void {
  ingestedKey = null
}
