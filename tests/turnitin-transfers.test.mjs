import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurnitinDownloadSlots } from '../src/lib/turnitin-transfers.ts';

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test('ten reports run together; out-of-order completion and failure release only their own slots', async () => {
  const slots = new TurnitinDownloadSlots();
  const requests = [];
  const active = [];
  for (const type of ['ai', 'similarity']) {
    for (let i = 0; i < 5; i++) {
      const id = `${type}-${i}`;
      assert(slots.acquire(id, type));
      const request = deferred();
      requests.push(request);
      active.push(request.promise.catch(() => {}).finally(() => slots.release(id)));
    }
  }
  assert.equal(slots.snapshot().size, 10);
  assert.equal(slots.acquire('ai-0', 'ai'), false);
  assert.equal(slots.acquire('ai-6', 'ai'), false);
  assert.equal(slots.acquire('similarity-6', 'similarity'), false);
  const before = slots.snapshot();
  requests[3].resolve();
  await active[3];
  assert.equal(slots.has('ai-3'), false);
  assert.equal(slots.has('ai-0'), true);
  assert.equal(slots.snapshot().size, 9);
  assert.equal(before.size, 10, 'React snapshots stay immutable');
  assert(slots.acquire('ai-6', 'ai'));
  assert.equal(slots.acquire('similarity-6', 'similarity'), false);
  requests[7].reject(new Error('download failed'));
  await active[7];
  assert(slots.acquire('similarity-6', 'similarity'));
  requests.forEach(request => request.resolve());
  await Promise.all(active);
  assert.deepEqual([...slots.snapshot()], ['ai-6', 'similarity-6']);
});
