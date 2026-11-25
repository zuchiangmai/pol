#!/usr/bin/env bash
set -euo pipefail

# The same lock protects laptop shipping and switches made on the machine.
exec 9>>/srv/pol-releases/.deploy.lock
flock 9
export POL_PREVIEW_LOCKED=1
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
exec node scripts/preview-job.ts "$@"
