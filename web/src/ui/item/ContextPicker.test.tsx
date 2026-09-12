// M11 §4.6/§7.7 — ContextPicker, extracted from the clarify organize panel so
// it can be shared with the new row Edit panel.

import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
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
    const input = screen.getByPlaceholderText('Filter or create a context…')

    await userEvent.type(input, '@home')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.clear(input)
    await userEvent.type(input, '@HOME')
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.clear(input)
    expect(screen.queryByRole('button', { name: /Create/ })).toBeNull()

    await userEvent.type(input, '@phone')
    expect(screen.getByRole('button', { name: 'Create “@phone”' })).toBeInTheDocument()
  })

  it('pickerCreateSelectsTheNewContextAndClearsTheQuery', async () => {
    let created: string | undefined
    render(
      <ContextPicker
        inputId="ctx"
        selected={new Set()}
        onToggle={() => {}}
        onCreated={(id) => {
          created = id
        }}
      />,
    )
    const input = screen.getByPlaceholderText<HTMLInputElement>(
      'Filter or create a context…',
    )
    await userEvent.type(input, '@phone')
    await userEvent.click(screen.getByRole('button', { name: 'Create “@phone”' }))

    await waitFor(() => expect(created).toBeDefined())
    const rows = await db.contexts.where('name').equals('@phone').toArray()
    expect(rows).toHaveLength(1)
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
    await userEvent.type(input, longName)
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
