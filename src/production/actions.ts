import type { StudioCommand, StudioPlatform } from './platform.js';
import type { BusinessReadiness } from './task-summary.js';
import { defaultParams, type BusinessSettings, type ProductionParams } from './types.js';

export type StudioCommandInvoker = <T>(
  name: StudioCommand,
  payload?: Record<string, unknown>,
) => Promise<T>;

export async function saveCreationDefaults(
  command: StudioCommandInvoker,
  params: ProductionParams,
): Promise<void> {
  await command('settings.save', { scope: 'creation', value: params });
}

export async function submitProductionBatch(
  command: StudioCommandInvoker,
  params: ProductionParams,
): Promise<{ taskIds: string[] }> {
  return command<{ taskIds: string[] }>('start', { params });
}

type StudioScope = StudioPlatform['scope'];
export type ActiveDraft = { scope: StudioScope; script: string };

export function creationDraft(saved: ProductionParams | undefined, edits: Partial<ProductionParams>): ProductionParams {
  // Only fields explicitly edited in this workspace override the PC defaults.
  return { ...defaultParams, ...saved, ...edits };
}

export async function readStudioSettings(
  command: StudioCommandInvoker,
  scope: StudioScope,
  current: () => ActiveDraft | null,
) {
  const settings = await command<{
    params: ProductionParams; business?: BusinessSettings; businessStatus?: BusinessReadiness;
  }>('settings');
  return !scope.signal.aborted && current()?.scope === scope ? settings : undefined;
}

export async function rewriteScript(
  command: StudioCommandInvoker,
  params: ProductionParams,
  scope: StudioScope,
  current: () => ActiveDraft | null,
) {
  const result = await command<{ script: string }>('rewrite', {
    params,
    instruction: '更简洁、自然，适合口播；保留事实与原意。',
  });
  const draft = current();
  if (scope.signal.aborted || draft?.scope !== scope || draft.script !== params.script) return;
  return result.script;
}
