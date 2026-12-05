# Runtime verification gates (preview)

Two built-in gates check the running behaviour of a change, not only its source. Like every gate, they
run outside the agent's sandbox and their evidence is stored with the gate record. Both are opt-in: run
them with `gates run --gate <id>`, or add them to `required` in `.ai-agent-setup/gates.json`. No
profile requires them yet. They are a preview and not part of 2.1.2.

## gate.contract-compat

Compares each interface contract with its version at the base commit (the merge base with
`origin/HEAD`, `main` or `master`; set `base` to change it) and fails on a change that can break an
existing client.

The contracts compared:
- every contract a locked spec names (`## Contracts` in `spec.md`); the copy of the lock kept by
  `spec plan` is the authority, so removing a contract from `spec.md` does not remove it from the check;
- the files listed in `gates["gate.contract-compat"].files`.

| Kind | Breaking (FAIL) | Warning | Addition |
|---|---|---|---|
| OpenAPI 3.x, Swagger 2 | operation or success response removed; parameter or request body newly required; request property newly required; response property removed or no longer required; type narrowed in a request or widened in a response; enum value removed from a request | parameter removed; enum value added to a response; new success status; `oneOf`/`anyOf` changed | new operation, optional parameter or property |
| JSON Schema | read and written, so the stricter rule applies: property removed or newly required, type changed, enum value removed | enum value added | new optional property |
| GraphQL SDL | type, field, argument, enum value or union member removed; field type changed (except output `T` → `T!`, input `T!` → `T`); new required argument or input field | enum value or union member added | new type, field or optional argument |
| protobuf, other | not compared: the gate is NOT_VERIFIED for them, never PASS | | |

`$ref` (local), `allOf` and recursive schemas are followed. Path parameters are matched by position,
so renaming `{id}` to `{caseId}` is not a change. Constraints such as `maxLength`, `pattern` and
`format` are not compared.

A breaking change that is intended is accepted by a person in `gates.json`, one entry per change as
the gate prints it (`*` is a wildcard):

```json
{ "gates": { "gate.contract-compat": { "files": ["api/openapi.yaml"],
  "allow": ["api/openapi.yaml#property.removed@GET /cases/{} › response 200 body.title"] } } }
```

The pattern is matched against the path as written in the contract, for example `GET /cases/{id}`.
A sandboxed agent cannot write `.ai-agent-setup/`, so it cannot accept its own breaking change.

## gate.runtime-journey

Runs user journeys in headless Chrome or Chromium (found as for `gate.design-render`, or
`CHROME_PATH`). A journey fails when:
- a step fails;
- the page logs `console.error` or `console.assert`, or throws an uncaught exception;
- a request answers 400 or more, or fails to load.

The journey's allow patterns can accept specific messages or requests.

Journeys are files a person writes in `.ai-agent-setup/journeys/<id>.json` (contract
`catalog/schemas/journey.schema.json`). An agent in the sandbox can read them but cannot change the
check it is held to.

```json
{
  "schemaVersion": "journey/v1",
  "id": "sign-in",
  "title": "A clerk signs in and sees the case list",
  "steps": [
    { "goto": "/login" },
    { "fill": "#email", "value": "clerk@example.invalid" },
    { "fill": "#password", "value": { "env": "JOURNEY_PASSWORD" } },
    { "click": "text=Sign in" },
    { "expectUrl": "/cases" },
    { "expectText": "Cases" },
    { "expectVisible": "table" },
    { "screenshot": "case-list" }
  ],
  "allowRequests": ["^GET .*/analytics "]
}
```

| Step | Does |
|---|---|
| `goto` | Opens a path under `url`, an http(s) address, or a project file when no `url` is set. Other schemes are refused |
| `click` | Waits until the element is shown and enabled, then clicks it with the mouse at its centre |
| `fill` | Waits until the field is editable, replaces its text (or picks the option of a `select`) |
| `expectText`, `expectVisible`, `expectUrl` | Wait until the text appears, the element is shown, the address matches (a path must be equal; anything else is the start of the full address) |
| `screenshot` | Stores a PNG |

Selectors are CSS, or `text=<visible text>` for links, buttons and labels. Each step waits up to
10 s (`timeoutMs` per step); the gate has 5 minutes in all (`timeoutMs` in `gates.json`).

To test a server, configure its start command and address:

```json
{ "gates": { "gate.runtime-journey": { "command": "npm run dev -- --port 5180", "url": "http://127.0.0.1:5180" } } }
```

The gate refuses to start when something already answers at `url` (NOT_VERIFIED), so it never tests
a server left running from another version. A server that exits before answering FAILs. One that does
not answer within 60 s is NOT_VERIFIED. The server and its child processes are stopped afterwards, and
its output is kept as `server.log`.

Evidence per journey:
- each step with its status and duration (values typed into fields are not recorded);
- the console errors and failed requests, redacted, with requests shown without their query string;
- the screenshots, written to `.ai-agent-setup/reports/journeys/`.

Each journey runs in its own browser context with a throwaway profile. Secrets come from the
environment (`{ "env": "NAME" }`); a journey whose variable is not set is NOT_VERIFIED, not run.

## Limits

- Tested on macOS with Chrome. Linux and Windows browsers are found the same way as for
  `gate.design-render`, but these gates have not been run on those hosts.
- Journeys drive the page through the DevTools protocol: a real mouse click and real text input, but no
  file uploads, drag and drop, multiple tabs, or downloads.
- Database migrations are not checked yet.
