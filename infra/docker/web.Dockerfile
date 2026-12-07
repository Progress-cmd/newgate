# syntax=docker/dockerfile:1
# Image de l'interface web : SPA construite par Vite, servie par Caddy avec la CSP stricte.
# L'émetteur OIDC et l'URL du dépôt sont fixés à la construction (une image par environnement).
#   docker build -f infra/docker/web.Dockerfile --build-arg VITE_OIDC_ISSUER=https://… .
ARG NODE_IMAGE=node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
ARG CADDY_IMAGE=caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

FROM ${NODE_IMAGE} AS build
ARG VITE_OIDC_ISSUER=https://auth.newgate.localhost/realms/newgate
ARG VITE_NEWGATE_SOURCE_URL=
ENV VITE_OIDC_ISSUER=${VITE_OIDC_ISSUER} \
    VITE_NEWGATE_SOURCE_URL=${VITE_NEWGATE_SOURCE_URL}
WORKDIR /app
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@newgate/web..." \
 && pnpm --filter @newgate/web build \
 && node apps/web/emit-csp.ts > /app/csp.env

FROM ${CADDY_IMAGE}
RUN addgroup -S -g 10001 web \
 && adduser -S -D -H -u 10001 -G web web \
 && chown web:web /data /config
COPY --from=build /app/apps/web/dist /srv
COPY --from=build /app/csp.env /etc/caddy/csp.env
COPY infra/services/caddy/web.Caddyfile /etc/caddy/Caddyfile
USER 10001:10001
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile", "--envfile", "/etc/caddy/csp.env"]
