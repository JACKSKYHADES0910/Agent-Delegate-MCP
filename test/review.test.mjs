import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewer } from '../lib/review.mjs';
const job = (prompt = 'original prompt') => ({
  prompt, mode: 'report', bytes: Buffer.byteLength(prompt), count: 0,
});
const make = (opts = {}) => {
  const runInputs = [];
  let delivered = 0;
  let n = 0;
  const run = async (input) => {
    runInputs.push(input);
    n += 1;
    if (opts.failAt === n) throw new Error('run failed');
    return { text: opts.texts?.[n - 1] ?? `draft-${n}` };
  };
  const deliver = (_job, result) => {
    delivered += 1;
    return { answer: result.text };
  };
  const reviewer = createReviewer({
    run, deliver, now: opts.now ?? (() => 0),
    ttlMs: opts.ttlMs ?? 1000, capacity: opts.capacity ?? 10,
  });
  return { reviewer, runInputs, get delivered() { return delivered; } };
};
test('fourth attempt is rejected without calling run', async () => {
  const h = make();
  const s = await h.reviewer.start(job());
  assert.equal(s.answer, 'draft-1');
  assert.ok(s.taskId);
  assert.deepEqual([s.attempt, s.remainingRevisions], [1, 2]);
  const r1 = await h.reviewer.revise(s.taskId, 'feedback-1');
  assert.equal(r1.taskId, s.taskId);
  assert.deepEqual([r1.attempt, r1.remainingRevisions], [2, 1]);
  const r2 = await h.reviewer.revise(s.taskId, 'feedback-2');
  assert.equal(r2.taskId, s.taskId);
  assert.deepEqual([r2.attempt, r2.remainingRevisions], [3, 0]);
  assert.equal(h.runInputs.length, 3);
  assert.equal(h.delivered, 3);
  await assert.rejects(h.reviewer.revise(s.taskId, 'feedback-3'));
  assert.equal(h.runInputs.length, 3);
  assert.equal(h.delivered, 3);
});
test('second revision has current feedback only', async () => {
  const h = make();
  const s = await h.reviewer.start(job());
  await h.reviewer.revise(s.taskId, 'first feedback');
  await h.reviewer.revise(s.taskId, 'second feedback');
  const second = JSON.stringify(h.runInputs[2]);
  assert.match(second, /original prompt/);
  assert.match(second, /draft-2/);
  assert.match(second, /second feedback/);
  assert.doesNotMatch(second, /first feedback/);
});
test('unchanged first revision ends early', async () => {
  const h = make({ texts: ['same', 'same', 'unused'] });
  const s = await h.reviewer.start(job());
  const r = await h.reviewer.revise(s.taskId, 'tighten');
  assert.equal(r.answer, 'same');
  assert.equal(r.remainingRevisions, 0);
  await assert.rejects(h.reviewer.revise(s.taskId, 'again'));
  assert.equal(h.runInputs.length, 2);
});
test('invalid, expired, and evicted tasks do not call run', async () => {
  const h = make();
  const s = await h.reviewer.start(job());
  const b = h.runInputs.length;
  for (const fb of ['', '   ']) await assert.rejects(h.reviewer.revise(s.taskId, fb));
  await assert.rejects(h.reviewer.revise('missing-id', 'fix'));
  assert.equal(h.runInputs.length, b);
  let t = 0;
  const e = make({ now: () => t, ttlMs: 50 });
  const es = await e.reviewer.start(job('expiring task'));
  t = 51;
  await assert.rejects(e.reviewer.revise(es.taskId, 'fix'));
  assert.equal(e.runInputs.length, 1);
  const c = make({ capacity: 1 });
  const a = await c.reviewer.start(job('first task'));
  await c.reviewer.start(job('second task'));
  await assert.rejects(c.reviewer.revise(a.taskId, 'fix'));
  assert.equal(c.runInputs.length, 2);
});
test('failed revision run cannot reuse old id', async () => {
  const h = make({ failAt: 2 });
  const s = await h.reviewer.start(job());
  const b = h.runInputs.length;
  const d = h.delivered;
  await assert.rejects(h.reviewer.revise(s.taskId, 'fix'));
  assert.equal(h.runInputs.length, b + 1);
  assert.equal(h.delivered, d);
  await assert.rejects(h.reviewer.revise(s.taskId, 'retry'));
  assert.equal(h.runInputs.length, b + 1);
});

test('concurrent requests cannot spend the same revision twice', async () => {
  const h = make();
  const { taskId } = await h.reviewer.start(job());
  const calls = await Promise.allSettled([
    h.reviewer.revise(taskId, 'fix a'),
    h.reviewer.revise(taskId, 'fix b')
  ]);
  assert.deepEqual(calls.map(c => c.status), ['fulfilled', 'rejected']);
  assert.equal(h.runInputs.length, 2);
  assert.equal(h.delivered, 2);
});

test('cancelled revisions neither deliver late answers nor permit another call', async () => {
  const h = make();
  const { taskId } = await h.reviewer.start(job());
  const controller = new AbortController();
  const pending = h.reviewer.revise(taskId, 'fix', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(h.reviewer.revise(taskId, 'retry'));
  assert.equal(h.runInputs.length, 2);
  assert.equal(h.delivered, 1);
});
