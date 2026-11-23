// useToday — the render trigger for date-dependent screens.
//
// liveQuery re-fires on data change, but an app left open across local midnight
// sees no data change and would keep showing yesterday's Engage. This hook holds
// the local "YYYY-MM-DD" and bumps React state via ONE setTimeout armed to the
// next local midnight (+1 s), re-armed after each fire, plus a `visibilitychange`
// listener (Android resumes a suspended tab hours later and the timer may not
// have fired).
//
// It writes NOTHING — no Dexie, no HLC, no fetch. It is a render trigger, not a
// scheduler. queries.localToday() is the single wall-clock read; screens and
// queries take `today` as an argument.
//
// It lives under ui/dates/ (not db/) because it is a React hook — db/ owns the
// Dexie mirror and its read/write paths, not component state.

import { useEffect, useState } from 'react'
import { localToday } from '../../db/queries'

function msToNextLocalMidnight(now: Date): number {
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    1, // +1 s, so localToday() has definitely rolled over when we read it
    0,
  )
  return next.getTime() - now.getTime()
}

export function useToday(): string {
  const [today, setToday] = useState<string>(() => localToday())

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>

    const tick = (): void => {
      setToday(localToday())
      arm()
    }
    const arm = (): void => {
      timer = setTimeout(tick, msToNextLocalMidnight(new Date()))
    }
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') setToday(localToday())
    }

    arm()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return today
}
