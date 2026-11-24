// Daily-note dates. A daily page's id is daily-YYYY-MM-DD and its title is the
// ISO date (the user's choice: short to type in a link, sorts correctly). The
// screen shows a friendlier heading. Formatting is hand-rolled so it never
// depends on the runtime's locale data.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const pad = (n: number) => String(n).padStart(2, '0')

// localToday is the device's local calendar day.
export function localToday(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function dailyId(day: string): string {
  return `daily-${day}`
}

// friendlyDay renders 2026-11-24 as "Tuesday, 24 November 2026".
export function friendlyDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return `${WEEKDAYS[dt.getDay()]}, ${d} ${MONTHS[m - 1]} ${y}`
}
