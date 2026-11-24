import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { App } from './ui/App'
import { ensureClock } from './db/meta'
import { requestPersistence } from './storage/persist'
import { registerServiceWorker } from './pwa/register'
import { startSync } from './sync/loop'

// Render first; the clock, storage persistence, the service worker and the
// sync loop start after the first paint (gtd's order, minus its capture shell).
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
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
