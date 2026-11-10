// M11 §4.6/§7.7 — ContextPicker, extracted from the clarify organize panel so
// it can be shared with the new row Edit panel.

import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ContextPicker } from './ContextPicker'
import { db } from '../../db/schema'
import { seedContext } from '../../test/seed'

function Harness({ selected: initial = [] as string[] }: { selected?: string[] }) {
  const [selected, setSelected] = useState<Set<string>>(new Set(initial))
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  return (
    <ContextPicker
      inputId="ctx"
      selected={selected}
      onToggle={toggle}
      onCreated={(id) => toggle(id)}
    />
  )
}

describe('ContextPicker', () => {
  it('pickerShowsLiveContextsAlphabeticallyAsToggleButtons', async () => {
    await seedContext('work', '@work')
    await seedContext('home', '@home')
    await seedContext('errands', '@errands')
    await seedContext('old', '@old')
    await db.contexts.update('old', { live: 0, deleted_at: '2020-01-01' })

    render(<Harness selected={['home']} />)
    await screen.findByText('@errands')

    const group = screen.getByPlaceholderText('Filter or create a context…').parentElement!
    const buttons = Array.from(group.querySelectorAll('button')).filter(
      (b) => b.textContent && b.textContent.startsWith('@'),
    )
    expect(buttons.map((b) => b.textContent)).toEqual(['@errands', '@home', '@work'])
    expect(screen.queryByText('@old')).toBeNull()

    expect(screen.getByRole('button', { name: '@home' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: '@errands' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    for (const name of ['@errands', '@home', '@work']) {
      const btn = screen.getByRole('button', { name })
      expect(btn.className).toMatch(/min-h-\[2\.75rem\]/)
    }
  })

  it('pickerCreateOffersOnlyForANewCanonicalName', async () => {
    await seedContext('home', '@home')
    render(<Harness />)
    const input = screen.getByPlaceholderText<HTMLInputElement>(
      'Filter or create a context…',
    )

    await userEvent.type(input, '@home')
    expect(input.value).toBe('@home')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.clear(input)
    await userEvent.type(input, '@HOME')
    expect(input.value).toBe('@HOME')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.clear(input)
    expect(input.value).toBe('')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.type(input, '@phone')
    expect(input.value).toBe('@phone')
    expect(screen.getByRole('button', { name: 'Create “@phone”' })).toBeInTheDocument()

    // W11a — a duplicate check that used String.prototype.trim() instead of
    // the canonical trimSpace would NOT strip U+0085 (NEL) from either end,
    // so this would wrongly fail to match the existing "@home" and offer a
    // spurious Create. The raw, untrimmed text stays visible in the field.
    await userEvent.clear(input)
    fireEvent.change(input, { target: { value: '@home' } })
    expect(input.value).toBe('@home')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    // W11b — a blank check that used .trim() === '' instead of the canonical
    // isBlank would NOT treat a lone U+0085 as blank, so this would wrongly
    // offer a Create for whitespace-only content.
    await userEvent.clear(input)
    fireEvent.change(input, { target: { value: '' } })
    expect(input.value).toBe('')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()
  })

  it('pickerCreateSelectsTheNewContextAndClearsTheQuery', async () => {
    const onCreated = vi.fn()
    render(
      <ContextPicker
        inputId="ctx"
        selected={new Set()}
        onToggle={() => {}}
        onCreated={onCreated}
      />,
    )
    const input = screen.getByPlaceholderText<HTMLInputElement>(
      'Filter or create a context…',
    )
    await userEvent.type(input, '@phone')
    await userEvent.click(screen.getByRole('button', { name: 'Create “@phone”' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    const rows = await db.contexts.where('name').equals('@phone').toArray()
    expect(rows).toHaveLength(1)
    expect(onCreated).toHaveBeenCalledWith(rows[0].id)
    expect(rows[0].live).toBe(1)
    expect(await db.outbox.where('kind').equals('context').count()).toBe(1)
    await waitFor(() => expect(input.value).toBe(''))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('pickerCreateOverlongShowsAnErrorKeepsTheTextAndWritesNothing', async () => {
    let created = false
    render(
      <ContextPicker
        inputId="ctx"
        selected={new Set()}
        onToggle={() => {}}
        onCreated={() => {
          created = true
        }}
      />,
    )
    const input = screen.getByPlaceholderText<HTMLInputElement>(
      'Filter or create a context…',
    )
    const longName = 'x'.repeat(101)
    // Paste, not type: one key per character is seconds on a slow runner.
    await userEvent.click(input)
    await userEvent.paste(longName)
    await userEvent.click(screen.getByRole('button', { name: `Create “${longName}”` }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/at most 100 characters/)
    expect(input.value).toBe(longName)
    expect(await db.contexts.count()).toBe(0)
    expect(created).toBe(false)
  })

  it('pickerWritesNothingButACreate', async () => {
    await seedContext('home', '@home')
    let toggled: string | undefined
    render(
      <ContextPicker
        inputId="ctx"
        selected={new Set()}
        onToggle={(id) => {
          toggled = id
        }}
        onCreated={() => {}}
      />,
    )
    await screen.findByText('@home')
    await userEvent.click(screen.getByRole('button', { name: '@home' }))

    expect(toggled).toBe('home')
    expect(await db.contexts.count()).toBe(1)
    expect(await db.outbox.count()).toBe(0)
  })
})
