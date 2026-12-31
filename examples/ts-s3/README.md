# Beamdrop S3 SDK Examples (TypeScript, AWS SDK v3)

TypeScript programs that talk to a Beamdrop server through its
**S3-compatible API** using the official
[AWS SDK for JavaScript v3](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/)
— the same SDK that runs against Amazon S3, MinIO, R2 and friends.

## Prerequisites

1. Start Beamdrop (API auth is on by default):

   ```bash
   beamdrop -dir ./storage/app
   ```

2. Create an API key in the web UI (**API keys** page) — the `BDK_...` id is
   the S3 **access key id** and the `sk_...` secret is the **secret key**.

3. Install dependencies and configure:

   ```bash
   bun install
   cp .env.example .env   # Bun auto-loads .env
   ```

   | Variable | Meaning |
   | --- | --- |
   | `BEAMDROP_BASE_URL` | Beamdrop URL, e.g. `http://localhost:7777` (the S3 endpoint is the same as the web UI) |
   | `BEAMDROP_ACCESS_KEY_ID` | API key id (`BDK_...`) |
   | `BEAMDROP_SECRET_KEY` | API key secret (`sk_...`) |
   | `BEAMDROP_BUCKET` | optional; defaults to `beamdrop-ts-s3-example` |
   | `BEAMDROP_CLEANUP` | `"true"` deletes the demo objects (and, in `index.ts`, the bucket) at the end |

   With Node instead of Bun, run the scripts with `npx tsx index.ts` and
   export the variables in your shell (`set -a; source .env; set +a`).

## Examples

### basic walkthrough (`bun run start`)

Bucket create/reuse, `PutObject` (content type + user metadata), `HeadObject`,
`GetObject`, missing-object handling (`NoSuchKey` / `NotFound` classes),
`ListObjectsV2` with prefix/delimiter, `CopyObject`, `ListBuckets` and
`DeleteObject`.

### multipart (`bun run multipart`)

Uploads a random 12 MiB object with the `Upload` helper from
`@aws-sdk/lib-storage` (automatic multipart, parallel parts, progress
events), then downloads it back and verifies the bytes.

### presigned URLs (`bun run presigned`)

Generates presigned GET and PUT URLs with `@aws-sdk/s3-request-presigner`
(15-minute expiry), then downloads and uploads with plain `fetch()` carrying
**no credentials**, including a URL with `ResponseContentDisposition` to
force a friendly filename in the browser.

## Notes

- All programs configure the client the way Beamdrop requires:
  `endpoint` = your Beamdrop URL, `forcePathStyle: true` (virtual-host
  addressing is not supported), static credentials from the API key, region
  `us-east-1` (any region is accepted in the signature).
- Object size caps follow the server flags: `-max-upload-size` (default
  5000 MiB) per object and per part, `-max-storage` for the total.
- The full operation list and limits are documented in
  [`docs-site/content/docs/api/s3.mdx`](../../docs-site/content/docs/api/s3.mdx).
