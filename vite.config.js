import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// Date de la version, affichée en bas du menu : elle permet de vérifier d'un coup d'œil
// que le téléphone ou l'ordinateur affiche bien la dernière mise en ligne.
const VERSION_STOCKIA = new Date().toLocaleString('fr-FR', {
  timeZone: 'Africa/Ouagadougou',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export default defineConfig({
  define: {
    __VERSION_STOCKIA__: JSON.stringify(VERSION_STOCKIA),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Stockia- Gestion Boutique',
        short_name: 'Stockia',
        description: 'Application de gestion de boutique -Stockia ',
        theme_color: '#C9822A',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
    }),
  ],
})