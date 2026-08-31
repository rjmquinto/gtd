import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { Engage } from './Engage'
import { db } from '../../db/schema'
import { readRoute } from '../../routes'
import { signIn } from '../../test/helpers'
import { seedContext, seedItem, seedLink, ts } from '../../test/seed'
import type { BootState } from '../../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

function renderAppAt(url: string) {
  window.history.replaceState(null, '', url)
  return render(<App route={readRoute(window.location)} boot={emptyBoot} />)
}

describe('Engage', () => {
  it('engageDefaultView', async () => {
    await seedItem({ id: 'b', title: 'newer action', status: 'next_action', created_at: ts(20) })
    await seedItem({ id: 'a', title: 'older action', status: 'next_action', created_at: ts(10) })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)

    const nextTab = await screen.findByRole('tab', { name: 'Next' })
    expect(nextTab).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText(/minute/i)).toBeNull()
    expect(screen.queryByText(/energy/i)).toBeNull()

    await screen.findByText('older action')
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('older action')
    expect(rows[1]).toHaveTextContent('newer action')
  })

  it('engageFilterChipsUpdateUrlAndList', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'nh', title: 'next home', status: 'next_action' })
    await seedItem({ id: 'wh', title: 'wait home', status: 'waiting_for' })
    await seedItem({ id: 'nx', title: 'next untagged', status: 'next_action' })
    await seedLink('l1', 'nh', 'home')
    await seedLink('l2', 'wh', 'home')

    renderAppAt('/engage')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })
    await screen.findByText('next home')
    await screen.findByText('next untagged')

    await userEvent.click(await screen.findByRole('button', { name: '@home' }))
    await waitFor(() =>
      expect(window.location.search).toBe('?list=next&ctx=home'),
    )
    await waitFor(() =>
      expect(screen.queryByText('next untagged')).toBeNull(),
    )

    await userEvent.click(screen.getByRole('tab', { name: 'Waiting' }))
    await waitFor(() =>
      expect(window.location.search).toBe('?list=waiting&ctx=home'),
    )
    await screen.findByText('wait home')
    expect(screen.queryByText('next home')).toBeNull()
  })

  it('engageFiltersSurviveReload', async () => {
    await seedContext('home', '@home')
    await seedItem({ id: 'wh', title: 'wait home', status: 'waiting_for' })
    await seedItem({ id: 'nh', title: 'next home', status: 'next_action' })
    await seedLink('l1', 'wh', 'home')
    await seedLink('l2', 'nh', 'home')

    renderAppAt('/engage?list=waiting&ctx=home')
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    expect(await screen.findByRole('tab', { name: 'Waiting' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(
      await screen.findByRole('button', { name: '@home' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await screen.findByText('wait home')
    expect(screen.queryByText('next home')).toBeNull()
  })

  it('engageCompleteRemovesRow', async () => {
    await seedItem({ id: 'x', title: 'complete via enter', status: 'next_action' })

    render(<Engage filters={{ list: 'next', contextIds: [] }} />)
    await screen.findByText('complete via enter')

    await userEvent.keyboard('{Enter}')

    await waitFor(async () => {
      const r = await db.items.get('x')
      expect(r!.status).toBe('done')
      expect(r!.completed_at).not.toBeNull()
    })
    await waitFor(() =>
      expect(screen.queryByText('complete via enter')).toBeNull(),
    )
  })
})
