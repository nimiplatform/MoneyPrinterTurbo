import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

export default defineConfig(({ mode }) => ({
  base: './',
  cacheDir: 'node_modules/.vite-mpt-web',
  plugins: [
    nimiAppVitePlugin({
      root: import.meta.dirname,
      credentialMode: 'same-origin-cookie',
      env: { ...loadEnv(mode, import.meta.dirname, ''), ...process.env },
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
