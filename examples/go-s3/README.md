# Beamdrop S3 SDK Examples (Go, AWS SDK v2)

Standalone Go programs that talk to a Beamdrop server through its
**S3-compatible API** using the [AWS SDK for Go v2](https://aws.github.io/aws-sdk-go-v2/)
— the same SDK that runs against Amazon S3, MinIO, R2 and friends.

## Prerequisites

1. Start Beamdrop (API auth is on by default):

   ```bash
   beamdrop -dir ./storage/app
   ```

2. Create an API key in the web UI (**API keys** page) — the `BDK_...` id is
   the S3 **access key id** and the `sk_...` secret is the **secret key**.

3. Export the environment variables from `.env.example` (or copy them into a
   `.env` file next to this README — the examples load it automatically):

   ```bash
   cp .env.example .env
   ```

   | Variable | Meaning |
   | --- | --- |
   | `BEAMDROP_BASE_URL` | Beamdrop URL, e.g. `http://localhost:7777` (the S3 endpoint is the same as the web UI) |
   | `BEAMDROP_ACCESS_KEY_ID` | API key id (`BDK_...`) |
   | `BEAMDROP_SECRET_KEY` | API key secret (`sk_...`) |
   | `BEAMDROP_BUCKET` | optional; defaults to `beamdrop-go-s3-example` |
   | `BEAMDROP_CLEANUP` | `"true"` deletes the demo objects (and, in `main.go`, the bucket) at the end |

## Examples

### basic walkthrough (`go run ./examples/go-s3`)

Bucket create/reuse, `PutObject` (content type + user metadata), `HeadObject`,
`GetObject`, missing-object (`NoSuchKey`) handling, `ListObjectsV2` with a
paginator and prefix/delimiter, `CopyObject`, `ListBuckets` and batch
`DeleteObjects`.

### multipart (`go run ./examples/go-s3/multipart`)

Uploads a random 12 MiB object with `manager.Uploader` (automatic multipart,
parallel parts), downloads it back with `manager.Downloader` and verifies the
bytes, then repeats the upload with the explicit low-level flow
(`CreateMultipartUpload` → `UploadPart` → `CompleteMultipartUpload`) so you can
see the ETag form `"<md5>-<parts>"`.

### presigned URLs (`go run ./examples/go-s3/presigned`)

Generates presigned GET and PUT URLs with `s3.NewPresignClient` (15-minute
expiry), then downloads and uploads with a plain `http.Client` carrying **no
credentials**, including a URL with `ResponseContentDisposition` to force a
friendly filename in the browser.

## Notes

- All three programs configure the client the way Beamdrop requires:
  `BaseEndpoint` = your Beamdrop URL, `UsePathStyle = true` (virtual-host
  addressing is not supported), static credentials from the API key, region
  `us-east-1` (any region is accepted in the signature).
- Object size caps follow the server flags: `-max-upload-size` (default
  5000 MiB) per object and per part, `-max-storage` for the total.
- The full operation list and limits are documented in
  [`docs-site/content/docs/api/s3.mdx`](../../docs-site/content/docs/api/s3.mdx).
