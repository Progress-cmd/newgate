# syntax=docker/dockerfile:1
# Image de l'interface web : SPA construite par Vite, servie par Caddy avec la CSP stricte, et pages de
# visionneuse (D-95), servies à part sur le port 8082.
# Aucune valeur propre à une instance n'est fixée à la construction (D-50) : l'émetteur OIDC et l'URL
# du dépôt sont lus au démarrage par web-entrypoint.sh. La même image sert toutes les instances.
#   docker build -f infra/docker/web.Dockerfile .

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@newgate/web..." \
 && NEWGATE_VIEWER_RUNTIME=1 pnpm --filter @newgate/web build \
 && node apps/web/emit-csp.ts > /app/csp.template \
 && node apps/web/emit-csp.ts viewer > /app/viewer-csp.template \
 && mkdir /app/viewer-pages \
 && mv apps/web/dist-viewer/*.html /app/viewer-pages/

FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
RUN addgroup -S -g 10001 web \
 && adduser -S -D -H -u 10001 -G web web \
 && chown web:web /data /config
COPY --from=build /app/apps/web/dist /srv
COPY --from=build /app/csp.template /etc/caddy/csp.template
# Visionneuse : ressources à part de la SPA ; les pages sont des modèles, écrits au démarrage.
COPY --from=build /app/apps/web/dist-viewer /srv-viewer
COPY --from=build /app/viewer-pages /etc/caddy/viewer-pages
COPY --from=build /app/viewer-csp.template /etc/caddy/viewer-csp.template
COPY infra/services/caddy/web-content.Caddyfile /etc/caddy/content.Caddyfile
COPY --chmod=755 infra/docker/web-entrypoint.sh /usr/local/bin/web-entrypoint
COPY infra/services/caddy/web.Caddyfile /etc/caddy/Caddyfile
# Éditeur Office (D-85) : même liste blanche qu'en dev.
COPY infra/services/caddy/web-office.Caddyfile /etc/caddy/office.Caddyfile
COPY infra/services/office/allowlist.caddy /etc/caddy/allowlist.caddy
USER 10001:10001
# 8081 : l'éditeur Office, seulement s'il est configuré. 8082 : les pages de visionneuse, seulement avec les
# origines de l'appli et de contenu.
EXPOSE 8080 8081 8082
# Valide la configuration, écrit /tmp/newgate/config.json et la CSP, puis lance Caddy.
ENTRYPOINT ["/usr/local/bin/web-entrypoint"]
