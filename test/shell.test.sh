#!/bin/sh

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sis-enroll-shell-test.XXXXXX")
LOG_FILE="$TMP_DIR/commands.jsonl"
REAL_PYTHON=$(command -v python3)

cleanup() {
  rm -rf -- "$TMP_DIR"
}
trap cleanup EXIT HUP INT TERM

run_bot() {
  env \
    -u SIS_EXPECTED_COURSES \
    -u SIS_EXPECTED_COURSES_SEM1 \
    -u SIS_EXPECTED_COURSES_SEM2 \
    -u SIS_TERM_LABEL \
    -u SIS_TERM_LABEL_SEM1 \
    -u SIS_TERM_LABEL_SEM2 \
    PATH="$ROOT/test/fake-bin:$PATH" \
    PYTHON="$REAL_PYTHON" \
    FAKE_WEBBRIDGE_LOG="$LOG_FILE" \
    SIS_WEBBRIDGE_PROFILE='Test Profile' \
    SIS_WEBBRIDGE_URL='http://127.0.0.1:32123' \
    "$@"
}

run_bot "$ROOT/sis-bot.sh" status >"$TMP_DIR/status.out"
run_bot SIS_TERM_LABEL='2026-27 Sem 1' SIS_EXPECTED_COURSES='COMP2119,课程"quoted' \
  "$ROOT/sis-bot.sh" start '2026-08-18T10:00:00+08:00' >"$TMP_DIR/start.out"
run_bot "$ROOT/sis-bot.sh" preflight COMP2119 '课程"quoted' >"$TMP_DIR/preflight.out"
run_bot "$ROOT/sis-bot.sh" inject >"$TMP_DIR/inject.out"

"$REAL_PYTHON" - "$LOG_FILE" "$ROOT/enroll-bot.js" <<'PY'
import json
import sys

log_path, bot_path = sys.argv[1:]
commands = [json.loads(line) for line in open(log_path, encoding="utf-8") if line.strip()]
assert len(commands) == 8, commands
for index in range(0, len(commands), 2):
    bind = commands[index]
    assert bind["action"] == "find_tab", bind
    assert bind["profile"] == "Test Profile", bind
    assert bind["session"] == "sis-enroll", bind
    assert bind["args"] == {"url": "https://sis-main.hku.hk/*", "active": True}, bind

status, start, preflight, inject = [commands[index + 1] for index in range(0, 8, 2)]
assert "getStatus()" in status["args"]["code"]
assert "2026-08-18T10:00:00+08:00" in start["args"]["code"]
assert "2026-27 Sem 1" in start["args"]["code"]
assert "课程\\\"quoted" in start["args"]["code"]
assert "课程\\\"quoted" in preflight["args"]["code"]
expected_source = open(bot_path, encoding="utf-8").read()
assert inject["args"]["code"] == expected_source
PY

if PATH="$ROOT/test/fake-bin:$PATH" PYTHON="$REAL_PYTHON" FAKE_WEBBRIDGE_LOG="$LOG_FILE" \
  SIS_WEBBRIDGE_URL='http://127.0.0.1:32123' "$ROOT/sis-bot.sh" status >"$TMP_DIR/no-profile.out" 2>&1; then
  printf '%s\n' 'status unexpectedly accepted a missing profile' >&2
  exit 1
fi
grep -q 'SIS_WEBBRIDGE_PROFILE' "$TMP_DIR/no-profile.out"

if PATH="$ROOT/test/fake-bin:$PATH" PYTHON="$REAL_PYTHON" FAKE_WEBBRIDGE_LOG="$LOG_FILE" \
  FAKE_WEBBRIDGE_HTTP_STATUS=503 SIS_WEBBRIDGE_PROFILE='Test Profile' \
  SIS_WEBBRIDGE_URL='http://127.0.0.1:32123' "$ROOT/sis-bot.sh" status >"$TMP_DIR/http-error.out" 2>&1; then
  printf '%s\n' 'status unexpectedly accepted an HTTP error' >&2
  exit 1
fi
grep -q 'HTTP 503' "$TMP_DIR/http-error.out"

before_lines=$(wc -l <"$LOG_FILE")
if run_bot SIS_TERM_LABEL='2026-27 Sem 1' "$ROOT/sis-bot.sh" start \
  '2026-08-18T10:00:00+08:00' >"$TMP_DIR/no-courses.out" 2>&1; then
  printf '%s\n' 'start unexpectedly accepted a missing course list' >&2
  exit 1
fi
grep -q 'SIS_EXPECTED_COURSES' "$TMP_DIR/no-courses.out"
after_lines=$(wc -l <"$LOG_FILE")
[ "$before_lines" -eq "$after_lines" ] || {
  printf '%s\n' 'invalid start unexpectedly contacted WebBridge' >&2
  exit 1
}

if run_bot "$ROOT/sis-bot.sh" preflight >"$TMP_DIR/no-preflight-courses.out" 2>&1; then
  printf '%s\n' 'preflight unexpectedly accepted a missing course list' >&2
  exit 1
fi
grep -q 'expected course' "$TMP_DIR/no-preflight-courses.out"
after_lines=$(wc -l <"$LOG_FILE")
[ "$before_lines" -eq "$after_lines" ] || {
  printf '%s\n' 'invalid preflight unexpectedly contacted WebBridge' >&2
  exit 1
}

if run_bot SIS_EXPECTED_COURSES='COMP2119' "$ROOT/sis-bot.sh" start \
  '2026-08-18T10:00:00+08:00' >"$TMP_DIR/no-term-label.out" 2>&1; then
  printf '%s\n' 'start unexpectedly accepted a missing term label' >&2
  exit 1
fi
grep -q 'SIS_TERM_LABEL' "$TMP_DIR/no-term-label.out"

if run_bot SIS_TERM_LABEL_SEM1='2026-27 Sem 1' SIS_TERM_LABEL_SEM2='2026-27 Sem 2' \
  SIS_EXPECTED_COURSES_SEM1='COMP2119' "$ROOT/sis-bot.sh" start \
  '2026-08-18T10:00:00+08:00' '2026-08-18T10:10:00+08:00' >"$TMP_DIR/missing-sem2.out" 2>&1; then
  printf '%s\n' 'two-round start unexpectedly accepted a missing Sem 2 course list' >&2
  exit 1
fi
grep -q 'SIS_EXPECTED_COURSES_SEM2' "$TMP_DIR/missing-sem2.out"

printf '%s\n' 'ok - shell launcher health/profile/tab/JSON/inject integration'
