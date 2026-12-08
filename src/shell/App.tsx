import { useEffect, useMemo, useState } from 'react';
import { waitForNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiLocalAppClient } from '@nimiplatform/sdk';
import { Studio } from '../production/Studio.js';
import { StudioPlatformProvider } from '../production/platform.js';
import { nativeProductionPlatform } from './native-production.js';

function DesktopStudio({ scope }: { scope: NimiAppScope }) {
  const platform = useMemo(
    () => nativeProductionPlatform(scope as NimiAppScope<NimiLocalAppClient>),
    [scope],
  );
  return (
    <StudioPlatformProvider platform={platform}>
      <Studio />
    </StudioPlatformProvider>
  );
}

export function App() {
  const [scope, setScope] = useState<NimiAppScope | null>(null);
  const [viewKey, setViewKey] = useState('initial');

  useEffect(() => {
    const controller = new AbortController();
    let cleanup: (() => void) | undefined;

    void waitForNimiShell({ signal: controller.signal })
      .then((shell) => {
        if (controller.signal.aborted) return;
        const sync = (nextScope: NimiAppScope | null, nextViewKey?: string | null) => {
          setScope(nextScope ?? null);
          if (nextViewKey) setViewKey(nextViewKey);
        };
        sync(shell.scope, shell.scope?.viewKey);
        const onScopeChange = (event: CustomEvent<{ readonly scope: NimiAppScope | null; readonly viewKey: string | null }>) => {
          sync(event.detail?.scope ?? shell.scope, event.detail?.viewKey ?? shell.scope?.viewKey);
        };
        const onStateChange = () => {
          sync(shell.scope, shell.scope?.viewKey);
        };
        shell.addEventListener('nimi:scope-change', onScopeChange);
        shell.addEventListener('nimi:state-change', onStateChange);
        cleanup = () => {
          shell.removeEventListener('nimi:scope-change', onScopeChange);
          shell.removeEventListener('nimi:state-change', onStateChange);
        };
      })
      .catch(() => undefined);

    return () => {
      controller.abort();
      cleanup?.();
    };
  }, []);

  if (!scope) {
    return (
      <div className="mpt-waiting-state" role="status">
        <p>正在等待 Nimi 本地运行时连接…</p>
      </div>
    );
  }

  return <DesktopStudio key={viewKey} scope={scope} />;
}
