import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryManager, type ExternalMemoryProvider } from './index.js';

describe('Hermes Memory Concurrent Multi-User Isolation Integration', () => {
  const dataDir = join(tmpdir(), `pt-hermes-mem-int-${Date.now()}`);

  beforeAll(() => {
    mkdirSync(dataDir, { recursive: true });
  });

  afterAll(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('prevents cross-user leakage under simultaneous writes and forbids shared external provider instances', async () => {
    const extA: ExternalMemoryProvider = {
      name: 'stub',
      displayName: 'Stub',
      isAvailable: () => true,
      initialize: async () => undefined,
      prefetch: async (q) => `User A private recall for ${q}`,
      shutdown: async () => undefined,
    };

    const mgrA = new MemoryManager({
      storeConfig: { dataDir, ownerId: 'alice-id' },
      externalProvider: extA,
    });
    const mgrB = new MemoryManager({
      storeConfig: { dataDir, ownerId: 'bob-id' },
    });

    // Attempting to bind Alice's provider instance to Bob must throw immediately
    expect(
      () =>
        new MemoryManager({
          storeConfig: { dataDir, ownerId: 'bob-id' },
          externalProvider: extA,
        }),
    ).toThrow(/already bound to another owner/i);

    await Promise.all([mgrA.initialize('sess-a'), mgrB.initialize('sess-b')]);

    // Simultaneous concurrent writes to Alice's store must not lose updates under file lock
    await Promise.all([
      mgrA.mutateStore({
        target: 'user',
        operations: [{ action: 'add', content: 'Alice budget 15000 INR' }],
      }),
      mgrA.mutateStore({
        target: 'user',
        operations: [{ action: 'add', content: 'Alice wants matte screen' }],
      }),
      mgrB.mutateStore({
        target: 'user',
        operations: [{ action: 'add', content: 'Bob budget 40000 INR' }],
      }),
    ]);

    const aliceReloaded = new MemoryManager({ storeConfig: { dataDir, ownerId: 'alice-id' } });
    const bobReloaded = new MemoryManager({ storeConfig: { dataDir, ownerId: 'bob-id' } });
    await Promise.all([aliceReloaded.initialize('sess-a2'), bobReloaded.initialize('sess-b2')]);

    const alicePrompt = aliceReloaded.getFrozenSystemPromptSnapshot();
    const bobPrompt = bobReloaded.getFrozenSystemPromptSnapshot();

    expect(alicePrompt).toContain('Alice budget 15000 INR');
    expect(alicePrompt).toContain('Alice wants matte screen');
    expect(alicePrompt).not.toContain('Bob budget');

    expect(bobPrompt).toContain('Bob budget 40000 INR');
    expect(bobPrompt).not.toContain('Alice');

    await Promise.all([
      mgrA.shutdown(),
      mgrB.shutdown(),
      aliceReloaded.shutdown(),
      bobReloaded.shutdown(),
    ]);
  });
});
