import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  // Dart Sass's current API; the legacy one is deprecated.
  css: { preprocessorOptions: { scss: { api: 'modern-compiler' } } },
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5177,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3110' }
  }
});
