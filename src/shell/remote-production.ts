import { captureSlot, selectionForSlot } from '../production/slot-config.js';
import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { StudioPlatform, StudioCommand } from '../production/platform.js';
import type { Task, MediaAsset } from '../production/types.js';
import { cleanGeneratedScript } from '../production/script.js';
import { remoteMedia, remoteMediaBlob } from './remote-media.js';
import type { DeliveryObserver } from './android-export.js';

function within<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) {
      void promise.catch(() => undefined);
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const pause = (ms: number, signal: AbortSignal) =>
  within(new Promise<void>((resolve) => setTimeout(resolve, ms)), signal);

function base64(bytes: Uint8Array) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(text);
}

/**
 * Mode-2 (`pc-app-tunnel`) remote production platform.
 * Each instance captures one connected scope; same-origin `/api/studio/*` requests
 * traverse `<nimi-shell>` DC2 tunnel directly to the PC Host loopback studio server.
 */
export function remoteProductionPlatform(
  scope: NimiAppScope,
  kind: 'web' | 'android',
  report: DeliveryObserver = () => undefined,
  options?: { readonly baseUrl?: string; readonly fetchImpl?: typeof fetch },
): StudioPlatform {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const baseUrl = (options?.baseUrl ?? '').replace(/\/+$/u, '');
  const uploadClientId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `client-${Date.now()}`;

  async function tunnelJson<T>(
    path: string,
    init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    try {
      const headers: Record<string, string> = { ...(init.headers ?? {}) };
      if (init.body !== undefined) {
        headers['content-type'] = 'application/json';
      }
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal,
      });
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = undefined;
      }
      if (!response.ok) {
        const message =
          (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
            ? (parsed as { error: string }).error
            : parsed && typeof parsed === 'object' && 'message' in parsed && typeof (parsed as { message?: unknown }).message === 'string'
              ? (parsed as { message: string }).message
              : '')
          || `PC 工作区请求失败（HTTP ${response.status}）。请确认电脑端 MoneyPrinterTurbo 正在运行。`;
        throw new Error(message);
      }
      return parsed as T;
    } catch (error) {
      if (signal.aborted) {
        throw new Error('连接中断或响应超时，操作结果尚未确认。重新连接后请检查原任务记录；本次操作不会自动重交。');
      }
      throw error;
    }
  }

  async function text(prompt: string) {
    const snapshot = await scope.client.aiConfig.get({ slotId: 'main' });
    scope.signal.throwIfAborted();
    const result = await scope.client.ai.scenario.execute(
      {
        type: 'text-generate',
        messages: [
          {
            role: 'system',
            text: 'You are a short-video editor. Follow the user language. Return only the requested content, without markdown fences.',
          },
          { role: 'user', text: prompt },
        ],
        maxTokens: 3000,
      },
      { signal: scope.signal, selection: selectionForSlot('main', captureSlot('main', snapshot)) },
    );
    scope.signal.throwIfAborted();
    if (result.output.type !== 'text-generate' || result.output.finishReason !== 'stop') {
      throw new Error('文字响应未完整结束。请检查输入后明确重试。');
    }
    const content = result.output.items
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('')
      .trim();
    if (!content) throw new Error('模型返回了空文字。');
    return content;
  }

  async function mediaSource(asset: MediaAsset) {
    return remoteMedia(
      asset,
      (offset) => {
        const query = new URLSearchParams({
          relativePath: asset.relativePath,
          offset: String(offset),
        });
        return tunnelJson(`/api/studio/media?${query.toString()}`);
      },
      scope.signal,
    );
  }

  async function readMedia(asset: MediaAsset) {
    return remoteMediaBlob(await mediaSource(asset), scope.signal);
  }

  return {
    kind,
    connected: true,
    scope,
    async command<T>(name: StudioCommand, payload: Record<string, unknown> = {}) {
      if (name === 'snapshot') {
        const query = new URLSearchParams();
        if (typeof payload.cursor === 'string' && payload.cursor) query.set('cursor', payload.cursor);
        if (typeof payload.limit === 'number') query.set('limit', String(payload.limit));
        const qs = query.toString();
        return tunnelJson<T>(`/api/studio/snapshot${qs ? `?${qs}` : ''}`);
      }
      if (name === 'narration.presets') {
        return tunnelJson<T>('/api/studio/settings?view=narration');
      }
      if (name === 'settings') {
        return tunnelJson<T>('/api/studio/settings');
      }
      if (name === 'settings.save') {
        if (payload.scope !== 'creation') throw new Error('业务账号设置请在 PC 完成。');
        return tunnelJson<T>('/api/studio/settings', {
          method: 'POST',
          body: { params: payload.value },
        });
      }
      if (name === 'start') {
        return tunnelJson<T>('/api/studio/tasks', {
          method: 'POST',
          body: { params: payload.params },
        });
      }
      if (name === 'task') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}`);
      }
      if (name === 'cancel') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}/cancel`, {
          method: 'POST',
        });
      }
      if (name === 'resume') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}/resume`, {
          method: 'POST',
        });
      }
      if (name === 'regenerate') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}/regenerate`, {
          method: 'POST',
        });
      }
      if (name === 'jobs') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}/jobs`);
      }
      if (name === 'cues.save') {
        return tunnelJson<T>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}/cues`, {
          method: 'PUT',
          body: { cues: payload.cues },
        });
      }
      if (name === 'asset') {
        const query = new URLSearchParams();
        if (typeof payload.offset === 'number') query.set('offset', String(payload.offset));
        if (typeof payload.length === 'number') query.set('length', String(payload.length));
        const qs = query.toString();
        return tunnelJson<T>(
          `/api/studio/tasks/${encodeURIComponent(String(payload.id))}/artifacts/${encodeURIComponent(String(payload.name))}${qs ? `?${qs}` : ''}`,
        );
      }
      if (name === 'rewrite') {
        const p = payload.params as Task['params'];
        return {
          script: cleanGeneratedScript(
            await text(
              `Rewrite this short video script in ${p.language}. Instruction: ${payload.instruction}\nScript: ${p.script}`,
            ),
          ),
        } as T;
      }
      if (name === 'metadata') {
        const task = await tunnelJson<Task>(`/api/studio/tasks/${encodeURIComponent(String(payload.id))}`);
        return {
          text: await text(
            `Return a social post title and description in ${task.params.language}, based on this script: ${task.script}`,
          ),
        } as T;
      }
      if (name === 'preview') {
        const { taskId } = await tunnelJson<{ taskId: string }>('/api/studio/preview', {
          method: 'POST',
          body: payload,
        });
        try {
          while (true) {
            const task = await tunnelJson<Task>(`/api/studio/tasks/${encodeURIComponent(taskId)}`);
            if (task.state === 'complete' && task.previewResult) return task.previewResult as T;
            if (!['queued', 'running'].includes(task.state)) {
              throw new Error(task.error || '试听尚未完成。');
            }
            await pause(1000, scope.signal);
          }
        } catch (cause) {
          throw new Error(`试听任务 ${taskId} 已保存。请在历史任务检查原结果，不要重复提交。${String(cause)}`);
        }
      }
      throw new Error('此操作请在 PC 完成。');
    },
    async importMedia(file, mediaType) {
      if (!file.size || file.size > 256 * 1024 * 1024) {
        throw new Error('请选择 256 MB 以内的媒体文件。');
      }
      const uploadHeaders = { 'x-mpt-upload-client': uploadClientId };
      const { id } = await tunnelJson<{ id: string }>('/api/studio/media/upload', {
        method: 'POST',
        headers: uploadHeaders,
        body: { action: 'begin', name: file.name, mediaType, size: file.size },
      });
      try {
        for (let offset = 0; offset < file.size; offset += 65536) {
          const bytes = new Uint8Array(await file.slice(offset, offset + 65536).arrayBuffer());
          await tunnelJson('/api/studio/media/upload', {
            method: 'POST',
            headers: uploadHeaders,
            body: { action: 'append', id, offset, dataBase64: base64(bytes) },
          });
        }
        return (
          await tunnelJson<{ asset: MediaAsset }>('/api/studio/media/upload', {
            method: 'POST',
            headers: uploadHeaders,
            body: { action: 'finish', id },
          })
        ).asset;
      } catch (cause) {
        if (!scope.signal.aborted) {
          void tunnelJson('/api/studio/media/upload', {
            method: 'POST',
            headers: uploadHeaders,
            body: { action: 'abort', id },
          }).catch(() => undefined);
        }
        throw cause;
      }
    },
    async openMedia(asset) {
      const url = URL.createObjectURL(await readMedia(asset));
      return { url, revoke: () => URL.revokeObjectURL(url) };
    },
    async deliverAsset(asset) {
      if (kind === 'android') {
        report({ state: 'reading', name: asset.name });
        try {
          const { deliverAndroidMedia } = await import('./android-media.js');
          const result = await deliverAndroidMedia(await mediaSource(asset), scope.signal, report);
          report(
            result.canceled
              ? { state: 'canceled', name: asset.name }
              : {
                  state: 'saved',
                  ...(result.name ? { name: result.name } : {}),
                  bytes: result.bytesWritten,
                },
          );
        } catch (error) {
          report({ state: 'failed', name: asset.name, error: String(error) });
          throw error;
        }
      } else {
        const blob = await readMedia(asset);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = asset.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    },
    ...(kind === 'android'
      ? {
          async shareAsset(asset: MediaAsset) {
            report({ state: 'reading', name: asset.name });
            try {
              const blob = await readMedia(asset);
              const { shareAndroidMedia } = await import('./android-media.js');
              const result = await shareAndroidMedia(blob, asset.name, scope.signal);
              report({ state: result.canceled ? 'canceled' : 'shared', name: asset.name });
            } catch (error) {
              report({ state: 'failed', name: asset.name, error: String(error) });
              throw error;
            }
          },
        }
      : {}),
  };
}
