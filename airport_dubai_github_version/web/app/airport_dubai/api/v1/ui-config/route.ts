import fs from 'node:fs';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_UI_CONFIG, sanitizeUiConfig, type UiConfig } from '@/lib/uiConfig';

const CONFIG_FILE = process.env.UI_CONFIG_FILE || path.join(process.cwd(), 'ui-config.json');

function readConfig(): UiConfig {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) as Partial<UiConfig>;
      return sanitizeUiConfig({ ...DEFAULT_UI_CONFIG, ...raw });
    }
  } catch {}
  return { ...DEFAULT_UI_CONFIG };
}

function writeConfig(cfg: UiConfig): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  const tmp = `${CONFIG_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmp, CONFIG_FILE);
}

export async function GET() {
  return NextResponse.json(readConfig(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Partial<UiConfig>;
    const next = sanitizeUiConfig({ ...readConfig(), ...body });
    writeConfig(next);
    return NextResponse.json(next, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid config payload';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE() {
  const fresh = { ...DEFAULT_UI_CONFIG };
  try {
    writeConfig(fresh);
  } catch {}
  return NextResponse.json(fresh, { headers: { 'Cache-Control': 'no-store' } });
}
