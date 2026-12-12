import { describe, expect, it, vi } from 'vitest';

import { knownSecrets, loadOwnerSecrets, ownerSecrets, rememberOwnerSecret, rememberSecrets, scrubReported } from '../src/secret-text';

// The owner's values are kept for the whole worker, so these checks have a file of their own.

describe('what the extension remembers of secret values', () => {
  it('drops a tab\'s oldest page values past 400, so new ones still go in, and never the owner\'s', () => {
    rememberOwnerSecret('Owner-Card-4111111111111111');
    rememberSecrets(1, ['first-page-secret']);
    for (let index = 0; index < 1_000; index += 1) rememberSecrets(1, [`junk-value-${index}`]);
    const known = knownSecrets(1);
    expect(known).toContain('Owner-Card-4111111111111111');
    expect(known).not.toContain('first-page-secret');
    expect(known).not.toContain('junk-value-599');
    expect(known).toContain('junk-value-600');
    expect(known).toContain('junk-value-999');
    expect(known).toHaveLength(401);
    // A value seen after the junk is remembered and hidden.
    rememberSecrets(1, ['later-page-secret']);
    expect(scrubReported(1, 'https://a.test/?pw=later-page-secret&card=Owner-Card-4111111111111111', true)).toBe('https://a.test/?pw=<redacted>&card=<redacted>');
    expect(knownSecrets(1)).not.toContain('junk-value-600');
  });

  it('keeps a page value it sees again as the newest', () => {
    rememberSecrets(2, ['kept-page-secret']);
    for (let index = 0; index < 1_000; index += 1) rememberSecrets(2, ['kept-page-secret', `other-junk-${index}`]);
    expect(knownSecrets(2)).toContain('kept-page-secret');
  });

  it('never counts the owner\'s values against a tab\'s cap', () => {
    rememberOwnerSecret('Owner-Token-xyz-123');
    rememberSecrets(3, ['Owner-Token-xyz-123', 'page-only-1']);
    rememberSecrets(3, Array.from({ length: 399 }, (_, index) => `page-more-${index}`));
    expect(knownSecrets(3)).toContain('page-only-1');
  });

  it('is saved to session storage by the time remembering the value is done', async () => {
    const data: Record<string, unknown> = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        session: {
          get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
          set: async (values: Record<string, unknown>) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            Object.assign(data, structuredClone(values));
          },
        },
      },
    };
    await rememberOwnerSecret('Owner-Awaited-Value-12');
    expect(Object.values(data).flat()).toContain('Owner-Awaited-Value-12');
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('is loaded again after one failed read of session storage, and a second failure leaves the set as it is', async () => {
    let reads = 0;
    await loadOwnerSecrets(async () => {
      reads += 1;
      if (reads === 1) throw new Error('storage busy');
      return ['Retried-Owner-Value-5'];
    });
    expect(reads).toBe(2);
    expect(ownerSecrets()).toContain('Retried-Owner-Value-5');
    reads = 0;
    await loadOwnerSecrets(async () => {
      reads += 1;
      throw new Error('storage gone');
    });
    expect(reads).toBe(2);
    expect(ownerSecrets()).toContain('Retried-Owner-Value-5');
  });

  it('gets the owner\'s values back after a worker restart and saves new ones with them', async () => {
    await loadOwnerSecrets(async () => ['Stored-Owner-Value-77', 5, 'ab']);
    expect(ownerSecrets()).toContain('Stored-Owner-Value-77');
    expect(ownerSecrets()).toContain('Owner-Card-4111111111111111');
    expect(ownerSecrets()).not.toContain('ab');
    expect(scrubReported(99, 'Stored-Owner-Value-77', false)).toBe('<redacted>');
  });

  it('keeps the owner\'s values in session storage, where a new worker finds them', async () => {
    const data: Record<string, unknown> = {};
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        session: {
          get: async (key: string) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
          set: async (values: Record<string, unknown>) => void Object.assign(data, structuredClone(values)),
        },
      },
    };
    rememberOwnerSecret('Owner-Saved-Value-31');
    await vi.waitFor(() => expect(Object.values(data).flat()).toContain('Owner-Saved-Value-31'));
    expect(Object.values(data).flat()).toContain('Stored-Owner-Value-77');
    // A worker that starts again has none, until it loads what the last one saved.
    vi.resetModules();
    const fresh = await import('../src/secret-text');
    expect(fresh.ownerSecrets()).toEqual([]);
    await fresh.loadOwnerSecrets();
    await fresh.ownerSecretsLoaded();
    expect(fresh.ownerSecrets()).toEqual(expect.arrayContaining(['Owner-Saved-Value-31', 'Stored-Owner-Value-77', 'Owner-Card-4111111111111111']));
    expect(fresh.scrubReported(5, 'Owner-Saved-Value-31', false)).toBe('<redacted>');
  });

  it('reads the stored values again before a save when the load failed, and keeps them', async () => {
    const data: Record<string, unknown> = { 'backseatbrowser.ownerSecrets': ['Older-Stored-Value-1'] };
    let readable = false;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        session: {
          get: async (key: string) => {
            if (!readable) throw new Error('storage busy');
            return key in data ? { [key]: structuredClone(data[key]) } : {};
          },
          set: async (values: Record<string, unknown>) => void Object.assign(data, structuredClone(values)),
        },
      },
    };
    await loadOwnerSecrets();
    expect(ownerSecrets()).not.toContain('Older-Stored-Value-1');
    readable = true;
    await rememberOwnerSecret('Newer-Value-2');
    expect(data['backseatbrowser.ownerSecrets']).toEqual(expect.arrayContaining(['Older-Stored-Value-1', 'Newer-Value-2']));
    expect(ownerSecrets()).toContain('Older-Stored-Value-1');
  });

  it('writes nothing over stored values it still cannot read, and keeps the new value in memory', async () => {
    const data: Record<string, unknown> = { 'backseatbrowser.ownerSecrets': ['Unreadable-Stored-Value-3'] };
    let writes = 0;
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        session: {
          get: async () => {
            throw new Error('storage gone');
          },
          set: async (values: Record<string, unknown>) => {
            writes += 1;
            Object.assign(data, structuredClone(values));
          },
        },
      },
    };
    await loadOwnerSecrets();
    await rememberOwnerSecret('Only-In-Memory-Value-4');
    expect(writes).toBe(0);
    expect(data['backseatbrowser.ownerSecrets']).toEqual(['Unreadable-Stored-Value-3']);
    expect(ownerSecrets()).toContain('Only-In-Memory-Value-4');
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });
});
