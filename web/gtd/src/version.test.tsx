import { render, screen } from '@testing-library/react'
import { APP_VERSION } from './version'
import { SyncStatus } from './ui/SyncStatus'

describe('APP_VERSION', () => {
  it('is the trimmed semver from ./VERSION', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('is shown in the sync-status header', () => {
    render(<SyncStatus />)
    expect(screen.getByTitle('App version')).toHaveTextContent(`v${APP_VERSION}`)
  })
})
