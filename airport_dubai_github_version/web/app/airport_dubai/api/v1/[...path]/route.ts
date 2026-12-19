import { NextRequest, NextResponse } from 'next/server';
import { getSimEvents, getSimState, getSimStore, handleSimRequest } from '@/lib/testMode';

const BACKEND_URL = (process.env.BACKEND_URL || 'http://127.0.0.1:7000').replace(/\/$/, '');
const CONTROL_TOKEN = process.env.AIRPORT_CONTROL_TOKEN || 'local-dev-token-airport-dubai-01';

async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const routePath = path.join('/');
  const forceTest = request.nextUrl.searchParams.get('test') === '1';
  const useSim = forceTest || getSimStore().enabled;

  if (useSim) {
    if (request.method === 'GET' && routePath === 'state') {
      return NextResponse.json(getSimState(), { headers: { 'Cache-Control': 'no-store' } });
    }
    if (request.method === 'GET' && routePath === 'events') {
      const cat = request.nextUrl.searchParams.get('category');
      const limit = Math.max(1, Math.min(2000, Number(request.nextUrl.searchParams.get('limit') || 100)));
      return NextResponse.json(getSimEvents(cat, limit), { headers: { 'Cache-Control': 'no-store' } });
    }
    let body: Record<string, unknown> = {};
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      try {
        const text = await request.text();
        if (text) body = JSON.parse(text) as Record<string, unknown>;
      } catch {}
    }
    const result = handleSimRequest(routePath, request.method, body);
    return NextResponse.json(result.data, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
  }

  const search = request.nextUrl.search || '';
  const target = `${BACKEND_URL}/airport_dubai/api/v1/${routePath}${search}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${CONTROL_TOKEN}`,
  };

  let body: string | undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const text = await request.text();
    if (text) {
      body = text;
      headers['Content-Type'] = 'application/json';
    } else if (request.method !== 'DELETE') {
      headers['Content-Type'] = 'application/json';
      body = '{}';
    }
  }

  try {
    const res = await fetch(target, {
      method: request.method,
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });

    const data = await res.text();
    return new NextResponse(data, {
      status: res.status,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Backend unreachable';
    return NextResponse.json({ error: `Backend unreachable: ${message}` }, { status: 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
