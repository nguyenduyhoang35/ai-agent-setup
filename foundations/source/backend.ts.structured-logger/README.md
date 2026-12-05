# Structured logger with redaction (TypeScript)

Writes JSON lines with `level`, `time` and `event`, plus fields. It redacts secrets by key name at
any depth. Implements `std.observability` OBS-2 and OBS-3 and `std.security` SEC-3. It has no
dependencies.

## Use

```ts
const logger = createLogger({ level: process.env.LOG_LEVEL as Level, base: { service: 'orders', version } });
const log = logger.child({ requestId: req.id, userId: req.user?.id });
log.info('order.placed', { orderId, durationMs });
log.error('payment.failed', { orderId, error });  // Error → {name, message, stack}
```

Redaction is a safety net, not a licence to log request bodies:
- It matches keys such as `password`, `token`, `authorization` and `cookie`.
- A secret inside a free-text message is not caught.

If you already run Pino or Winston, keep it. Use only `redact` from here.

## Files

`logger.ts`, `logger.test.ts`, `example.ts`.
