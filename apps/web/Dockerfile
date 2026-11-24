# syntax=docker/dockerfile:1
# myOfficeHRM web image — P0-T8 minimal production shape; T9 evolves it
# for the dev/self-host compose (spec 14 §1). Vite build → nginx static.
# Build context is the REPO ROOT:
#   docker buildx build -f apps/web/Dockerfile -t myofficehrm-web .

# BUILDPLATFORM pin: the vite bundle is arch-agnostic static output, so
# build it natively — running rolldown's native arm64 binding under QEMU
# is what produced the SIGILL (illegal instruction) in the multi-arch CI
# leg, and emulated builds are slower anyway. Only the nginx runtime
# stage needs to be multi-arch.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Workspace manifests only — this layer caches independently of source.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/theme/package.json packages/theme/
COPY packages/ui/package.json packages/ui/
COPY tooling/tsconfig/package.json tooling/tsconfig/
RUN pnpm install --frozen-lockfile --filter @myofficehrm/web...

# theme ships source + colourmap.json (consumed by its vite plugin and
# generated index.css); ui is bundled from source by vite.
COPY apps/web ./apps/web
COPY packages/theme ./packages/theme
COPY packages/ui ./packages/ui
COPY tooling/tsconfig ./tooling/tsconfig
# VITE_API_URL is baked into the bundle by `vite build` (P0-T9 — compose
# passes it as a build arg; default keeps same-host self-host working
# OOB). Runtime injection (envsubst / window.__ENV__) is deferred
# Phase-1 config work — remote-api deployments rebuild the image until
# then.
ARG VITE_API_URL=http://localhost:3000
ENV VITE_API_URL=$VITE_API_URL
RUN pnpm --filter @myofficehrm/web... run build

FROM nginx:alpine AS runtime
# SPA fallback — stock nginx 404s direct navigation to client routes;
# nginx.conf serves index.html for unknown paths (browser-router app).
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
