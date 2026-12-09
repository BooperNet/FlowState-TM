import { defineConfig } from 'vite';
import { alias } from './vite.config.ts';

// Bundles the API server (and the src/ YAML utilities it shares with the
// client) into dist/server/main.js. node_modules stay external.
export default defineConfig({
  resolve: { alias },
  publicDir: false,
  build: {
    ssr: 'server/main.ts',
    outDir: 'dist/server',
    emptyOutDir: true,
    target: 'node22',
    rollupOptions: { output: { format: 'es', entryFileNames: 'main.js' } },
  },
});
