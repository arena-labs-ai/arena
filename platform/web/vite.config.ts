import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { oidcSpa } from 'oidc-spa/vite-plugin';
import { defineConfig } from 'vite';

// Vite dev server. The compose stack serves the SPA from the api container at
// :3000; this dev server runs on :5173 so the two can coexist. /api/* is
// proxied to the api so the SPA's runtime-default fetch (relative URLs) just
// works in dev too.
export default defineConfig({
  plugins: [react(), tailwindcss(), oidcSpa()],
  envDir: '..',
  server: {
    host: '0.0.0.0',
    port: Number(process.env.WEB_PORT ?? 5173),
    proxy: {
      '/api': process.env.VITE_API_PROXY ?? 'http://localhost:3000',
    },
  },
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.WEB_PORT ?? 5173),
  },
});
