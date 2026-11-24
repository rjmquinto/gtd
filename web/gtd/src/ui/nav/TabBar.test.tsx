import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../../App'
import { readRoute } from '../../routes'
import { signIn } from '../../test/helpers'
import type { BootState } from '../../boot'

const emptyBoot: BootState = { value: '', submitted: false, hadFocus: false }

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
  await signIn()
  window.history.replaceState(null, '', '/')
})

describe('TabBar', () => {
  it('tabNavigationDoesNotReload', async () => {
    // A tab tap must be a pushState, never a document navigation.
    const pushSpy = vi.spyOn(window.history, 'pushState')

    const view = render(
      <App route={readRoute(window.location)} boot={emptyBoot} />,
    )
    const rootNode = view.container.firstChild
    await screen.findByLabelText('Capture')
    const nav = await screen.findByRole('navigation', { name: 'Primary' })

    await userEvent.click(within(nav).getByRole('button', { name: 'Inbox' }))
    await screen.findByRole('heading', { name: 'Inbox' })

    await userEvent.click(within(nav).getByRole('button', { name: 'Engage' }))
    await screen.findByRole('heading', { name: 'Engage', level: 1 })

    await userEvent.click(within(nav).getByRole('button', { name: 'Projects' }))
    await screen.findByRole('heading', { name: 'Projects' })

    await userEvent.click(within(nav).getByRole('button', { name: 'More' }))
    await screen.findByRole('heading', { name: 'More' })

    await userEvent.click(within(nav).getByRole('button', { name: 'Capture' }))
    await screen.findByLabelText('Capture')

    expect(pushSpy.mock.calls.length).toBeGreaterThanOrEqual(5)
    // the app tree was never torn down and rebuilt
    expect(view.container.firstChild).toBe(rootNode)
    await waitFor(() => expect(window.location.pathname).toBe('/'))
  })
})
