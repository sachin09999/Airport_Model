import { NextRequest, NextResponse } from 'next/server';
import { getSimStore, setTestMode } from '@/lib/testMode';

export async function GET() {
  return NextResponse.json({ enabled: getSimStore().enabled }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { enabled?: unknown };
    if (typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'Expected boolean enabled' }, { status: 400 });
    }
    return NextResponse.json(setTestMode(body.enabled), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
}

