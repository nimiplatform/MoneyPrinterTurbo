import type { NimiAppScope } from '@nimiplatform/app-shell';
import { invokeShell } from '@nimiplatform/app-shell/runtime';
import { openNimiLocalAppAssetMediaUrl } from '@nimiplatform/kit/shell/renderer/bridge';
import type { NimiLocalAppClient } from '@nimiplatform/sdk';
import type { StudioPlatform } from '../production/platform.js';

/** The supervised Host resets this renderer when its protected account scope ends. */
export function nativeProductionPlatform(scope: NimiAppScope<NimiLocalAppClient>): StudioPlatform {
  return {
    kind: 'desktop',
    connected: true,
    scope,
    command: async <T,>(name: string, payload: Record<string, unknown> = {}) =>
      (await invokeShell(`mpt.${name}`, payload)) as T,
    openMedia: (asset) => openNimiLocalAppAssetMediaUrl(asset.relativePath),
    deliverAsset: async (asset) => {
      await scope.client.storage.assets.reveal(asset.relativePath);
    },
    importMedia: async (file, mediaType) =>
      (await invokeShell('mpt.import', {
        name: file.name,
        mediaType,
        bytes: new Uint8Array(await file.arrayBuffer()),
      })) as never,
  };
}
