package sigv4

import (
	"crypto/sha1"
	"crypto/sha256"
	"hash"
	"hash/crc32"
	"hash/crc64"
)

// Checksum algorithm names, as used in Checksums() keys and in the
// x-amz-checksum-<name> header names.
const (
	ChecksumCRC32     = "crc32"
	ChecksumCRC32C    = "crc32c"
	ChecksumSHA1      = "sha1"
	ChecksumSHA256    = "sha256"
	ChecksumCRC64NVME = "crc64nvme"
)

// ChecksumAlgorithms lists the supported algorithms.
var ChecksumAlgorithms = []string{ChecksumCRC32, ChecksumCRC32C, ChecksumSHA1, ChecksumSHA256, ChecksumCRC64NVME}

// crc64NVMEPoly is the reflected form of the NVMe CRC-64 polynomial
// (0xad93d23594c93659 normal). hash/crc64 uses init/xorout ^0 and reflected
// input/output, which is exactly the CRC-64/NVME parameterisation.
const crc64NVMEPoly = 0x9a6c9329ac4bc9b5

var (
	crc32cTable    = crc32.MakeTable(crc32.Castagnoli)
	crc64NVMETable = crc64.MakeTable(crc64NVMEPoly)
)

// NewChecksumHash returns a hash for one of ChecksumAlgorithms, or nil if the
// name is unknown. Sum() yields the big-endian digest S3 base64-encodes.
func NewChecksumHash(algo string) hash.Hash {
	switch algo {
	case ChecksumCRC32:
		return crc32.NewIEEE()
	case ChecksumCRC32C:
		return crc32.New(crc32cTable)
	case ChecksumSHA1:
		return sha1.New()
	case ChecksumSHA256:
		return sha256.New()
	case ChecksumCRC64NVME:
		return crc64.New(crc64NVMETable)
	}
	return nil
}

func checksumSize(algo string) int {
	switch algo {
	case ChecksumCRC32, ChecksumCRC32C:
		return 4
	case ChecksumSHA1:
		return 20
	case ChecksumSHA256:
		return 32
	case ChecksumCRC64NVME:
		return 8
	}
	return 0
}
