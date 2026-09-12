// M10 §8.5 — the date badges after the removal of due_date: the occurrence
// chip's "On " prefix distinguishes a one-off from a repeat, and there is no
// overdue / due-today badge anywhere.

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DateBadges } from './DateBadges'
import type { ItemRow } from '../../db/schema'

const TODAY = '2026-03-09'

function row(over: Partial<ItemRow>): ItemRow {
  return {
    id: 'x',
    title: 't',
    note: '',
    status: 'next_action',
    project_id: null,
    delegated_to: '',
    sort_key: 0,
    source_item_id: null,
    completed_at: null,
    defer_date: null,
    rrule: null,
    series_id: null,
    occurrence_date: null,
    created_at: '0',
    updated_at: '0',
    deleted_at: null,
    server_seq: 0,
    live: 1,
    ...over,
  } as unknown as ItemRow
}

describe('DateBadges — M10', () => {
  it('oneOffBadgeReadsOnDate', () => {
    render(
      <DateBadges
        row={row({ occurrence_date: '2026-03-09T14:00', rrule: null })}
        today={TODAY}
      />,
    )
    expect(screen.getByText('On Mon 9 Mar, 2pm')).toBeInTheDocument()
    // exactly one date chip
    expect(screen.queryByText(/^Mon 9 Mar, 2pm$/)).toBeNull()
  })

  it('recurringBadgeKeepsTheBareChipBesideRepeats', () => {
    render(
      <DateBadges
        row={row({
          occurrence_date: '2026-03-09T14:00',
          rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
        })}
        today={TODAY}
      />,
    )
    expect(screen.getByText('Mon 9 Mar, 2pm')).toBeInTheDocument()
    expect(screen.queryByText('On Mon 9 Mar, 2pm')).toBeNull()
    expect(screen.getByText(/^Repeats/)).toBeInTheDocument()
  })

  it('oneOffAtMidnightRendersDateOnly', () => {
    render(
      <DateBadges
        row={row({ occurrence_date: '2026-03-09T00:00', rrule: null })}
        today={TODAY}
      />,
    )
    expect(screen.getByText('On Mon 9 Mar')).toBeInTheDocument()
  })

  it('noOverdueOrDueBadgeAnywhere', () => {
    const past = row({ id: 'past', occurrence_date: '2026-03-01T00:00', rrule: null })
    const today = row({ id: 'today', occurrence_date: `${TODAY}T00:00`, rrule: null })
    const future = row({ id: 'future', occurrence_date: '2026-04-01T00:00', rrule: null })

    for (const r of [past, today, future]) {
      const { unmount, container } = render(<DateBadges row={r} today={TODAY} />)
      expect(container).not.toHaveTextContent(/overdue/i)
      expect(container).not.toHaveTextContent(/\bDue\b/)
      expect(container).not.toHaveTextContent(/Due today/i)
      unmount()
    }

    // the past row's chip carries the same gray class as the future row's
    const { container: pastC } = render(<DateBadges row={past} today={TODAY} />)
    const { container: futureC } = render(<DateBadges row={future} today={TODAY} />)
    const pastChip = pastC.querySelector('span.rounded')!
    const futureChip = futureC.querySelector('span.rounded')!
    expect(pastChip.className).toBe(futureChip.className)
  })
})

// M11 §2.9/§4.12/§7.7 — the container no longer wraps: both Engage and the
// project row are now a fixed one-line meta row, so this container growing
// past its line would grow the row.
describe('DateBadges — M11 one-line row', () => {
  it('dateBadgesNeverWrap', () => {
    // A row with a deferral, a one-off, and a duplicate-series count.
    const r = row({
      defer_date: '2026-04-01',
      occurrence_date: '2026-03-09T14:00',
      rrule: null,
    })
    const { container } = render(
      <DateBadges row={r} today={TODAY} duplicateCount={2} />,
    )
    const wrapper = container.querySelector('span')!
    expect(wrapper.className).toMatch(/\bwhitespace-nowrap\b/)
    expect(wrapper.className).toMatch(/\bmin-w-0\b/)
    expect(wrapper.className).not.toMatch(/\bshrink-0\b/)
    expect(wrapper.className).not.toMatch(/\bflex-wrap\b/)

    // the badge spans' own classes are unchanged (the M10 badge pins hold)
    const badges = Array.from(wrapper.querySelectorAll(':scope > span'))
    expect(badges.length).toBeGreaterThan(0)
    for (const b of badges) {
      expect(b.className).toMatch(/^rounded px-1 text-xs /)
    }
  })
})
