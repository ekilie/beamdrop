// Shared setup for the Beamdrop S3 examples (TypeScript, AWS SDK v3).
//
// Beamdrop speaks the Amazon S3 protocol on the same port as the web UI.
// The three things that matter for the client:
//
//   - endpoint: your Beamdrop URL,
//   - forcePathStyle: the bucket is the first path segment (virtual-host
//     style is not supported),
//   - credentials: an API key from the Keys page — accessKeyId is the
//     BDK_... id, secretAccessKey is the sk_... secret.
//
// Region: Beamdrop accepts any region in the signature; us-east-1 is the
// convention used throughout its docs.

import {
  S3Client,
  type GetObjectCommandOutput,
  NoSuchKey,
  NotFound,
} from "@aws-sdk/client-s3";

export interface ExampleConfig {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  cleanup: boolean;
}

function requiredEnv(key: string): string {
  const value = process.env[key]?.trim();
  if (!value) {
    console.error(`missing required environment variable ${key}`);
    process.exit(1);
  }
  return value;
}

function optionalEnv(key: string, fallback: string): string {
  return process.env[key]?.trim() || fallback;
}

export function loadConfig(): ExampleConfig {
  return {
    endpoint: requiredEnv("BEAMDROP_BASE_URL"),
    accessKeyId: requiredEnv("BEAMDROP_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("BEAMDROP_SECRET_KEY"),
    bucket: optionalEnv("BEAMDROP_BUCKET", "beamdrop-ts-s3-example"),
    cleanup: optionalEnv("BEAMDROP_CLEANUP", "false").toLowerCase() === "true",
  };
}

export function newS3Client(config: ExampleConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

export function logStep(name: string) {
  console.log(`\n== ${name} ==`);
}

// isMissing reports whether an error means "the key does not exist"
// (NoSuchKey for GET, NotFound for HEAD).
export function isMissing(err: unknown): boolean {
  return err instanceof NoSuchKey || err instanceof NotFound;
}

// objectBody reads a GetObject response into a string.
export async function objectBody(res: GetObjectCommandOutput): Promise<string> {
  if (!res.Body) throw new Error("GetObject returned no body");
  const bytes = await res.Body.transformToByteArray();
  return new TextDecoder().decode(bytes);
}

export function exit(err: unknown): never {
  console.error(err);
  process.exit(1);
}
