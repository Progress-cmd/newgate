# syntax=docker/dockerfile:1
# Image d'une app Node du dépôt (core, worker) : Node exécute directement les sources
# TypeScript (effacement natif des types), sans compilation. Construire depuis la racine :
#   docker build -f infra/docker/node-app.Dockerfile --build-arg APP=core .

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS deps
ARG APP
WORKDIR /app
RUN corepack enable
COPY . .
# Dépendances de production de l'app et des paquets du dépôt dont elle dépend, rien d'autre
# (--filter-prod : la sélection ne suit pas les devDependencies, sinon @newgate/testing entre).
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    test -n "${APP}" \
 && pnpm install --frozen-lockfile --prod --filter-prod "@newgate/${APP}..." --config.package-import-method=copy

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
ARG APP
ENV NODE_ENV=production \
    NEWGATE_APP=${APP}
WORKDIR /app
COPY --from=deps --chown=root:root /app /app
USER node
# Forme shell nécessaire pour lire NEWGATE_APP ; exec garde Node en PID 1 (signaux d'arrêt).
ENTRYPOINT ["/bin/sh", "-c", "exec node \"apps/${NEWGATE_APP}/src/main.ts\" \"$@\"", "--"]
