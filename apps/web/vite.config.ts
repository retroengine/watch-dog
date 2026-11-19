import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    // The browser only ever talks to :5173, as in production it only talks to one domain (section 12.7).
    proxy: {
      '/api': 'http://localhost:3000',
      '/hb': 'http://localhost:3000',
      '/badge': 'http://localhost:3000',
    },
  },
});
