#!/usr/bin/env bash

# The shared dry-run parser requires a stable version. Reserve a major above
# all publishable Tools versions so npm also accepts the implicit latest tag.
version=999999.0.0
if [[ $GITHUB_EVENT_NAME == push && ${GITHUB_REF_TYPE:-tag} == tag ]]; then
  git merge-base --is-ancestor HEAD refs/remotes/origin/main
  version=${GITHUB_REF_NAME#tools-v}
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  major=${version%%.*}
  if [[ $version == 0.0.0 || $major == 999999 || ${#major} -gt 6 ]]; then
    echo "Use a stable tools-vX.Y.Z tag above 0.0.0 and below 999999.0.0" >&2
    exit 1
  fi
fi
echo "version=$version" >> "$GITHUB_OUTPUT"
