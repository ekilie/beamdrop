#!/usr/bin/env bash
# AWS CLI smoke test: the "Definition of done" from issue #147 plus sync and presign.
#
# Env: BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY
# Optional: AWS_CLI=/path/to/aws (default: aws on PATH). Works with awscli v1 (pip) and v2.
set -uo pipefail

: "${BEAMDROP_S3_ENDPOINT:?set BEAMDROP_S3_ENDPOINT}"
: "${BEAMDROP_S3_ACCESS_KEY:?set BEAMDROP_S3_ACCESS_KEY}"
: "${BEAMDROP_S3_SECRET_KEY:?set BEAMDROP_S3_SECRET_KEY}"
AWS_BIN="${AWS_CLI:-aws}"
command -v "$AWS_BIN" >/dev/null || { echo "aws CLI not found (pip install awscli, or set AWS_CLI)"; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Isolated CLI config: path-style addressing, no user profile leakage.
# signature_version: AWS CLI v1 presigns with SigV2 against custom endpoints.
cat >"$WORK/config" <<EOF
[default]
region = us-east-1
s3 =
    addressing_style = path
    signature_version = s3v4
EOF
export AWS_CONFIG_FILE="$WORK/config"
export AWS_SHARED_CREDENTIALS_FILE="$WORK/credentials-none"
export AWS_ACCESS_KEY_ID="$BEAMDROP_S3_ACCESS_KEY"
export AWS_SECRET_ACCESS_KEY="$BEAMDROP_S3_SECRET_KEY"
export AWS_DEFAULT_REGION=us-east-1
unset AWS_PROFILE AWS_SESSION_TOKEN AWS_ENDPOINT_URL AWS_ENDPOINT_URL_S3

aws() { "$AWS_BIN" --endpoint-url "$BEAMDROP_S3_ENDPOINT" "$@"; }

BUCKET="bd-awscli-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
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

echo "aws: $("$AWS_BIN" --version 2>&1)"
head -c $((20 * 1024 * 1024)) /dev/urandom >"$WORK/large-file.bin"
mkdir -p "$WORK/syncsrc/sub dir"
for i in 1 2 3; do echo "file $i" >"$WORK/syncsrc/f$i.txt"; done
echo "nested" >"$WORK/syncsrc/sub dir/n+1.txt"

# ---- Definition of done --------------------------------------------------
step "aws s3 ls" aws s3 ls
step "aws s3 mb" aws s3 mb "s3://$BUCKET"
step "aws s3 ls shows bucket" bash -c "\"$AWS_BIN\" --endpoint-url \"$BEAMDROP_S3_ENDPOINT\" s3 ls | grep -q \" $BUCKET\$\""
step "aws s3 cp upload (20MiB multipart)" aws s3 cp "$WORK/large-file.bin" "s3://$BUCKET/"
step "aws s3 cp download" aws s3 cp "s3://$BUCKET/large-file.bin" "$WORK/copy.bin"
step "download matches" cmp "$WORK/large-file.bin" "$WORK/copy.bin"
step "aws s3 ls --recursive" bash -c "\"$AWS_BIN\" --endpoint-url \"$BEAMDROP_S3_ENDPOINT\" s3 ls \"s3://$BUCKET\" --recursive | grep -q 'large-file.bin'"
step "aws s3 cp server-side copy" aws s3 cp "s3://$BUCKET/large-file.bin" "s3://$BUCKET/copy.bin"
step "copy exists (head-object)" aws s3api head-object --bucket "$BUCKET" --key copy.bin
step "aws s3 rm" aws s3 rm "s3://$BUCKET/copy.bin"

# ---- sync ------------------------------------------------------------------
step "aws s3 sync up" aws s3 sync "$WORK/syncsrc" "s3://$BUCKET/sync/"
step "aws s3 sync down" aws s3 sync "s3://$BUCKET/sync/" "$WORK/syncdst"
step "sync round trip identical" diff -r "$WORK/syncsrc" "$WORK/syncdst"
step "aws s3 sync no-op second run" bash -c "test -z \"\$(\"$AWS_BIN\" --endpoint-url \"$BEAMDROP_S3_ENDPOINT\" s3 sync \"$WORK/syncsrc\" \"s3://$BUCKET/sync/\")\""

# ---- presign ---------------------------------------------------------------
step "aws s3 presign + curl" bash -c "url=\$(\"$AWS_BIN\" --endpoint-url \"$BEAMDROP_S3_ENDPOINT\" s3 presign \"s3://$BUCKET/sync/f1.txt\" --expires-in 300) && test \"\$(curl -fsS \"\$url\")\" = 'file 1'"

# ---- cleanup ---------------------------------------------------------------
step "aws s3 rm --recursive (batch delete)" aws s3 rm "s3://$BUCKET" --recursive
step "aws s3 rb" aws s3 rb "s3://$BUCKET"

echo
echo "awscli: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
