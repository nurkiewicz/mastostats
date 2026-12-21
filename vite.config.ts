import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Strict CSP, injected for production builds only (the dev server needs inline scripts for HMR).
// connect-src/img-src must allow any https host because users can log in to any Mastodon server.
const csp = [
  "default-src 'none'",
  "script-src 'self' https://www.googletagmanager.com",
  "style-src 'self'",
  "img-src https: data:",
  "connect-src https:",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ')

const cspPlugin = (): Plugin => ({
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: csp },
      injectTo: 'head-prepend',
    },
  ],
})

export default defineConfig({
  base: './',
  build: { assetsDir: '' },
  plugins: [react(), cspPlugin()],
})
