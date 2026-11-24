import { useEffect, useState } from 'react'
import { localToday } from '../domain/dates'

// useToday re-renders at the next local midnight, so an app left open overnight
// moves "today" forward without a reload.
export function useToday(): string {
  const [today, setToday] = useState(() => localToday())
  useEffect(() => {
    const now = new Date()
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    const t = setTimeout(() => setToday(localToday()), midnight.getTime() - now.getTime() + 50)
    return () => clearTimeout(t)
  }, [today])
  return today
}
