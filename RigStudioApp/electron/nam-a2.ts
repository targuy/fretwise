/** Conservative A2 shape validation mirrored from NAM Core's pinned a2_fast detector.
 * Source: sdatkinson/NeuralAmpModelerCore@1f42f885/NAM/wavenet/a2_fast.{h,cpp}.
 * This checks data/schema compatibility, never sound quality or measured DSP behavior.
 */
const KERNELS = [6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 15, 15, 6, 6, 6, 6, 6, 6, 6];
const DILATIONS = [1, 3, 7, 17, 41, 101, 239, 1, 3, 7, 17, 41, 101, 239, 1, 13, 1, 3, 7, 17, 41, 101, 239];
const FILMS = ['conv_pre_film', 'conv_post_film', 'input_mixin_pre_film', 'input_mixin_post_film',
  'activation_pre_film', 'activation_post_film', 'layer1x1_post_film', 'head1x1_post_film'];
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const sameArray = (value: unknown, expected: number[]): boolean => Array.isArray(value) &&
  value.length === expected.length && value.every((item, index) => item === expected[index]);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Accept known A2 Full/Lite WaveNets and containers composed entirely of these profiles. */
export function assertTone3000NamA2(bytes: Uint8Array): void {
  if (bytes.byteLength < 1 || bytes.byteLength > 50 * 1024 * 1024) throw new Error('NAM TONE3000 limité à 50 Mio.');
  let document: unknown;
  try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')) as unknown; }
  catch { throw new Error('Fichier NAM JSON UTF-8 invalide.'); }
  let count = 0;
  const valid = (value: unknown, depth: number): boolean => {
    if (++count > 16 || depth > 4) return false;
    const model = object(value), config = object(model.config);
    if (model.sample_rate !== 48000) return false;
    if (model.architecture === 'SlimmableContainer') {
      const models = config.submodels;
      return Array.isArray(models) && models.length > 0 && models.length <= 8 &&
        models.every(entry => finite(object(entry).max_value) && valid(object(entry).model, depth + 1));
    }
    if (model.architecture !== 'WaveNet' || !Array.isArray(config.layers) || config.layers.length !== 1 ||
        config.head != null || !finite(config.head_scale) || (config.in_channels ?? 1) !== 1) return false;
    const layer = object(config.layers[0]), channels = layer.channels, head = object(layer.head);
    if ((channels !== 3 && channels !== 8) || layer.bottleneck !== channels || layer.input_size !== 1 ||
        layer.condition_size !== 1 || !sameArray(layer.kernel_sizes, KERNELS) || !sameArray(layer.dilations, DILATIONS) ||
        !Array.isArray(layer.activation) || layer.activation.length !== 23 || !layer.activation.every(value => {
          const activation = object(value); return activation.type === 'LeakyReLU' && finite(activation.negative_slope) && Math.abs(activation.negative_slope - 0.01) < 1e-6;
        }) || head.out_channels !== 1 || head.kernel_size !== 16 || head.bias !== true ||
        object(layer.head1x1).active === true || object(layer.layer1x1).active !== true ||
        (object(layer.layer1x1).groups ?? 1) !== 1 || (layer.groups_input ?? 1) !== 1 ||
        (layer.groups_input_mixin ?? 1) !== 1 || layer.slimmable != null) return false;
    for (const [key, expected] of [['gating_mode', 'none'], ['secondary_activation', null]] as const) {
      const values = layer[key];
      if (values != null && (!Array.isArray(values) || values.length !== 23 || !values.every(value => value === expected))) return false;
    }
    if (FILMS.some(key => { const value = layer[key]; return value != null && value !== false &&
      !(typeof value === 'object' && !Array.isArray(value) && object(value).active !== true); })) return false;
    return Array.isArray(model.weights) && model.weights.length === 179 * channels * channels + 86 * channels + 2 && model.weights.every(finite);
  };
  if (!valid(document, 0)) throw new Error('Architecture NAM non qualifiée pour TONE3000 : choisir un modèle A2 Full/Lite 48 kHz pris en charge.');
}
