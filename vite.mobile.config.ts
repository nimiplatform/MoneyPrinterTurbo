import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { buildShellBootstrap } from './vite.config.ts';
import { mobileAccess } from './capacitor.config.ts';

export default defineConfig({
  base: './',
  cacheDir: '.nimi/local/vite-mobile',
  define: {
    __NIMI_APP_MOBILE_CONFIG__: JSON.stringify(mobileAccess),
    __MPT_MOBILE_BOOTSTRAP__: JSON.stringify(buildShellBootstrap('mobile')),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'mpt-mobile-entry',
      transformIndexHtml: {
        order: 'pre' as const,
        handler: (html: string) => html.replace('/src/main.tsx', '/src/main.mobile.tsx'),
      },
    },
  ],
  build: {
    outDir: 'dist-mobile',
    emptyOutDir: true,
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
});
