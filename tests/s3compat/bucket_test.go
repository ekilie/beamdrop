package s3compat

import (
	"net/http"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

func TestListBuckets(t *testing.T) {
	b1, b2 := newBucket(t), newBucket(t)
	out, err := client(t).ListBuckets(ctx(t), &s3.ListBucketsInput{})
	requireNoErr(t, err, "ListBuckets")
	found := map[string]bool{}
	for _, b := range out.Buckets {
		found[str(b.Name)] = true
		if b.CreationDate == nil || b.CreationDate.IsZero() {
			t.Errorf("bucket %s has no CreationDate", str(b.Name))
		}
	}
	if !found[b1] || !found[b2] {
		t.Fatalf("ListBuckets = %v, want to contain %s and %s", found, b1, b2)
	}
	if out.Owner == nil || str(out.Owner.ID) == "" {
		t.Errorf("ListBuckets: Owner.ID missing")
	}
}

func TestBucketLifecycle(t *testing.T) {
	c := client(t)
	name := bucketName(t)

	t.Run("Create", func(t *testing.T) {
		_, err := c.CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(name)})
		requireNoErr(t, err, "CreateBucket")
		t.Cleanup(func() { destroyBucket(name) })
	})
	t.Run("Head", func(t *testing.T) {
		out, err := c.HeadBucket(ctx(t), &s3.HeadBucketInput{Bucket: aws.String(name)})
		requireNoErr(t, err, "HeadBucket")
		if r := str(out.BucketRegion); r != "" && r != region {
			t.Errorf("x-amz-bucket-region = %q, want %q", r, region)
		}
	})
	t.Run("CreateExisting", func(t *testing.T) {
		_, err := c.CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(name)})
		requireErr(t, err, http.StatusConflict, "BucketAlreadyOwnedByYou", "BucketAlreadyExists")
	})
	t.Run("GetBucketLocation", func(t *testing.T) {
		out, err := c.GetBucketLocation(ctx(t), &s3.GetBucketLocationInput{Bucket: aws.String(name)})
		requireNoErr(t, err, "GetBucketLocation")
		// us-east-1 is reported as an empty LocationConstraint.
		if lc := string(out.LocationConstraint); lc != "" && lc != region {
			t.Fatalf("LocationConstraint = %q, want empty or %s", lc, region)
		}
	})
	t.Run("DeleteNotEmpty", func(t *testing.T) {
		putString(t, name, "keep.txt", "x")
		_, err := c.DeleteBucket(ctx(t), &s3.DeleteBucketInput{Bucket: aws.String(name)})
		requireErr(t, err, http.StatusConflict, "BucketNotEmpty")
		_, err = c.DeleteObject(ctx(t), &s3.DeleteObjectInput{Bucket: aws.String(name), Key: aws.String("keep.txt")})
		requireNoErr(t, err, "DeleteObject")
	})
	t.Run("DeleteEmpty", func(t *testing.T) {
		_, err := c.DeleteBucket(ctx(t), &s3.DeleteBucketInput{Bucket: aws.String(name)})
		requireNoErr(t, err, "DeleteBucket")
	})
	t.Run("HeadDeleted", func(t *testing.T) {
		_, err := c.HeadBucket(ctx(t), &s3.HeadBucketInput{Bucket: aws.String(name)})
		requireErr(t, err, http.StatusNotFound) // HEAD has no body: code is synthesized by the SDK
	})
	t.Run("DeleteMissing", func(t *testing.T) {
		_, err := c.DeleteBucket(ctx(t), &s3.DeleteBucketInput{Bucket: aws.String(name)})
		requireErr(t, err, http.StatusNotFound, "NoSuchBucket")
	})
	t.Run("ListObjectsMissing", func(t *testing.T) {
		_, err := c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(name)})
		requireErr(t, err, http.StatusNotFound, "NoSuchBucket")
	})
	t.Run("GetObjectMissingBucket", func(t *testing.T) {
		_, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(name), Key: aws.String("k")})
		requireErr(t, err, http.StatusNotFound, "NoSuchBucket")
	})
}

func TestBucketNamesDotsAndHyphens(t *testing.T) {
	c := client(t)
	name := "bd.dots-and-hyphens." + randHex(4)
	_, err := c.CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(name)})
	requireNoErr(t, err, "CreateBucket "+name)
	t.Cleanup(func() { destroyBucket(name) })
	putString(t, name, "a.txt", "dots")
	eq(t, "body", getString(t, name, "a.txt"), "dots")
}

func TestInvalidBucketNames(t *testing.T) {
	c := client(t)
	for _, name := range []string{
		"ab",                      // too short
		"UpperCase-" + randHex(2), // uppercase
		"under_score-" + randHex(2),
		"-leading-hyphen",
		"trailing-hyphen-",
		"double..dot",
		"192.168.10.1", // IP-address formatted
		"this-bucket-name-is-way-too-long-for-s3-because-it-has-more-than-63-characters",
	} {
		t.Run(name, func(t *testing.T) {
			_, err := c.CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(name)})
			if err == nil {
				destroyBucket(name)
			}
			requireErr(t, err, http.StatusBadRequest, "InvalidBucketName")
		})
	}
}
