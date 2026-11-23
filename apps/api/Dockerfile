# syntax=docker/dockerfile:1
# myOfficeHRM api image — P0-T8 minimal production shape; T9 evolves it
# for the dev/self-host compose (spec 14 §1).
# Build context is the REPO ROOT:
#   docker buildx build -f apps/api/Dockerfile -t myofficehrm-api .

FROM node:22-alpine AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Workspace manifests only — this layer caches independently of source.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
COPY tooling/tsconfig/package.json tooling/tsconfig/
RUN pnpm install --frozen-lockfile --filter @myofficehrm/api...

COPY apps/api ./apps/api
COPY packages/contracts ./packages/contracts
COPY tooling/tsconfig ./tooling/tsconfig
RUN pnpm --filter @myofficehrm/api... run build

# Prune to prod deps only; `deploy` also inlines the workspace deps.
RUN pnpm --filter @myofficehrm/api deploy --prod /prod/api

# contracts exports src/index.ts for dev (tsx/vite resolve it) and Node
# refuses to strip types inside node_modules — point the deployed copy at
# the built dist. Packaging seam contained to this image; a proper exports
# condition is a Phase-1 decision, not a P0 repo change.
RUN node -e "const fs=require('node:fs'),p='/prod/api/node_modules/@myofficehrm/contracts/package.json',j=JSON.parse(fs.readFileSync(p));j.exports['.'].default='./dist/index.js';fs.writeFileSync(p,JSON.stringify(j,null,2));"

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /prod/api ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3000/health > /dev/null || exit 1
CMD ["node", "dist/main.js"]
