# Full-stack Next.js + tRPC app (TypeScript)

Next.js 14 with tRPC 11, Prisma, NextAuth and TanStack Query in one TypeScript codebase.

Create it with `ai-agent-setup create --type fullstack`. The files come from `templates/fullstack` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| @prisma/client | ^5.18.0 | Apache-2.0 |
| @tanstack/react-query | ^5.51.0 | MIT |
| @trpc/client | ^11.0.0 | MIT |
| @trpc/next | ^11.0.0 | MIT |
| @trpc/react-query | ^11.0.0 | MIT |
| @trpc/server | ^11.0.0 | MIT |
| bcrypt | ^5.1.1 | MIT |
| clsx | ^2.1.0 | MIT |
| next | ^14.2.0 | MIT |
| next-auth | ^4.24.0 | ISC |
| react | ^18.3.0 | MIT |
| react-dom | ^18.3.0 | MIT |
| superjson | ^2.2.0 | MIT |
| tailwind-merge | ^2.4.0 | MIT |
| zod | ^3.23.0 | MIT |

## Template readme (excerpt)

Full-stack Next.js 14 + tRPC + Prisma + NextAuth + TailwindCSS

### Quick Start

```bash
npm install
cp .env.example .env
npm run db:migrate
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
| `npm run db:migrate` | Run database migrations |
| `npm run db:studio` | Open Prisma Studio |

### Project Structure

```
src/
├── app/                    # App Router pages
│   ├── api/trpc/           # tRPC API handler
│   ├── (auth)/             # Auth pages (login, register)
│   ├── (dashboard)/        # Protected dashboard pages
│   ├── layout.tsx          # Root layout
│   └── providers.tsx       # React Query + tRPC providers
├── components/
│   └── ui/                 # Shared UI components
├── lib/                    # Utilities
├── server/
│   ├── db.ts               # Prisma client
