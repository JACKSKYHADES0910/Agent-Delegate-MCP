import assert from 'node:assert/strict';
import test from 'node:test';
import { createDoorbell, scoreEvent } from '../lib/doorbell.mjs';

const base = {
  sessionId: 'session-1',
  jobId: 'job-1',
  assignmentId: 'a1',
  kind: 'custom_event',
  payload: { requestId: 'r1' }
};

test('priority scoring is generic, focus-aware, and lets the main agent decide', () => {
  const at = 100_000;
  const blocking = { ...base, blocking: true, replyCostHint: 'low', createdAt: at - 40_000, deadlineAt: null };
  const deferred = { ...base, kind: 'other_event', blocking: false, replyCostHint: 'high', createdAt: at, deadlineAt: null };
  const protectedFocus = { interruptible: false, switchCost: 'high' };
  const blockingScore = scoreEvent(blocking, at, protectedFocus);
  const deferredScore = scoreEvent(deferred, at, protectedFocus);

  assert.equal(blockingScore.recommendation, 'handleAfterCheckpoint');
  assert.equal(deferredScore.recommendation, 'queue');
  assert.ok(blockingScore.priorityScore > deferredScore.priorityScore);
  assert.ok(blockingScore.reasonCodes.includes('aged'));

  const urgent = { ...base, createdAt: at, deadlineAt: at + 10_000, blocking: false, replyCostHint: 'high' };
  assert.equal(scoreEvent(urgent, at, protectedFocus).recommendation, 'handleNow');

  const mapped = scoreEvent({ ...base, kind: 'fetch_data', blocking: true, replyCostHint: 'high', createdAt: at },
    at, { interruptible: true, switchCost: 'low', costByKind: { fetch_data: 'low' } });
  assert.equal(mapped.effectiveReplyCost, 'low');
  assert.equal(mapped.recommendation, 'handleNow');
});

test('wait claims pending events in score order with a lease', async () => {
  const clock = { value: 50_000 };
  const doorbell = createDoorbell({ now: () => clock.value });
  const low = doorbell.add({ ...base, kind: 'report_ready', blocking: false, replyCostHint: 'high' });
  const high = doorbell.add({ ...base, kind: 'need_reply', blocking: true, replyCostHint: 'low' });

  const result = await doorbell.wait({ timeoutMs: 0, leaseMs: 1000, focus: { interruptible: true, switchCost: 'low' } });
  assert.equal(result.timedOut, false);
  assert.equal(result.suggestedEventId, high.eventId);
  assert.deepEqual(result.events.map(event => event.eventId), [high.eventId, low.eventId]);
  assert.ok(result.events.every(event => event.status === 'claimed' && event.leaseExpiresAt === 51_000));

  const empty = await doorbell.wait({ timeoutMs: 0, leaseMs: 1000 });
  assert.deepEqual(empty, { timedOut: true, events: [], suggestedEventId: null });
});

test('wait supports long-poll wakeup, timeout, and cancellation', async () => {
  const doorbell = createDoorbell();
  const waiting = doorbell.wait({ timeoutMs: 1000, leaseMs: 1000 });
  setTimeout(() => doorbell.add(base), 10);
  const woken = await waiting;
  assert.equal(woken.timedOut, false);
  assert.equal(woken.events[0].kind, 'custom_event');

  const timedOut = await doorbell.wait({ timeoutMs: 30, leaseMs: 1000 });
  assert.equal(timedOut.timedOut, true);

  const controller = new AbortController();
  const aborted = doorbell.wait({ timeoutMs: 1000, leaseMs: 1000, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(aborted, /取消/);
});

test('an expired lease makes the event deliverable again', async () => {
  const clock = { value: 1000 };
  const doorbell = createDoorbell({ now: () => clock.value });
  const event = doorbell.add(base);
  const first = await doorbell.wait({ timeoutMs: 0, leaseMs: 100 });
  assert.equal(first.suggestedEventId, event.eventId);
  assert.equal((await doorbell.wait({ timeoutMs: 0, leaseMs: 100 })).timedOut, true);
  clock.value = 1101;
  const second = await doorbell.wait({ timeoutMs: 0, leaseMs: 100 });
  assert.equal(second.suggestedEventId, event.eventId);
  assert.equal(second.events[0].leaseExpiresAt, 1201);
});

test('an expired claimant cannot consume a re-leased event', async () => {
  let time = 1000;
  const bell = createDoorbell({ now: () => time });
  const { eventId } = bell.add(base);
  const claim = async () => (await bell.wait({ timeoutMs: 0, leaseMs: 100 })).events[0];
  const first = await claim();
  time += 101;
  const second = await claim();
  assert.throws(() => bell.resolve(eventId, { action: 'ack', leaseId: first.leaseId }), /租约/);
  assert.throws(() => bell.resolve(eventId, { action: 'ack' }), /租约/);
  assert.ok(second.leaseId && first.leaseId !== second.leaseId);
  assert.equal(bell.resolve(eventId, { action: 'ack', leaseId: second.leaseId }).duplicate, false);
  assert.equal(bell.resolve(eventId, { action: 'ack', leaseId: second.leaseId }).duplicate, true);
});

test('expired events are closed and cannot be resolved late', async () => {
  const clock = { value: 1000 };
  const doorbell = createDoorbell({ now: () => clock.value });
  const event = doorbell.add({ ...base, expiresAt: 1050 });
  assert.equal((await doorbell.wait({ timeoutMs: 0, leaseMs: 100 })).suggestedEventId, event.eventId);
  clock.value = 1051;
  assert.equal(doorbell.list()[0].status, 'expired');
  assert.throws(() => doorbell.resolve(event.eventId, { action: 'ack' }), /取消或过期/);
});

test('resolve is idempotent for the same decision and rejects conflicts', () => {
  const doorbell = createDoorbell();
  const event = doorbell.add(base);
  const first = doorbell.resolve(event.eventId, { action: 'approve', resolutionDigest: 'digest-a' });
  assert.equal(first.duplicate, false);
  assert.equal(first.event.status, 'resolved');
  const replay = doorbell.resolve(event.eventId, { action: 'approve', resolutionDigest: 'digest-a' });
  assert.equal(replay.duplicate, true);
  assert.throws(() => doorbell.resolve(event.eventId, { action: 'deny', resolutionDigest: 'digest-a' }), /不同决定/);
  assert.throws(() => doorbell.resolve(event.eventId, { action: 'approve', resolutionDigest: 'digest-b' }), /不同决定/);
});

test('cancel closes active events and prevents late resolution', () => {
  const doorbell = createDoorbell();
  const first = doorbell.add(base);
  const second = doorbell.add({ ...base, jobId: 'job-2' });
  const third = doorbell.add({ ...base, sessionId: 'session-2', jobId: 'job-3' });
  doorbell.resolve(third.eventId, { action: 'ack' });

  const cancelled = doorbell.cancelJob('job-1', 'job_cancelled');
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].eventId, first.eventId);
  assert.throws(() => doorbell.resolve(first.eventId, { action: 'ack' }), /取消|过期/);
  assert.equal(doorbell.list({ sessionId: 'session-2' })[0].status, 'resolved');

  const sessionCancelled = doorbell.cancelSession('session-1', 'session_cancelled');
  assert.deepEqual(sessionCancelled.map(event => event.eventId), [second.eventId]);
  assert.equal(doorbell.list({ sessionId: 'session-1' }).every(event => event.status === 'cancelled'), true);
});

test('validation, capacity, masking, and pruning fail closed', () => {
  const clock = { value: 1000 };
  const doorbell = createDoorbell({ now: () => clock.value, maxEvents: 2 });
  assert.throws(() => doorbell.add({ ...base, kind: 'Bad Kind' }), /kind/);
  assert.throws(() => doorbell.add({ ...base, payload: { text: 'password=1234567890' } }), /凭据/);
  assert.throws(() => doorbell.add({ ...base, payload: { value: 'x'.repeat(70_000) } }), /64 KiB/);
  const first = doorbell.add(base);
  const second = doorbell.add({ ...base, jobId: 'job-2' });
  assert.throws(() => doorbell.add({ ...base, jobId: 'job-3' }), /队列已满/);
  doorbell.resolve(first.eventId, { action: 'ack' });
  const third = doorbell.add({ ...base, jobId: 'job-4' });
  assert.ok(third.eventId);
  assert.ok(second.eventId);
  doorbell.resolve(second.eventId, { action: 'ack' });
  assert.equal(doorbell.prune({ resolvedTtlMs: 0 }), 1);
  assert.equal(doorbell.list().some(event => event.eventId === first.eventId), false);
});
