export interface UiConfig {
  accentColor: string;
  s1Width: number;
  s1Height: number;
  s1bWidth: number;
  s1bHeight: number;
  tanksWidth: number;
  tanksHeight: number;
  fuelGraphWidth: number;
  fuelGraphHeight: number;
  widgetWidth: number;
  widgetHeight: number;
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
  accentColor: '#4ade80',
  s1Width: 660,
  s1Height: 360,
  s1bWidth: 580,
  s1bHeight: 300,
  tanksWidth: 700,
  tanksHeight: 360,
  fuelGraphWidth: 540,
  fuelGraphHeight: 420,
  widgetWidth: 480,
  widgetHeight: 250,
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

function sanitizeHex(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) return val.trim().toLowerCase();
  return fallback;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function applyUiConfig(cfg: UiConfig) {
  if (typeof document === 'undefined') return;
  const r = document.documentElement.style;
  const accent = sanitizeHex(cfg.accentColor, DEFAULT_UI_CONFIG.accentColor);
  const [cr, cg, cb] = hexToRgbTuple(accent);
  const rgb = `${cr}, ${cg}, ${cb}`;
  const luminance = (0.299 * cr + 0.587 * cg + 0.114 * cb) / 255;
  const accentInk = luminance > 0.55 ? '#07120b' : '#ffffff';

  // Global accent tokens (updates Editor, Dashboard, Widgets, Fuel Graph, Calendar)
  r.setProperty('--ui-accent', accent);
  r.setProperty('--ui-accent-rgb', rgb);
  r.setProperty('--ui-accent-ink', accentInk);
  r.setProperty('--hud-yellow', accent);
  r.setProperty('--hud-green', accent);
  r.setProperty('--border-yellow', `rgba(${rgb}, 0.42)`);
  r.setProperty('--border-orange', `rgba(${rgb}, 0.34)`);
  r.setProperty('--bg-glow', `radial-gradient(ellipse 80% 55% at 75% 0%, rgba(${rgb}, 0.11), transparent 62%), radial-gradient(ellipse 55% 45% at 12% 100%, rgba(${rgb}, 0.06), transparent 60%)`);

  r.setProperty('--ui-s1-width', `${cfg.s1Width}px`);
  r.setProperty('--ui-s1-height', `${cfg.s1Height}px`);
  r.setProperty('--ui-s1b-width', `${cfg.s1bWidth}px`);
  r.setProperty('--ui-s1b-height', `${cfg.s1bHeight}px`);
  r.setProperty('--ui-tanks-width', `${cfg.tanksWidth}px`);
  r.setProperty('--ui-tanks-height', `${cfg.tanksHeight}px`);
  r.setProperty('--ui-fuel-graph-width', `${cfg.fuelGraphWidth}px`);
  r.setProperty('--ui-fuel-graph-height', `${cfg.fuelGraphHeight}px`);
  r.setProperty('--ui-widget-width', `${cfg.widgetWidth}px`);
  r.setProperty('--ui-widget-height', `${cfg.widgetHeight}px`);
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
    accentColor: sanitizeHex(raw.accentColor, DEFAULT_UI_CONFIG.accentColor),
    s1Width: clamp(raw.s1Width, DEFAULT_UI_CONFIG.s1Width, 360, 1200),
    s1Height: clamp(raw.s1Height, DEFAULT_UI_CONFIG.s1Height, 220, 750),
    s1bWidth: clamp(raw.s1bWidth, DEFAULT_UI_CONFIG.s1bWidth, 340, 1100),
    s1bHeight: clamp(raw.s1bHeight, DEFAULT_UI_CONFIG.s1bHeight, 180, 700),
    tanksWidth: clamp(raw.tanksWidth, DEFAULT_UI_CONFIG.tanksWidth, 360, 1200),
    tanksHeight: clamp(raw.tanksHeight, DEFAULT_UI_CONFIG.tanksHeight, 220, 750),
    fuelGraphWidth: clamp(raw.fuelGraphWidth, DEFAULT_UI_CONFIG.fuelGraphWidth, 320, 1000),
    fuelGraphHeight: clamp(raw.fuelGraphHeight, DEFAULT_UI_CONFIG.fuelGraphHeight, 220, 700),
    widgetWidth: clamp(raw.widgetWidth, DEFAULT_UI_CONFIG.widgetWidth, 240, 800),
    widgetHeight: clamp(raw.widgetHeight, DEFAULT_UI_CONFIG.widgetHeight, 120, 550),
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

