import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { registerSW } from 'virtual:pwa-register'

// Mise à jour automatique : l'application vérifie s'il existe une nouvelle version à l'ouverture,
// quand on revient sur l'onglet et toutes les 30 minutes. Quand une nouvelle version est prête,
// un bandeau « Nouvelle version de Stockia » s'affiche et la page se recharge toute seule.
function afficherAvisMiseAJour() {
  if (document.getElementById('avis-mise-a-jour')) return
  const avis = document.createElement('div')
  avis.id = 'avis-mise-a-jour'
  avis.textContent = 'Nouvelle version de Stockia : mise à jour en cours...'
  avis.style.cssText =
    'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#1F4E78;color:#fff;' +
    'padding:12px 20px;border-radius:10px;font-family:Poppins,Arial,sans-serif;font-size:15px;' +
    'z-index:9999;box-shadow:0 4px 14px rgba(0,0,0,0.25);'
  document.body.appendChild(avis)
}

// Seulement si une version était déjà installée : à la toute première visite, pas de rechargement.
if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
  // Une nouvelle version a pris la main : on recharge une seule fois pour l'afficher.
  let rechargeEnCours = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (rechargeEnCours) return
    rechargeEnCours = true
    afficherAvisMiseAJour()
    setTimeout(() => window.location.reload(), 800)
  })
}

registerSW({
  immediate: true,
  onRegisteredSW(_urlSW, enregistrement) {
    if (!enregistrement) return
    const verifier = () => {
      if (navigator.onLine) enregistrement.update().catch(() => {})
    }
    verifier()
    setInterval(verifier, 30 * 60 * 1000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') verifier()
    })
  },
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)