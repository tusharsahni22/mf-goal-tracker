import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
// NOTE: ./theme/lilly-glass.css is NOT imported — it overrides every theme
// token in index.css (Lilly red #d31710, old dark #0c0d11) and would undo the
// approved Navy + Gold dark / existing light themes. The file stays in the
// tree, unimported, until the user asks for the Lilly look.

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Ignore SW registration failures on restricted origins
    })
  })
}
