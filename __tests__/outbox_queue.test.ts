import { StorageService } from '../src/services/storage';

describe('Outbox Sync Queue (Google Keep Style)', () => {
  const bizId = 'biz_outbox_test';

  beforeEach(async () => {
    await StorageService.saveOutboxQueue(bizId, []);
  });

  it('enqueues items sorted by lifecycle order and deduplicates by col:id', async () => {
    await StorageService.enqueueOutboxItems(bizId, [
      { col: 'transactions', id: 'tx_1', op: 'upsert', order: 4, data: { id: 'tx_1', amountPaise: 100 } },
      { col: 'villages', id: 'vil_1', op: 'upsert', order: 1, data: { id: 'vil_1', name: 'Test' } },
      { col: 'customers', id: 'cust_1', op: 'upsert', order: 2, data: { id: 'cust_1', name: 'Ram' } },
    ]);

    // Update same customer again — should deduplicate rather than adding a 4th item
    await StorageService.enqueueOutboxItems(bizId, [
      { col: 'customers', id: 'cust_1', op: 'upsert', order: 2, data: { id: 'cust_1', name: 'Ram Updated' } },
    ]);

    const count = await StorageService.getPendingSyncCount(bizId);
    expect(count).toBe(3);

    const queue = await StorageService.getOutboxQueue(bizId);
    expect(queue.map((q) => q.col)).toEqual(['villages', 'customers', 'transactions']);
    expect(queue[1].data?.name).toBe('Ram Updated');
  });

  it('marks failed items and removes completed items cleanly', async () => {
    await StorageService.enqueueOutboxItems(bizId, [
      { col: 'customers', id: 'cust_1', op: 'upsert', order: 2, data: { id: 'cust_1' } },
      { col: 'transactions', id: 'tx_1', op: 'upsert', order: 4, data: { id: 'tx_1' } },
    ]);

    await StorageService.markOutboxFailed(bizId, ['transactions:tx_1'], 'Offline');
    let queue = await StorageService.getOutboxQueue(bizId);
    const failedTx = queue.find((q) => q.key === 'transactions:tx_1');
    expect(failedTx?.attempts).toBe(1);
    expect(failedTx?.lastError).toBe('Offline');

    await StorageService.removeOutboxItems(bizId, ['customers:cust_1']);
    expect(await StorageService.getPendingSyncCount(bizId)).toBe(1);

    await StorageService.removeOutboxItems(bizId, ['transactions:tx_1']);
    expect(await StorageService.getPendingSyncCount(bizId)).toBe(0);
  });
});
