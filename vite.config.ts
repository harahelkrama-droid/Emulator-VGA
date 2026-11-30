import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  server: {
    // Aceita o host do preview (porta-*) além de localhost; sem isso o dev server
    // responde 403 para qualquer URL externa.
    allowedHosts: true as const,
  },
});
