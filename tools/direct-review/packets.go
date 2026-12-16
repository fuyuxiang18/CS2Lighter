package main

import (
	"bufio"
	"encoding/binary"
	"io"

	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/msgs2"
)

// demoinfocs allocates its frame buffer from the size in the demo. Check
// both that size and Snappy's decoded size before forwarding each header.
// One lookahead buffer suffices regardless of how many frames are played.
const maxPacketBytes = 64 << 20

type packetReader struct {
	source         *bufio.Reader
	left, packet   int64
	first, stopped bool
}

func (r *packetReader) Read(dst []byte) (int, error) {
	n := 0
	for len(dst) > 0 && r.left > 0 {
		if r.packet == 0 {
			header, err := r.source.Peek(20) // four uint32 varints, including the optional Snappy size
			if err != nil && err != io.EOF {
				return n, err
			}
			if err := r.checkPacket(header); err != nil {
				return n, err
			}
		}
		count := min(int64(len(dst)), r.packet)
		got, err := io.ReadFull(r.source, dst[:count])
		n += got
		r.left -= int64(got)
		r.packet -= int64(got)
		if err != nil {
			return n, err
		}
		dst = dst[got:]
	}
	if n == 0 && r.left == 0 {
		return 0, io.EOF
	}
	return n, nil
}

func (r *packetReader) checkPacket(header []byte) error {
	cmd, n := binary.Uvarint(header)
	if n <= 0 || n > 5 || cmd > 127 {
		return errDemo
	}
	const compressed = uint64(msgs2.EDemoCommands_DEM_IsCompressed)
	kind := msgs2.EDemoCommands(cmd &^ compressed)
	if r.first != (kind == msgs2.EDemoCommands_DEM_FileHeader) {
		return errDemo
	}
	r.first = false
	_, tickBytes := binary.Uvarint(header[n:])
	if tickBytes <= 0 || tickBytes > 5 {
		return errDemo
	}
	n += tickBytes
	if kind == msgs2.EDemoCommands_DEM_Stop {
		r.stopped = true
		r.packet = r.left // DEM_FileInfo may follow the stop marker.
		return nil
	}
	size, sizeBytes := binary.Uvarint(header[n:])
	if sizeBytes <= 0 || sizeBytes > 5 {
		return errDemo
	}
	n += sizeBytes
	if size > maxPacketBytes {
		return errLimit
	}
	if cmd&compressed != 0 {
		decoded, width := binary.Uvarint(header[n:])
		if width <= 0 || uint64(width) > size {
			return errDemo
		}
		if decoded > maxPacketBytes {
			return errLimit
		}
	}
	r.packet = int64(n) + int64(size)
	if r.packet > r.left {
		return errDemo
	}
	return nil
}
