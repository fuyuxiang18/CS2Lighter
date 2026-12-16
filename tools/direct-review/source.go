package main

import (
	"archive/zip"
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"hash"
	"hash/crc32"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	maxDemoSize    = 2 << 30
	maxArchiveSize = 8 << 30
	maxZipFiles    = 4096
	maxDemos       = 512
	maxNameBytes   = 1024
)

type entry struct {
	Name string `json:"name"`
	Size uint64 `json:"size"`
}

type listing struct {
	Entries []entry `json:"entries"`
}

// Bound directory scanning even if a ZIP advertises a false record count.
// Disable the budget only after validating the directory.
type directoryReader struct {
	io.ReaderAt
	left int
}

func (r *directoryReader) ReadAt(b []byte, off int64) (int, error) {
	if r.left >= 0 {
		if len(b) > r.left {
			return 0, errLimit
		}
		r.left -= len(b)
	}
	n, err := r.ReaderAt.ReadAt(b, off)
	// Go checks the ZIP64 file count against the entire archive length and
	// preallocates a slice. Reject an excessive count before that allocation.
	if r.left >= 0 && n == 56 && string(b[:4]) == "PK\x06\x06" && binary.LittleEndian.Uint64(b[32:]) > maxZipFiles {
		return 0, errLimit
	}
	return n, err
}

func validEntryName(s string) bool {
	return len(s) <= maxNameBytes && utf8.ValidString(s) && fs.ValidPath(s) &&
		!strings.ContainsAny(s, "\\:") && strings.IndexFunc(s, unicode.IsControl) < 0
}

func zipEntries(src io.ReaderAt, size int64) ([]*zip.File, error) {
	if size > maxArchiveSize {
		return nil, errLimit
	}
	rd := &directoryReader{ReaderAt: src, left: 4 << 20}
	z, err := zip.NewReader(rd, size)
	if err == errLimit {
		return nil, errLimit
	}
	if err != nil {
		return nil, errArchive
	}
	if len(z.File) > maxZipFiles {
		return nil, errLimit
	}
	demos := make([]*zip.File, 0)
	seen := make(map[string]bool)
	for _, f := range z.File {
		if !strings.EqualFold(path.Ext(f.Name), ".dem") {
			continue
		}
		if !validEntryName(f.Name) || f.UncompressedSize64 == 0 || !f.Mode().IsRegular() || f.Flags&1 != 0 ||
			(f.Method != zip.Deflate && f.Method != zip.Store) || f.CompressedSize64 > uint64(size) {
			return nil, errArchive
		}
		if f.UncompressedSize64 > maxDemoSize || len(demos) >= maxDemos {
			return nil, errLimit
		}
		key := strings.ToLower(f.Name)
		if seen[key] {
			return nil, errAmbiguous
		}
		seen[key] = true
		demos = append(demos, f)
	}
	rd.left = -1
	return demos, nil
}

func selectEntry(files []*zip.File, name string) (*zip.File, error) {
	if len(files) == 0 {
		return nil, errMissingEntry
	}
	if name == "" {
		if len(files) != 1 {
			return nil, errAmbiguous
		}
		return files[0], nil
	}
	for _, file := range files {
		if file.Name == name {
			return file, nil
		}
	}
	return nil, errMissingEntry
}

func readSource(q request) (any, error) {
	ext := strings.ToLower(filepath.Ext(q.path))
	if ext != ".zip" && (ext != ".dem" || q.entry != "" || q.list) {
		return nil, errInput
	}
	f, err := os.Open(q.path)
	if err != nil {
		return nil, errRead
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, errRead
	}
	if ext == ".dem" {
		return readDemo(f, info.Size(), nil, q)
	}

	files, err := zipEntries(f, info.Size())
	if err != nil {
		return nil, err
	}
	if q.list {
		out := listing{Entries: make([]entry, 0, len(files))}
		for _, f := range files {
			out.Entries = append(out.Entries, entry{f.Name, f.UncompressedSize64})
		}
		return out, nil
	}
	chosen, err := selectEntry(files, q.entry)
	if err != nil {
		return nil, err
	}
	r, err := chosen.Open()
	if err != nil {
		return nil, errArchive
	}
	defer r.Close()
	return readDemo(r, int64(chosen.UncompressedSize64), &chosen.CRC32, q)
}

// Hash the uncompressed bytes up to EOF, including data after DEM_Stop.
// Reading the remainder verifies the ZIP descriptor even on early replay exit.
type contentReader struct {
	io.Reader
	limit    *io.LimitedReader
	digest   hash.Hash
	crc      hash.Hash32
	expected *uint32
}

func newContentReader(input io.Reader, size int64, expected *uint32) *contentReader {
	r := &contentReader{limit: &io.LimitedReader{R: input, N: size + 1}, digest: sha256.New(), expected: expected}
	var sink io.Writer = r.digest
	if expected != nil {
		r.crc = crc32.NewIEEE()
		sink = io.MultiWriter(r.digest, r.crc)
	}
	r.Reader = io.TeeReader(r.limit, sink)
	return r
}

func (r *contentReader) complete() (string, error) {
	_, err := io.Copy(io.Discard, r.Reader)
	if r.expected != nil && (err != nil || r.crc.Sum32() != *r.expected) {
		return "", errArchive
	}
	if err != nil || r.limit.N != 1 {
		return "", errRead
	}
	return hex.EncodeToString(r.digest.Sum(nil)), nil
}

func readDemo(input io.Reader, size int64, expectedCRC *uint32, q request) (any, error) {
	if size > maxDemoSize {
		return nil, errLimit
	}
	if size < 16 {
		return nil, errDemo
	}
	stream := newContentReader(input, size, expectedCRC)
	reader := bufio.NewReaderSize(stream, 64<<10)
	prefix, err := reader.Peek(8)
	if err != nil || string(prefix) != "PBDEMS2\x00" {
		return nil, errDemo
	}
	packets := &packetReader{source: reader, left: size, packet: 16, first: true}
	result, err := parse(packets, q)
	if err != nil {
		return nil, err
	}
	if q.end < 0 && !packets.stopped {
		return nil, errDemo
	}
	result.ContentID, err = stream.complete()
	if err != nil {
		return nil, err
	}
	if q.round != 0 {
		return replay{ContentID: result.ContentID, Number: q.round, Frames: result.frames}, nil
	}
	return result, nil
}
