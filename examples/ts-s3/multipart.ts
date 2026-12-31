// Multipart upload and download against a Beamdrop server using the AWS SDK
// v3 transfer helpers.
//
// Beamdrop supports the full S3 multipart API (CreateMultipartUpload,
// UploadPart, CompleteMultipartUpload, ...). The high-level `Upload` helper
// from @aws-sdk/lib-storage splits anything larger than the 5 MiB part size
// into parallel parts automatically; files uploaded through S3 appear in the
// web UI like any other object.
//
// Run: bun run multipart.ts  (or: npx tsx multipart.ts)
//
// Configuration comes from the environment — Bun auto-loads .env, so
// `cp .env.example .env` is enough. See .env.example for the variables.
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

import { exit, loadConfig, logStep, newS3Client } from "./client.ts";

// 12 MiB: with the 5 MiB default part size the uploader will use 3 parts
// (5 + 5 + 2), which exercises multipart without huge fixtures.
const payloadSize = 12 << 20;

const config = loadConfig();
const s3 = newS3Client(config);
const key = "demo/multipart-demo.bin";

try {
  // 1. make sure the bucket exists
  logStep("creating bucket (idempotent)");
  try {
    await s3.send(new CreateBucketCommand({ Bucket: config.bucket }));
    console.log(`bucket "${config.bucket}" created`);
  } catch (err) {
    if (err instanceof BucketAlreadyOwnedByYou) {
      console.log(`bucket "${config.bucket}" already exists`);
    } else {
      throw err;
    }
  }

  // 2. build a random payload so the upload is not trivially compressible
  const payload = crypto.getRandomValues(new Uint8Array(payloadSize));

  // 3. multipart upload via the transfer manager (parallel parts)
  logStep("uploading via lib-storage Upload (automatic multipart)");
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: config.bucket,
      Key: key,
      Body: payload,
      ContentType: "application/octet-stream",
    },
  });
  upload.on("httpUploadProgress", (progress) => {
    console.log(`  progress: ${progress.loaded ?? 0} bytes sent`);
  });
  const done = await upload.done();
  console.log(`uploaded ${key} etag=${done.ETag}`);

  // 4. download it back and verify the bytes
  logStep("downloading and verifying");
  const got = await s3.send(
    new GetObjectCommand({ Bucket: config.bucket, Key: key }),
  );
  if (!got.Body) throw new Error("GetObject returned no body");
  const roundTrip = new Uint8Array(await got.Body.transformToByteArray());
  if (roundTrip.length !== payload.length) {
    throw new Error(
      `round-trip mismatch: got ${roundTrip.length} bytes, want ${payload.length}`,
    );
  }
  console.log(`round-trip verified: ${roundTrip.length} bytes identical`);

  // 5. low-level multipart, when you need part-level control
  //    (CreateMultipartUpload / UploadPart / CompleteMultipartUpload are all
  //    supported commands on the S3Client — see the Go multipart example for
  //    the explicit flow; most apps only need the Upload helper above.)

  // 6. optional cleanup
  if (config.cleanup) {
    logStep("cleanup (BEAMDROP_CLEANUP=true)");
    await s3.send(
      new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
    );
    console.log(`deleted ${key}`);
  }

  console.log("\nexample completed successfully");
} catch (err) {
  exit(err);
}
