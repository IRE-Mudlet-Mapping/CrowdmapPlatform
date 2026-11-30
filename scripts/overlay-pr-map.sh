#!/usr/bin/env bash

set -euo pipefail

head_sha="${1:?Expected the pull request head SHA}"
map_path=Map/map

git fetch --no-tags --depth=1 origin "$head_sha"
entry=$(git ls-tree "$head_sha" -- "$map_path")
if [[ "${2:-}" == --allow-missing ]]; then
  base_entry=$(git ls-tree HEAD -- "$map_path")
  if [[ -z "$entry" ]] && { [[ -z "$base_entry" ]] ||
    [[ -f "$map_path" && ! -L "$map_path" && ! -s "$map_path" ]]; }; then
    exit 0
  fi
fi

read -r mode type object _ <<< "$entry"
if [[ "$type" != blob || ( "$mode" != 100644 && "$mode" != 100755 ) ]]; then
  echo "Expected a regular map file at $map_path in $head_sha" >&2
  exit 1
fi

if [[ -L Map ]]; then
  echo "Expected Map to be a directory, but it is a symlink" >&2
  exit 1
fi

mkdir -p Map
map_input=$(mktemp Map/.pr-map.XXXXXX)
trap 'rm -f -- "$map_input"' EXIT
git cat-file blob "$object" > "$map_input"
if [[ ! -s "$map_input" ]]; then
  # Older templates committed an empty placeholder. Accept only an unchanged one.
  if [[ "$entry" == "${base_entry:-}" ]]; then
    exit 0
  fi
  echo "The pull request map is empty" >&2
  exit 1
fi
mv -T -- "$map_input" "$map_path"
