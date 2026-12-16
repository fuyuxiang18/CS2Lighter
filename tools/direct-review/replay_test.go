package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Optional corpus test. It never expands an archive into a .dem file or logs
// names, Steam IDs or paths. Set CS2LIGHTER_DIRECT_TEST_DIR to a directory of
// local CSTV ZIPs when checking a new parser version.
func TestLocalArchiveRoundTrip(t *testing.T) {
	dir := os.Getenv("CS2LIGHTER_DIRECT_TEST_DIR")
	if dir == "" {
		t.Skip("local CSTV corpus not configured")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal("test directory unavailable")
	}
	var matches, rounds, events, damage, size, snapshots int
	var elapsed time.Duration
	for _, candidate := range entries {
		if !candidate.Type().IsRegular() || !strings.EqualFold(filepath.Ext(candidate.Name()), ".zip") {
			continue
		}
		file := filepath.Join(dir, candidate.Name())
		list, err := readSource(request{path: file, list: true})
		requireOK(t, err)
		zr, err := zip.OpenReader(file)
		if err != nil {
			t.Fatal("unreadable test archive")
		}
		for _, member := range list.(listing).Entries {
			q := request{path: file, entry: member.Name, start: -1, end: -1}
			start := time.Now()
			result, err := readSource(q)
			requireOK(t, err)
			elapsed += time.Since(start)
			got := result.(summary)
			buf, err := json.Marshal(got)
			requireOK(t, err)
			size += len(buf)
			if len(got.frames) != 0 {
				t.Error("summary captured frames")
			}
			raw, err := zr.Open(member.Name)
			requireOK(t, err)
			digest := sha256.New()
			n, err := io.Copy(digest, raw)
			requireOK(t, err)
			requireOK(t, raw.Close())
			if n != int64(member.Size) || hex.EncodeToString(digest.Sum(nil)) != got.ContentID {
				t.Fatal("content hash mismatch")
			}
			matches++
			for _, r := range got.Rounds {
				rounds++
				if r.Number <= 0 || r.DecisionTick < r.StartTick || r.DecisionTick > r.EndTick {
					t.Fatalf("bad interval on round %d", r.Number)
				}
				events += len(r.Kills)
				for _, p := range r.Players {
					damage += p.Damage
				}
			}
			target := got.Rounds[(matches-1)%len(got.Rounds)]
			q.round, q.start, q.end = target.Number, target.StartTick, target.EndTick
			result, err = readSource(q)
			requireOK(t, err)
			clip := result.(replay)
			if clip.Number != q.round || clip.ContentID != got.ContentID || len(clip.Frames) == 0 {
				t.Fatal("unmatched replay")
			}
			snapshots += len(clip.Frames)
			for i, f := range clip.Frames {
				if f.Tick < target.StartTick || f.Tick > target.EndTick || i > 0 && float64(f.Tick-clip.Frames[i-1].Tick) < got.TickRate/8 {
					t.Fatal("replay timing")
				}
				seen := map[string]bool{}
				for _, p := range f.Players {
					if p.ID == "" || p.HP <= 0 || seen[p.ID] {
						t.Fatal("invalid replay player")
					}
					seen[p.ID] = true
				}
			}
			if matches == 1 {
				q.start, q.end = -1, -1
				full, err := readSource(q)
				requireOK(t, err)
				if !reflect.DeepEqual(clip, full.(replay)) {
					t.Fatal("bounded replay differs from full decode")
				}
			}
		}
		requireOK(t, zr.Close())
	}
	if matches == 0 {
		t.Fatal("no local demos")
	}
	t.Logf("zip summaries=%d rounds=%d deaths=%d enemy HP=%d JSON bytes=%d elapsed=%s replay frames=%d", matches, rounds, events, damage, size, elapsed, snapshots)
}
