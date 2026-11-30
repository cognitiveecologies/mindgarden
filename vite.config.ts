import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.API_PORT ?? 7428);

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.PORT ?? 7420),
    // Local only by default. Set HOST=0.0.0.0 to reach it from another device on the same network.
    host: process.env.HOST?.trim() || '127.0.0.1',
    proxy: {
      '/api': `http://localhost:${API_PORT}`,
      '/images': `http://localhost:${API_PORT}`,
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
