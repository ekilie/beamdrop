# S3 compatibility suite

Black-box tests that check Beamdrop's S3 gateway against real S3 clients
(issue #147). They only talk HTTP to a running `beam` binary. This directory
is its own Go module, so the main `go.mod` doesn't pull in the AWS SDK.

## Go suite (aws-sdk-go-v2)

```bash
make s3compat                         # or: cd tests/s3compat && go test -count=1 ./...
go test -count=1 -run 'TestListing' ./...   # one test
```

`TestMain` does the following:

1. builds `./cmd/beam` into a temp dir (set `BEAMDROP_BIN` to skip this). If
   `static/frontend/dist` is missing it writes a placeholder `index.html`.
2. starts it with `-dir <tmp>/shared -db-path <tmp>/db/beamdrop.db -port <free> -rate-limit 0`.
3. waits until `GET /health/ready` returns 200.
4. creates an API key with `POST /api/v1/keys {"name": ...}`. No `-p`
   password is set, so the session middleware lets the request through, and
   CSRF exempts requests that carry no session cookie. The tests create extra
   keys the same way (`"permissions":"read"`, `"bucketScope":"<bucket>"`).

To test a server that is already running:

```bash
BEAMDROP_S3_ENDPOINT=http://127.0.0.1:8080 \
BEAMDROP_S3_ACCESS_KEY=... BEAMDROP_S3_SECRET_KEY=... make s3compat
```

When the suite targets an external server, permission tests are skipped if
the key API isn't reachable (for example, when the server has a password),
and the restart test is always skipped. Set `BEAMDROP_S3_KEEP_TMP=1` to keep
the temp dir and `beam.log`.

Client settings: path-style addressing, region `us-east-1`, and the SDK's
default checksum behaviour (CRC32) left on on purpose.

## Other clients (`clients/`)

Each script runs on its own. It reads `BEAMDROP_S3_ENDPOINT`,
`BEAMDROP_S3_ACCESS_KEY` and `BEAMDROP_S3_SECRET_KEY`, creates a uniquely named
bucket, removes it again, and exits non-zero if any check fails.

| Script | Needs |
|---|---|
| `boto3_test.py` | `pip install boto3` (run it with `PYTHON=venv/bin/python`) |
| `awscli_smoke.sh` | AWS CLI v1 (`pip install awscli`) or v2; set `AWS_CLI=` to choose a binary |
| `js_sdk_test.mjs` | `cd clients && npm install` |
| `rclone_smoke.sh` | `rclone`; the remote is configured through `RCLONE_CONFIG_BD_*` env vars |
| `run_all.sh` | Starts beam (or uses the env vars above), runs everything, prints a matrix. `ONLY="go boto3"` runs a subset |

```bash
python3 -m venv /tmp/s3venv && /tmp/s3venv/bin/pip install boto3 awscli
(cd tests/s3compat/clients && npm install)
PYTHON=/tmp/s3venv/bin/python AWS_CLI=/tmp/s3venv/bin/aws make s3compat-all
```

## What the gateway must satisfy

- Requests signed with SigV4 (header or query) on the web port are handled as
  S3, using path-style URLs (`/bucket/key`).
- Credentials come from the `api_keys` table: the access key ID plus its
  decrypted secret. `read` allows GET/HEAD and `write` allows PUT/POST/DELETE.
  A `bucketScope` key may only touch its own bucket, and ListBuckets shows it
  only that bucket.
- Errors use S3 XML (`<Error><Code>…`) with the S3 code names and an
  `x-amz-request-id` header.
- `GetBucketLocation` returns an empty constraint (us-east-1).
- Keys are arbitrary UTF-8. Only unsafe keys are rejected with a 4xx: `.`/`..`
  segments, a leading `/`, or empty segments. Listing is in UTF-8 byte order.
- Not covered, because a black box can't observe it: clean-up of abandoned
  multipart uploads (it runs after 7 days).
