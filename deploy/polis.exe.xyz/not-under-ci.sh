# Sourced as the first step of a script that only a person may run
# (reset.sh): under CI it stops that script before it does anything.
# GitHub Actions sets both variables in every job, on its own runners and on
# a self-hosted one alike. scripts/reset-guard.test.ts runs it.
if [ -n "${CI:-}" ] || [ -n "${GITHUB_ACTIONS:-}" ]; then
  echo "${0##*/}: refuses to run under CI (CI or GITHUB_ACTIONS is set); a person runs it by hand" >&2
  exit 1
fi
