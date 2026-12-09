import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const api = process.env.API_ORIGIN ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    // The browser only ever talks to the web origin, as in production it only talks to one domain (section
    // 12.7). API_ORIGIN lets the end-to-end stack run its own API beside a running `pnpm dev`.
    proxy: {
      '/api': api,
      '/hb': api,
      '/badge': api,
    },
  },
});
