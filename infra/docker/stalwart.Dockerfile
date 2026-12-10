# Image newgate-stalwart (D-59) : Stalwart et son CLI compilés depuis des commits épinglés
# (infra/stalwart/VERSION), SANS la fonction Cargo `enterprise`. Le code sous licence SEL
# (« source available », exclu par D-18) n'est donc pas compilé. Construction : pnpm images:build stalwart.

FROM docker.io/library/rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578 AS builder
ARG STALWART_COMMIT
ARG CLI_COMMIT
# postgres : seul stockage utilisé (D-66) ; keep : coordination d'un nœud unique (fonction par défaut).
# Ni enterprise, ni exchange (hors 2.1), ni rocks, ni s3.
ARG STALWART_FEATURES="postgres keep"
# Mémoire bornée : le profil release amont (LTO complète, codegen-units = 1) demande plusieurs
# Gio pour l’édition de liens du binaire principal. LTO « thin » sur 16 unités garde l'essentiel
# de l'optimisation ; le nombre de tâches parallèles se règle par --build-arg CARGO_BUILD_JOBS.
ARG CARGO_BUILD_JOBS=4
ENV CARGO_PROFILE_RELEASE_LTO=thin
ENV CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16
ENV CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS}
RUN export DEBIAN_FRONTEND=noninteractive && \
    apt-get update && \
    apt-get install -yq --no-install-recommends ca-certificates git build-essential pkg-config libclang-19-dev && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /src/stalwart
RUN git init -q . && \
    git remote add origin https://github.com/stalwartlabs/stalwart.git && \
    git fetch --depth 1 origin "$STALWART_COMMIT" && \
    git checkout -q FETCH_HEAD && \
    test "$(git rev-parse HEAD)" = "$STALWART_COMMIT"
# Garde : aucune fonction enterprise dans l'arbre résolu des fonctions.
RUN cargo tree --locked -p stalwart --no-default-features --features "$STALWART_FEATURES" -e features --prefix none > /tmp/features && test -s /tmp/features && ! grep -q enterprise /tmp/features
RUN cargo build --locked --release -p stalwart --no-default-features --features "$STALWART_FEATURES"

WORKDIR /src/cli
RUN git init -q . && \
    git remote add origin https://github.com/stalwartlabs/cli.git && \
    git fetch --depth 1 origin "$CLI_COMMIT" && \
    git checkout -q FETCH_HEAD && \
    test "$(git rev-parse HEAD)" = "$CLI_COMMIT"
RUN cargo build --locked --release --no-default-features

# Règles antispam publiées (F24, D-78) : archive de la release épinglée par étiquette et empreinte,
# licences (MIT ou Apache-2.0) du même commit. Stalwart les lit en file:// : aucune requête sortante.
FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS spamrules
ARG SPAM_RULES_TAG
ARG SPAM_RULES_COMMIT
ARG SPAM_RULES_GZ_SHA256
RUN export DEBIAN_FRONTEND=noninteractive && \
    apt-get update && \
    apt-get install -yq --no-install-recommends ca-certificates curl git && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src/spam-filter
RUN git init -q . && \
    git remote add origin https://github.com/stalwartlabs/spam-filter.git && \
    git fetch --depth 1 origin "$SPAM_RULES_COMMIT" && \
    git checkout -q FETCH_HEAD && \
    test "$(git rev-parse HEAD)" = "$SPAM_RULES_COMMIT"
RUN curl -fsSL --proto '=https' -o /tmp/rules.json.gz "https://github.com/stalwartlabs/spam-filter/releases/download/${SPAM_RULES_TAG}/spam-filter-rules.json.gz" && \
    echo "${SPAM_RULES_GZ_SHA256}  /tmp/rules.json.gz" | sha256sum -c - && \
    gunzip -c /tmp/rules.json.gz > /src/spam-filter-rules.json

FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN export DEBIAN_FRONTEND=noninteractive && \
    apt-get update && \
    apt-get install -yq --no-install-recommends ca-certificates curl && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd -r -g 2000 stalwart && \
    useradd -r -u 2000 -g 2000 -s /usr/sbin/nologin -M stalwart && \
    mkdir -p /etc/stalwart /var/lib/stalwart && \
    chown 2000:2000 /etc/stalwart /var/lib/stalwart
COPY --from=builder --chmod=0755 /src/stalwart/target/release/stalwart /usr/local/bin/stalwart
COPY --from=builder --chmod=0755 /src/cli/target/release/stalwart-cli /usr/local/bin/stalwart-cli
# Stalwart et son CLI sont pris sous AGPL-3.0 (double licence AGPL-3.0 / SEL en amont).
COPY --from=builder /src/stalwart/LICENSES/AGPL-3.0-only.txt /usr/share/doc/stalwart/AGPL-3.0-only.txt
COPY --from=spamrules /src/spam-filter-rules.json /usr/share/stalwart/spam-filter-rules.json
COPY --from=spamrules /src/spam-filter/LICENSE-MIT /src/spam-filter/LICENSE-APACHE /usr/share/doc/stalwart-spam-filter/
# stalwart-cli met en cache le schéma de l’API ; l’utilisateur n’a pas de répertoire personnel.
ENV XDG_CACHE_HOME=/tmp/stalwart-cli-cache
USER 2000:2000
WORKDIR /var/lib/stalwart
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz/live || exit 1
ENTRYPOINT ["/usr/local/bin/stalwart"]
CMD ["--config", "/etc/stalwart/config.json"]
