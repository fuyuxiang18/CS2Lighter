// Command direct-review reads a single local CS2 demo. Only the requested
// result goes to stdout. No paths, names or parser diagnostics go to stderr.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"io"
	"os"
	"runtime/debug"
)

var (
	errInput        = errors.New("INVALID_INPUT")
	errArchive      = errors.New("INVALID_ARCHIVE")
	errAmbiguous    = errors.New("AMBIGUOUS_ENTRY")
	errMissingEntry = errors.New("MISSING_ENTRY")
	errLimit        = errors.New("SIZE_LIMIT")
	errRead         = errors.New("READ_ERROR")
	errDemo         = errors.New("INVALID_DEMO")
	errNoRounds     = errors.New("NO_ROUNDS")
	errMissingRound = errors.New("MISSING_ROUND")
	errNoFrames     = errors.New("NO_FRAMES")
)

type request struct {
	path, entry       string
	list              bool
	round, start, end int
}

func options(args []string) (request, error) {
	var q request
	fs := flag.NewFlagSet("direct-review", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&q.path, "input", "", "input demo or ZIP")
	fs.StringVar(&q.entry, "entry", "", "exact ZIP entry name")
	fs.BoolVar(&q.list, "list", false, "list ZIP demo entries")
	fs.IntVar(&q.round, "round", 0, "read one live round")
	fs.IntVar(&q.start, "start-tick", -1, "start tick from a previously verified summary")
	fs.IntVar(&q.end, "end-tick", -1, "end tick accompanying start-tick")
	if fs.Parse(args) != nil || fs.NArg() != 0 || q.path == "" {
		return q, errInput
	}
	supplied := make(map[string]bool)
	fs.Visit(func(f *flag.Flag) { supplied[f.Name] = true })
	if supplied["entry"] && q.entry == "" || q.list && (q.entry != "" || supplied["round"]) ||
		supplied["round"] && (q.round <= 0 || q.round > maxRounds) ||
		(supplied["start-tick"] || supplied["end-tick"]) && (q.round == 0 || q.start < 0 || q.end <= q.start) {
		return q, errInput
	}
	return q, nil
}

func execute(args []string, dst io.Writer) (err error) {
	// Corrupt network packets can make the third-party decoder panic.
	// Do not expose paths, private game data or stack traces through the bridge.
	defer func() {
		if recover() != nil {
			err = errDemo
		}
	}()
	q, err := options(args)
	if err != nil {
		return err
	}
	result, err := readSource(q)
	if err != nil {
		return err
	}
	if err := json.NewEncoder(dst).Encode(result); err != nil {
		return errRead
	}
	return nil
}

func main() {
	debug.SetMemoryLimit(512 << 20)
	if err := execute(os.Args[1:], os.Stdout); err != nil {
		_, _ = io.WriteString(os.Stderr, err.Error()+"\n")
		os.Exit(1)
	}
}
