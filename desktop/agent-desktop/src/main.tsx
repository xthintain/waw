import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startModelHealthScheduler } from './llm/health'
import { syncLlmHubFromRemote } from './llm/store'
import { DesktopProvider } from './store'
import './styles.css'
import './overlays.css'
import './shell/shell.css'

const root = document.getElementById('root')
if (!root) throw new Error('root missing')

void syncLlmHubFromRemote()
  .then(() => {
    startModelHealthScheduler()
  })
  .catch(() => {
    // Hub 同步失败时仍启动 UI；有远端后再探活
    startModelHealthScheduler()
  })

createRoot(root).render(
  <StrictMode>
    <DesktopProvider>
      <App />
    </DesktopProvider>
  </StrictMode>,
)
