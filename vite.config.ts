import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5203,
    strictPort: true,
  },
  preview: {
    port: 5203,
    strictPort: true,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
