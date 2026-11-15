// 24-hour HH:MM, no seconds, whatever the locale: the header shares one line
// with Sync now and the version label on a phone, and a 12-hour
// `4:07:12 PM` crowds them out.
export function hhmm(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
