#!/usr/bin/env node
// AWS SDK for JavaScript v3 compatibility checks for the Beamdrop S3 gateway.
//
// Env: BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY
// Setup: (cd tests/s3compat/clients && npm install)
// The JS SDK sends aws-chunked bodies with CRC32 trailers by default; this is left on.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  S3Client,
  ListBucketsCommand,
  CreateBucketCommand,
  HeadBucketCommand,
  DeleteBucketCommand,
  GetBucketLocationCommand,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  CopyObjectCommand,
  paginateListObjectsV2,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const { BEAMDROP_S3_ENDPOINT: endpoint, BEAMDROP_S3_ACCESS_KEY: accessKeyId, BEAMDROP_S3_SECRET_KEY: secretAccessKey } = process.env;
if (!endpoint || !accessKeyId || !secretAccessKey) {
  console.error("set BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY");
  process.exit(2);
}

const s3 = new S3Client({
  endpoint,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: { accessKeyId, secretAccessKey },
  maxAttempts: 1,
});

const MIB = 1024 * 1024;
const Bucket = "bd-jssdk-" + randomBytes(4).toString("hex");
const md5 = (b) => createHash("md5").update(b).digest("hex");
const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push([name, true]);
    console.log(`PASS ${name}`);
  } catch (e) {
    results.push([name, false]);
    console.log(`FAIL ${name}: ${e?.name ?? ""} ${e?.message ?? e}`);
    if (process.env.VERBOSE) console.log(e);
  }
}

const bodyBytes = async (out) => Buffer.from(await out.Body.transformToByteArray());

await check("CreateBucket/HeadBucket", async () => {
  await s3.send(new CreateBucketCommand({ Bucket }));
  await s3.send(new HeadBucketCommand({ Bucket }));
});

await check("ListBuckets", async () => {
  const out = await s3.send(new ListBucketsCommand({}));
  assert.ok(out.Buckets.some((b) => b.Name === Bucket), "bucket not listed");
});

await check("GetBucketLocation", async () => {
  const out = await s3.send(new GetBucketLocationCommand({ Bucket }));
  assert.ok([undefined, "", "us-east-1"].includes(out.LocationConstraint), out.LocationConstraint);
});

await check("PutObject (default CRC32 aws-chunked)/GetObject/HeadObject", async () => {
  const body = Buffer.from("hello from js sdk v3");
  const put = await s3.send(new PutObjectCommand({
    Bucket, Key: "dir/hello world+ü.txt", Body: body, ContentType: "text/plain", Metadata: { origin: "js" },
  }));
  assert.equal(put.ETag, `"${md5(body)}"`);
  const get = await s3.send(new GetObjectCommand({ Bucket, Key: "dir/hello world+ü.txt" }));
  assert.deepEqual(await bodyBytes(get), body);
  assert.equal(get.ContentType, "text/plain");
  assert.equal(get.Metadata.origin, "js");
  const head = await s3.send(new HeadObjectCommand({ Bucket, Key: "dir/hello world+ü.txt" }));
  assert.equal(head.ContentLength, body.length);
});

await check("PutObject string body with SHA256 checksum", async () => {
  await s3.send(new PutObjectCommand({ Bucket, Key: "sha.txt", Body: "sha body", ChecksumAlgorithm: "SHA256" }));
  const get = await s3.send(new GetObjectCommand({ Bucket, Key: "sha.txt" }));
  assert.equal(await get.Body.transformToString(), "sha body");
});

await check("Range and conditional GET", async () => {
  const put = await s3.send(new PutObjectCommand({ Bucket, Key: "range.txt", Body: "0123456789" }));
  const r = await s3.send(new GetObjectCommand({ Bucket, Key: "range.txt", Range: "bytes=-3" }));
  assert.equal(await r.Body.transformToString(), "789");
  await assert.rejects(s3.send(new GetObjectCommand({ Bucket, Key: "range.txt", IfNoneMatch: put.ETag })),
    (e) => e.$metadata?.httpStatusCode === 304);
});

await check("GetObject missing -> NoSuchKey", async () => {
  await assert.rejects(s3.send(new GetObjectCommand({ Bucket, Key: "nope" })), (e) => e.name === "NoSuchKey");
});

await check("ListObjectsV2 paginator >1000 keys + delimiter", async () => {
  const keys = [...Array.from({ length: 1050 }, (_, i) => `many/${String(i).padStart(4, "0")}`), "many/a-b", "many/a/b", "many/a.b"];
  for (let i = 0; i < keys.length; i += 32) {
    await Promise.all(keys.slice(i, i + 32).map((Key) => s3.send(new PutObjectCommand({ Bucket, Key, Body: Key }))));
  }
  const got = [];
  for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket, Prefix: "many/" })) {
    for (const o of page.Contents ?? []) got.push(o.Key);
  }
  const want = [...keys].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  assert.deepEqual(got, want);
  // "many/a/" sorts after the 1000 digit keys, so it is on page 2: paginate.
  const prefixes = [];
  for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket, Prefix: "many/", Delimiter: "/" })) {
    for (const p of page.CommonPrefixes ?? []) prefixes.push(p.Prefix);
  }
  assert.deepEqual(prefixes, ["many/a/"]);
});

await check("CopyObject", async () => {
  await s3.send(new CopyObjectCommand({ Bucket, Key: "copied.txt", CopySource: `${Bucket}/${encodeURIComponent("dir/hello world+ü.txt")}` }));
  const get = await s3.send(new GetObjectCommand({ Bucket, Key: "copied.txt" }));
  assert.equal(await get.Body.transformToString(), "hello from js sdk v3");
});

await check("lib-storage Upload 20MiB multipart", async () => {
  const data = randomBytes(20 * MIB);
  const up = new Upload({ client: s3, params: { Bucket, Key: "big.bin", Body: data }, partSize: 5 * MIB, queueSize: 4 });
  const out = await up.done();
  assert.match(out.ETag, /-4"$/);
  const get = await s3.send(new GetObjectCommand({ Bucket, Key: "big.bin" }));
  assert.equal(md5(await bodyBytes(get)), md5(data));
});

await check("Presigned GET and PUT (getSignedUrl + fetch)", async () => {
  const getUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: "dir/hello world+ü.txt" }), { expiresIn: 300 });
  let res = await fetch(getUrl);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(await res.text(), "hello from js sdk v3");
  const putUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket, Key: "presigned.txt" }), { expiresIn: 300 });
  res = await fetch(putUrl, { method: "PUT", body: "presigned put" });
  assert.equal(res.status, 200, await res.text());
  const get = await s3.send(new GetObjectCommand({ Bucket, Key: "presigned.txt" }));
  assert.equal(await get.Body.transformToString(), "presigned put");
});

await check("DeleteObjects batch + DeleteObject missing", async () => {
  await s3.send(new DeleteObjectCommand({ Bucket, Key: "never-existed" }));
  for (;;) {
    const page = await s3.send(new ListObjectsV2Command({ Bucket }));
    if (!page.Contents?.length) break;
    const out = await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: page.Contents.map((o) => ({ Key: o.Key })) } }));
    assert.ok(!out.Errors?.length, JSON.stringify(out.Errors));
  }
});

await check("DeleteBucket", async () => {
  await s3.send(new DeleteBucketCommand({ Bucket }));
  await assert.rejects(s3.send(new HeadBucketCommand({ Bucket })), (e) => e.$metadata?.httpStatusCode === 404);
});

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\njs-sdk-v3: ${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
