import { describe, expect, it, vi } from 'vitest';
import {
  enqueueDelivery,
  enqueueSync,
  type Queues,
} from '../src/queues';

function fakeQueues(): {
  queues: Queues;
  syncAdd: ReturnType<typeof vi.fn>;
  deliveryAdd: ReturnType<typeof vi.fn>;
} {
  const syncAdd = vi.fn(async () => ({}));
  const deliveryAdd = vi.fn(async () => ({}));
  return {
    syncAdd,
    deliveryAdd,
    queues: {
      sync: { add: syncAdd },
      delivery: { add: deliveryAdd },
      scheduler: {},
    } as unknown as Queues,
  };
}

describe('queue job retention', () => {
  it('keeps bounded failed sync jobs so /stats can report them', async () => {
    const { queues, syncAdd } = fakeQueues();
    await enqueueSync(queues, 'mailbox-1', 'fallback');

    expect(syncAdd).toHaveBeenCalledWith(
      'sync-mailbox',
      { mailboxId: 'mailbox-1', reason: 'fallback' },
      expect.objectContaining({
        attempts: 5,
        removeOnComplete: true,
        removeOnFail: { count: 100 },
      }),
    );
  });

  it('keeps bounded failed delivery jobs so /stats can report them', async () => {
    const { queues, deliveryAdd } = fakeQueues();
    await enqueueDelivery(queues, 'delivery-1');

    expect(deliveryAdd).toHaveBeenCalledWith(
      'deliver',
      { deliveryId: 'delivery-1' },
      expect.objectContaining({
        attempts: 5,
        removeOnComplete: true,
        removeOnFail: { count: 100 },
      }),
    );
  });
});
