# ADR-009: pnpm workspace for the modular-monolith codebase

- **Status:** Accepted
- **Decision:** Use a pnpm workspace containing the Express API, React dashboard, shared contracts, and database package.
- **Context:** The API and worker share backend domain code while the dashboard needs separate build tooling. Shared contracts and Prisma access must remain versioned and type-safe without publishing packages externally.
- **Consequences:** CI installs and validates every workspace. Docker Compose owns local infrastructure for now; application containers and deployment manifests will be introduced when domain services require deployment configuration.
