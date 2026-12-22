import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    // The API owns /api; run it with `pnpm api:dev` alongside `pnpm web:dev`.
    proxy: { '/api': 'http://127.0.0.1:8080', '/login': 'http://127.0.0.1:8080' },
  },
  worker: { format: 'es' },
  build: { sourcemap: true, chunkSizeWarningLimit: 2500 },
});
