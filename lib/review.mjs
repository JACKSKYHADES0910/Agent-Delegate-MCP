import { randomUUID } from 'node:crypto';
import { prepareRevision } from './materials.mjs';

export const maxAttempts = 3;

// Revisions are scoped to the same MCP process, original profile and input snapshot.
export function createReviewer({ run, deliver, now = Date.now, ttlMs = 30 * 60_000, capacity = 8 }) {
  const pending = new Map();

  function remove(id) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }

  function retain(id, entry) {
    if (pending.size >= capacity) remove(pending.keys().next().value);
    const timer = setTimeout(() => remove(id), ttlMs).unref();
    pending.set(id, { ...entry, expires: now() + ttlMs, timer });
  }

  async function execute(id, original, job, attempt, previous, signal) {
    signal?.throwIfAborted();
    const result = await run(job, signal);
    signal?.throwIfAborted();
    const output = deliver(job, result);
    const normalized = text => text.trim().replaceAll('\r\n', '\n');
    const unchanged = previous !== undefined && normalized(previous) === normalized(result.text);
    const remainingRevisions = unchanged ? 0 : maxAttempts - attempt;
    if (remainingRevisions) retain(id, { original, attempt, previous: result.text });
    return {
      ...output, taskId: id, attempt, maxAttempts, remainingRevisions,
      next: remainingRevisions ? '请独立验收。仅未通过时用同一 taskId 调用 agent_revise。'
        : (unchanged ? '修订结果未变化。' : '本任务已达 3 次上限。') + '由调用方接管剩余工作，不要重新委派。'
    };
  }

  return {
    start(job, signal) {
      return execute(randomUUID(), job, job, 1, undefined, signal);
    },
    async revise(id, feedback, signal) {
      const entry = pending.get(id);
      if (!entry || entry.expires <= now()) {
        remove(id);
        throw Error('任务已结束、过期或编号无效。由调用方接管，不要重新委派。');
      }
      const job = prepareRevision(entry.original, entry.previous, feedback);
      // Claim before awaiting. A cancellation or transport failure closes the task.
      remove(id);
      return execute(id, entry.original, job, entry.attempt + 1, entry.previous, signal);
    }
  };
}
