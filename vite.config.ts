import { defineConfig } from 'vite';

// Relative base: the same build works on GitHub Pages (/blackout-zero/) and from any static host.
export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
