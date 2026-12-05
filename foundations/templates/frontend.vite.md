# React + Vite single-page app (TypeScript)

React 18 + Vite SPA starter with React Router, TanStack Query, Zustand and Tailwind for admin tools.

Create it with `ai-agent-setup create --type frontend --framework vite`. The files come from `templates/frontend-vite` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| @tanstack/react-query | ^5.51.0 | MIT |
| axios | ^1.7.0 | MIT |
| clsx | ^2.1.0 | MIT |
| react | ^18.3.0 | MIT |
| react-dom | ^18.3.0 | MIT |
| react-router-dom | ^6.26.0 | MIT |
| tailwind-merge | ^2.4.0 | MIT |
| zustand | ^4.5.0 | MIT |

## Template readme (excerpt)

React + Vite + TypeScript + TailwindCSS + TanStack Query + Zustand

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
| `npm run preview` | Preview production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript type checking |
| `npm run test` | Run tests |

### Project Structure

```
src/
├── components/
│   └── ui/          # Shared UI components
├── hooks/           # Custom React hooks
├── lib/             # Utilities (api, utils)
├── pages/           # Page components
├── stores/          # Zustand stores
├── types/           # TypeScript types
├── App.tsx          # Root component
├── main.tsx         # Entry point
└── index.css        # Global styles
```

### Author
