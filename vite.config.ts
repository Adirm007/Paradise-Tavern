import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'node:path';
import { inlineForPage } from './scripts/inline.mjs';

export default defineConfig({
  root: path.resolve(__dirname, 'src/ui'),
  plugins: [inlineForPage(), react(), viteSingleFile()],
  // The bridge library narrates every message to the console; the panel's console is for real trouble.
  esbuild: { pure: ['console.debug'] },
  build: {
    outDir: path.resolve(__dirname, 'dist/ui'), emptyOutDir: true, assetsInlineLimit: 100_000_000, cssCodeSplit: false, target: 'es2022', chunkSizeWarningLimit: 12_000, reportCompressedSize: false,
    rollupOptions: { input: path.resolve(__dirname, 'src/ui/index.html') },
  },
});
