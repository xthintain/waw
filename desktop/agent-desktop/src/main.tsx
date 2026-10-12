import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { DesktopProvider } from './store'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('root missing')

createRoot(root).render(
  <StrictMode>
    <DesktopProvider>
      <App />
    </DesktopProvider>
  </StrictMode>,
)
