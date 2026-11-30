#!/usr/bin/env bash

set -euo pipefail

old_map="${1:-old/Map/map.json}"
current_map="${2:-current/Map/map.json}"

# Coordinate and size tuples retain axis order. Other arrays are compared as unordered collections.
normalise='
  def normalize:
    if type == "object" then
      with_entries(
        if (.key == "coordinates" or .key == "size") and (.value | type == "array")
        then .
        else .value |= normalize
        end
      )
    elif type == "array" then map(normalize) | sort
    else .
    end;
  normalize
'

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

if ! jq -e --sort-keys "$normalise" "$old_map" > "$scratch/old.json" ||
   ! jq -e --sort-keys "$normalise" "$current_map" > "$scratch/current.json"; then
  echo "An error occurred while normalizing the JSON maps" >&2
  exit 2
fi

status=0
diff -u5 --speed-large-files --label "$old_map" --label "$current_map" \
  "$scratch/old.json" "$scratch/current.json" || status=$?

if [[ "$status" -eq 0 ]]; then
  echo "No diff in JSON file"
elif [[ "$status" -gt 1 ]]; then
  echo "An error occurred while generating the JSON diff" >&2
fi

exit "$status"
