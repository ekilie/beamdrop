// Presigned URLs against a Beamdrop server using the AWS SDK v3.
//
// Presigned URLs let you share access to an object for a limited time
// without exposing the API key: the URL embeds a SigV4 signature and an
// expiry. Beamdrop supports presigned GET (download) and PUT (upload).
//
// Run: bun run presigned.ts  (or: npx tsx presigned.ts)
//
// Configuration comes from the environment — Bun auto-loads .env, so
// `cp .env.example .env` is enough. See .env.example for the variables.
import {
  BucketAlreadyOwnedByYou,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { exit, loadConfig, logStep, newS3Client } from "./client.ts";

const config = loadConfig();
const s3 = newS3Client(config);
const key = "demo/presigned-demo.txt";
const expiresIn = 15 * 60; // seconds

try {
  // 1. make sure the bucket and object exist
  logStep("setup");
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
  const content = "this file is private; the only way in is a presigned URL\n";
  await s3.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: content,
      ContentType: "text/plain; charset=utf-8",
    }),
  );
  console.log(`uploaded ${key} (${content.length} bytes)`);

  // 2. presign a GET and fetch it with a plain fetch() (no API key)
  logStep("presigned GET");
  const getCmd = new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
  });
  const getUrl = await getSignedUrl(s3, getCmd, { expiresIn });
  const res = await fetch(getUrl);
  if (!res.ok) {
    throw new Error(`presigned GET failed: ${res.status} ${res.statusText}`);
  }
  const body = await res.text();
  console.log(`URL (valid ${expiresIn}s): ${getUrl}`);
  console.log(`fetched with no credentials: status=${res.status} body=${JSON.stringify(body.trimEnd())}`);

  // 3. presign a GET with response overrides (e.g. force a download name)
  logStep("presigned GET with response overrides");
  const downloadUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ResponseContentDisposition: `attachment; filename="secret-note.txt"`,
    }),
    { expiresIn },
  );
  console.log(`browser-friendly URL: ${downloadUrl}`);

  // 4. presign a PUT and upload with a plain fetch()
  logStep("presigned PUT");
  const putKey = "demo/presigned-upload.txt";
  const uploadBody = "uploaded through a presigned PUT URL\n";
  const putUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: putKey,
      ContentType: "text/plain; charset=utf-8",
    }),
    { expiresIn },
  );
  const putRes = await fetch(putUrl, {
    method: "PUT",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    body: uploadBody,
  });
  if (!putRes.ok) {
    throw new Error(`presigned PUT failed: ${putRes.status} ${putRes.statusText}`);
  }
  console.log(`uploaded ${putKey} via presigned PUT: status=${putRes.status}`);

  // 5. verify the presigned upload landed
  const head = await s3.send(
    new HeadObjectCommand({ Bucket: config.bucket, Key: putKey }),
  );
  console.log(`verified: length=${head.ContentLength} etag=${head.ETag}`);

  // 6. optional cleanup
  if (config.cleanup) {
    logStep("cleanup (BEAMDROP_CLEANUP=true)");
    for (const k of [key, putKey]) {
      await s3.send(
        new DeleteObjectCommand({ Bucket: config.bucket, Key: k }),
      );
      console.log(`deleted ${k}`);
    }
  }

  console.log("\nexample completed successfully");
} catch (err) {
  exit(err);
}
