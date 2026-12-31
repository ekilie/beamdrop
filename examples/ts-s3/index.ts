// Basic S3 walkthrough against a Beamdrop server using the AWS SDK v3.
//
// Covers: bucket create/reuse, PutObject, HeadObject, GetObject (incl. 404
// handling), ListObjectsV2 with pagination, CopyObject, ListBuckets and
// DeleteObject.
//
// Run: bun run index.ts  (or: npx tsx index.ts)
//
// Configuration comes from the environment — Bun auto-loads .env, so
// `cp .env.example .env` is enough. See .env.example for the variables.
import {
  BucketAlreadyOwnedByYou,
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

import {
  exit,
  isMissing,
  loadConfig,
  logStep,
  newS3Client,
  objectBody,
} from "./client.ts";

const config = loadConfig();
const s3 = newS3Client(config);

try {
  // 1. create the bucket (idempotent)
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

  // 2. put an object with content type and user metadata
  logStep("putting object");
  const hello = "hello beamdrop over the S3 wire protocol\n";
  const put = await s3.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: "demo/hello.txt",
      Body: hello,
      ContentType: "text/plain; charset=utf-8",
      Metadata: { origin: "ts-s3-example" },
    }),
  );
  console.log(`uploaded demo/hello.txt etag=${put.ETag}`);

  // 3. head the object to read its metadata
  logStep("heading object");
  const head = await s3.send(
    new HeadObjectCommand({ Bucket: config.bucket, Key: "demo/hello.txt" }),
  );
  console.log(
    `contentType=${head.ContentType} length=${head.ContentLength} etag=${head.ETag} meta.origin=${head.Metadata?.origin}`,
  );

  // 4. get the object back
  logStep("getting object");
  const got = await s3.send(
    new GetObjectCommand({ Bucket: config.bucket, Key: "demo/hello.txt" }),
  );
  console.log(`body=${JSON.stringify((await objectBody(got)).trimEnd())}`);

  // 5. handle a missing object gracefully
  logStep("heading a missing object");
  try {
    await s3.send(
      new HeadObjectCommand({
        Bucket: config.bucket,
        Key: "demo/does-not-exist.txt",
      }),
    );
    console.log("unexpected: object exists");
  } catch (err) {
    if (isMissing(err)) {
      console.log("object not found (handled)");
    } else {
      throw err;
    }
  }

  // 6. list objects with pagination (prefix + delimiter like "folders")
  logStep("listing objects");
  const list = await s3.send(
    new ListObjectsV2Command({
      Bucket: config.bucket,
      Prefix: "demo/",
      Delimiter: "/",
    }),
  );
  for (const obj of list.Contents ?? []) {
    console.log(`object: ${obj.Key} size=${obj.Size} etag=${obj.ETag}`);
  }
  for (const p of list.CommonPrefixes ?? []) {
    console.log(`prefix: ${p.Prefix}`);
  }
  if (list.IsTruncated) {
    console.log("(more pages — pass ContinuationToken to fetch them)");
  }

  // 7. copy the object (server side)
  logStep("copying object");
  await s3.send(
    new CopyObjectCommand({
      Bucket: config.bucket,
      Key: "demo/hello-copy.txt",
      // CopySource is "<bucket>/<key>"; characters must be URI-encoded.
      CopySource: `${config.bucket}/demo/hello.txt`,
    }),
  );
  console.log("copied to demo/hello-copy.txt");

  // 8. list the buckets
  logStep("listing buckets");
  const buckets = await s3.send(new ListBucketsCommand({}));
  for (const b of buckets.Buckets ?? []) {
    console.log(`bucket: ${b.Name} created=${b.CreationDate?.toISOString()}`);
  }

  // 9. delete the demo objects
  logStep("deleting demo objects");
  for (const key of ["demo/hello.txt", "demo/hello-copy.txt"]) {
    await s3.send(
      new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
    );
    console.log(`deleted ${key}`);
  }

  // 10. optional cleanup of everything created by this example
  if (config.cleanup) {
    logStep("cleanup (BEAMDROP_CLEANUP=true)");
    await s3.send(
      new DeleteObjectCommand({
        Bucket: config.bucket,
        Key: "demo/does-not-exist.txt",
      }),
    ); // no-op if it never existed
    await s3.send(new DeleteBucketCommand({ Bucket: config.bucket }));
    console.log(`deleted bucket "${config.bucket}"`);
  }

  console.log("\nexample completed successfully");
} catch (err) {
  exit(err);
}
