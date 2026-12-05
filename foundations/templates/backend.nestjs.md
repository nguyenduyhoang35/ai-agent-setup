# NestJS API service (TypeScript)

NestJS 10 REST API starter with Prisma, cache-manager on Redis, Passport JWT and Swagger.

Create it with `ai-agent-setup create --type backend --framework nestjs`. The files come from `templates/backend-nestjs` in the package.

Status: experimental. The registry does not build or test templates, and the dependency ranges have not been checked against security advisories. Run `npm audit` after creating a project.

## Runtime dependencies

Licenses of runtime and dev dependencies come from the npm registry (`npm view <name>@<range> license`, 05/12/2026).

| Package | Range | License |
|---|---|---|
| @nestjs/common | ^10.0.0 | MIT |
| @nestjs/config | ^3.0.0 | MIT |
| @nestjs/core | ^10.0.0 | MIT |
| @nestjs/jwt | ^10.0.0 | MIT |
| @nestjs/passport | ^10.0.0 | MIT |
| @nestjs/platform-express | ^10.0.0 | MIT |
| @nestjs/swagger | ^7.0.0 | MIT |
| @nestjs/cache-manager | ^2.0.0 | MIT |
| @prisma/client | ^5.0.0 | Apache-2.0 |
| bcrypt | ^5.1.0 | MIT |
| cache-manager | ^5.0.0 | MIT |
| cache-manager-ioredis-yet | ^1.0.0 | MIT |
| class-transformer | ^0.5.1 | MIT |
| class-validator | ^0.14.0 | MIT |
| passport | ^0.7.0 | MIT |
| passport-jwt | ^4.0.0 | MIT |
| reflect-metadata | ^0.2.0 | Apache-2.0 |
| rxjs | ^7.8.0 | Apache-2.0 |

## Template readme (excerpt)

NestJS + TypeScript + Prisma + Redis enterprise backend API.

### Quick Start

```bash
npm install
cp .env.example .env
npm run db:migrate
npm run start:dev
```

### Scripts

| Command | Description |
|---------|-------------|
| `npm run start:dev` | Start development server with hot reload |
| `npm run build` | Build for production |
| `npm run start:prod` | Start production server |
| `npm run test` | Run unit tests |
| `npm run test:e2e` | Run e2e tests |
| `npm run test:cov` | Run tests with coverage |
| `npm run lint` | Run ESLint |
| `npm run db:migrate` | Run database migrations |
| `npm run db:studio` | Open Prisma Studio |

### Project Structure

```
src/
├── common/              # Shared utilities
│   ├── decorators/      # Custom decorators
│   ├── filters/         # Exception filters
│   ├── guards/          # Auth guards
│   ├── interceptors/    # Logging, transform
│   └── pipes/           # Validation pipes
├── config/              # Configuration module
├── modules/
│   ├── auth/            # Authentication module
