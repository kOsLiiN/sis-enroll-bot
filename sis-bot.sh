#!/bin/sh
# Safe Agent WebBridge launcher for enroll-bot.js.
#
# SIS_WEBBRIDGE_PROFILE must identify the Chrome profile that owns the logged-in
# SIS tab. The launcher only selects an already-open sis-main.hku.hk tab; it
# never navigates to SIS or enters credentials.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BOT_FILE="$SCRIPT_DIR/enroll-bot.js"
ROUTER_URL=${SIS_WEBBRIDGE_URL:-http://127.0.0.1:10086}
PROFILE=${SIS_WEBBRIDGE_PROFILE:-}
SESSION=${SIS_WEBBRIDGE_SESSION:-sis-enroll}
PYTHON=${PYTHON:-python3}

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sis-enroll-bot.XXXXXX")
trap 'rm -rf -- "$TMP_DIR"' EXIT HUP INT TERM

usage() {
  cat <<'USAGE'
Usage:
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh inject
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh preflight [COURSE ...]
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh start OPEN_TIME [OPEN_TIME_SEM2]
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh status
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh result
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh logs
  SIS_WEBBRIDGE_PROFILE="Profile name" ./sis-bot.sh stop

OPEN_TIME must include a timezone, for example 2026-08-18T10:00:00+08:00.
For one round, set SIS_EXPECTED_COURSES to a non-empty comma-separated list (required):
  SIS_TERM_LABEL="2026-27 Sem 1" SIS_EXPECTED_COURSES="COMP2119,COMP2121" \
    ./sis-bot.sh start "...+08:00"
For two rounds, set non-empty SIS_TERM_LABEL_SEM1, SIS_TERM_LABEL_SEM2,
SIS_EXPECTED_COURSES_SEM1 and SIS_EXPECTED_COURSES_SEM2.
USAGE
}

die() {
  printf '%s\n' "error: $*" >&2
  exit 1
}

need_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

need_command curl
need_command "$PYTHON"

command=${1:-}
case "$command" in
  help|-h|--help|'')
    usage
    exit 0
    ;;
  inject|preflight|dryrun|start|status|result|logs|stop) ;;
  *) usage >&2; die "unknown command: $command" ;;
esac

"$PYTHON" - "$ROUTER_URL" <<'PY' || die "SIS_WEBBRIDGE_URL must be exactly a localhost HTTP origin with a valid port"
import sys
from urllib.parse import urlsplit

try:
    parsed = urlsplit(sys.argv[1])
    port = parsed.port
except ValueError:
    raise SystemExit(1)
valid = (
    parsed.scheme == "http"
    and parsed.hostname in {"127.0.0.1", "localhost"}
    and port is not None
    and parsed.username is None
    and parsed.password is None
    and parsed.path in {"", "/"}
    and not parsed.query
    and not parsed.fragment
)
raise SystemExit(0 if valid else 1)
PY
ROUTER_URL=${ROUTER_URL%/}

[ -n "$PROFILE" ] || die "set SIS_WEBBRIDGE_PROFILE to the Chrome profile that owns the logged-in SIS tab"
[ -r "$BOT_FILE" ] || die "cannot read $BOT_FILE"

json_check() {
  "$PYTHON" - "$1" <<'PY'
import json
import sys

path = sys.argv[1]
try:
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
except Exception as exc:
    print(f"invalid JSON response: {exc}", file=sys.stderr)
    raise SystemExit(1)

def find_error(value):
    if isinstance(value, dict):
        if value.get("ok") is False:
            return value.get("error") or "WebBridge returned ok:false"
        if isinstance(value.get("error"), str) and value.get("error"):
            return value["error"]
        if value.get("isError") is True:
            return value.get("message") or "WebBridge returned isError:true"
        for child in value.values():
            error = find_error(child)
            if error:
                return error
    elif isinstance(value, list):
        for child in value:
            error = find_error(child)
            if error:
                return error
    return None

error = find_error(payload)
if error:
    print(f"WebBridge error: {error}", file=sys.stderr)
    raise SystemExit(1)
PY
}

pretty_print() {
  "$PYTHON" - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
print(json.dumps(payload, ensure_ascii=False, indent=2))
PY
}

http_get() {
  output_file=$1
  path=$2
  http_code=$(curl --silent --show-error --connect-timeout 3 --max-time 10 \
    --output "$output_file" --write-out '%{http_code}' "$ROUTER_URL$path") || die "cannot reach WebBridge at $ROUTER_URL"
  case "$http_code" in
    2??) ;;
    *)
      printf '%s\n' "WebBridge GET $path returned HTTP $http_code" >&2
      [ ! -s "$output_file" ] || "$PYTHON" -c 'import sys; print(open(sys.argv[1], encoding="utf-8", errors="replace").read(), file=sys.stderr)' "$output_file"
      exit 1
      ;;
  esac
  json_check "$output_file"
}

http_command() {
  action=$1
  args_json=$2
  request_file="$TMP_DIR/request.json"
  response_file="$TMP_DIR/response.json"
  "$PYTHON" - "$request_file" "$action" "$args_json" "$SESSION" "$PROFILE" <<'PY'
import json
import sys

path, action, args_json, session, profile = sys.argv[1:]
payload = {
    "action": action,
    "args": json.loads(args_json),
    "session": session,
    "profile": profile,
}
with open(path, "w", encoding="utf-8") as handle:
    json.dump(payload, handle, ensure_ascii=False)
PY
  http_code=$(curl --silent --show-error --connect-timeout 3 --max-time 30 \
    --header 'Content-Type: application/json' --request POST \
    --data-binary "@$request_file" --output "$response_file" --write-out '%{http_code}' \
    "$ROUTER_URL/command") || die "WebBridge command failed"
  case "$http_code" in
    2??) ;;
    *)
      printf '%s\n' "WebBridge command returned HTTP $http_code" >&2
      [ ! -s "$response_file" ] || "$PYTHON" -c 'import sys; print(open(sys.argv[1], encoding="utf-8", errors="replace").read(), file=sys.stderr)' "$response_file"
      exit 1
      ;;
  esac
  json_check "$response_file"
  RESPONSE_FILE=$response_file
}

health_check() {
  status_file="$TMP_DIR/router-status.json"
  http_get "$status_file" /status
  "$PYTHON" - "$status_file" "$PROFILE" <<'PY'
import json
import sys

payload = json.load(open(sys.argv[1], encoding="utf-8"))
profile = sys.argv[2]
if payload.get("router") is not True:
    print("WebBridge profile router is not ready", file=sys.stderr)
    raise SystemExit(1)

fleet = payload.get("fleet")
entries = []
if isinstance(fleet, list):
    entries = fleet
elif isinstance(fleet, dict):
    for key in ("profiles", "daemons", "fleet"):
        if isinstance(fleet.get(key), list):
            entries = fleet[key]
            break

if not entries:
    print("WebBridge status contains no configured profiles", file=sys.stderr)
    raise SystemExit(1)

def names(item):
    return {str(item.get(key, "")) for key in ("name", "profile", "dir", "email")}
matches = [item for item in entries if profile in names(item)]
if not matches:
    print(f"profile {profile!r} was not found in WebBridge status", file=sys.stderr)
    raise SystemExit(1)
item = matches[0]
daemon = item.get("daemonUp", item.get("daemon_up", False))
extension = item.get("extensionConnected", item.get("extension_connected", item.get("connected", False)))
if daemon is not True or extension is not True:
    print(f"profile {profile!r} is not ready (daemon={daemon}, extension={extension})", file=sys.stderr)
    raise SystemExit(1)
PY
}

bind_sis_tab() {
  # chrome.tabs URL matching accepts wildcard patterns. active:true first prefers
  # the tab the user is currently viewing and then falls back to any matching tab.
  http_command find_tab '{"url":"https://sis-main.hku.hk/*","active":true}'
  "$PYTHON" - "$RESPONSE_FILE" <<'PY'
import json
import sys

payload = json.load(open(sys.argv[1], encoding="utf-8"))
matches = []
def walk(value):
    if isinstance(value, dict):
        if "success" in value or "tabId" in value:
            matches.append(value)
        for child in value.values():
            walk(child)
    elif isinstance(value, list):
        for child in value:
            walk(child)
walk(payload)
if not any(item.get("success") is True and item.get("tabId") is not None for item in matches):
    print("WebBridge did not bind an existing SIS tab", file=sys.stderr)
    raise SystemExit(1)
PY
}

evaluate_code() {
  code=$1
  args_json=$($PYTHON - "$code" <<'PY'
import json
import sys
print(json.dumps({"code": sys.argv[1]}, ensure_ascii=False))
PY
)
  http_command evaluate "$args_json"
  pretty_print "$RESPONSE_FILE"
}

build_start_code() {
  "$PYTHON" - "$1" "$2" \
    "${SIS_EXPECTED_COURSES:-}" "${SIS_EXPECTED_COURSES_SEM1:-}" "${SIS_EXPECTED_COURSES_SEM2:-}" \
    "${SIS_TERM_LABEL:-}" "${SIS_TERM_LABEL_SEM1:-}" "${SIS_TERM_LABEL_SEM2:-}" <<'PY'
import json
import sys

first, second, raw_courses, raw_sem1, raw_sem2, raw_label, raw_label_sem1, raw_label_sem2 = sys.argv[1:]
if not first:
    print("start requires OPEN_TIME", file=sys.stderr)
    raise SystemExit(2)
def courses(value):
    return [item.strip() for item in value.split(",") if item.strip()]

if second and raw_courses and not raw_sem1 and not raw_sem2:
    print("two-round start cannot share SIS_EXPECTED_COURSES; set SIS_EXPECTED_COURSES_SEM1 and SIS_EXPECTED_COURSES_SEM2", file=sys.stderr)
    raise SystemExit(2)

sem1 = courses(raw_sem1 or (raw_courses if not second else ""))
sem2 = courses(raw_sem2)
if second:
    if not sem1 or not sem2:
        print("two-round start requires non-empty SIS_EXPECTED_COURSES_SEM1 and SIS_EXPECTED_COURSES_SEM2", file=sys.stderr)
        raise SystemExit(2)
elif not sem1:
    print("start requires non-empty SIS_EXPECTED_COURSES", file=sys.stderr)
    raise SystemExit(2)
if not second and raw_sem2:
    print("SIS_EXPECTED_COURSES_SEM2 was set but no second OPEN_TIME was provided", file=sys.stderr)
    raise SystemExit(2)
if second:
    label_sem1 = raw_label_sem1.strip()
    label_sem2 = raw_label_sem2.strip()
    if not label_sem1 or not label_sem2:
        print("two-round start requires SIS_TERM_LABEL_SEM1 and SIS_TERM_LABEL_SEM2", file=sys.stderr)
        raise SystemExit(2)
    if raw_label:
        print("two-round start cannot share SIS_TERM_LABEL; use SIS_TERM_LABEL_SEM1 and SIS_TERM_LABEL_SEM2", file=sys.stderr)
        raise SystemExit(2)
else:
    label_sem1 = raw_label.strip()
    label_sem2 = ""
    if not label_sem1:
        print("start requires SIS_TERM_LABEL, for example 2026-27 Sem 1", file=sys.stderr)
        raise SystemExit(2)
    if raw_label_sem2:
        print("SIS_TERM_LABEL_SEM2 was set but no second OPEN_TIME was provided", file=sys.stderr)
        raise SystemExit(2)
round_one = {"openTime": first, "termLabel": label_sem1}
round_one["expectedCourses"] = sem1
rounds = [round_one]
if second:
    round_two = {"openTime": second, "termLabel": label_sem2}
    round_two["expectedCourses"] = sem2
    rounds.append(round_two)
config = {"rounds": rounds}
code = "window.__enrollBot ? window.__enrollBot.start(" + json.dumps(config, ensure_ascii=False, separators=(",", ":")) + ") : ({started:false,error:{code:'BOT_NOT_LOADED',message:'run inject first'}})"
print(code)
PY
}

start_code=
preflight_courses_json=
if [ "$command" = start ]; then
  [ "$#" -le 3 ] || die "start accepts at most two OPEN_TIME arguments"
  first=${2:-}
  second=${3:-}
  start_code=$(build_start_code "$first" "$second") || exit $?
fi
if [ "$command" = preflight ] || [ "$command" = dryrun ]; then
  shift
  [ "$#" -gt 0 ] || die "preflight requires at least one expected course code"
  preflight_courses_json=$($PYTHON - "$@" <<'PY'
import json
import sys
print(json.dumps(sys.argv[1:], ensure_ascii=False, separators=(",", ":")))
PY
)
fi

health_check
bind_sis_tab

case "$command" in
  inject)
    # Reading from argv would hit shell length limits; Python JSON-encodes the
    # file directly into a request body. The code itself never passes through
    # shell interpolation.
    request_file="$TMP_DIR/request.json"
    response_file="$TMP_DIR/response.json"
    "$PYTHON" - "$request_file" "$BOT_FILE" "$SESSION" "$PROFILE" <<'PY'
import json
import sys

path, bot_file, session, profile = sys.argv[1:]
with open(bot_file, encoding="utf-8") as handle:
    code = handle.read()
payload = {"action": "evaluate", "args": {"code": code}, "session": session, "profile": profile}
with open(path, "w", encoding="utf-8") as handle:
    json.dump(payload, handle, ensure_ascii=False)
PY
    http_code=$(curl --silent --show-error --connect-timeout 3 --max-time 30 \
      --header 'Content-Type: application/json' --request POST --data-binary "@$request_file" \
      --output "$response_file" --write-out '%{http_code}' "$ROUTER_URL/command") || die "WebBridge inject failed"
    case "$http_code" in 2??) ;; *) die "WebBridge inject returned HTTP $http_code" ;; esac
    json_check "$response_file"
    pretty_print "$response_file"
    ;;
  preflight|dryrun)
    evaluate_code "window.__enrollBot ? window.__enrollBot.preflight({expectedCourses:$preflight_courses_json}) : ({ok:false,error:{code:'BOT_NOT_LOADED',message:'run inject first'}})"
    ;;
  start)
    evaluate_code "$start_code"
    ;;
  status)
    evaluate_code "window.__enrollBot ? window.__enrollBot.getStatus() : ({status:'not_loaded'})"
    ;;
  result)
    evaluate_code "window.__enrollBot ? window.__enrollBot.getResult() : ({status:'not_loaded'})"
    ;;
  logs)
    evaluate_code "window.__enrollBot ? window.__enrollBot.getLogs() : []"
    ;;
  stop)
    evaluate_code "window.__enrollBot ? window.__enrollBot.stop() : ({stopped:false,reason:'not_loaded'})"
    ;;
esac
