# syntax=docker/dockerfile:1
# myOfficeHRM api image — P0-T8 minimal production shape; T9 evolves it
# for the dev/self-host compose (spec 14 §1).
# Build context is the REPO ROOT:
#   docker buildx build -f apps/api/Dockerfile -t myofficehrm-api .
# FROM lines pin the manifest-list digest (spec 10 §9) — the tag stays
# inline for readability; bumps ride dependabot's docker watcher.

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS build
RUN npm install -g --allow-scripts=pnpm pnpm@12.21.0 --no-audit --no-fund
WORKDIR /app

# Workspace manifests only — this layer caches independently of source.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
COPY packages/types/package.json packages/types/
COPY packages/sdk/package.json packages/sdk/
COPY packages/studio-schemas/package.json packages/studio-schemas/
COPY packages/theme/package.json packages/theme/
COPY packages/db/catalog/package.json packages/db/catalog/
COPY packages/db/business/package.json packages/db/business/
COPY tooling/tsconfig/package.json tooling/tsconfig/
RUN pnpm install --frozen-lockfile --filter @myofficehrm/api...

COPY apps/api ./apps/api
COPY packages/contracts ./packages/contracts
COPY packages/types ./packages/types
COPY packages/sdk ./packages/sdk
COPY packages/studio-schemas ./packages/studio-schemas
COPY packages/theme ./packages/theme
COPY packages/db/catalog ./packages/db/catalog
COPY packages/db/business ./packages/db/business
COPY tooling/tsconfig ./tooling/tsconfig
RUN pnpm --filter @myofficehrm/api... run build

# Prune to prod deps only; `deploy` also inlines the workspace deps.
RUN pnpm --filter @myofficehrm/api deploy --prod /prod/api

# The workspace packages export src/index.ts for dev (tsx/vite resolve
# it) and Node refuses to strip types inside node_modules — point the
# deployed copies at the built dist. Packaging seam contained to this
# image; a proper exports condition is a Phase-1 decision.
# `theme` stays off this list on purpose: the api runtime never imports its
# root `.` — only the `./colourmap.json` subpath (studio-schemas' scheme
# registry), which resolves to the packed package-root file untouched. Its
# dist layout (`dist/src/`) also differs from the flat rewrite below.
RUN node -e "const fs=require('node:fs');for (const name of ['contracts','types','sdk','studio-schemas','db-catalog','db-business']) {const p='/prod/api/node_modules/@myofficehrm/'+name+'/package.json',j=JSON.parse(fs.readFileSync(p));j.exports['.'].default='./dist/index.js';fs.writeFileSync(p,JSON.stringify(j,null,2));}"

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /prod/api ./
# The compose `filedata` volume mounts here (LocalDiskStorageProvider
# root). A FRESH named volume inherits the image mount-point's owner —
# prepare it for the `node` runtime user so the first upload can mkdir
# its bucket. A volume already created root-owned (by an image without
# this step) keeps its old ownership — heal it once with
# `docker compose run --rm --entrypoint "chown -R node:node /data/files"
# --user root api` — the only repair that keeps existing uploads.
# Recreating the volume (`docker volume rm <project>_filedata`; never
# `down -v`, which also drops the database volume) is only safe on a
# FRESH install: on a populated volume it deletes uploaded bytes while
# the document rows survive in Postgres — orphaned metadata pointing
# at storage that no longer exists. The api never runs as root to
# self-heal.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/health > /dev/null || exit 1
CMD ["node", "dist/main.js"]
