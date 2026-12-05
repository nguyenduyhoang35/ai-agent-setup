import { describe, expect, it } from 'vitest';
import { handleLogin, lines } from './example';

describe('example', () => {
  it('should never write the password', () => {
    handleLogin('req-1', { email: 'a@example.test', password: 'hunter2' });
    expect(lines.join('\n')).not.toContain('hunter2');
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ event: 'auth.login_attempted', requestId: 'req-1', service: 'orders', password: '[REDACTED]' });
  });
});
