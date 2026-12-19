import type { NimiAIConfigSnapshot } from '@nimiplatform/sdk';
import { STAGES, type AiSlotId, type ProductionParams, type SlotCapture, type Task } from './types.js';

export const slotNames = {
  main: '文字', narration: '配音', voice: '声音创建', subtitle: '字幕转写',
  embed: '素材匹配', image: '图片', video: '视频', music: '配乐',
};
export const slotCapabilities = {
  main: 'text.generate', narration: 'audio.synthesize', voice: 'voice.create', subtitle: 'audio.transcribe',
  embed: 'text.embed', image: 'image.generate', video: 'video.generate', music: 'music.generate',
};

export function productionSlots(p: ProductionParams, seed?: Task): AiSlotId[] {
  const slots: AiSlotId[] = [];
  const reaches = (stage: ProductionParams['stopAt']) => STAGES.indexOf(p.stopAt) >= STAGES.indexOf(stage);
  if (!p.script.trim() || (reaches('terms') && !p.terms.length && p.materialSource !== 'local')) slots.push('main');
  if (reaches('audio') && p.narration === 'auto' && !seed?.audio) slots.push('narration');
  if (reaches('subtitle') && p.subtitle && p.narration !== 'none' && !seed?.cues.length) slots.push('subtitle');
  if (reaches('materials')) {
    if (p.materialSource === 'ai-image') slots.push('image');
    if (p.materialSource === 'ai-video') slots.push('video');
    if (p.matchMaterials) slots.push('embed');
  }
  if (reaches('video') && p.musicVolume > 0 && ['ai', 'video'].includes(p.music)) slots.push('music');
  return slots;
}

function profileFromSelection(
  selected: NimiAIConfigSnapshot['effectiveSelections'][number] | undefined,
) {
  return (
    selected?.capabilityProfile
    ?? (selected?.resource?.oneofKind === 'local'
      ? selected.resource.local.capabilityProfile
      : selected?.resource?.oneofKind === 'cloud'
        ? selected.resource.cloud.target.capabilityProfile
        : selected?.resource?.oneofKind === 'external'
          ? selected.resource.external.target.capabilityProfile
          : undefined)
  );
}

export function selectionProfile(
  snapshot: NimiAIConfigSnapshot,
  capabilityContract: string,
) {
  return profileFromSelection(
    snapshot.effectiveSelections.find((s) => s.capabilityContract === capabilityContract),
  );
}

const ASPECT_TO_IMAGE_SIZE: Record<ProductionParams['aspect'], { size: string; ratio: number }> = {
  '9:16': { size: '768x1344', ratio: 9 / 16 },
  '16:9': { size: '1344x768', ratio: 16 / 9 },
  '1:1': { size: '1024x1024', ratio: 1 },
};

const PIXEL_SIZE_RE = /^(\d+)x(\d+)$/i;

function pickClosestPixelSize(supportedSizes: readonly string[], targetRatio: number): string {
  let best = '';
  let bestRatioDiff = Number.POSITIVE_INFINITY;
  let bestAreaDiff = Number.POSITIVE_INFINITY;
  const targetArea = 1024 * 1024;
  for (const entry of supportedSizes) {
    const trimmed = entry.trim();
    const match = PIXEL_SIZE_RE.exec(trimmed);
    if (!match) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
    const ratioDiff = Math.abs(Math.log((width / height) / targetRatio));
    const areaDiff = Math.abs(width * height - targetArea);
    if (ratioDiff < bestRatioDiff - 1e-6 || (Math.abs(ratioDiff - bestRatioDiff) <= 1e-6 && areaDiff < bestAreaDiff)) {
      best = trimmed;
      bestRatioDiff = ratioDiff;
      bestAreaDiff = areaDiff;
    }
  }
  return best;
}

export function resolveImageGeometry(
  snapshot: NimiAIConfigSnapshot,
  aspect: ProductionParams['aspect'],
): { size: string; aspectRatio: string } {
  const selected =
    snapshot.effectiveSelections.find((s) => s.capabilityContract === 'image.generate')
    ?? snapshot.effectiveSelections[0];
  const profile = profileFromSelection(selected);
  const imageCaps = profile?.detail?.oneofKind === 'image' ? profile.detail.image : null;
  const supportedSizes = imageCaps?.supportedSizes ?? [];
  const supportedAspectRatios = imageCaps?.supportedAspectRatios ?? [];
  if (supportedAspectRatios.includes(aspect)) {
    return { size: '', aspectRatio: aspect };
  }
  const fallback = ASPECT_TO_IMAGE_SIZE[aspect];
  const closestPixel = pickClosestPixelSize(supportedSizes, fallback.ratio);
  if (closestPixel) {
    return { size: closestPixel, aspectRatio: '' };
  }
  if (supportedAspectRatios.length === 0 && supportedSizes.length === 0) {
    return { size: fallback.size, aspectRatio: '' };
  }
  return { size: '', aspectRatio: '' };
}

export function needsVoiceCreation(snapshot: NimiAIConfigSnapshot) {
  return !selectionProfile(snapshot, 'audio.synthesize')?.inputRoles.some(role =>
    role.role === 'identity' && role.mediaKind === 'audio');
}

export function captureSlot(slotId: AiSlotId, snapshot: NimiAIConfigSnapshot): SlotCapture {
  const selected = snapshot.effectiveSelections.find(item => item.capabilityContract === slotCapabilities[slotId]);
  if (selected?.state !== 'ready' || !snapshot.revision)
    throw new Error('请在 Nimi 中选择可用的' + slotNames[slotId] + '模型。');
  const resource = selected.resource;
  const local = resource?.oneofKind === 'local' ? resource.local : undefined;
  const identity = JSON.stringify([
    snapshot.revision, resource?.oneofKind, selected.localLoadoutRevision,
    resource?.oneofKind === 'cloud'
      ? [resource.cloud.target.connectorRef, resource.cloud.target.target.provider, resource.cloud.target.target.modelId]
      : resource?.oneofKind === 'external'
        ? [resource.external.executor.executorRef, resource.external.target.targetRef]
        : local?.loadoutRef,
  ]);
  return {
    identity,
    expectedRevision: snapshot.revision,
    ...(local && selected.localLoadoutRevision && {
      expectedLocalLoadoutRef: local.loadoutRef, expectedLocalLoadoutRevision: selected.localLoadoutRevision,
    }),
  };
}

export function selectionForSlot(slotId: AiSlotId, capture: SlotCapture) {
  return {
    slotId, expectedRevision: capture.expectedRevision,
    ...(capture.expectedLocalLoadoutRef && {
      expectedLocalLoadoutRef: capture.expectedLocalLoadoutRef,
      expectedLocalLoadoutRevision: capture.expectedLocalLoadoutRevision,
    }),
  };
}

export function narrationIdentity(config: Task['slotConfig']) {
  return JSON.stringify([config.narration?.identity, config.voice?.identity]);
}
