import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export const alias = {
  '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
};

// The web client. In dev, `npm run dev` runs this and the API server side by
// side; /api is proxied to the server so the app is same-origin as in production.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    resolve: { alias },
    build: { outDir: 'dist/web', emptyOutDir: true },
    server: {
      proxy: { '/api': `http://127.0.0.1:${env.API_PORT ?? '8787'}` },
    },
  };
});
