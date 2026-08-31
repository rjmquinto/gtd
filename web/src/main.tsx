import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { App } from './App'
import { initClock } from './db/meta'
import { requestPersistence } from './storage/persist'
import { startSync } from './sync/loop'

async function bootstrap() {
  await initClock()
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
  await requestPersistence()
  startSync()
}

void bootstrap()
