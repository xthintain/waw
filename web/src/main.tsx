import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { installGlobalErrorReporting } from './shared/logger'
import { ErrorBoundary } from './shared/ErrorBoundary'
import './styles/global.css'

installGlobalErrorReporting()

const queryClient = new QueryClient()

const root = document.getElementById('root')
if (!root) {
  throw new Error('root element missing')
}
createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
