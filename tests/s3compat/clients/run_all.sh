#!/usr/bin/env bash
# Runs every S3 client suite against one Beamdrop instance and prints a matrix.
#
# Without BEAMDROP_S3_ENDPOINT it builds beam from the repo root, starts it on a free
# port with a temp dir/DB, and creates an API key through POST /api/v1/keys.
# With BEAMDROP_S3_ENDPOINT/ACCESS_KEY/SECRET_KEY set it uses that server.
#
# Optional env:
#   PYTHON=/path/to/python   interpreter with boto3 (default: python3)
#   AWS_CLI=/path/to/aws     AWS CLI v1 or v2 (default: aws)
#   ONLY="go boto3"          subset of: go boto3 awscli js rclone
#   BEAMDROP_BIN=/path/beam  prebuilt binary
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUITE="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$SUITE/../.." && pwd)"
PYTHON="${PYTHON:-python3}"
ONLY="${ONLY:-go boto3 awscli js rclone}"
LOGDIR="$(mktemp -d -t beamdrop-s3compat-logs-XXXXXX)"
BEAM_PID=""

cleanup() {
	if [ -n "$BEAM_PID" ]; then
		kill "$BEAM_PID" 2>/dev/null
		wait "$BEAM_PID" 2>/dev/null
	fi
	[ -n "${TMPROOT:-}" ] && rm -rf "$TMPROOT"
}
trap cleanup EXIT

if [ -z "${BEAMDROP_S3_ENDPOINT:-}" ]; then
	TMPROOT="$(mktemp -d -t beamdrop-s3compat-XXXXXX)"
	BIN="${BEAMDROP_BIN:-$TMPROOT/beam}"
	if [ -z "${BEAMDROP_BIN:-}" ]; then
		if [ ! -f "$ROOT/static/frontend/dist/index.html" ]; then
			echo "static/frontend/dist missing; writing placeholder (make build-ui for the real UI)"
			mkdir -p "$ROOT/static/frontend/dist"
			echo '<!doctype html><title>beamdrop</title><p>UI not built (s3compat placeholder)</p>' >"$ROOT/static/frontend/dist/index.html"
		fi
		echo "building beam..."
		(cd "$ROOT" && go build -o "$BIN" ./cmd/beam) || { echo "build failed"; exit 2; }
	fi
	PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
	mkdir -p "$TMPROOT/shared" "$TMPROOT/db"
	env -u BEAMDROP_PASSWORD -u BEAMDROP_DIR -u BEAMDROP_PORT \
		"$BIN" -dir "$TMPROOT/shared" -db-path "$TMPROOT/db/beamdrop.db" -port "$PORT" -rate-limit 0 -log-level warn \
		>"$LOGDIR/beam.log" 2>&1 &
	BEAM_PID=$!
	export BEAMDROP_S3_ENDPOINT="http://127.0.0.1:$PORT"
	for _ in $(seq 1 150); do
		curl -fsS "$BEAMDROP_S3_ENDPOINT/health/ready" >/dev/null 2>&1 && break
		sleep 0.2
	done
	curl -fsS "$BEAMDROP_S3_ENDPOINT/health/ready" >/dev/null || { echo "beam did not become ready"; tail -20 "$LOGDIR/beam.log"; exit 2; }
	# No -p password: session auth is off and CSRF exempts cookie-less requests.
	KEY_JSON="$(curl -fsS -X POST -H 'Content-Type: application/json' -d '{"name":"s3compat-run-all"}' "$BEAMDROP_S3_ENDPOINT/api/v1/keys")" ||
		{ echo "creating API key failed"; exit 2; }
	export BEAMDROP_S3_ACCESS_KEY="$(printf '%s' "$KEY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["accessKeyId"])')"
	export BEAMDROP_S3_SECRET_KEY="$(printf '%s' "$KEY_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["secretKey"])')"
	echo "beam running at $BEAMDROP_S3_ENDPOINT (pid $BEAM_PID)"
fi
: "${BEAMDROP_S3_ACCESS_KEY:?set BEAMDROP_S3_ACCESS_KEY}"
: "${BEAMDROP_S3_SECRET_KEY:?set BEAMDROP_S3_SECRET_KEY}"

declare -A RESULT
ORDER=()
run() {
	local name="$1"
	shift
	ORDER+=("$name")
	case " $ONLY " in *" $name "*) ;; *)
		RESULT[$name]="SKIP (not selected)"
		return
		;;
	esac
	echo
	echo "===== $name ====="
	if "$@" 2>&1 | tee "$LOGDIR/$name.log"; then
		RESULT[$name]="PASS"
	else
		local summary
		summary="$(grep -E '^(FAIL|---[[:space:]]FAIL)' "$LOGDIR/$name.log" | wc -l | tr -d ' ')"
		RESULT[$name]="FAIL ($summary failing checks)"
	fi
}
skip() { ORDER+=("$1"); RESULT[$1]="SKIP ($2)"; }

run go bash -c "cd '$SUITE' && go test -count=1 -timeout 20m ./..."

if "$PYTHON" -c 'import boto3' 2>/dev/null; then
	run boto3 "$PYTHON" "$HERE/boto3_test.py"
else
	skip boto3 "boto3 not importable by $PYTHON"
fi

if command -v "${AWS_CLI:-aws}" >/dev/null 2>&1; then
	run awscli bash "$HERE/awscli_smoke.sh"
else
	skip awscli "aws CLI not found"
fi

if [ -d "$HERE/node_modules/@aws-sdk/client-s3" ]; then
	run js node "$HERE/js_sdk_test.mjs"
else
	skip js "run npm install in $HERE"
fi

if command -v rclone >/dev/null 2>&1; then
	run rclone bash "$HERE/rclone_smoke.sh"
else
	skip rclone "rclone not found"
fi

echo
echo "================ S3 compatibility matrix ================"
printf '%-10s %s\n' CLIENT RESULT
rc=0
for n in "${ORDER[@]}"; do
	printf '%-10s %s\n' "$n" "${RESULT[$n]}"
	case "${RESULT[$n]}" in FAIL*) rc=1 ;; esac
done
echo "logs: $LOGDIR"
exit $rc
