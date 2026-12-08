import type { NimiAppScope, NimiAppSessionSnapshot } from '@nimiplatform/app-shell';

export type RemoteStudioKind = 'web' | 'android';

export type RemoteStudioState = Readonly<{
  viewKey: string | null;
  scope: NimiAppScope | null;
  connected: boolean;
  identitySignal: AbortSignal | undefined;
  identityViewKey: string | null;
  hostBindingKey: string | null;
}>;

export const EMPTY_REMOTE_STUDIO_STATE: RemoteStudioState = Object.freeze({
  viewKey: null,
  scope: null,
  connected: false,
  identitySignal: undefined,
  identityViewKey: null,
  hostBindingKey: null,
});

function readScopeHostBindingKey(scope: NimiAppScope): string {
  const client = scope.client as {
    readonly primary?: { readonly bindingId?: unknown; readonly displayName?: unknown };
    readonly sourceRevision?: unknown;
  };
  const bindingId =
    typeof client?.primary?.bindingId === 'string' && client.primary.bindingId.trim()
      ? client.primary.bindingId.trim()
      : null;
  if (bindingId) {
    const rev =
      typeof client?.sourceRevision === 'number' || typeof client?.sourceRevision === 'string'
        ? String(client.sourceRevision)
        : '';
    return rev ? `${bindingId}@${rev}` : bindingId;
  }
  const displayName =
    typeof client?.primary?.displayName === 'string' && client.primary.displayName.trim()
      ? client.primary.displayName.trim()
      : null;
  return displayName ? `host:${displayName}` : 'default';
}

/**
 * Computes the next workspace state for Hosted Web and Android remote shells.
 *
 * - Clears immediately on revocation, sign-out, or identity invalidation.
 * - On Android, keys the mounted workspace by signed-in identity + primary PC
 *   host binding (rather than transient `connection-N` scope keys) so transient
 *   disconnects keep `<Studio>` mounted with `connected: false` and preserve
 *   unsaved drafts until reconnect, while switching account or PC remounts.
 */
export function resolveRemoteStudioState(
  kind: RemoteStudioKind,
  snap: NimiAppSessionSnapshot,
  fallbackScope: NimiAppScope | null,
  previous: RemoteStudioState,
): RemoteStudioState {
  if (
    snap.pendingRevocation ||
    snap.identity.status !== 'signed-in' ||
    snap.identity.signal.aborted
  ) {
    return EMPTY_REMOTE_STUDIO_STATE;
  }

  const accountPart = snap.identity.user?.accountId ? `:${snap.identity.user.accountId}` : '';
  const identityKey = `${snap.identity.viewKey}${accountPart}`;
  const isConnected = snap.runtime.status === 'connected';

  if (kind === 'web') {
    if (snap.webView === null || !snap.webView.viewKey) {
      return EMPTY_REMOTE_STUDIO_STATE;
    }
    const nextScope = isConnected
      ? snap.runtime.scope
      : (snap.webView.scope ?? fallbackScope ?? null);
    return {
      viewKey: snap.webView.viewKey,
      scope: nextScope,
      connected: isConnected,
      identitySignal: snap.identity.signal,
      identityViewKey: identityKey,
      hostBindingKey: null,
    };
  }

  if (isConnected) {
    const nextScope = snap.runtime.scope;
    const hostBindingKey = readScopeHostBindingKey(nextScope);
    return {
      viewKey: `android:${identityKey}:${hostBindingKey}`,
      scope: nextScope,
      connected: true,
      identitySignal: snap.identity.signal,
      identityViewKey: identityKey,
      hostBindingKey,
    };
  }

  // Android transient disconnect: preserve the mounted workspace and drafts
  // only while signed in with the exact same active identity.
  if (
    previous.viewKey !== null &&
    previous.identityViewKey === identityKey &&
    previous.identitySignal === snap.identity.signal
  ) {
    return {
      viewKey: previous.viewKey,
      scope: null,
      connected: false,
      identitySignal: snap.identity.signal,
      identityViewKey: identityKey,
      hostBindingKey: previous.hostBindingKey,
    };
  }

  return EMPTY_REMOTE_STUDIO_STATE;
}
