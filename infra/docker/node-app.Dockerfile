# syntax=docker/dockerfile:1
# Image d'une app Node du dépôt (core, worker) : Node exécute directement les sources
# TypeScript (effacement natif des types), sans compilation. Construire depuis la racine :
#   docker build -f infra/docker/node-app.Dockerfile --build-arg APP=core .

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS deps
ARG APP
WORKDIR /app
RUN corepack enable
COPY . .
# Dépendances de production de l'app et des paquets du dépôt dont elle dépend, rien d'autre
# (--filter-prod : la sélection ne suit pas les devDependencies, sinon @newgate/testing entre).
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    test -n "${APP}" \
 && pnpm install --frozen-lockfile --prod --filter-prod "@newgate/${APP}..." --config.package-import-method=copy

FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
ARG APP
ENV NODE_ENV=production \
    NEWGATE_APP=${APP}
# Mot de passe d'un PDF (D-115) : core seul s'en sert. La version suit celle d'Alpine, comme ses correctifs.
RUN if [ "${APP}" = core ]; then apk add --no-cache qpdf; fi
WORKDIR /app
COPY --from=deps --chown=root:root /app /app
USER node
# Forme shell nécessaire pour lire NEWGATE_APP ; exec garde Node en PID 1 (signaux d'arrêt).
ENTRYPOINT ["/bin/sh", "-c", "exec node \"apps/${NEWGATE_APP}/src/main.ts\" \"$@\"", "--"]
