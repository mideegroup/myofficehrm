# syntax=docker/dockerfile:1
# Migration-runner image — the one-shot `migrate` service in
# docker-compose.yml (P1-T1): runs bootstrap (roles/schemas/ledger —
# migration-runner.md D3) then apply, so `docker compose up` reaches a
# migrated schema before the api starts. Build context is the REPO ROOT:
#   docker buildx build -f packages/db/business/Dockerfile -t myofficehrm-migrate .
# FROM lines pin the manifest-list digest (spec 10 §9) — the tag stays
# inline for readability; bumps ride dependabot's docker watcher.

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS build
RUN npm install -g --allow-scripts=pnpm pnpm@12.21.0 --no-audit --no-fund
WORKDIR /app

# Workspace manifests only — this layer caches independently of source.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/db/business/package.json packages/db/business/
COPY tooling/tsconfig/package.json tooling/tsconfig/
RUN pnpm install --frozen-lockfile --filter @myofficehrm/db-business...

COPY packages/db/business ./packages/db/business
COPY tooling/tsconfig ./tooling/tsconfig
RUN pnpm --filter @myofficehrm/db-business... run build

# Prune to prod deps only; `deploy` also inlines the workspace deps.
RUN pnpm --filter @myofficehrm/db-business deploy --prod /prod/db-business

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS runtime
ENV NODE_ENV=production
WORKDIR /app
# migrations/ + compat/ already arrive inside this COPY — `pnpm deploy`
# ships the package.json `files` list, which declares both. The runner
# resolves them relative to the package root, not dist/.
COPY --from=build /prod/db-business ./
USER node
ENTRYPOINT ["node", "dist/migrate/cli.js"]
CMD ["apply"]
