# Image build graph for CI and releases.
#
# CI builds every target in parallel (`docker buildx bake`), smoke-tests the
# images, and exports the `release` group as the artifact the stand deploy
# loads. Locally: `TAG=dev docker buildx bake --load release`.

variable "TAG" {
  default = "local"
}

group "default" {
  targets = ["api", "web", "workers", "caddy", "rnsquadjs"]
}

# What a the stand host release runs; docker/compose.stand.yml references these names.
group "release" {
  targets = ["api", "web", "workers", "caddy"]
}

# No provenance or SBOM attestation: BuildKit stamps each with the build's start
# time, so a rebuild of an unchanged tree would get a new image-index digest and
# the stand would recreate every container. Without them a fully cached rebuild
# reproduces the same digest (docs/development/deploy.md).
target "_release" {
  attest = ["type=provenance,disabled=true", "type=sbom,disabled=true"]
}

target "api" {
  inherits   = ["_release"]
  context    = "."
  dockerfile = "docker/api.Dockerfile"
  tags       = ["squad-panel/api:${TAG}"]
}

target "web" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "docker/web.Dockerfile"
  tags       = ["squad-panel/web:${TAG}"]
}

target "workers" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "docker/worker.Dockerfile"
  tags       = ["squad-panel/workers:${TAG}"]
}

target "caddy" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "docker/caddy-duckdns.Dockerfile"
  tags       = ["squad-panel/caddy:${TAG}"]
}

# The per-server sidecar is launched by the bridge from a host-built image and
# is not part of a release; CI builds it so a broken Dockerfile fails early.
target "rnsquadjs" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "docker/rnsquadjs.Dockerfile"
  tags       = ["squad-panel/rnsquadjs:${TAG}"]
}
