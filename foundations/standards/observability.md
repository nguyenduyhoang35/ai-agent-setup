# Logging and observability

Builds on `rule.monitoring`.

## Requirements

- **OBS-1 (MUST)** Application code logs through the logger, never `console.log` or
  `System.out.println` (machine check `no-console-logging`; CLIs and scripts are excluded).
- **OBS-2 (MUST)** Logs are structured and carry a request or correlation id, the event name and
  the duration where relevant.
- **OBS-3 (MUST NOT)** Do not log passwords, tokens, personal data or full payloads. Redact at the
  logger, not at every call.
- **OBS-4 (SHOULD)** Each service exposes RED metrics (rate, errors, duration) with low-cardinality
  labels.
- **OBS-5 (SHOULD)** Traces propagate across service calls (W3C trace context).
- **OBS-6 (SHOULD)** An alert has a runbook link and a severity that matches who must act.
