import { describe, expect, it } from 'vitest'
import dateLabelSource from './dateLabel.ts?raw'
import dateBadgesSource from './DateBadges.tsx?raw'
import inboxSource from '../inbox/Inbox.tsx?raw'
import { deferLabel, formatOccurrence } from './dateLabel'

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('ui/dates/dateLabel', () => {
  // D6 — deferLabelIsFromPlusTheHouseDate
  it('deferLabelIsFromPlusTheHouseDate', () => {
    const cases: [string, string][] = [
      ['2026-06-20', 'From Sat 20 Jun'],
      ['2026-09-30', 'From Wed 30 Sep'],
      ['2027-09-20', 'From Mon 20 Sep'], // a year out — no year
      ['2028-02-29', 'From Tue 29 Feb'],
    ]
    for (const [d, want] of cases) {
      expect(deferLabel(d)).toBe(want)
      expect(deferLabel(d)).toBe('From ' + formatOccurrence(`${d}T00:00`))
    }
  })

  // C39 — rowsAndInboxShareOneDateFormatter
  it('rowsAndInboxShareOneDateFormatter', () => {
    const badges = stripComments(dateBadgesSource)
    const inbox = stripComments(inboxSource)
    const label = stripComments(dateLabelSource)

    expect(badges).toMatch(/import\s*\{[^}]*formatOccurrence[^}]*\}\s*from\s*'\.\/dateLabel'/)
    expect(badges).toMatch(/import\s*\{[^}]*deferLabel[^}]*\}\s*from\s*'\.\/dateLabel'/)
    expect(inbox).toMatch(/import\s*\{\s*deferLabel\s*\}\s*from\s*'\.\.\/dates\/dateLabel'/)

    expect(badges).not.toContain('Deferred until')
    expect(inbox).not.toContain('Deferred until')
    expect(badges).not.toContain("'Jan'")
    expect(inbox).not.toContain("'Jan'")
    expect(badges).not.toContain('getDay(')
    expect(inbox).not.toContain('getDay(')

    // dateLabel.ts itself has only type imports.
    expect(label).not.toMatch(/^import\s+(?!type\b)/m)
  })
})
