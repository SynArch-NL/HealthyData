import { describe, expect, it } from 'vitest';

import { ExclusiveQueue } from '../../src/infrastructure/db/exclusive-queue';

const timedOut = () => new Error('timed out');
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('ExclusiveQueue', () => {
  it('lets one holder in at a time, in the order of arrival', async () => {
    const queue = new ExclusiveQueue();
    const order: string[] = [];
    const first = await queue.acquire(1000, timedOut);
    const second = queue.acquire(1000, timedOut).then((release) => (order.push('second'), release));
    const third = queue.acquire(1000, timedOut).then((release) => (order.push('third'), release));
    await tick();
    expect(order).toEqual([]);
    expect(queue.waiting).toBe(2);

    first();
    (await second)();
    (await third)();
    expect(order).toEqual(['second', 'third']);
    expect(queue.waiting).toBe(0);
    // Free again: the next caller gets in at once.
    (await queue.acquire(1, timedOut))();
  });

  it('gives up after the time limit, leaves the queue and never holds it', async () => {
    const queue = new ExclusiveQueue();
    const holder = await queue.acquire(1000, timedOut);
    const startedAt = Date.now();
    const gaveUp = queue.acquire(50, timedOut);
    const next = queue.acquire(1000, timedOut);

    await expect(gaveUp).rejects.toThrow('timed out');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
    expect(queue.waiting).toBe(1);

    holder();
    const release = await next;
    // The waiter that gave up does not get the queue after this holder.
    release();
    (await queue.acquire(1, timedOut))();
  });

  it('frees the queue once, however often a release is called', async () => {
    const queue = new ExclusiveQueue();
    const release = await queue.acquire(1000, timedOut);
    const second = queue.acquire(1000, timedOut);
    const third = queue.acquire(50, timedOut);
    release();
    release();
    await second;
    await expect(third).rejects.toThrow('timed out');
  });
});
