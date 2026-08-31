import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './App'
import { readBootState } from './boot'
import { readRoute } from './routes'
import { ensureClock } from './db/meta'
import { requestPersistence } from './storage/persist'
import { registerServiceWorker } from './pwa/register'
import { startSync } from './sync/loop'

// The load order IS the milestone. Nothing on the path to first paint may open
// IndexedDB, init the clock, request persistence, register the SW, or check
// auth. We read the DOM and the URL synchronously, render, and only then — after
// the first paint — start everything else.

const boot = readBootState()
const route = readRoute()

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App route={route} boot={boot} />
  </StrictMode>,
)

afterFirstPaint(() => {
  void startup()
})

async function startup(): Promise<void> {
  await ensureClock()
  await requestPersistence()
  void registerServiceWorker()
  startSync()
}

function afterFirstPaint(fn: () => void): void {
  const idle = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(fn)
    else setTimeout(fn, 0)
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(idle)
  else setTimeout(idle, 0)
}
