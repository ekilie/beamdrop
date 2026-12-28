#!/usr/bin/env python3
"""boto3 compatibility checks for the Beamdrop S3 gateway.

Env: BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY
Requires: pip install boto3
Exit status is non-zero if any check fails.
"""
import hashlib
import os
import secrets
import sys
import tempfile
import traceback
import urllib.request

import boto3
from boto3.s3.transfer import TransferConfig
from botocore.config import Config

ENDPOINT = os.environ.get("BEAMDROP_S3_ENDPOINT")
ACCESS = os.environ.get("BEAMDROP_S3_ACCESS_KEY")
SECRET = os.environ.get("BEAMDROP_S3_SECRET_KEY")
if not (ENDPOINT and ACCESS and SECRET):
    sys.exit("set BEAMDROP_S3_ENDPOINT, BEAMDROP_S3_ACCESS_KEY, BEAMDROP_S3_SECRET_KEY")

MIB = 1024 * 1024

s3 = boto3.client(
    "s3",
    endpoint_url=ENDPOINT,
    aws_access_key_id=ACCESS,
    aws_secret_access_key=SECRET,
    region_name="us-east-1",
    # Default checksum behaviour (request_checksum_calculation=when_supported) on purpose.
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 1}),
)

BUCKET = "bd-boto3-" + secrets.token_hex(4)
results = []


def check(name):
    def deco(fn):
        try:
            fn()
            results.append((name, True, ""))
            print(f"PASS {name}")
        except Exception as e:  # noqa: BLE001
            results.append((name, False, repr(e)))
            print(f"FAIL {name}: {e!r}")
            if os.environ.get("VERBOSE"):
                traceback.print_exc()
        return fn
    return deco


def err_code(e):
    return getattr(e, "response", {}).get("Error", {}).get("Code")


@check("create_bucket")
def _():
    s3.create_bucket(Bucket=BUCKET)
    s3.head_bucket(Bucket=BUCKET)


@check("list_buckets")
def _():
    names = [b["Name"] for b in s3.list_buckets()["Buckets"]]
    assert BUCKET in names, names


@check("get_bucket_location")
def _():
    loc = s3.get_bucket_location(Bucket=BUCKET)["LocationConstraint"]
    assert loc in (None, "", "us-east-1"), loc


@check("put_get_head_object")
def _():
    body = b"hello from boto3"
    r = s3.put_object(Bucket=BUCKET, Key="dir/hello world+.txt", Body=body, ContentType="text/plain",
                      Metadata={"origin": "boto3"})
    assert r["ETag"] == '"%s"' % hashlib.md5(body).hexdigest(), r["ETag"]
    g = s3.get_object(Bucket=BUCKET, Key="dir/hello world+.txt")
    assert g["Body"].read() == body
    assert g["ContentType"] == "text/plain", g["ContentType"]
    assert g["Metadata"].get("origin") == "boto3", g["Metadata"]
    h = s3.head_object(Bucket=BUCKET, Key="dir/hello world+.txt")
    assert h["ContentLength"] == len(body)


@check("put_object_with_sha256_checksum")
def _():
    s3.put_object(Bucket=BUCKET, Key="sha.txt", Body=b"checksum", ChecksumAlgorithm="SHA256")
    assert s3.get_object(Bucket=BUCKET, Key="sha.txt")["Body"].read() == b"checksum"


@check("range_get")
def _():
    s3.put_object(Bucket=BUCKET, Key="range.txt", Body=b"0123456789")
    g = s3.get_object(Bucket=BUCKET, Key="range.txt", Range="bytes=2-4")
    assert g["Body"].read() == b"234"
    assert g["ContentRange"] == "bytes 2-4/10", g.get("ContentRange")


@check("missing_key_error")
def _():
    try:
        s3.get_object(Bucket=BUCKET, Key="nope")
    except s3.exceptions.NoSuchKey:
        return
    raise AssertionError("expected NoSuchKey")


@check("list_objects_v2_paginator")
def _():
    keys = [f"many/{i:04d}" for i in range(1050)] + ["many/a-b", "many/a/b", "many/a.b"]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(16) as ex:
        list(ex.map(lambda k: s3.put_object(Bucket=BUCKET, Key=k, Body=k.encode()), keys))
    got = []
    pages = 0
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix="many/"):
        pages += 1
        got += [o["Key"] for o in page.get("Contents", [])]
    assert got == sorted(keys, key=lambda k: k.encode()), (len(got), got[:5])
    assert pages == 2, pages
    # "many/a/" sorts after the 1000 digit keys, so it is on page 2: paginate.
    prefixes = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix="many/", Delimiter="/"):
        prefixes += [p["Prefix"] for p in page.get("CommonPrefixes", [])]
    assert prefixes == ["many/a/"], prefixes


@check("list_objects_v1_paginator")
def _():
    got = []
    for page in s3.get_paginator("list_objects").paginate(Bucket=BUCKET, Prefix="many/", PaginationConfig={"PageSize": 300}):
        got += [o["Key"] for o in page.get("Contents", [])]
    assert len(got) == 1053, len(got)


@check("copy_object")
def _():
    s3.copy_object(Bucket=BUCKET, Key="copied.txt", CopySource={"Bucket": BUCKET, "Key": "dir/hello world+.txt"})
    assert s3.get_object(Bucket=BUCKET, Key="copied.txt")["Body"].read() == b"hello from boto3"
    s3.copy_object(Bucket=BUCKET, Key="replaced.txt", CopySource={"Bucket": BUCKET, "Key": "dir/hello world+.txt"},
                   MetadataDirective="REPLACE", ContentType="application/x-new", Metadata={"v": "2"})
    h = s3.head_object(Bucket=BUCKET, Key="replaced.txt")
    assert h["ContentType"] == "application/x-new" and h["Metadata"] == {"v": "2"}, h


@check("upload_file_multipart_20MiB")
def _():
    data = secrets.token_bytes(20 * MIB)
    with tempfile.NamedTemporaryFile(delete=False) as f:
        f.write(data)
        path = f.name
    try:
        cfg = TransferConfig(multipart_threshold=8 * MIB, multipart_chunksize=5 * MIB, max_concurrency=4)
        s3.upload_file(path, BUCKET, "big.bin", Config=cfg)
        h = s3.head_object(Bucket=BUCKET, Key="big.bin")
        assert h["ContentLength"] == len(data)
        assert h["ETag"].endswith('-4"'), h["ETag"]
        out = path + ".down"
        s3.download_file(BUCKET, "big.bin", out, Config=cfg)  # ranged parallel GETs
        with open(out, "rb") as f2:
            assert hashlib.sha256(f2.read()).digest() == hashlib.sha256(data).digest()
        os.unlink(out)
    finally:
        os.unlink(path)


@check("presigned_get_and_put")
def _():
    url = s3.generate_presigned_url("get_object", Params={"Bucket": BUCKET, "Key": "dir/hello world+.txt"}, ExpiresIn=300)
    with urllib.request.urlopen(url) as r:
        assert r.read() == b"hello from boto3"
    url = s3.generate_presigned_url("put_object", Params={"Bucket": BUCKET, "Key": "presigned-put.txt"}, ExpiresIn=300)
    req = urllib.request.Request(url, data=b"via presign", method="PUT")
    with urllib.request.urlopen(req) as r:
        assert r.status == 200, r.status
    assert s3.get_object(Bucket=BUCKET, Key="presigned-put.txt")["Body"].read() == b"via presign"


@check("delete_objects")
def _():
    keys = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        keys += [o["Key"] for o in page.get("Contents", [])]
    for i in range(0, len(keys), 1000):
        r = s3.delete_objects(Bucket=BUCKET, Delete={"Objects": [{"Key": k} for k in keys[i:i + 1000]], "Quiet": False})
        assert not r.get("Errors"), r.get("Errors")
        assert len(r.get("Deleted", [])) == len(keys[i:i + 1000])
    assert s3.list_objects_v2(Bucket=BUCKET)["KeyCount"] == 0


@check("delete_bucket")
def _():
    s3.delete_bucket(Bucket=BUCKET)
    try:
        s3.head_bucket(Bucket=BUCKET)
    except Exception as e:  # noqa: BLE001
        assert err_code(e) in ("404", "NoSuchBucket", "NotFound"), err_code(e)
        return
    raise AssertionError("bucket still exists")


failed = [r for r in results if not r[1]]
print(f"\nboto3 {boto3.__version__}: {len(results) - len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
