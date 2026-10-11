FROM debian:bookworm-slim@sha256:3783cc01769c7b2b1b83a5c5ad96c815348e28ed7da68e2e3687004faa906251

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

LABEL panel.preserve=true panel.kind=depot-init

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8

RUN dpkg --add-architecture i386 \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      lib32gcc-s1 \
      lib32stdc++6 \
      libc6:i386 \
      libcurl4-gnutls-dev:i386 \
      tini \
      util-linux \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 1001 steam \
 && useradd --uid 1001 --gid 1001 --home-dir /home/steam --create-home --shell /bin/bash steam

# Valve publishes no versioned or signed SteamCMD bootstrap; the tarball has been unchanged since
# 2018 (steamcmd updates itself at run time). The checksum makes any change to it fail the build
# instead of running unreviewed code; refresh STEAMCMD_SHA256 after checking a new tarball.
ARG STEAMCMD_SHA256=cebf0046bfd08cf45da6bc094ae47aa39ebf4155e5ede41373b579b8f1071e7c
RUN mkdir -p /home/steam/steamcmd \
 && curl -fsSL -o /tmp/steamcmd_linux.tar.gz https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz \
 && echo "${STEAMCMD_SHA256}  /tmp/steamcmd_linux.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/steamcmd_linux.tar.gz -C /home/steam/steamcmd \
 && rm /tmp/steamcmd_linux.tar.gz \
 && chown -R 1001:1001 /home/steam

COPY depot-init-entrypoint.sh /usr/local/bin/depot-init-entrypoint.sh
RUN chmod +x /usr/local/bin/depot-init-entrypoint.sh

ENV PATH=/home/steam/steamcmd:$PATH

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/depot-init-entrypoint.sh"]
CMD ["+@sSteamCmdForcePlatformType", "linux", \
     "+force_install_dir", "/depot", \
     "+login", "anonymous", \
     "+app_update", "403240", "validate", \
     "+quit"]
