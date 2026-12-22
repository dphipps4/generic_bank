#!/bin/sh
# Makes the secret files AegisForge reads, each a random value, into its secrets volume. A file
# that is already there is kept, so running this again changes nothing.
#
# Mode 0444 on purpose, on a laptop: the services that read them run as different users, and the
# volume is mounted only into AegisForge's containers, read-only.
set -eu
dir=${AEGIS_SECRETS_DIR:-/run/aegisforge}
umask 022
random() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
made=0
for name in tune-db-password intake-db-password wazuh-enroll-password crowdsec-agent-password \
            intake-token rules-token hook-secret; do
  if [ ! -s "$dir/$name" ]; then random > "$dir/$name"; made=$((made + 1)); fi
done
# AegisForge's two logins, each a connection string in a file of its own.
for name in tune-db intake-db; do [ ! -e "$dir/$name" ] || chmod u+w "$dir/$name"; done
printf 'postgresql://svc_tune:%s@postgres:5432/aegis\n'   "$(cat "$dir/tune-db-password")"   > "$dir/tune-db"
printf 'postgresql://svc_intake:%s@postgres:5432/aegis\n' "$(cat "$dir/intake-db-password")" > "$dir/intake-db"
chmod 0444 "$dir"/*
echo "secrets: $made made, $(ls "$dir" | wc -l | tr -d ' ') files in the volume. Their values are never printed."
