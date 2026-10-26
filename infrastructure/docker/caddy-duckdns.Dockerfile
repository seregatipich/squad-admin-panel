# Caddy with the DuckDNS DNS-01 module, for the stand (infrastructure/docker/compose.stand.yml).
# This binary terminates TLS and holds DUCKDNS_TOKEN, so every input is pinned:
# both base images by digest and the module by version (#47). Dependabot's
# docker ecosystem proposes digest bumps; bump the module deliberately.
FROM caddy:2-builder@sha256:369218c81ca6d6af249981221b3a5c764d886dd5b058f51d144066de13f2418d AS builder
RUN xcaddy build --with github.com/caddy-dns/duckdns@v0.5.0

FROM caddy:2-alpine@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f
# Spared by the panel's docker prune (--filter label!=panel.preserve=true) so the
# previous release stays loaded for infrastructure/operations/rollback-stand.sh.
LABEL panel.preserve=true
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
