#!/usr/bin/env bash
# Optional page updates on a trusted, isolated LAN. No redirects or proxies.
set +x
set -euo pipefail
base=${DAQ_URL:-http://daq261.local}
file=${DAQ_ADMIN_FILE:?Set DAQ_ADMIN_FILE to a private file containing the separate maintenance token}
[[ $base =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$ && -f $file && -r $file ]] || exit 2
token=$(<"$file")
[[ $token =~ ^[A-Za-z0-9_.-]{16,63}$ ]] || exit 2
request() {
  printf 'X-Token: %s\n' "$token" | curl -q --noproxy '*' -fsS --max-time 12 -H @- "$@"
}
case ${1:-status} in
  status) opts=();;
  install) opts=(-H 'Content-Type: text/plain' --data-binary "@$(dirname "$0")/../web/index.html");;
  reset) opts=(-H 'Content-Type: application/json' --data-binary '{}');;
  *) exit 2;;
esac
url=${base%/}/api/maint
status=$(request "$url")
boot=$(jq -er 'select(.ok and .device=="daq261" and .protocol==2 and .schema==3 and .maintenance) | .boot | select(test("^[0-9a-f]{16}$"))' <<<"$status")
if ((${#opts[@]})); then
  request "$url/web?boot=$boot" "${opts[@]}" | jq -e --arg boot "$boot" 'select(.ok and .boot==$boot)'
else
  jq . <<<"$status"
fi
