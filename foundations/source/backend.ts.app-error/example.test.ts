import { describe, expect, it } from 'vitest';
import { runExample } from './example';

describe('example', () => {
  it('should map a known error, keep success, and hide a bug', async () => {
    const { found, missing, bug } = await runExample();
    expect(found).toEqual({ ok: true, value: { id: 'u1', name: 'Ada' } });
    expect(missing).toMatchObject({ ok: false, status: 404, body: { error: { code: 'NOT_FOUND', requestId: 'req-2' } } });
    expect(bug).toMatchObject({ ok: false, status: 500, unexpected: true });
    expect(JSON.stringify(bug)).not.toContain('pwd');
  });
});
