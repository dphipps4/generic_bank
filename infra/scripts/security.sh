#!/usr/bin/env bash
# just security up | down | status | attack
#
# AegisForge beside Generic Bank, as a second compose project (infra/aegisforge/compose.yaml).
# Nothing here changes what `just up` starts.
source "$(dirname "$0")/lib.sh"

action="${1:-status}"
project="${GB_PROJECT:?run this through just}-security"
read -r -a bank <<< "${GB_COMPOSE:?run this through just}"

# Paths and names that depend on where this checkout is. The rest is infra/aegisforge/aegisforge.env.
export AEGIS_CONFIG="$ROOT/infra/aegisforge/settings"
export AEGIS_WATCHED_ETC="$ROOT/.run/aegisforge/watched"
export AEGIS_DB_NETWORK="$project-db"
# The banks write their web access logs here (infra/compose/compose.yaml), and CrowdSec's agent reads
# every *.access in the folder as nginx logs (infra/aegisforge/settings/rules/crowdsec/acquis).
export AEGIS_WEB_LOGS="$ROOT/.run/bank-logs"
security=(docker compose -f infra/aegisforge/compose.yaml -p "$project")
detectors=(--profile host --profile edge --profile core)
# Every container AegisForge starts has a fixed name, so one machine runs one AegisForge at a time.
names=(aegis-falco aegis-falcosidekick aegis-wazuh-agent aegis-crowdsec-agent aegis-wazuh-manager aegis-crowdsec aegis-intake)

running() { [[ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" == "true" ]]; }
ours() { [[ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$1" 2>/dev/null)" == "$project" ]]; }

# Fails, saying so, unless every detector of THIS checkout is running.
require_up() {
  local missing=()
  for name in "${names[@]}"; do running "$name" && ours "$name" || missing+=("$name"); done
  [[ ${#missing[@]} -eq 0 ]] || die "AegisForge is not running here (${missing[*]}), so nothing would be detected. Start it: just security up"
}

postgres_id() { "${bank[@]}" ps -q postgres 2>/dev/null | head -n 1; }

up() {
  need docker "Install Docker Desktop."
  for name in "${names[@]}"; do
    if running "$name" && ! ours "$name"; then
      die "another AegisForge is running on this machine ($name belongs to $(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$name")). Stop that one first."
    fi
  done

  # The include is fetched here, first, so that a version that is not published yet (or no network)
  # is said in one line before anything is started.
  "${security[@]}" config --quiet 2>/dev/null \
    || die "AegisForge could not be read at the version infra/aegisforge/compose.yaml includes (not published yet, or no network). Nothing was started. To use a checkout of AegisForge, see infra/aegisforge/README.md."

  info "Generic Bank's Postgres (AegisForge keeps its tables in a database of its own there)"
  [[ -f .run/env/postgres.env ]] || just env
  "${bank[@]}" up -d --wait postgres
  local pg; pg="$(postgres_id)"; [[ -n "$pg" ]] || die "Postgres did not start"

  info "Secrets and tables"
  mkdir -p .run/aegisforge/watched .run/bank-logs
  "${security[@]}" --profile setup run --rm secrets
  # The tables as this version's tuning image prints them: no checkout of AegisForge is needed.
  "${security[@]}" --profile tune run --rm --no-deps -T tune schema > .run/aegisforge/schema.sql.new
  grep -qi 'create table' .run/aegisforge/schema.sql.new || die "the tuning image printed no tables"
  mv .run/aegisforge/schema.sql.new .run/aegisforge/schema.sql
  # Postgres joins AegisForge's network under the name the connection strings use. Done here, at
  # run time, so that Generic Bank's own compose file says nothing about AegisForge.
  docker network inspect "$AEGIS_DB_NETWORK" >/dev/null 2>&1 || "${security[@]}" --profile setup create setup >/dev/null
  docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' "$AEGIS_DB_NETWORK" | grep -qw "$(docker inspect -f '{{.Name}}' "$pg" | tr -d /)" \
    || docker network connect --alias postgres "$AEGIS_DB_NETWORK" "$pg"
  "${security[@]}" --profile setup run --rm setup

  info "The detectors: Falco, Wazuh, CrowdSec, and the intake that tells a person"
  "${security[@]}" "${detectors[@]}" up -d --wait --wait-timeout 600

  info "The tuning run: every lesson in infra/aegisforge/settings/ proved, then installed"
  # The detectors test each rule themselves, so they must be answering first.
  local tries=60
  until docker exec aegis-wazuh-manager test -s /var/ossec/logs/ossec.log 2>/dev/null || (( --tries == 0 )); do sleep 3; done
  local out="" attempt
  for attempt in 1 2 3; do
    out="$("${security[@]}" --profile tune run --rm -T tune 2>&1)" || true
    grep -qE 'run [0-9a-f-]{36}: installed' <<< "$out" && break
    sleep 20
  done
  echo "$out" | tail -n 4
  grep -qE 'run [0-9a-f-]{36}: installed' <<< "$out" || die "the tuning run did not install; the detectors run with the lessons they had"
  ok "AegisForge is watching this machine's containers. Prove it: just security attack"
}

down() {
  local pg; pg="$(postgres_id)"
  # Postgres leaves AegisForge's network first, or the network could not be removed.
  [[ -z "$pg" ]] || docker network disconnect "$AEGIS_DB_NETWORK" "$pg" 2>/dev/null || true
  AEGISFORGE_QUIET=1 "${security[@]}" --profile '*' down --remove-orphans
  ok "AegisForge is stopped. What it recorded is kept (its volumes, and the database aegis)."
}

status() {
  "${security[@]}" --profile '*' ps --format 'table {{.Service}}\t{{.Status}}'
  local up=() name
  for name in "${names[@]}"; do running "$name" && ours "$name" && up+=("$name"); done
  if [[ ${#up[@]} -gt 0 ]]; then docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}' "${up[@]}"; fi
  [[ ${#up[@]} -eq ${#names[@]} ]] || die "AegisForge is not running here (${#up[@]} of ${#names[@]} detectors). Start it: just security up"
}

# Proves the detectors answer for OUR containers: does what an intruder with a shell in a bank
# would do first, and fails unless the alarm arrives. With AegisForge down it says so and fails.
attack() {
  require_up
  local target; target="$("${bank[@]}" ps -q bank-generic 2>/dev/null | head -n 1)"
  [[ -n "$target" ]] || die "the bank is not running, so there is nothing to attack. Start it: just up"
  local name; name="$(docker inspect -f '{{.Name}}' "$target" | tr -d /)"
  local events=/var/log/aegisforge/falco.json
  local before; before="$(docker exec aegis-falco sh -c "wc -l < $events" 2>/dev/null || echo 0)"
  local since; since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  info "A shell in $name reads the password file"
  docker exec -u 0 "$target" sh -c 'cat /etc/shadow > /dev/null'

  local waited=0 seen="" took=""
  while (( waited < ${GB_SECURITY_WAIT:-60} )); do
    seen="$(docker exec aegis-falco sh -c "tail -n +$((before + 1)) $events" 2>/dev/null \
      | grep -F "\"container.name\":\"$name\"" | grep -F '"rule":"Read sensitive file untrusted"' | head -n 1 || true)"
    # Intake's own record of it, in its table, naming this container (its log line names no container).
    took="$("${bank[@]}" exec -T postgres psql -U postgres -d aegis -tAc "select 'alert ' || id || ', level ' || level || ', ' || state from aegis.alert where at >= '$since' and detector = 'falco' and raw::text like '%$name%' order by at limit 1" 2>/dev/null || true)"
    [[ -n "$seen" && -n "$took" ]] && break
    sleep 2; waited=$((waited + 2))
  done
  [[ -n "$seen" ]] || die "FAILED: Falco raised no alarm for $name within ${waited} s. A shell in a bank went unseen."
  ok "Falco raised it within ${waited} s: Read sensitive file untrusted, in $name"
  [[ -n "$took" ]] || die "FAILED: Falco saw it, and intake never took the alarm, so nobody could be told."
  ok "intake took it: $took"
  if docker logs --since "$since" aegis-intake 2>&1 | grep -q 'channel .*: off'; then
    warn "no channel is on, so it was recorded and NOBODY was told (AegisForge's docs/channels.md turns one on)"
  fi
  ok "PASSED: a shell in a bank container is seen."
  burst "$target"
}

# The second half: a burst of wrong passwords at the bank's sign-in page, from an address of its
# own, must end in a CrowdSec ban. The banks write a web log in .run/bank-logs (the agent reads it),
# and the burst's address is the documentation address 203.0.113.50, passed as X-Forwarded-For
# because through Docker Desktop every client looks like the gateway, a private address that
# CrowdSec never bans. The operator is teller0388, which the simulator seeds as locked: wrong
# passwords change nothing for it. Form field names are random per page (a keyed hash of the page's
# nonce cookie), so they are worked out the way the bank does it.
burst() {
  local target="$1" attacker=203.0.113.50 tries=12
  local hostport; hostport="$(docker port "$target" 8081/tcp 2>/dev/null | head -n 1)"
  [[ -n "$hostport" ]] || die "the bank publishes no port 8081, so nothing can be sent to its sign-in page"
  local url="http://127.0.0.1:${hostport##*:}/corelink/signin"
  # The attacker's earlier ban, from a run before this one, must not make this one pass.
  docker exec aegis-crowdsec cscli decisions delete --ip "$attacker" >/dev/null 2>&1 || true

  local nonce; nonce="$(curl -fsS -D - -o /dev/null "$url" | tr -d '\r' | sed -n 's/^[Ss]et-[Cc]ookie: CLFORM=\([^;]*\).*/\1/p' | head -n 1)"
  [[ -n "$nonce" ]] || die "the bank's sign-in page set no form cookie"
  local field_operator field_password
  field_operator="f$(printf %s operator | openssl dgst -sha256 -hmac "$nonce" -hex | awk '{print $NF}' | cut -c1-8)"
  field_password="f$(printf %s password | openssl dgst -sha256 -hmac "$nonce" -hex | awk '{print $NF}' | cut -c1-8)"

  info "$tries wrong passwords at $url, from $attacker, for the locked operator teller0388"
  local i code
  for ((i = 1; i <= tries; i++)); do
    code="$(curl -s -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: $attacker" -b "CLFORM=$nonce" \
      --data-urlencode "$field_operator=teller0388" --data-urlencode "$field_password=made-up-wrong-password-$i" "$url")"
    [[ "$code" == 200 || "$code" == 503 ]] || warn "attempt $i answered $code"
  done

  local waited=0 line=""
  while (( waited < ${GB_SECURITY_WAIT:-60} )); do
    line="$(docker exec aegis-crowdsec cscli decisions list --ip "$attacker" -o raw 2>/dev/null | grep -F "$attacker" | head -n 1 || true)"
    [[ -n "$line" ]] && break
    sleep 2; waited=$((waited + 2))
  done
  [[ -n "$line" ]] || die "FAILED: $tries wrong passwords from $attacker ended in no CrowdSec ban within ${waited} s (is a bank writing .run/bank-logs/*.access, and is the agent reading it? docker exec aegis-crowdsec-agent cscli metrics)"
  ok "CrowdSec banned $attacker within ${waited} s: $line"
  docker exec aegis-crowdsec cscli decisions delete --ip "$attacker" >/dev/null 2>&1 || true
  ok "PASSED: a burst of wrong passwords at a bank's sign-in page ends in a ban. (Cleared: the test address was not left banned.)"
}

case "$action" in
  up) up ;;
  down) down ;;
  status) status ;;
  attack) attack ;;
  *) die "unknown: just security $action (up, down, status, attack)" ;;
esac
