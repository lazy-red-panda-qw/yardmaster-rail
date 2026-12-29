import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id) {
          const file = id.replaceAll('\\', '/');
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(file) || file.includes('commonjsHelpers.js')) {
            return 'react-vendor';
          }
          if (file.includes('/src/core/')) return 'yardmaster-core';
          if (file.includes('/src/renderer/')) return 'yardmaster-renderer';
        },
      },
    },
  },
  server: {
    port: 5173,
    open: false,
  },
});
