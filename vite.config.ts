import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'src/web'),
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, 'dist/web'),
    emptyOutDir: !process.env.TOKPULSE_KEEP_ARTIFACTS,
    target: 'es2022',
    cssTarget: 'chrome125',
  },
  server: {
    host: '127.0.0.1',
    port: 5179,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4790',
        changeOrigin: false,
      },
    },
  },
});
