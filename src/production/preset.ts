import { defaultParams, validateDraft, type ProductionParams } from './types.js';

// MoneyPrinterTurbo v1.3.12 Settings Preset v1. Only fields shared by the two
// editors travel. Account settings, device paths and voice assets stay local.
const schema = 'moneyprinterturbo.settings-preset';
const fields = {
  video_subject: 'topic',
  video_script: 'script',
  video_terms: 'terms',
  video_aspect: 'aspect',
  video_fit_mode: 'fit',
  image_motion: 'imageMotion',
  video_concat_mode: 'order',
  video_transition_mode: 'transition',
  video_clip_duration: 'clipDuration',
  video_clip_speed: 'clipSpeed',
  match_materials_to_script: 'matchMaterials',
  video_count: 'batch',
  paragraph_number: 'paragraphs',
  voice_volume: 'voiceVolume',
  voice_rate: 'voiceSpeed',
  bgm_volume: 'musicVolume',
  subtitle_enabled: 'subtitle',
  subtitle_position: 'subtitlePosition',
  subtitle_display_mode: 'subtitleMode',
  subtitle_animation: 'animation',
  custom_position: 'subtitleY',
  text_fore_color: 'textColor',
  text_background_color: 'background',
  rounded_subtitle_background: 'roundedBackground',
  font_size: 'fontSize',
  stroke_color: 'strokeColor',
  stroke_width: 'strokeWidth',
} as const satisfies Record<string, keyof ProductionParams>;

export function exportPreset(draft: ProductionParams, appVersion: string): string {
  const p = validateDraft(draft);
  const params: Record<string, unknown> = Object.fromEntries(Object.entries(fields).map(([name, key]) => [name, p[key]]));
  params.video_transition_mode = p.transition || null;
  params.text_background_color = p.background || false;
  return JSON.stringify({ schema, version: 1, app_version: appVersion, params }, null, 2);
}

export async function importPreset(file: File): Promise<Partial<ProductionParams>> {
  if (file.size > 2 * 1024 * 1024) throw new Error('参数文件不能超过 2 MB。');
  let data;
  try {
    data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('无法读取参数文件，请选择有效的 JSON 文件。');
  }
  if (data?.schema !== schema || data.version !== 1 || !data.params ||
      typeof data.params !== 'object' || Array.isArray(data.params)) {
    throw new Error('请选择 MoneyPrinterTurbo 的创作参数文件。');
  }
  const patch: Record<string, unknown> = {};
  for (const [name, key] of Object.entries(fields)) {
    if (!Object.hasOwn(data.params, name)) continue;
    let value = data.params[name];
    if (key === 'transition' && value === null) value = '';
    if (key === 'background' && value === false) value = '';
    if (key === 'terms' && typeof value === 'string')
      value = value.split(/[,，]/).map(term => term.trim()).filter(Boolean);
    if (value !== null) patch[key] = value;
  }
  if (!Object.keys(patch).length) throw new Error('文件中没有可导入的创作参数。');
  validateDraft({ ...defaultParams, ...patch });
  return patch;
}
