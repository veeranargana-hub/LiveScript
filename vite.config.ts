import { defineConfig } from 'vite';

const backend = process.env.LIVESCRIPT_BACKEND_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  server: {
    proxy: {
      '/api': { target: backend, ws: true },
      '/healthz': backend,
      '/readyz': backend
    }
  }
});
