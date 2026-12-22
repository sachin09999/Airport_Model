export interface UiConfig {
  s1Width: number;
  s1bWidth: number;
  tanksWidth: number;
  widgetWidth: number;
  cardPadding: number;
  borderRadius: number;
  titleSize: number;
  valueSize: number;
  labelSize: number;
  buttonHeight: number;
  buttonTextSize: number;
  bgOpacity: number;
  blurStrength: number;
}

export const DEFAULT_UI_CONFIG: UiConfig = {
  s1Width: 660,
  s1bWidth: 580,
  tanksWidth: 700,
  widgetWidth: 480,
  cardPadding: 18,
  borderRadius: 16,
  titleSize: 20,
  valueSize: 34,
  labelSize: 13,
  buttonHeight: 44,
  buttonTextSize: 14,
  bgOpacity: 86,
  blurStrength: 14,
};

export function applyUiConfig(cfg: UiConfig) {
  if (typeof document === 'undefined') return;
  const r = document.documentElement.style;
  r.setProperty('--ui-s1-width', `${cfg.s1Width}px`);
  r.setProperty('--ui-s1b-width', `${cfg.s1bWidth}px`);
  r.setProperty('--ui-tanks-width', `${cfg.tanksWidth}px`);
  r.setProperty('--ui-widget-width', `${cfg.widgetWidth}px`);
  r.setProperty('--ui-pad', `${cfg.cardPadding}px`);
  r.setProperty('--ui-radius', `${cfg.borderRadius}px`);
  r.setProperty('--ui-title-size', `${cfg.titleSize}px`);
  r.setProperty('--ui-value-size', `${cfg.valueSize}px`);
  r.setProperty('--ui-label-size', `${cfg.labelSize}px`);
  r.setProperty('--ui-btn-height', `${cfg.buttonHeight}px`);
  r.setProperty('--ui-btn-size', `${cfg.buttonTextSize}px`);
  r.setProperty('--ui-bg-alpha', (cfg.bgOpacity / 100).toFixed(2));
  r.setProperty('--ui-bg-alpha-soft', (Math.max(0, cfg.bgOpacity - 4) / 100).toFixed(2));
  r.setProperty('--ui-blur', `${cfg.blurStrength}px`);
}

export function sanitizeUiConfig(raw: Partial<UiConfig>): UiConfig {
  const clamp = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  return {
    s1Width: clamp(raw.s1Width, DEFAULT_UI_CONFIG.s1Width, 360, 1200),
    s1bWidth: clamp(raw.s1bWidth, DEFAULT_UI_CONFIG.s1bWidth, 340, 1100),
    tanksWidth: clamp(raw.tanksWidth, DEFAULT_UI_CONFIG.tanksWidth, 360, 1200),
    widgetWidth: clamp(raw.widgetWidth, DEFAULT_UI_CONFIG.widgetWidth, 240, 800),
    cardPadding: clamp(raw.cardPadding, DEFAULT_UI_CONFIG.cardPadding, 8, 40),
    borderRadius: clamp(raw.borderRadius, DEFAULT_UI_CONFIG.borderRadius, 0, 32),
    titleSize: clamp(raw.titleSize, DEFAULT_UI_CONFIG.titleSize, 12, 36),
    valueSize: clamp(raw.valueSize, DEFAULT_UI_CONFIG.valueSize, 18, 64),
    labelSize: clamp(raw.labelSize, DEFAULT_UI_CONFIG.labelSize, 9, 24),
    buttonHeight: clamp(raw.buttonHeight, DEFAULT_UI_CONFIG.buttonHeight, 28, 72),
    buttonTextSize: clamp(raw.buttonTextSize, DEFAULT_UI_CONFIG.buttonTextSize, 10, 24),
    bgOpacity: clamp(raw.bgOpacity, DEFAULT_UI_CONFIG.bgOpacity, 0, 100),
    blurStrength: clamp(raw.blurStrength, DEFAULT_UI_CONFIG.blurStrength, 0, 28),
  };
}

