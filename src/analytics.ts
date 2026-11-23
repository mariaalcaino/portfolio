// Vercel Web Analytics (counts visitors and page views, no cookies, nothing stored in the visitor's browser).
//
// Vercel serves the script from the site's own address (/_vercel/insights/script.js), and only on deployments made AFTER
// Analytics was switched on for the project in the Vercel dashboard; before that the address answers 404 and nothing happens.
// The script counts the first page view and every client-side route change by itself.
//
// This is what the `@vercel/analytics` package's inject() does, written out so the site needs no extra dependency:
// the queue stub lets calls made before the script loads (window.va) wait for it.
//
// The owner's own visits: opening any page once with ?analytics=off makes THAT browser stop counting (the script is not even
// requested); ?analytics=on counts again. The choice is a flag in that browser's localStorage, so it has to be done once per
// browser and per address (www.mariaalcaino.com and mariaalcaino.com are different addresses for the browser).
declare global {
  interface Window {
    va?: (...params: unknown[]) => void
    vaq?: unknown[][]
  }
}

const SCRIPT = '/_vercel/insights/script.js'
const EXCLUDE_KEY = 'analytics-excluded'

function isExcluded(): boolean {
  const choice = new URLSearchParams(window.location.search).get('analytics')
  try {
    if (choice === 'off') window.localStorage.setItem(EXCLUDE_KEY, '1')
    if (choice === 'on') window.localStorage.removeItem(EXCLUDE_KEY)
    return choice === 'off' || (choice !== 'on' && window.localStorage.getItem(EXCLUDE_KEY) === '1')
  } catch {
    // Storage blocked: ?analytics=off still holds for this page load (the script is never loaded, and a client-side
    // navigation does not reload the page); a later visit counts again.
    return choice === 'off'
  }
}

export function initAnalytics() {
  // Production only: in `npm run dev` the address does not exist.
  if (!import.meta.env.PROD || typeof document === 'undefined') return
  if (isExcluded()) {
    console.info('Analytics: este navegador no se cuenta (agrega ?analytics=on a la dirección para volver a contar).')
    return
  }
  window.va =
    window.va ||
    function va(...params: unknown[]) {
      ;(window.vaq = window.vaq || []).push(params)
    }
  if (document.head.querySelector(`script[src="${SCRIPT}"]`)) return
  const script = document.createElement('script')
  script.defer = true
  script.src = SCRIPT
  document.head.appendChild(script)
}
