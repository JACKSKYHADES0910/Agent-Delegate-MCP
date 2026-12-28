import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createBufferStore } from '../lib/buffer.mjs';
import { createWorkflow } from '../lib/workflow.mjs';
import { deliver as deliverToFile } from '../lib/materials.mjs';

function scratch(t) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'workflow-buffer-'));
  t.after(() => {
    assert.equal(dirname(root), temp);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

function bufferedHarness(t, options = {}) {
  const project = scratch(t);
  const bufferStore = createBufferStore();
  const prompts = [];
  const snapshot = {
    head: '任务：实现功能', materials: '{"path":"a.c","text":"source"}\n',
    bytes: 80, count: 1
  };
  const router = {
    authorizeProject({ project: candidate }) {
      assert.equal(resolve(candidate ?? project), resolve(project));
      return resolve(project);
    },
    snapshot(input) {
      return { snapshot: { ...snapshot }, profile: input.profile ?? 'worker', model: 'model-v1' };
    },
    async run(job) {
      prompts.push(job.prompt);
      const text = job.mode === 'patch'
        ? 'diff --git a/a.c b/a.c\n--- a/a.c\n+++ b/a.c\n@@ -0,0 +1 @@\n+int ok;\n'
        : job.prompt.includes('反串讲') ? 'reverse-brief' : 'design-doc';
      return { text, usage: { totalTokens: 3 }, elapsedMs: 2 };
    }
  };
  const deliver = job => ({ profile: job.profile, model: job.model, mode: job.mode, chars: 12, answer: 'short' });
  const workflow = createWorkflow({ router, deliver, bufferStore, ...options });
  return { project, bufferStore, workflow, prompts };
}

async function reachDesignReview(workflow, runId) {
  await workflow.step(runId, { artifact: 'requirements-v1' });
  await workflow.step(runId, {});
  await workflow.step(runId, { artifact: 'aligned-v1' });
  await workflow.step(runId, {});
  return workflow.status(runId);
}

test('buffered workflow mirrors artifacts, gates Coding on a plan, and finalizes one clean report', async t => {
  const { project, bufferStore, workflow, prompts } = bufferedHarness(t);
  const started = workflow.start({ task: '实现功能', files: ['a.c'], project, buffer: true });
  const runId = started.runId;
  assert.equal(started.buffer.enabled, true);
  assert.equal(started.buffer.sessionId, runId);
  assert.equal(bufferStore.read(runId).entries.some(entry => entry.kind === 'goal'), true);

  const review = await reachDesignReview(workflow, runId);
  assert.equal(review.stage.id, 'design_review');
  await assert.rejects(workflow.step(runId, { verdict: 'pass' }), /计划表/);
  assert.equal(workflow.status(runId).stage.id, 'design_review');

  const plan = bufferStore.setPlan(runId, {
    title: 'Implementation plan',
    items: [
      { id: 'P1', title: 'Implement patch', owner: 'worker', acceptance: 'Unified diff exists', status: 'in_progress' },
      { id: 'P2', title: 'Verify tests', owner: 'main', acceptance: 'Tests pass', status: 'pending' }
    ]
  });
  assert.equal(plan.revision, 1);
  assert.match(plan.markdown, /🔄/);
  assert.match(plan.markdown, /⏳/);

  const coding = await workflow.step(runId, { verdict: 'pass' });
  assert.equal(coding.stage.id, 'coding');
  await workflow.step(runId, {});
  assert.match(prompts.at(-1), /Implementation plan/);
  assert.match(prompts.at(-1), /Implement patch/);
  const codeReview = await workflow.step(runId, { verdict: 'pass' });
  assert.equal(codeReview.stage.id, 'self_verification');
  const integration = await workflow.step(runId, { artifact: 'node --test passed' });
  assert.equal(integration.stage.id, 'integration');
  const complete = await workflow.step(runId, { artifact: 'integration verified' });
  assert.equal(complete.status, 'complete');
  assert.equal(complete.buffer.finalized, true);

  const reportFile = complete.buffer.report.reportFile;
  assert.equal(existsSync(reportFile), true);
  const markdown = readFileSync(reportFile, 'utf8');
  assert.match(markdown, /Implementation plan/);
  assert.match(markdown, /🔄/);
  assert.match(markdown, /⏳/);
  assert.equal(markdown.includes(project), false, 'report must redact the absolute project path');
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', runId)), false);
  assert.equal(bufferStore.list().length, 0);
});

test('cancelling an idle buffered workflow writes a concise cancelled record and removes cache', t => {
  const { project, bufferStore, workflow } = bufferedHarness(t);
  const started = workflow.start({ task: '取消工作流', project, buffer: true });
  const cancelled = workflow.cancel(started.runId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.buffer.finalized, true);
  assert.match(readFileSync(cancelled.buffer.report.reportFile, 'utf8'), /已取消/);
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', started.runId)), false);
  assert.deepEqual(bufferStore.list(), []);
});

test('direct lookup of an expired workflow finalizes its buffer', t => {
  let time = Date.now();
  const { workflow, bufferStore } = bufferedHarness(t, { now: () => time, ttlMs: 50 });
  const { runId } = workflow.start({ task: 'expire' });
  time += 51;
  assert.throws(() => workflow.status(runId), /过期/);
  assert.deepEqual(bufferStore.list(), []);
});

test('buffered drafts share the session lifetime and leave no second copy in the temp directory', async t => {
  const { workflow, project } = bufferedHarness(t, { deliver: deliverToFile });
  const { runId } = workflow.start({ task: 'draft' });
  const review = await reachDesignReview(workflow, runId);
  const draft = review.artifacts.find(item => item.stage === 'design_doc').file;
  t.after(() => rmSync(draft, { force: true }));
  assert.equal(dirname(draft), join(realpathSync.native(project), '.agent-delegate', 'buffer', runId));
  assert.ok(readFileSync(draft, 'utf8').length);
  workflow.cancel(runId);
  assert.equal(existsSync(draft), false);
});

test('a failed workflow goal write leaves no active slot or runnable workflow', t => {
  const { workflow, bufferStore, prompts } = bufferedHarness(t);
  bufferStore.append = () => { throw Error('disk full'); };
  assert.throws(() => workflow.start({ task: 'start' }), /disk full/);
  assert.deepEqual(workflow.status().runs, []);
  assert.deepEqual(prompts, []);
  assert.equal(bufferStore.list().length, 0);
});

test('terminal report retries retain the correct state and latest client evidence', async t => {
  const { workflow, bufferStore, prompts } = bufferedHarness(t);
  const { runId } = workflow.start({ task: 'complete' });
  bufferStore.append(runId, { kind: 'decision', title: 'note', content: 'shared-decision' });
  bufferStore.append(runId, { kind: 'decision', title: 'note', content: 'main-only', visibility: 'main' });
  await reachDesignReview(workflow, runId);
  assert.match(prompts[0], /shared-decision/);
  assert.doesNotMatch(prompts[0], /main-only/);
  bufferStore.setPlan(runId, { items: [{ id: 'a', title: 'work', owner: 'main', status: 'completed', acceptance: 'tests' }] });
  await workflow.step(runId);
  await workflow.step(runId);
  await workflow.step(runId);
  await workflow.step(runId, { artifact: 'verified by client', feedback: 'feedback only' });
  const write = bufferStore.finalize;
  bufferStore.checkpoint = () => { throw Error('terminal checkpoint unavailable'); };
  bufferStore.finalize = () => { throw Error('disk full'); };
  const pending = await workflow.step(runId, { artifact: 'integration evidence' });
  assert.equal(pending.status, 'complete');
  assert.match(pending.buffer.error, /disk full/);
  assert.equal(pending.buffer.finalized, false);
  assert.equal(bufferStore.list().length, 1);
  bufferStore.finalize = write;
  const saved = workflow.status(runId);
  assert.equal(saved.buffer.finalized, true);
  assert.equal(saved.buffer.report.status, 'completed');
  assert.equal(workflow.status(runId).buffer.report.reportFile, saved.buffer.report.reportFile);
  assert.equal(saved.bufferError, undefined);
  const report = readFileSync(saved.buffer.report.reportFile, 'utf8');
  assert.match(report, /verified by client/);
  assert.doesNotMatch(report, /feedback only/);
});
