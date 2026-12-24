const request = require('supertest'),
  assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const memoryDir = mkdtempSync(join(tmpdir(), 'empiric-agent-test-'));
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
  const post = (p) => request(app).post('/api/v1/' + p);
  const guest = async () => (await post('auth/guest').expect(201)).body.accessToken;
  const token = await guest(),
    other = await guest();
  const call = (p, b, t = token) =>
    post('assistant/' + p)
      .auth(t, { type: 'bearer' })
      .send(b);
  const ask = async (question, conversationId, extra = {}) =>
    (await call('ask', { question, conversationId, ...extra }).expect(201)).body;
  await post('assistant/ask').send({ question: 'hi' }).expect(401);
  await call('ask', { question: ' ' }).expect(400);
  await call('ask', { question: 'file', file: { name: 'bad.exe', text: 'bad' } }).expect(400);
  assert.equal((await ask('?')).message.insufficient_evidence, true);
  assert.equal((await ask('hello')).message.insufficient_evidence, false);
  let result = await ask('Research the sample headphones');
  const id = result.conversationId;
  console.log('Amazon sample records:', result.verifiedCitations.length);
  assert.equal(result.verifiedCitations.length, 22);
  assert(result.verifiedCitations.every((c) => c.isSample && c.sourceId === 'amazon'));
  result = await ask('What are its weaknesses?', id);
  assert(
    result.verifiedCitations.length > 0 && result.verifiedCitations.every((c) => c.rating <= 3),
  );
  result = await ask('Compare the sample products');
  console.log('Comparison records:', result.verifiedCitations.length);
  assert.equal(new Set(result.verifiedCitations.map((c) => c.sourceId)).size, 2);
  assert.match(result.message.content, /Synthetic/);
  assert.equal(
    (await ask('Research the sample headphones', undefined, { sourceIds: ['flipkart'] }))
      .verifiedCitations.length,
    0,
  );
  assert.equal((await ask('Find reviews for nonexistent ZXQ777')).verifiedCitations.length, 0);
  result = await ask('Remember I prefer short answers');
  console.log(result.message.content);
  assert.match((await ask('What do you remember about me?')).message.content, /short answers/);
  await ask('Remember I prefer short answers');
  const mem = async (t) =>
    (await request(app).get('/api/v1/assistant/memory').auth(t, { type: 'bearer' })).body.user
      .entries;
  assert.equal((await mem(token)).length, 1);
  assert.equal((await mem(other)).length, 0);
  await call('preferences', { action: 'remove', old_text: 'I prefer short answers' }).expect(201);
  assert.equal((await mem(token)).length, 0);
  await call('ask', { question: 'go', conversationId: id }, other).expect(403);
  await call('manage/' + id, { remove: true }, other).expect(404);
  await call('manage/' + id, { title: 'Test', pinned: true }).expect(201);
  await call('manage/' + id, { remove: true }).expect(201);
  await call('ask', { question: 'go', conversationId: id }).expect(404);
  const ids = [];
  for (const url of [
    'https://www.amazon.in/dp/B09XS7JWHH',
    'https://www.flipkart.com/sample-phone/p/itm6ac6485515ae4?pid=MOBGTAGPTB3VS24W',
  ]) {
    const job = (
      await post('analyze')
        .auth(token, { type: 'bearer' })
        .send({ url, mode: 'sample', reviewLimit: 22 })
        .expect(201)
    ).body;
    let status = 'QUEUED';
    for (let n = 0; n < 60; n++) {
      status = (
        await request(app)
          .get('/api/v1/jobs/' + job.jobId)
          .auth(token, { type: 'bearer' })
      ).body.status;
      if (status === 'COMPLETED') break;
      assert.notEqual(status, 'FAILED');
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.equal(status, 'COMPLETED');
    const report = (
      await request(app)
        .get('/api/v1/products/' + job.productId + '/report')
        .auth(token, { type: 'bearer' })
        .expect(200)
    ).body;
    assert(report.isSampleData);
    ids.push(job.productId);
  }
  const stored = await ask('Compare battery life', undefined, { productIds: ids });
  assert.equal(new Set(stored.verifiedCitations.map((c) => c.sourceId)).size, 2);
  assert(
    stored.verifiedCitations.every(
      (c) => ids.includes(c.productId) && c.isSample && /battery|charg/i.test(c.snippet),
    ),
  );
  await call('ask', { question: 'Compare battery life', productIds: ids }, other).expect(404);
  const replay = await ask('Compare battery life', stored.conversationId, {
    idempotencyKey: 'unique',
  });
  assert.equal(
    (await ask('Compare battery life', stored.conversationId, { idempotencyKey: 'unique' })).message
      .id,
    replay.message.id,
  );
  console.log('Stored product citations:', stored.verifiedCitations.length);
  console.log(
    'Passed authenticated fixture research, filtering, follow-up, validation, isolation, memory and history tests',
  );
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
