export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const apiInternalUrl = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';
  const target = new URL('/api/v1/assistant/ask/stream', apiInternalUrl);
  const headers = new Headers({
    Accept: 'text/event-stream',
    'Content-Type': request.headers.get('content-type') ?? 'application/json',
  });
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('Authorization', authorization);

  const upstream = await fetch(target, {
    method: 'POST',
    headers,
    body: await request.text(),
    cache: 'no-store',
    signal: request.signal,
  });
  const responseHeaders = new Headers({
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const contentType = upstream.headers.get('content-type');
  if (contentType) responseHeaders.set('Content-Type', contentType);

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
