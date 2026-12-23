import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],

  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,

    // Block secrets and private receipts from Vite's
    // development filesystem endpoint.
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.private/**'],
    },

    // Forward frontend API requests to Express.
    proxy: {
      '/v1': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: false,
      },
    },
  },
});
