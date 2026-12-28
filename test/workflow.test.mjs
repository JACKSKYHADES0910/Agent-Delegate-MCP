import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorkflow, maxArtifactBytes } from '../lib/workflow.mjs';

const snapshot = { head: '任务：实现功能', materials: '{"path":"a.c","text":"source"}\n', bytes: 80, count: 1 };

function setup(options = {}) {
  let time = options.now ?? 0;
  let calls = 0;
  const runs = [];
  const delivered = [];
  const texts = [...(options.texts ?? [])];
  const router = {
    snapshot(input) {
      runs.push(input);
      return { snapshot: { ...snapshot }, profile: input.profile ?? 'worker', model: 'model-v1' };
    },
    async run(job, signal) {
      calls += 1;
      if (options.onRun) return options.onRun(job, signal, calls);
      return { text: texts.shift() ?? 'stage-output-' + calls, usage: { totalTokens: calls }, elapsedMs: 5 };
    }
  };
  const deliver = (job, result) => {
    delivered.push({ job, result });
    return { profile: job.profile, model: job.model, mode: job.mode, chars: result.text.length,
      answer: result.text.length <= 2000 ? result.text : undefined,
      ...(result.text.length > 2000 ? { file: 'C:/temp/candidate', preview: result.text.slice(0, 10) } : {}) };
  };
  const workflow = createWorkflow({
    router, deliver, now: () => time, ttlMs: options.ttlMs ?? 1000, capacity: options.capacity ?? 8
  });
  return { workflow, runs, delivered, get calls() { return calls; }, advance: ms => { time += ms; } };
}

async function passBrief(h, runId) {
  return h.workflow.step(runId, { artifact: 'requirements-v1' });
}
async function passReverse(h, runId) {
  return h.workflow.step(runId, {});
}
async function passAlignment(h, runId) {
  return h.workflow.step(runId, { artifact: 'aligned-v1' });
}
async function passDesign(h, runId) {
  await h.workflow.step(runId, {});
  return h.workflow.step(runId, { verdict: 'pass' });
}
async function passCoding(h, runId) {
  await h.workflow.step(runId, {});
  return h.workflow.step(runId, { verdict: 'pass' });
}

test('development workflow completes all stages with a locked route and explicit artifacts', async () => {
  const h = setup({ texts: ['reverse-brief', 'design-doc', 'diff --git a/a.c b/a.c'] });
  const start = h.workflow.start({ task: '实现功能', files: ['a.c'], profile: 'deepseek' });
  assert.equal(start.stage.id, 'requirement_brief');
  assert.deepEqual(start.route, { profile: 'deepseek', model: 'model-v1' });
  assert.equal(start.progress.transitions, 0);
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].files[0], 'a.c');

  const reverse = await passBrief(h, start.runId);
  assert.equal(reverse.stage.id, 'reverse_brief');
  assert.equal(reverse.stage.owner, 'worker');
  assert.equal(reverse.artifacts[0].name, 'requirements');
  assert.equal(reverse.artifacts[0].digest, createHash('sha256').update('requirements-v1').digest('hex'));

  const alignment = await passReverse(h, start.runId);
  assert.equal(alignment.stage.id, 'requirement_alignment');
  assert.equal(h.calls, 1);
  assert.equal(h.delivered[0].job.mode, 'report');
  assert.match(h.delivered[0].job.prompt, /requirements-v1/);
  assert.match(h.delivered[0].job.prompt, /反串讲/);

  const designReview = await passAlignment(h, start.runId);
  assert.equal(designReview.stage.id, 'design_doc');
  await h.workflow.step(start.runId, {});
  const review = await h.workflow.step(start.runId, { verdict: 'pass' });
  assert.equal(review.stage.id, 'coding');

  await h.workflow.step(start.runId, {});
  assert.match(h.delivered[2].job.prompt, /design-doc/);
  assert.match(h.delivered[2].job.prompt, /aligned-v1/);
  assert.equal(h.delivered[2].job.mode, 'patch');
  const verification = await h.workflow.step(start.runId, { verdict: 'pass' });
  assert.equal(verification.stage.id, 'self_verification');
  await assert.rejects(h.workflow.step(start.runId, { verdict: 'pass' }), /非空 artifact/);
  const integration = await h.workflow.step(start.runId, { artifact: 'tests passed' });
  assert.equal(integration.stage.id, 'integration');
  const complete = await h.workflow.step(start.runId, { artifact: 'integration ok' });

  assert.equal(complete.status, 'complete');
  assert.equal(complete.stage.id, 'complete');
  assert.equal(complete.progress.transitions, 9);
  assert.deepEqual(complete.current, {});
  assert.equal(complete.artifacts.length, 7);
  assert.equal(h.calls, 3);
  assert.equal(h.runs.length, 1);
  await assert.rejects(h.workflow.step(start.runId, { verdict: 'pass' }), /已结束/);
  assert.throws(() => h.workflow.cancel(start.runId), /不能取消/);
});

test('review failures only return along declared paths, feed feedback, invalidate stale artifacts and cap attempts', async () => {
  const h = setup({ texts: ['reverse', 'design-v1', 'design-v2', 'design-v3'] });
  const { runId } = h.workflow.start({ task: '任务' });
  await passBrief(h, runId);
  await passReverse(h, runId);
  await passAlignment(h, runId);
  await h.workflow.step(runId, {});
  await assert.rejects(h.workflow.step(runId, { verdict: 'return_to_reverse', artifact: 'ignored' }), /不支持/);

  const beforeInvalid = h.workflow.status(runId).progress.transitions;
  await assert.rejects(h.workflow.step(runId, { verdict: 'bogus' }), /不支持/);
  assert.equal(h.workflow.status(runId).progress.transitions, beforeInvalid);
  await assert.rejects(h.workflow.step(runId, { verdict: 'changes_requested' }), /feedback/);

  const rework1 = await h.workflow.step(runId, { verdict: 'changes_requested', feedback: '补充失败路径' });
  assert.equal(rework1.stage.id, 'design_doc');
  assert.equal(rework1.current.design_doc, undefined);
  assert.ok(rework1.current.feedback);
  const design2 = await h.workflow.step(runId, {});
  assert.equal(design2.stage.id, 'design_review');
  assert.equal(design2.artifacts.filter(item => item.name === 'design_doc').at(-1).attempt, 2);
  assert.match(h.delivered.at(-1).job.prompt, /补充失败路径/);
  assert.doesNotMatch(h.delivered.at(-1).job.prompt, /design-v1/);

  await h.workflow.step(runId, { verdict: 'changes_requested', feedback: '再改接口' });
  await h.workflow.step(runId, {});
  assert.equal(h.workflow.status(runId).artifacts.filter(item => item.name === 'design_doc').at(-1).attempt, 3);
  await h.workflow.step(runId, { verdict: 'changes_requested', feedback: '仍然不通过' });
  assert.equal(h.workflow.status(runId).stage.remainingAttempts, 0);
  await assert.rejects(h.workflow.step(runId, {}), /3 次/);
  assert.equal(h.workflow.status(runId).status, 'blocked');
  assert.equal(h.calls, 4);
});

test('worker stages refuse client claims and client stages enforce required evidence', async () => {
  const h = setup();
  const start = h.workflow.start({ task: '任务' });
  await assert.rejects(h.workflow.step(start.runId, { verdict: 'pass' }), /不支持/);
  await passBrief(h, start.runId);
  for (const extra of [{ verdict: 'pass' }, { artifact: 'fake' }, { feedback: 'x' }])
    await assert.rejects(h.workflow.step(start.runId, extra), /Worker 阶段/);
  assert.equal(h.calls, 0);
  const alignment = await passReverse(h, start.runId);
  assert.equal(alignment.stage.id, 'requirement_alignment');
  await assert.rejects(h.workflow.step(start.runId, { verdict: 'continue' }), /非空 artifact/);
  await assert.rejects(h.workflow.step(start.runId, { verdict: 'return_to_reverse', artifact: 'aligned' }), /feedback/);
  assert.equal(h.workflow.status(start.runId).progress.transitions, 2);
});

test('artifact limits and secret checks reject before state mutation', async () => {
  const h = setup();
  const { runId } = h.workflow.start({ task: '任务' });
  await assert.rejects(h.workflow.step(runId, { artifact: 'x'.repeat(maxArtifactBytes + 1) }), /256 KiB/);
  await assert.rejects(h.workflow.step(runId, { artifact: 'password=1234567890' }), /凭据/);
  const state = h.workflow.status(runId);
  assert.equal(state.stage.id, 'requirement_brief');
  assert.equal(state.artifacts.length, 0);
  assert.equal(state.transitions.length, 0);
});

test('worker failure consumes attempts, preserves active until the third failure, then blocks', async () => {
  const h = setup({ onRun: () => { throw Error('TRANSPORT: upstream details'); } });
  const { runId } = h.workflow.start({ task: '任务' });
  await passBrief(h, runId);
  await assert.rejects(h.workflow.step(runId, {}), /TRANSPORT/);
  assert.equal(h.workflow.status(runId).status, 'active');
  assert.doesNotMatch(h.workflow.status(runId).lastError, /upstream details/);
  assert.equal(h.workflow.status(runId).stage.attempts, 1);
  await assert.rejects(h.workflow.step(runId, {}), /TRANSPORT/);
  assert.equal(h.workflow.status(runId).stage.attempts, 2);
  await assert.rejects(h.workflow.step(runId, {}), /TRANSPORT/);
  assert.equal(h.workflow.status(runId).status, 'blocked');
  assert.equal(h.workflow.status(runId).stage.attempts, 3);
  await assert.rejects(h.workflow.step(runId, {}), /已结束或被阻塞/);
});

test('an incomplete patch reports the bounded failure and never advances coding', async () => {
  const h = setup({ onRun: job => {
    if (job.mode === 'patch') throw Object.assign(Error('do not echo partial-patch'), { code: 'OUTPUT_LIMIT' });
    return { text: 'ok', usage: {}, elapsedMs: 1 };
  } });
  const { runId } = h.workflow.start({ task: 'sample' });
  await passBrief(h, runId);
  await passReverse(h, runId);
  await passAlignment(h, runId);
  await passDesign(h, runId);
  await assert.rejects(h.workflow.step(runId, {}));
  const result = h.workflow.status(runId);
  assert.equal(result.stage.id, 'coding');
  assert.equal(result.status, 'blocked');
  assert.equal(result.stage.remainingAttempts, 0);
  assert.match(result.lastError, /OUTPUT_LIMIT.*接管/);
  assert.doesNotMatch(JSON.stringify(result), /partial-patch/);
  assert.equal(h.calls, 3);
});

test('oversized model output consumes an attempt and never becomes an artifact', async () => {
  const h = setup({ onRun: () => ({ text: 'x'.repeat(maxArtifactBytes + 1), usage: {}, elapsedMs: 1 }) });
  const { runId } = h.workflow.start({ task: '任务' });
  await passBrief(h, runId);
  await assert.rejects(h.workflow.step(runId, {}), /256 KiB/);
  const state = h.workflow.status(runId);
  assert.equal(state.status, 'active');
  assert.equal(state.stage.attempts, 1);
  assert.equal(state.artifacts.some(item => item.kind === 'worker'), false);
});

test('in-flight cancellation marks cancelled and concurrent worker steps are rejected', async () => {
  let release;
  const h = setup({ onRun: (_job, signal) => new Promise((resolve, reject) => {
    release = () => resolve({ text: 'late', usage: {}, elapsedMs: 1 });
    signal?.addEventListener('abort', () => reject(new Error('已取消任务。')), { once: true });
  }) });
  const { runId } = h.workflow.start({ task: '任务' });
  await passBrief(h, runId);
  const controller = new AbortController();
  const first = h.workflow.step(runId, {}, controller.signal);
  await assert.rejects(h.workflow.step(runId, {}), /正在执行/);
  controller.abort();
  await assert.rejects(first, /取消/);
  assert.equal(h.workflow.status(runId).status, 'cancelled');
  release?.();
});

test('idle cancel, expiry and capacity eviction close runs predictably', async () => {
  const h = setup({ ttlMs: 100, capacity: 1 });
  const first = h.workflow.start({ task: 'one' });
  const cancelled = h.workflow.cancel(first.runId);
  assert.equal(cancelled.status, 'cancelled');
  await assert.rejects(h.workflow.step(first.runId, { artifact: 'x' }), /已结束或被阻塞/);

  const second = h.workflow.start({ task: 'two' });
  const third = h.workflow.start({ task: 'three' });
  assert.throws(() => h.workflow.status(second.runId), /过期、不存在/);
  assert.equal(h.workflow.status(third.runId).stage.id, 'requirement_brief');
  h.advance(101);
  assert.throws(() => h.workflow.status(third.runId), /过期、不存在/);
  assert.deepEqual(h.workflow.status().runs, []);
});

test('workflow start preserves files type validation and rejects null', () => {
  const h = setup();
  assert.throws(() => h.workflow.start({ task: '任务', files: null }), /文件路径数组/);
  assert.equal(h.runs.length, 0);
});
