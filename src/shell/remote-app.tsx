import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { waitForNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';
import { Studio } from '../production/Studio.js';
import { StudioPlatformProvider } from '../production/platform.js';
import { remoteProductionPlatform } from './remote-production.js';
import type { AndroidDeliveryState } from './android-export.js';
import '../styles.css';

function RemoteWorkspace({
  kind,
  viewKey,
  scope,
  connected,
  identitySignal,
}: {
  kind: 'web' | 'android';
  viewKey: string | null;
  scope: NimiAppScope | null;
  connected: boolean;
  identitySignal?: AbortSignal;
}) {
  const retained = useRef<NimiAppScope | undefined>(undefined);
  if (!viewKey) retained.current = undefined;
  else if (scope) retained.current = scope;
  const activeScope = viewKey ? retained.current : undefined;
  const [delivery, setDelivery] = useState<AndroidDeliveryState>();
  const reportDelivery = useCallback(
    (state: AndroidDeliveryState) => {
      if (!identitySignal?.aborted) setDelivery(state);
    },
    [identitySignal],
  );
  const base = useMemo(
    () => (activeScope ? remoteProductionPlatform(activeScope, kind, reportDelivery) : undefined),
    [activeScope, kind, reportDelivery],
  );
  const platform = useMemo(() => (base ? { ...base, connected } : undefined), [base, connected]);

  if (!platform) {
    return (
      <div className="mpt-waiting-state" role="status">
        <p>请先通过 Nimi 账号连接你的主电脑工作区…</p>
      </div>
    );
  }

  return (
    <>
      {delivery && (
        <section className="mpt-delivery" role={delivery.state === 'failed' ? 'alert' : 'status'}>
          {delivery.state === 'reading'
            ? `正在接收 ${delivery.name}${delivery.total ? ` · ${Math.floor(((delivery.bytes || 0) * 100) / delivery.total)}%` : ''}…`
            : delivery.state === 'choosing'
              ? `请选择 ${delivery.name} 的保存位置。`
              : delivery.state === 'saved'
                ? delivery.name
                  ? `已保存 ${delivery.name}（${delivery.bytes.toLocaleString()} 字节）到所选位置。`
                  : `已保存到所选位置（${delivery.bytes.toLocaleString()} 字节）。`
                : delivery.state === 'canceled'
                  ? `已取消 ${delivery.name} 的交付；PC 原件仍保留。`
                  : delivery.state === 'shared'
                    ? `分享面板已关闭：${delivery.name}。请在接收应用确认结果；这不代表已保存到本机。`
                    : `${delivery.name} 未完成交付：${delivery.error}`}
        </section>
      )}
      <StudioPlatformProvider platform={platform}>
        <Studio />
      </StudioPlatformProvider>
    </>
  );
}

function RemoteStudioFrame({ kind }: { kind: 'web' | 'android' }) {
  const [scope, setScope] = useState<NimiAppScope | null>(null);
  const [connected, setConnected] = useState(false);
  const [viewKey, setViewKey] = useState<string | null>(null);
  const [identitySignal, setIdentitySignal] = useState<AbortSignal | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | undefined;

    void waitForNimiShell({ signal: controller.signal })
      .then((shell) => {
        if (controller.signal.aborted) return;
        const clear = () => {
          setConnected(false);
          setScope(null);
          setViewKey(null);
          setIdentitySignal(undefined);
        };
        const sync = () => {
          const snap = shell.snapshot;
          if (snap.pendingRevocation || snap.identity.status !== 'signed-in') {
            clear();
            return;
          }
          if (kind === 'web' && snap.webView === null) {
            clear();
            return;
          }
          const isConnected = snap.runtime.status === 'connected';
          if (kind === 'android' && !isConnected) {
            clear();
            return;
          }
          const nextScope = isConnected ? snap.runtime.scope : shell.scope;
          const nextViewKey =
            kind === 'web'
              ? snap.webView?.viewKey ?? null
              : nextScope?.viewKey ?? null;
          if (!nextViewKey) {
            clear();
            return;
          }
          setConnected(isConnected);
          setScope(nextScope ?? null);
          setViewKey(nextViewKey);
          setIdentitySignal(snap.identity.signal);
        };
        sync();
        shell.addEventListener('nimi:scope-change', sync);
        shell.addEventListener('nimi:state-change', sync);
        shell.addEventListener('nimi:revoked', clear);
        cleanup = () => {
          shell.removeEventListener('nimi:scope-change', sync);
          shell.removeEventListener('nimi:state-change', sync);
          shell.removeEventListener('nimi:revoked', clear);
        };
      })
      .catch(() => undefined);

    return () => {
      controller.abort();
      cleanup?.();
    };
  }, [kind]);

  return (
    <RemoteWorkspace
      key={viewKey ?? 'signed-out'}
      kind={kind}
      viewKey={viewKey}
      scope={viewKey ? scope : null}
      connected={viewKey ? connected : false}
      identitySignal={viewKey ? identitySignal : undefined}
    />
  );
}

export function mountRemoteStudio(kind: 'web' | 'android') {
  document.body.classList.add('mpt-remote');
  const root = createRoot(document.getElementById('root')!);
  root.render(
    <StrictMode>
      <RemoteStudioFrame kind={kind} />
    </StrictMode>,
  );
  return () => {
    root.unmount();
  };
}
