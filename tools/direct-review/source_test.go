package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func archive(t *testing.T, names ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, name := range names {
		f, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(f, "A test payload, not a demo."); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestArchiveSelection(t *testing.T) {
	data := archive(t, "example.txt", "demo/比赛.DEM", "other.dem")
	files, err := zipEntries(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(files) != 2 {
		t.Fatalf("entries: %d, %v", len(files), err)
	}
	if _, err := selectEntry(files, ""); err != errAmbiguous {
		t.Errorf("no implicit choice among two entries: %v", err)
	}
	if _, err := selectEntry(files, "比赛.DEM"); err != errMissingEntry {
		t.Errorf("no basename fallback: %v", err)
	}
	if selected, err := selectEntry(files, "demo/比赛.DEM"); err != nil || selected != files[0] {
		t.Errorf("exact entry: %v", err)
	}
	if selected, err := selectEntry(files[:1], ""); err != nil || selected != files[0] {
		t.Errorf("single entry: %v", err)
	}
	if _, err := selectEntry(nil, ""); err != errMissingEntry {
		t.Errorf("empty listing: %v", err)
	}
}

func TestRejectUnsafeArchiveEntries(t *testing.T) {
	for _, names := range [][]string{
		{"one.dem", "one.dem"}, {"sub/one.dem", "sub/ONE.DEM"}, {"../escape.dem"}, {"C:/x.dem"},
		{"/x.dem"}, {"sub\\x.dem"}, {"x\x00.dem"}, {"demo/./x.dem"}, {"demo//x.dem"},
	} {
		data := archive(t, names...)
		if _, err := zipEntries(bytes.NewReader(data), int64(len(data))); err == nil {
			t.Errorf("accepted %q", names)
		}
	}
}

func TestArchiveBoundsAndMode(t *testing.T) {
	for _, item := range []struct {
		label  string
		modify func([]byte)
		want   error
	}{
		{"too large", func(h []byte) { binary.LittleEndian.PutUint32(h[24:], maxDemoSize+1) }, errLimit},
		{"empty", func(h []byte) { binary.LittleEndian.PutUint32(h[24:], 0) }, errArchive},
		{"encrypted", func(h []byte) { h[8] |= 1 }, errArchive},
		{"unknown codec", func(h []byte) { binary.LittleEndian.PutUint16(h[10:], 99) }, errArchive},
		{"symlink", func(h []byte) { h[5] = 3; binary.LittleEndian.PutUint32(h[38:], 0120777<<16) }, errArchive},
	} {
		t.Run(item.label, func(t *testing.T) {
			data := archive(t, "x.dem")
			header := bytes.Index(data, []byte("PK\x01\x02"))
			item.modify(data[header:])
			if _, err := zipEntries(bytes.NewReader(data), int64(len(data))); err != item.want {
				t.Fatalf("got %v", err)
			}
		})
	}
	if _, err := zipEntries(bytes.NewReader(nil), maxArchiveSize+1); err != errLimit {
		t.Errorf("large ZIP: %v", err)
	}
	if _, err := readDemo(bytes.NewReader(nil), maxDemoSize+1, nil, request{}); err != errLimit {
		t.Errorf("large DEM: %v", err)
	}
}

func TestListingDoesNotExtractEntries(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "recording.zip")
	data := archive(t, "子目录/example.dem", "readme.txt")
	// Deliberately break both local entry headers. Listing must only consult
	// the central directory. Decoding the selected entry must still fail.
	data[0] = 0
	if err := os.WriteFile(file, data, 0600); err != nil {
		t.Fatal(err)
	}
	var stdout bytes.Buffer
	if err := execute([]string{"-list", "-input", file}, &stdout); err != nil {
		t.Fatal(err)
	}
	var result listing
	if err := json.Unmarshal(stdout.Bytes(), &result); err != nil || len(result.Entries) != 1 || result.Entries[0].Name != "子目录/example.dem" {
		t.Errorf("listing: %s", stdout.String())
	}
	stdout.Reset()
	if err := execute([]string{"-input", file}, &stdout); err != errArchive || stdout.Len() != 0 {
		t.Fatalf("corrupt zip: %v", err)
	}
	contents, err := os.ReadDir(dir)
	if err != nil || len(contents) != 1 || contents[0].Name() != "recording.zip" {
		t.Fatal("unexpected output files")
	}
}

func TestOptionsMustPairVerifiedBounds(t *testing.T) {
	for _, args := range [][]string{
		{}, {"-input", "a.dem", "-round", "0"}, {"-input", "a.dem", "-round", "1", "-start-tick", "0"},
		{"-input", "a.dem", "-round", "1", "-start-tick", "2", "-end-tick", "1"},
		{"-input", "a.zip", "-list", "-entry", "a.dem"}, {"-input", "a.zip", "-list", "-round", "1"},
		{"-input", "a.zip", "-start-tick", "1", "-end-tick", "2"},
	} {
		if _, err := options(args); err != errInput {
			t.Errorf("accepted %q", args)
		}
	}
	q, err := options([]string{"-input", "a.zip", "-entry", "map.dem", "-round", "1", "-start-tick", "0", "-end-tick", "512"})
	if err != nil || q.round != 1 || q.start != 0 || q.end != 512 || q.entry != "map.dem" {
		t.Errorf("valid options: %+v %v", q, err)
	}
}

func TestPacketReaderPreservesStreamAcrossTinyReads(t *testing.T) {
	// A header packet, a second compressed packet, the stop command and a trailer.
	data := []byte{1, 0, 3, 1, 2, 3, 71, 128, 1, 2, 1, 123, 0, 1, 0, 4, 5}
	reader := packetReader{source: bufio.NewReader(bytes.NewReader(data)), first: true, left: int64(len(data))}
	var out bytes.Buffer
	for {
		var b [1]byte
		n, err := reader.Read(b[:])
		out.Write(b[:n])
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if !reader.stopped || !bytes.Equal(data, out.Bytes()) {
		t.Errorf("packet stream modified: %v", out.Bytes())
	}
}

func TestPacketReaderRejectsMalformedFrameBeforeAllocation(t *testing.T) {
	for _, item := range []struct {
		header []byte
		want   error
	}{
		{[]byte{1}, errDemo},
		{[]byte{7, 0, 0}, errDemo},
		{[]byte{1, 0, 25}, errDemo},
		{binary.AppendUvarint([]byte{1, 0}, maxPacketBytes+1), errLimit},
		{binary.AppendUvarint([]byte{65, 0, 4}, maxPacketBytes+1), errLimit},
		{[]byte{65, 0, 1, 128, 1}, errDemo},
	} {
		r := packetReader{first: true, left: 20}
		if err := r.checkPacket(item.header); !errors.Is(err, item.want) {
			t.Errorf("%v: got %v", item.header, err)
		}
	}
}

func TestTruncatedAndInvalidDemoNeverEmitPartialJSON(t *testing.T) {
	for _, input := range []string{"not a demo", "HL2DEMO\x00invalid file", "PBDEMS2\x00abcdefgh\x01\x01\x01\xff"} {
		file := filepath.Join(t.TempDir(), "bad.dem")
		if err := os.WriteFile(file, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		if err := execute([]string{"-input", file}, &out); err == nil || out.Len() != 0 {
			t.Errorf("unexpected result %v bytes=%d", err, out.Len())
		}
	}
}

func TestHashAndCRCIncludeUnparsedTail(t *testing.T) {
	data := bytes.Repeat([]byte("tail"), 1<<16)
	want := sha256.Sum256(data)
	valid := crc32.ChecksumIEEE(data)
	for _, item := range []struct {
		crc  uint32
		want error
	}{{valid, nil}, {valid ^ 1, errArchive}, {0, errArchive}} {
		input := newContentReader(bytes.NewReader(data), int64(len(data)), &item.crc)
		if _, err := io.CopyN(io.Discard, input, 131); err != nil {
			t.Fatal(err)
		}
		id, err := input.complete()
		if err != item.want || (err == nil && id != hex.EncodeToString(want[:])) {
			t.Errorf("bad hash or CRC check: %v", err)
		}
	}
}
