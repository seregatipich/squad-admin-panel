#!/usr/bin/env bash
# Runs the SquadExtract tool (CUE4Parse) in the .NET SDK container; see docs/components/web/game-assets.md.
#   CLIENT_PAKS   folder holding the game's pakchunk*-Windows.utoc files (SquadGame/Content/Paks)
#   CLIENT_ASSETS_WORK   work folder; the container sees <work>/out as /out and <work>/dotnet as the home of dotnet
# Usage: extract.sh build | extract.sh <files|json|tex|texlist> /paks /out/<folder> <regex or list file>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="${CLIENT_ASSETS_WORK:?set CLIENT_ASSETS_WORK}"
paks="${CLIENT_PAKS:?set CLIENT_PAKS}"
mkdir -p "$work/out" "$work/dotnet" "$work/src" "$work/tool"
cp "$here"/SquadExtract/Program.cs "$here"/SquadExtract/SquadExtract.csproj "$work/tool/"
if [[ ! -d "$work/src/CUE4Parse" ]]; then
  git clone --recursive https://github.com/FabianFG/CUE4Parse "$work/src/CUE4Parse"
  git -C "$work/src/CUE4Parse" checkout 77b94fa26cde08d34e80be2ced29c8f8885ff0a7
  git -C "$work/src/CUE4Parse" submodule update --init --recursive
fi
docker_dotnet() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp/home -e DOTNET_CLI_HOME=/tmp/home \
    -e CUE4PARSE_SKIP_NATIVE=1 -e DOTNET_NOLOGO=1 \
    -v "$work/src:/src" -v "$work/tool:/tool" -v "$work/out:/out" -v "$work/dotnet:/tmp/home" \
    -v "$paks:/paks:ro" -w /tool mcr.microsoft.com/dotnet/sdk:10.0 dotnet "$@"
}
if [[ "$1" == build ]]; then
  docker_dotnet build -c Release -o /out/bin
else
  docker_dotnet /out/bin/SquadExtract.dll "$@"
fi
