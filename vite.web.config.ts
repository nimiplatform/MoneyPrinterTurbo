import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const localWeb = process.env.NIMI_WEB_LOCAL_DEV === '1';

export default defineConfig(({ mode }) => ({
  base: './',
  cacheDir: 'node_modules/.vite-mpt-web',
  envDir: localWeb ? false : undefined,
  optimizeDeps: { entries: ['src/main.web.tsx'] },
  plugins: [
    nimiAppVitePlugin({
      root: import.meta.dirname,
      credentialMode: 'same-origin-cookie',
      env: localWeb ? process.env : { ...loadEnv(mode, import.meta.dirname, ''), ...process.env },
      release: mode === 'web-release',
    }),
    react(),
    tailwindcss(),
    {
      name: 'mpt-web-entry',
      transformIndexHtml: {
        order: 'pre' as const,
        handler: (html: string) => html.replace('/src/main.tsx', '/src/main.web.tsx'),
      },
    },
  ],
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
}));
