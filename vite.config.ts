import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Deployed at nyjc-computing.github.io/9GIB — assets must resolve under /9GIB/.
const base = '/9GIB/';

export default defineConfig({
  base,
  build: {
    target: 'es2022',
  },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: '9GIB — 9618 Pseudocode Interpreter',
        short_name: '9GIB',
        description:
          'Interpreter and REPL for Cambridge International AS & A Level Computer Science (9618) pseudocode.',
        theme_color: '#1e1e2e',
        background_color: '#1e1e2e',
        display: 'standalone',
        start_url: base,
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: 'icon-maskable.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // Apply new deployments immediately instead of on the second reload.
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
  ],
});
