# Image build graph for the stand deploy and CI, both on the stand host.
#
# deploy.yml builds the `release` group (`docker buildx bake --load release`
# with TAG=<sha>); ci.yml builds `default` under REPO=squad-ci and smoke-tests
# it (scripts/smoke-test-images.sh). Locally: `TAG=dev docker buildx bake --load release`.

variable "TAG" {
  default = "local"
}

variable "REPO" {
  default = "squad-panel"
}

group "default" {
  targets = ["api", "web", "workers", "caddy", "rnsquadjs"]
}

# What a stand release runs; infrastructure/docker/compose.stand.yml references these images.
group "release" {
  targets = ["api", "web", "workers", "caddy"]
}

# No provenance or SBOM attestation: BuildKit stamps each with the build's start
# time, so a rebuild of an unchanged tree would get a new image-index digest and
# the stand would recreate every container. Without them a fully cached rebuild
# reproduces the same digest (docs/operations/deployment.md).
target "_release" {
  attest = ["type=provenance,disabled=true", "type=sbom,disabled=true"]
}

target "api" {
  inherits   = ["_release"]
  context    = "."
  dockerfile = "infrastructure/docker/api.Dockerfile"
  tags       = ["${REPO}/api:${TAG}"]
}

target "web" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/web.Dockerfile"
  tags       = ["${REPO}/web:${TAG}"]
}

target "workers" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/worker.Dockerfile"
  tags       = ["${REPO}/workers:${TAG}"]
}

target "caddy" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/caddy-duckdns.Dockerfile"
  tags       = ["${REPO}/caddy:${TAG}"]
}

# The per-server sidecar is launched by the bridge from a host-built image and
# is not part of a release; CI builds it so a broken Dockerfile fails early.
target "rnsquadjs" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/rnsquadjs.Dockerfile"
  tags       = ["${REPO}/rnsquadjs:${TAG}"]
}
