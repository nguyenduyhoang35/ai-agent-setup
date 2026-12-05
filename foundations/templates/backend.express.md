# Express API service (TypeScript)

Express 4 REST API starter with Prisma, Redis, JWT auth, Helmet, Zod validation and Pino logging.

Create it with `ai-agent-setup create --type backend --framework express`. The files come from `templates/backend` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| @prisma/client | ^5.18.0 | Apache-2.0 |
| bcrypt | ^5.1.1 | MIT |
| cors | ^2.8.5 | MIT |
| express | ^4.21.0 | MIT |
| helmet | ^7.1.0 | MIT |
| ioredis | ^5.4.1 | MIT |
| jsonwebtoken | ^9.0.2 | MIT |
| pino | ^9.0.0 | MIT |
| pino-pretty | ^11.0.0 | MIT |
| zod | ^3.23.0 | MIT |

## Template readme (excerpt)

Express + TypeScript + Prisma + Redis backend API.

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
| `npm run dev` | Start development server with hot reload |
| `npm run build` | Build for production |
| `npm run start` | Start production server |
| `npm run test` | Run tests |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Run TypeScript type checking |
| `npm run db:migrate` | Run database migrations |
| `npm run db:studio` | Open Prisma Studio |
| `npm run db:seed` | Seed database |

### Project Structure

```
src/
├── config/          # Database, Redis, env configuration
├── controllers/     # Route handlers (thin layer)
├── middleware/      # Express middleware (auth, logging, errors)
├── repositories/    # Data access layer
├── routes/          # Route definitions
├── services/        # Business logic
├── utils/           # Utilities (logger, errors)
└── index.ts         # Application entry point
```
