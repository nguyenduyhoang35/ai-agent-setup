# Next.js web app (TypeScript)

Next.js 14 App Router starter with React 18 and Tailwind for public, SEO-facing sites.

Create it with `ai-agent-setup create --type frontend --framework nextjs`. The files come from `templates/frontend-nextjs` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| next | ^14.2.0 | MIT |
| react | ^18.3.0 | MIT |
| react-dom | ^18.3.0 | MIT |
| clsx | ^2.1.0 | MIT |
| tailwind-merge | ^2.4.0 | MIT |

## Template readme (excerpt)

Next.js 14 (App Router) + TypeScript + TailwindCSS

### Quick Start

```bash
npm install
cp .env.example .env
npm run dev
```

### Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development server |
| `npm run build` | Build for production |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript type checking |

### Project Structure

```
src/
├── app/                    # App Router pages
│   ├── layout.tsx          # Root layout
│   ├── page.tsx            # Home page
│   └── globals.css         # Global styles
├── components/
│   └── ui/                 # Shared UI components
└── lib/                    # Utilities
```

### Features

- **App Router** — File-based routing with layouts
- **Server Components** — Default server rendering
- **TypeScript** — Full type safety
