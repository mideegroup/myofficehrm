# syntax=docker/dockerfile:1
# myOfficeHRM web image — vite build → nginx static + the same-origin
# /api/ reverse proxy (P1-T9, `00` §6 D19, spec 14 §1). Build context
# is the REPO ROOT:
#   docker buildx build -f apps/web/Dockerfile -t myofficehrm-web .
# FROM lines pin the manifest-list digest (spec 10 §9) — the tag stays
# inline for readability; bumps ride dependabot's docker watcher.

# BUILDPLATFORM pin: the vite bundle is arch-agnostic static output, so
# build it natively — running rolldown's native arm64 binding under QEMU
# is what produced the SIGILL (illegal instruction) in the multi-arch CI
# leg, and emulated builds are slower anyway. Only the nginx runtime
# stage needs to be multi-arch.
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app

# Workspace manifests only — this layer caches independently of source.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/theme/package.json packages/theme/
COPY packages/studio-schemas/package.json packages/studio-schemas/
COPY packages/types/package.json packages/types/
COPY packages/ui/package.json packages/ui/
COPY tooling/tsconfig/package.json tooling/tsconfig/
RUN pnpm install --frozen-lockfile --filter @myofficehrm/web...

# theme ships source + colourmap.json (consumed by its vite plugin and
# generated index.css); ui/contracts/types are bundled from source.
COPY apps/web ./apps/web
COPY packages/contracts ./packages/contracts
COPY packages/theme ./packages/theme
COPY packages/studio-schemas ./packages/studio-schemas
COPY packages/types ./packages/types
COPY packages/ui ./packages/ui
COPY tooling/tsconfig ./tooling/tsconfig
# OPTIONAL browser-facing api base baked into the bundle (D19): when set
# the client calls it directly, bypassing the /api/ proxy — a deployment
# shape that needs api-side CORS + cross-site cookies, absent today.
# Unset/empty = same-origin /api (what compose + every shipped tier use).
ARG VITE_API_URL=
ENV VITE_API_URL=$VITE_API_URL
# OPTIONAL environment label baked into the bundle (P2-T1): the shell's
# env banner shows for non-production values (dev/staging/demo/…).
# Unset/empty/production = no banner — the default for shipped tiers.
ARG VITE_APP_ENV=
ENV VITE_APP_ENV=$VITE_APP_ENV
RUN pnpm --filter @myofficehrm/web... run build

FROM nginx:alpine@sha256:b50897d5c7b1aa08067c3d90c5e8b3e47ec4e3c91c91446f67820228f7b41e34 AS runtime
# The api upstream for the /api/ reverse proxy — envsubst'd into
# /etc/nginx/templates/default.conf.template at container start
# (official-image /docker-entrypoint.d template hook). Compose sets it
# per-env; the default serves the canonical compose shape.
ENV API_UPSTREAM=http://api:3000
# Request-body cap for the /api/ proxy location — must cover the api's
# FILE_MAX_BYTES (25 MiB default) + multipart overhead. Without a
# default here, a bare `docker run` of this image renders an empty
# client_max_body_size and nginx refuses to start.
ENV WEB_MAX_BODY_SIZE=30m
COPY apps/web/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
