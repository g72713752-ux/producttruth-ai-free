const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const memoryDir = mkdtempSync(join(tmpdir(), 'empiric-agent-stream-test-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  PERSISTENCE_MODE: 'local-memory',
  QUEUE_MODE: 'in-memory',
  SCRAPING_PROVIDER: 'fixture',
  STAGEHAND_ENABLED: 'false',
  AI_PROVIDER: 'mock',
  DATABASE_URL: '',
  MEMORY_DATA_DIR: memoryDir,
});
process.on('exit', () => rmSync(memoryDir, { recursive: true, force: true }));
(async () => {
  const app = await require('../.local-data/api.cjs').createApi();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/`;
  const token = (await (await fetch(base + 'auth/guest', { method: 'POST' })).json()).accessToken;
  const call = async (route, body) => {
    const r = await fetch(base + 'assistant/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert(r.ok, `${route}: ${r.status}`);
    return r;
  };
  const chat = await (await call('conversations', { title: 'Recovery test' })).json();
  const payload = {
    conversationId: chat.id,
    question: 'Compare the two sample products',
    idempotencyKey: crypto.randomUUID(),
  };
  async function start() {
    const stream = await call('ask/stream', payload);
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    const head = await reader.read();
    const runId = JSON.parse(head.value.split('data: ')[1].split('\n')[0]).runId;
    return { reader, runId };
  }
  const cancelled = await start();
  await call(`runs/${cancelled.runId}/stop`, {});
  let cancelledStream = '';
  while (true) {
    const chunk = await cancelled.reader.read();
    if (chunk.done) break;
    cancelledStream += chunk.value;
  }
  assert.match(cancelledStream, /event: run_cancelled/);
  assert.doesNotMatch(cancelledStream, /event: error/);
  assert.equal((await (await call('runs/' + cancelled.runId)).json()).state, 'CANCELLED');
  const retry = await start();
  await retry.reader.cancel();
  let state;
  for (let i = 0; i < 60; i++) {
    state = await (await call('runs/' + retry.runId)).json();
    if (!state.running) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(state.state, 'COMPLETED');
  assert.equal((await (await call('ask', payload)).json()).idempotentReplay, true);
  assert.equal((await (await call('conversations/' + chat.id)).json()).messages.length, 2);
  console.log('Passed SSE stop, retry, disconnect, recovery and replay checks');
  server.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
