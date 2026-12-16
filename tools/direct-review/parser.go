package main

import (
	"errors"
	"io"
	"strings"

	dem "github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs"
	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/events"
	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/msgs2"
)

func parse(src io.Reader, q request) (summary, error) {
	cfg := dem.DefaultParserConfig
	cfg.UserCmdParsing = dem.UserCmdParsingDisabled
	cfg.MsgQueueBufferSize = 1024
	p := dem.NewParserWithConfig(src, cfg)
	defer p.Close()
	c := collector{q: q}
	gs := p.GameState()
	var failure error
	var stopped, armed bool
	lastTick := 0
	fail := func(err error) {
		if failure == nil && err != nil {
			failure = err
			p.Cancel()
		}
	}
	// Only a caller with a matching, previously verified summary may supply
	// bounds. Unbounded requests must continue to EOF to resolve round restores.
	finish := func(tick int) {
		fail(c.finish(tick))
		if failure == nil && q.end >= 0 && tick >= q.end {
			stopped = true
			p.Cancel()
		}
	}
	p.RegisterNetMessageHandler(func(header *msgs2.CDemoFileHeader) {
		// Keep the same POV exclusion as the full CS2 analyzer. POV has incomplete world state.
		if header.GetGame() != "" {
			fail(errDemo)
		}
	})
	p.RegisterEventHandler(func(e events.ParserWarn) {
		switch e.Type {
		case events.WarnTypeStringTableParsingFailure, events.WarnTypePacketEntitiesPanic,
			events.WarnTypeBrokenFullPacket, events.WarnTypeUndefined:
			fail(errDemo)
		}
	})
	p.RegisterEventHandler(func(e events.IsWarmupPeriodChanged) {
		if e.NewIsWarmupPeriod {
			armed = false
			c.current = nil
		}
	})
	p.RegisterEventHandler(func(events.RoundStart) {
		finish(gs.IngameTick() - 1)
		armed = true
	})
	p.RegisterEventHandler(func(e events.RoundFreezetimeChanged) {
		// The controller roster and teams must be sampled after end-of-frame
		// entity updates, especially on halftime and overtime side switches.
		if armed && !e.NewIsFreezetime && gs.IsMatchStarted() && !gs.IsWarmupPeriod() {
			armed = false
			fail(c.begin(gs.IngameTick(), gs.TotalRoundsPlayed(), gs.Participants().Playing()))
		}
	})
	p.RegisterEventHandler(func(e events.PlayerHurt) {
		if c.current != nil {
			c.current.hurt(e)
		}
	})
	p.RegisterEventHandler(func(e events.Kill) {
		if c.current != nil {
			fail(c.current.killed(gs.IngameTick(), e))
		}
	})
	p.RegisterEventHandler(func(e events.RoundEnd) {
		fail(c.decide(gs.IngameTick(), gs.TotalRoundsPlayed(), e.Winner))
	})
	p.RegisterEventHandler(func(events.FrameDone) {
		tick := gs.IngameTick()
		lastTick = max(lastTick, tick)
		r := c.current
		if r == nil {
			return
		}
		if r.wantsFrame(tick, p.TickRate()) {
			fail(r.sample(tick, gs.Participants().Playing()))
		}
		if r.Winner != "" && !gs.IsMatchStarted() {
			finish(tick)
		}
	})
	err := p.ParseToEnd()
	if failure != nil {
		return summary{}, failure
	}
	if err != nil && !(stopped && errors.Is(err, dem.ErrCancelled)) {
		return summary{}, errDemo
	}
	if err := c.finish(lastTick); err != nil {
		return summary{}, err
	}
	if !stopped && len(c.accepted) != gs.TotalRoundsPlayed() {
		return summary{}, errDemo
	}
	name := strings.TrimSuffix(p.Header().MapName, "_scrimmagemap")
	if parts := strings.Split(name, "/"); len(parts) == 3 && parts[0] == "workshop" {
		name = parts[2]
	}
	return c.result(name, p.TickRate())
}
