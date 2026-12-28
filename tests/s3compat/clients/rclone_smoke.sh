#!/usr/bin/env bash
# rclone smoke test using an on-the-fly remote "bd:" configured purely through env.
#
# Env: BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY
set -uo pipefail

: "${BEAMDROP_S3_ENDPOINT:?set BEAMDROP_S3_ENDPOINT}"
: "${BEAMDROP_S3_ACCESS_KEY:?set BEAMDROP_S3_ACCESS_KEY}"
: "${BEAMDROP_S3_SECRET_KEY:?set BEAMDROP_S3_SECRET_KEY}"
command -v rclone >/dev/null || { echo "rclone not found"; exit 2; }

export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_BD_TYPE=s3
export RCLONE_CONFIG_BD_PROVIDER=Other
export RCLONE_CONFIG_BD_ENV_AUTH=false
export RCLONE_CONFIG_BD_ACCESS_KEY_ID="$BEAMDROP_S3_ACCESS_KEY"
export RCLONE_CONFIG_BD_SECRET_ACCESS_KEY="$BEAMDROP_S3_SECRET_KEY"
export RCLONE_CONFIG_BD_ENDPOINT="$BEAMDROP_S3_ENDPOINT"
export RCLONE_CONFIG_BD_REGION=us-east-1
export RCLONE_CONFIG_BD_FORCE_PATH_STYLE=true

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
BUCKET="bd-rclone-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
RC=(rclone --retries 1 --low-level-retries 1 --s3-upload-cutoff 8M --s3-chunk-size 5M)

PASS=0
FAIL=0
step() {
	local name="$1"
	shift
	local out
	if out="$("$@" 2>&1)"; then
		PASS=$((PASS + 1))
		echo "PASS $name"
	else
		FAIL=$((FAIL + 1))
		echo "FAIL $name"
		echo "$out" | tail -5 | sed 's/^/     /'
	fi
}

echo "$(rclone version | head -1)"
mkdir -p "$WORK/src/deep/er" "$WORK/src/with space"
for i in $(seq 1 20); do echo "small $i" >"$WORK/src/s$i.txt"; done
echo "deep" >"$WORK/src/deep/er/d.txt"
echo "spaced" >"$WORK/src/with space/a+b ü.txt"
: >"$WORK/src/empty.txt"
head -c $((12 * 1024 * 1024)) /dev/urandom >"$WORK/src/big.bin" # multipart (cutoff 8M, 5M chunks)

step "mkdir (create bucket)" "${RC[@]}" mkdir "bd:$BUCKET"
step "lsd lists bucket" bash -c "rclone lsd bd: | grep -q ' $BUCKET\$'"
step "copy up" "${RC[@]}" copy "$WORK/src" "bd:$BUCKET/data"
step "ls" bash -c "test \"\$(rclone ls bd:$BUCKET/data | wc -l)\" -eq 24"
step "check (size+md5)" "${RC[@]}" check "$WORK/src" "bd:$BUCKET/data"
step "copy down" "${RC[@]}" copy "bd:$BUCKET/data" "$WORK/dst"
step "download identical" diff -r "$WORK/src" "$WORK/dst"
step "delete" "${RC[@]}" delete "bd:$BUCKET/data"
step "ls empty after delete" bash -c "test -z \"\$(rclone ls bd:$BUCKET)\""
step "rmdir (delete bucket)" "${RC[@]}" rmdir "bd:$BUCKET"

echo
echo "rclone: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
