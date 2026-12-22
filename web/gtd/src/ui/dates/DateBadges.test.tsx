// M10 §8.5 — the date badges after the removal of due_date: the occurrence
// chip's "On " prefix distinguishes a one-off from a repeat, and there is no
// overdue / due-today badge anywhere.

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DateBadges } from './DateBadges'
import { describeRule } from './describeRule'
import dateBadgesSource from './DateBadges.tsx?raw'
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
    occurrence_minutes: null,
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

// R3.4 — DateBadges no longer renders a container at all: `part` selects
// which bare badge spans come back, so the caller (ROW_HEAD / ROW_META) can
// place the primary badge in the protected head and the rest in the
// droppable tail.
//
// M14 §3.6/B1 — the occurrence is now the head badge when present, and the
// defer badge is demoted into the tail.
describe('DateBadges — R3 head/tail split', () => {
  it('dateBadgesSplitIntoAHeadBadgeAndWholeTailBadges', () => {
    // A deferred, recurring, dated row with a duplicate count: four badges —
    // occurrence (head), defer, repeat, duplicate (tail, in that order).
    const r = row({
      defer_date: '2099-01-01',
      occurrence_date: '2026-03-09T14:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })

    const head = render(<DateBadges row={r} today={TODAY} duplicateCount={2} part="head" />)
    // R4: the repeat marker leads the head, ahead of the primary badge.
    expect(head.container.children).toHaveLength(2)
    const marker = head.container.children[0]
    expect(marker).toHaveAttribute('role', 'img')
    expect(marker.className).toMatch(/\btext-amber-700\b/)
    const headBadge = head.container.children[1]
    expect(headBadge.textContent).toBe('Mon 9 Mar, 2pm')
    expect(headBadge.className).toBe(
      'rounded px-1 text-xs bg-gray-100 text-gray-700 min-w-0 shrink truncate',
    )
    head.unmount()

    const tail = render(<DateBadges row={r} today={TODAY} duplicateCount={2} part="tail" />)
    const tailBadges = Array.from(tail.container.children)
    expect(tailBadges.map((b) => b.textContent)).toEqual([
      'From Thu 1 Jan',
      'Repeats every week on Monday',
      'Repeating: 2 open — keep one',
    ])
    for (const b of tailBadges) {
      expect(b.className).toMatch(/\bshrink-0\b/)
      expect(b.className).not.toMatch(/\btruncate\b/)
      expect(b.className).not.toMatch(/\bmin-w-0\b/)
      expect(b.className).toMatch(/^rounded px-1 text-xs /)
    }
    tail.unmount()

    const all = render(<DateBadges row={r} today={TODAY} duplicateCount={2} />)
    const allBadges = Array.from(all.container.children)
    expect(allBadges).toHaveLength(5)
    expect(allBadges[0]).toHaveAttribute('role', 'img')
    expect(allBadges.slice(1).map((b) => b.textContent)).toEqual([
      'Mon 9 Mar, 2pm',
      'From Thu 1 Jan',
      'Repeats every week on Monday',
      'Repeating: 2 open — keep one',
    ])
    all.unmount()

    // A row with exactly one badge renders null for tail.
    const single = row({ occurrence_date: '2026-03-09T14:00', rrule: null })
    const { container: singleTail } = render(
      <DateBadges row={single} today={TODAY} part="tail" />,
    )
    expect(singleTail.firstChild).toBeNull()
  })
})

// ===========================================================================
// M14 §3.6 / §7.4 — the occurrence is the primary badge; B1-B4
// ===========================================================================

describe('DateBadges — M14 occurrence-first head', () => {
  const M14_TODAY = '2026-06-15'

  // B1 — theOccurrenceIsThePrimaryBadgeWhenARowHasBoth
  it('theOccurrenceIsThePrimaryBadgeWhenARowHasBoth', () => {
    const r = row({
      defer_date: '2099-01-01',
      occurrence_date: '2026-03-09T14:00',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })

    const head = render(<DateBadges row={r} today={M14_TODAY} duplicateCount={2} part="head" />)
    expect(Array.from(head.container.children).map((c) => c.textContent)).toEqual([
      '',
      'Mon 9 Mar, 2pm',
    ])
    const headBadge = head.container.children[1]
    expect(headBadge.className).toBe(
      'rounded px-1 text-xs bg-gray-100 text-gray-700 min-w-0 shrink truncate',
    )
    head.unmount()

    const tail = render(<DateBadges row={r} today={M14_TODAY} duplicateCount={2} part="tail" />)
    const tailBadges = Array.from(tail.container.children)
    expect(tailBadges.map((b) => b.textContent)).toEqual([
      'From Thu 1 Jan',
      'Repeats every week on Monday',
      'Repeating: 2 open — keep one',
    ])
    for (const b of tailBadges) {
      expect(b.className).toMatch(/\bshrink-0\b/)
      expect(b.className).not.toMatch(/\btruncate\b/)
      expect(b.className).not.toMatch(/\bmin-w-0\b/)
    }
    tail.unmount()

    const all = render(<DateBadges row={r} today={M14_TODAY} duplicateCount={2} part="all" />)
    expect(Array.from(all.container.children).map((c) => c.textContent)).toEqual([
      '',
      'Mon 9 Mar, 2pm',
      'From Thu 1 Jan',
      'Repeats every week on Monday',
      'Repeating: 2 open — keep one',
    ])
    all.unmount()
  })

  // B2 — theDeferIsThePrimaryBadgeWhenThereIsNoOccurrence
  it('theDeferIsThePrimaryBadgeWhenThereIsNoOccurrence', () => {
    const a = row({ defer_date: '2099-01-01' })
    const headA = render(<DateBadges row={a} today={M14_TODAY} part="head" />)
    const badgeA = headA.container.children[0]
    expect(badgeA.textContent).toBe('From Thu 1 Jan')
    expect(badgeA.className).toBe(
      'rounded px-1 text-xs bg-blue-100 text-blue-800 min-w-0 shrink truncate',
    )
    headA.unmount()

    const b = row({ defer_date: '2099-01-01', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' })
    const headB = render(<DateBadges row={b} today={M14_TODAY} part="head" />)
    expect(Array.from(headB.container.children).map((c) => c.textContent)).toEqual([
      '',
      'From Thu 1 Jan',
    ])
    headB.unmount()
  })

  // B3 — aPastOccurrenceIsStyledExactlyLikeAFutureOne
  it('aPastOccurrenceIsStyledExactlyLikeAFutureOne', () => {
    const past = row({ id: 'past', occurrence_date: '2026-03-01T00:00', rrule: null })
    const future = row({ id: 'future', occurrence_date: '2026-08-01T00:00', rrule: null })

    const { container: pastC, unmount: unmountPast } = render(
      <DateBadges row={past} today={M14_TODAY} part="head" />,
    )
    const { container: futureC, unmount: unmountFuture } = render(
      <DateBadges row={future} today={M14_TODAY} part="head" />,
    )
    expect(pastC.children[0].className).toBe(futureC.children[0].className)
    expect(pastC).not.toHaveTextContent(/overdue|due today|late/i)
    expect(futureC).not.toHaveTextContent(/overdue|due today|late/i)
    unmountPast()
    unmountFuture()
  })

  // B4 — aChoreShowsItsDueDayBareWithTheRepeatInTheTail
  it('aChoreShowsItsDueDayBareWithTheRepeatInTheTail', () => {
    const chore = 'AFTER=14;UNIT=DAY'

    // (a) no defer
    const a = row({ occurrence_date: '2026-06-24T09:00', rrule: chore })
    const headA = render(<DateBadges row={a} today={M14_TODAY} part="head" />)
    expect(Array.from(headA.container.children).map((c) => c.textContent)).toEqual([
      '',
      'Wed 24 Jun, 9am',
    ])
    const markerA = screen.getByRole('img', { name: 'Repeats ' + describeRule(chore) })
    expect(markerA).toBeInTheDocument()
    headA.unmount()
    const tailA = render(<DateBadges row={a} today={M14_TODAY} part="tail" />)
    expect(tailA.container).toHaveTextContent(`Repeats ${describeRule(chore)}`)
    tailA.unmount()

    // (b) with a future defer — head is still the occurrence
    const b = row({
      defer_date: '2026-06-20',
      occurrence_date: '2026-06-24T09:00',
      rrule: chore,
    })
    const headB = render(<DateBadges row={b} today={M14_TODAY} part="head" />)
    expect(Array.from(headB.container.children).map((c) => c.textContent)).toEqual([
      '',
      'Wed 24 Jun, 9am',
    ])
    headB.unmount()
    const tailB = render(<DateBadges row={b} today={M14_TODAY} part="tail" />)
    expect(tailB.container).toHaveTextContent('From Sat 20 Jun')
    expect(tailB.container).toHaveTextContent(`Repeats ${describeRule(chore)}`)
    tailB.unmount()
  })
})

// R4.1/R4.2 — the repeat marker: an inline SVG, role="img", ROW_HEAD's first
// child on every row with an rrule, never on a one-off or a cleared rule.
describe('DateBadges — R4 repeat marker', () => {
  const WEEKLY = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO'
  const COMPLETION = 'AFTER=14;UNIT=DAY'

  it('repeatMarkerLeadsTheHeadOnEveryRepeatingRow', () => {
    // (a) calendar-mode repeat
    const a = row({ occurrence_date: '2026-03-09T14:00', rrule: WEEKLY })
    const { container: ca, unmount: ua } = render(
      <DateBadges row={a} today={TODAY} part="head" />,
    )
    expect(ca.children).toHaveLength(2)
    expect(
      screen.getByRole('img', { name: 'Repeats ' + describeRule(WEEKLY) }),
    ).toBeInTheDocument()
    ua()

    // (b) completion-mode repeat
    const b = row({ occurrence_date: '2026-03-09T14:00', rrule: COMPLETION })
    const { container: cb, unmount: ub } = render(
      <DateBadges row={b} today={TODAY} part="head" />,
    )
    expect(cb.children).toHaveLength(2)
    expect(
      screen.getByRole('img', { name: 'Repeats ' + describeRule(COMPLETION) }),
    ).toBeInTheDocument()
    ub()

    // (c) a deferred repeating row — the marker precedes "Deferred until …"
    const c = row({ defer_date: '2099-01-01', rrule: WEEKLY })
    const { container: cc, unmount: uc } = render(
      <DateBadges row={c} today={TODAY} part="head" />,
    )
    expect(cc.children[0]).toHaveAttribute('role', 'img')
    expect(cc.children[1].textContent).toBe('From Thu 1 Jan')
    uc()

    // (d) a one-off — no marker in any part
    const d = row({ occurrence_date: '2026-03-09T14:00', rrule: null })
    const dHead = render(<DateBadges row={d} today={TODAY} part="head" />)
    expect(dHead.container.querySelector('[role="img"]')).toBeNull()
    dHead.unmount()
    const dAll = render(<DateBadges row={d} today={TODAY} part="all" />)
    expect(dAll.container.querySelector('[role="img"]')).toBeNull()
    dAll.unmount()

    // (e) a cleared rule with a duplicate count — still no marker
    const e = row({
      occurrence_date: '2026-03-09T14:00',
      rrule: null,
      series_id: 'series-e',
    })
    const eAll = render(<DateBadges row={e} today={TODAY} duplicateCount={2} part="all" />)
    expect(eAll.container.querySelector('[role="img"]')).toBeNull()
    eAll.unmount()

    // The marker never appears in part="tail" for any repeating row.
    const aTail = render(<DateBadges row={a} today={TODAY} part="tail" />)
    expect(aTail.container.querySelector('[role="img"]')).toBeNull()
    aTail.unmount()
  })

  it('repeatMarkerIsANamedImageAndNotAControl', () => {
    const r = row({ occurrence_date: '2026-03-09T14:00', rrule: WEEKLY })
    render(<DateBadges row={r} today={TODAY} part="head" />)
    const marker = screen.getByRole('img', { name: 'Repeats ' + describeRule(WEEKLY) })

    expect(marker.className).toBe(
      'inline-flex h-4 w-4 shrink-0 items-center justify-center text-gray-600',
    )
    expect(marker.textContent).toBe('')
    expect(marker).not.toHaveAttribute('title')
    expect(marker).not.toHaveAttribute('tabindex')

    const svgs = marker.querySelectorAll('svg')
    expect(svgs).toHaveLength(1)
    expect(svgs[0]).toHaveAttribute('aria-hidden', 'true')
    expect(svgs[0]).toHaveAttribute('focusable', 'false')
    expect(marker.querySelector('.sr-only')).toBeNull()

    // No event handler of any kind in the source.
    const code = dateBadgesSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/\bon[A-Z]\w*=/)
  })

  it('repeatMarkerTurnsAmberAndNamesTheDuplicate', () => {
    const r = row({ occurrence_date: '2026-03-09T14:00', rrule: WEEKLY })
    const expectedName = 'Repeats ' + describeRule(WEEKLY)

    const two = render(<DateBadges row={r} today={TODAY} duplicateCount={2} part="head" />)
    const twoMarker = screen.getByRole('img', { name: `${expectedName} — 2 open, keep one` })
    expect(twoMarker.className).toMatch(/\btext-amber-700\b/)
    expect(twoMarker.className).not.toMatch(/\btext-gray-600\b/)
    two.unmount()

    const one = render(<DateBadges row={r} today={TODAY} duplicateCount={1} part="head" />)
    const oneMarker = screen.getByRole('img', { name: expectedName })
    expect(oneMarker.className).toMatch(/\btext-gray-600\b/)
    expect(oneMarker.className).not.toMatch(/\btext-amber-700\b/)
    one.unmount()

    const none = render(<DateBadges row={r} today={TODAY} part="head" />)
    const noneMarker = screen.getByRole('img', { name: expectedName })
    expect(noneMarker.className).toMatch(/\btext-gray-600\b/)
    expect(noneMarker.className).not.toMatch(/\btext-amber-700\b/)
    none.unmount()
  })
})

// M12 — the defer badge reads "From <date>" in the house date style, from the
// shared ../dates/dateLabel formatter.
describe('DateBadges — M12 defer label', () => {
  const M12_TODAY = '2026-06-15'

  it('deferBadgeReadsFromAndTheHouseDate', () => {
    const a = row({ defer_date: '2026-06-20' })
    const { container: ca, unmount: ua } = render(
      <DateBadges row={a} today={M12_TODAY} part="head" />,
    )
    const headA = ca.children[0]
    expect(headA.textContent).toBe('From Sat 20 Jun')
    expect(headA.className).toBe(
      'rounded px-1 text-xs bg-blue-100 text-blue-800 min-w-0 shrink truncate',
    )
    ua()

    const b = row({ defer_date: '2026-09-30' })
    const { container: cb, unmount: ub } = render(
      <DateBadges row={b} today={M12_TODAY} part="head" />,
    )
    expect(cb.children[0].textContent).toBe('From Wed 30 Sep')
    ub()

    const c = row({
      defer_date: '2026-06-20',
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })
    const { container: cc, unmount: uc } = render(
      <DateBadges row={c} today={M12_TODAY} part="head" />,
    )
    expect(cc.children).toHaveLength(2)
    expect(cc.children[0]).toHaveAttribute('role', 'img')
    expect(cc.children[1].textContent).toBe('From Sat 20 Jun')
    uc()

    const code = dateBadgesSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('Deferred until')
  })
})

// M17 — the end-time range badge (§3.4)
describe('DateBadges — M17 an end time', () => {
  // N18 — the M10/M11/M14 badge pins hold: byte-identical without minutes.
  it('aRowWithNoEndRendersTheSameBadgeAsBefore', () => {
    const r = row({ occurrence_date: '2026-03-09T14:00', rrule: null })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children[0].textContent).toBe('On Mon 9 Mar, 2pm')
    expect(container.children[0].className).toBe(
      'rounded px-1 text-xs bg-gray-100 text-gray-700 min-w-0 shrink truncate',
    )
  })

  // N19
  it('aOneOffWithAnEndReadsOnDateAndTheRange', () => {
    const r = row({ occurrence_date: '2026-03-09T14:00', occurrence_minutes: 60, rrule: null })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children[0].textContent).toBe('On Mon 9 Mar, 2–3pm')
    expect(container.children[0].className).toBe(
      'rounded px-1 text-xs bg-gray-100 text-gray-700 min-w-0 shrink truncate',
    )
  })

  // N20
  it('aRepeatWithAnEndReadsTheBareRange', () => {
    const r = row({
      occurrence_date: '2026-03-09T14:00',
      occurrence_minutes: 60,
      rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children).toHaveLength(2)
    expect(container.children[0]).toHaveAttribute('role', 'img')
    expect(container.children[1].textContent).toBe('Mon 9 Mar, 2–3pm')
  })

  // N21
  it('anOvernightWindowCarriesThePlusOne', () => {
    const r = row({ occurrence_date: '2026-03-09T23:30', occurrence_minutes: 45, rrule: null })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children[0].textContent).toBe('On Mon 9 Mar, 11:30pm–12:15am+1')
    expect(container.querySelector('.sr-only')).toBeNull()
  })

  // N22 — still no overdue styling.
  it('aPastRangeBadgeHasTheSameClassAsAFutureOne', () => {
    const past = row({ id: 'past', occurrence_date: '2026-01-01T14:00', occurrence_minutes: 60, rrule: null })
    const future = row({ id: 'future', occurrence_date: '2026-08-01T14:00', occurrence_minutes: 60, rrule: null })
    const { container: pastC } = render(<DateBadges row={past} today={TODAY} part="head" />)
    const { container: futureC } = render(<DateBadges row={future} today={TODAY} part="head" />)
    expect(pastC.children[0].className).toBe(futureC.children[0].className)
  })

  // N23
  it('anOrphanMinutesValueRendersNoBadge', () => {
    const r = row({ occurrence_date: null, occurrence_minutes: 60 })
    expect(() => render(<DateBadges row={r} today={TODAY} part="head" />)).not.toThrow()
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.textContent).toBe('')
  })

  // N24 (v1.34.0) — a T00:00 start with a length is a real midnight start.
  it('aMidnightStartWithMinutesRendersItsWindow', () => {
    const r = row({ occurrence_date: '2026-03-09T00:00', occurrence_minutes: 60, rrule: null })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children[0].textContent).toBe('On Mon 9 Mar, 12–1am')
  })

  it('aMidnightStartWithNoMinutesStillRendersDateOnly', () => {
    const r = row({ occurrence_date: '2026-03-09T00:00', occurrence_minutes: null, rrule: null })
    const { container } = render(<DateBadges row={r} today={TODAY} part="head" />)
    expect(container.children[0].textContent).toBe('On Mon 9 Mar')
  })
})
