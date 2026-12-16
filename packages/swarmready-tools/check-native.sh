set -eu
# The library barrel alone leaves unused functions unreachable. The probe
# makes scriptc reject blockers in helpers before a tool starts using them.
for entry in src/cli.ts src/shared/index.ts native-probe.ts; do
  if ! report=$(scriptc coverage "$entry" --node-islands off --fail-on divergences 2>&1); then
    printf '%s\n' "$report" >&2
    exit 1
  fi
done
