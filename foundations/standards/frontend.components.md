# Frontend component architecture

## Layers

| Layer | Folder | May import |
|---|---|---|
| pages / routes | `src/pages`, `src/app`, `app`, `pages` | features, components, lib |
| features | `src/features/<feature>` | components, lib |
| components (shared) | `src/components` | lib |
| lib (hooks, utils, API clients) | `src/lib`, `src/hooks`, `src/utils` | lib |

## Requirements

- **FE-1 (MUST)** Shared components and lib do not import pages or features (machine check
  `component-layers`).
- **FE-2 (MUST)** Server state lives in a data-fetching layer with a cache (TanStack Query, SWR, or
  the framework's loader). The same request is not fired twice by two components.
- **FE-3 (MUST)** Responses that arrive late do not overwrite newer ones. Abort the previous request
  or compare a sequence number.
- **FE-4 (SHOULD)** Lists over 300 rows are virtualised. Tables are paginated on the server.
- **FE-5 (SHOULD)** Heavy tabs, modals, editors and viewers are loaded lazily.
- **FE-6 (SHOULD)** Forms validate with a schema shared with the API types where possible.
