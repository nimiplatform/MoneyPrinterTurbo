import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const manifest = parse(readFileSync(new URL('./nimi.app.yaml', import.meta.url), 'utf8'));

export function buildShellBootstrap(carrier: 'native' | 'mobile') {
  return {
    appId: manifest.app_id,
    slug: manifest.public_slug,
    displayName: manifest.locales?.en?.display_name ?? 'MoneyPrinterTurbo',
    description: manifest.locales?.en?.summary ?? '',
    surfaceTone: manifest.surface_tone ?? 'light',
    accessMode: manifest.access_mode === 'guest-preview' ? 'guest-preview' : 'auth-required',
    carrier,
    aiSlots: (manifest.ai_slots ?? []).map((slot: Record<string, unknown>) => ({
      slotId: slot.slot_id,
      capabilityContract: slot.capability_contract,
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(slot.description !== undefined ? { description: slot.description } : {}),
      ...(slot.required !== undefined ? { required: slot.required } : {}),
      ...(slot.local_only !== undefined ? { localOnly: slot.local_only } : {}),
    })),
    ...(carrier === 'mobile' && manifest.remote_access?.mode === 'pc-app-tunnel'
      ? {
          remoteAccess: {
            mode: 'pc-app-tunnel',
            routes: (manifest.remote_access.routes ?? []).map((route: Record<string, unknown>) => ({
              path: route.path,
              ...(Array.isArray(route.methods) ? { methods: [...route.methods] } : {}),
              kind: route.kind ?? 'http',
            })),
          },
        }
      : {}),
  };
}

export default defineConfig({
  base: './',
  cacheDir: '.nimi/local/vite-desktop',
  define: {
    __MPT_DESKTOP_BOOTSTRAP__: JSON.stringify(buildShellBootstrap('native')),
  },
  plugins: [
    nimiAppVitePlugin({ root: import.meta.dirname }),
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    watch: {
      ignored: [
        '**/.nimi/local/**',
        '**/dist/**',
        '**/dist-web/**',
        '**/dist-mobile/**',
        '**/android/**',
        '**/dist-electron/**',
        '**/dist-electron-package/**',
      ],
    },
  },
  resolve: {
    dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
});
