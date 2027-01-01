#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C
die() { printf '%s\n' "$1" >&2; exit 1; }

# Validate the entire batch before opening a port. No setup or maintenance commands.
(( $# )) || die 'Expected an acquisition command'
for cmd in "$@"; do
  [[ $cmd != *$'\n'* && $cmd != *$'\r'* && ${#cmd} -le 850 ]] || die 'Invalid command length or line break'
  case "$cmd" in
    ping|status|config|sample|sample\ \{*\}|run\ \{*\}|result) ;;
    *) [[ $cmd =~ ^(stop|result)\ [1-9][0-9]{0,2}$ || $cmd =~ ^(raw|block)\ [1-9][0-9]{0,2}\ [0-9]{1,6}$ ]] || die 'Unknown acquisition command' ;;
  esac
done
[[ ${DAQ_PORT:-} == /dev/* ]] || die 'Set DAQ_PORT explicitly, preferably /dev/serial/by-id/...'
port=$(realpath -e -- "$DAQ_PORT") || die 'USB port not found'
[[ $port =~ ^/dev/tty(ACM|USB)[0-9]+$ && -c $port && -w $port && -r $port ]] || die 'Expected a readable and writable USB serial port'
if [[ -n ${DAQ_SERIAL:-} ]]; then
  serial=$(udevadm info -q property -n "$port" | awk -F= '/^ID_SERIAL_SHORT=/{print $2}')
  [[ $serial == "$DAQ_SERIAL" ]] || die 'USB serial number mismatch'
fi

exec 3<>"$port"
flock -n 3 || die 'Serial port busy'
stty 115200 raw -echo -hupcl <&3
deadline=$((SECONDS + 2))
while IFS= read -r -t 0.1 line <&3; do
  (( SECONDS < deadline )) || die 'Unexpected serial traffic'
done
exchange() {
  printf '%s\n' "$1" >&3
  deadline=$((SECONDS + 6))
  while IFS= read -r -t 5 line <&3; do
    if [[ $line == '{'* ]]; then line=${line%$'\r'}; return; fi
    (( SECONDS < deadline )) || break
  done
  die 'No JSON reply. Check the port and board status'
}
# Recheck identity and boot on every open, including after a USB reconnect.
exchange ping
[[ $line == *'"ok":true'* && $line == *'"device":"daq261"'* && $line == *'"protocol":2,'* && $line == *'"schema":3,'* ]] || die 'Unexpected USB device or protocol'
[[ $line =~ \"boot\":\"([a-f0-9]{16})\" ]] || die 'Missing boot ID'
[[ -z ${DAQ_BOOT:-} || $DAQ_BOOT == "${BASH_REMATCH[1]}" ]] || die 'Boot ID changed'
ping=$line
for cmd in "$@"; do
  if [[ $cmd == ping ]]; then line=$ping; else exchange "$cmd"; fi
  printf '%s\n' "$line"
done
