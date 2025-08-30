import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  root: 'frontend',
  build: {
    outDir: '../public/dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        overlay: path.resolve(__dirname, 'frontend/src/overlay.tsx')
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name].[hash].js',
        // Keep CSS deterministic so overlay HTML can link it reliably
        assetFileNames: (assetInfo) => {
          const ext = assetInfo.name ? assetInfo.name.substring(assetInfo.name.lastIndexOf('.')) : '';
          // For overlay entry CSS, emit as assets/overlay.css (no hash)
          if (assetInfo.name && assetInfo.name.includes('overlay') && (ext === '.css')) {
            return 'assets/overlay.css';
          }
          return 'assets/[name].[hash][extname]';
        }
      }
    }
  },
  server: {
    port: 3000,
    proxy: {
      '/api': 'http://localhost:5173',
      '/ws': {
        target: 'ws://localhost:5173',
        ws: true
      },
      '/media': 'http://localhost:5173'
    }
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'frontend/src')
    }
  }
});
