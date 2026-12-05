// SPDX-License-Identifier: MIT
// From ai-agent-setup foundation impl.backend.ts.structured-logger 1.0.0
import { createLogger } from './logger';

export const lines: string[] = [];
const logger = createLogger({ base: { service: 'orders', version: '1.4.0' }, write: (line) => lines.push(line) });

export function handleLogin(requestId: string, body: { email: string; password: string }) {
  const requestLogger = logger.child({ requestId });
  const started = Date.now();
  requestLogger.info('auth.login_attempted', { email: body.email, password: body.password });
  requestLogger.info('auth.login_succeeded', { durationMs: Date.now() - started });
}
