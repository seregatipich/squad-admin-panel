# Image build graph for the stand deploy and CI, both on the stand host.
#
# deploy.yml builds the `release` group (`docker buildx bake --load release`
# with TAG=<sha>); ci.yml builds `default` under REPO=squad-ci so a broken Dockerfile fails early. Locally: `TAG=dev docker buildx bake --load release`.

variable "TAG" {
  default = "local"
}

variable "REPO" {
  default = "squad-panel"
}

group "default" {
  targets = ["web", "caddy"]
}

# What a stand release runs; infrastructure/docker/compose.stand.yml references these images.
group "release" {
  targets = ["web", "caddy"]
}

# No provenance or SBOM attestation: BuildKit stamps each with the build's start
# time, so a rebuild of an unchanged tree would get a new image-index digest and
# the stand would recreate every container. Without them a fully cached rebuild
# reproduces the same digest (docs/operations/deployment.md).
target "_release" {
  attest = ["type=provenance,disabled=true", "type=sbom,disabled=true"]
}

target "web" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/web.Dockerfile"
  tags       = ["${REPO}/web:${TAG}"]
}

target "caddy" {
  inherits   = ["_release"]
  context   = "."
  dockerfile = "infrastructure/docker/caddy-duckdns.Dockerfile"
  tags       = ["${REPO}/caddy:${TAG}"]
}

