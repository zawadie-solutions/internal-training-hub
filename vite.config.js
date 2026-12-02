import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  plugins: [react(), tailwindcss()],
  // Never inline assets as data: URIs. The content security policy only allows fonts from our own address.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
