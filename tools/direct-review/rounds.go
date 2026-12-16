package main

import (
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/common"
	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/events"
)

const (
	maxRounds  = 512
	maxFrames  = 8192
	maxPlayers = 64
	maxEvents  = 512
)

type player struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type roundPlayer struct {
	ID     string `json:"id"`
	Side   string `json:"side"`
	Damage int    `json:"damage"`
}

type kill struct {
	Tick     int    `json:"tick"`
	Killer   string `json:"killer"`
	Victim   string `json:"victim"`
	Assister string `json:"assister"`
	Headshot bool   `json:"headshot"`
}

type round struct {
	Number       int           `json:"number"`
	StartTick    int           `json:"startTick"`
	DecisionTick int           `json:"decisionTick"`
	EndTick      int           `json:"endTick"`
	Winner       string        `json:"winner"`
	Players      []roundPlayer `json:"players"`
	Kills        []kill        `json:"kills"`
}

type summary struct {
	ContentID string   `json:"contentId"`
	MapName   string   `json:"mapName"`
	TickRate  float64  `json:"tickRate"`
	Players   []player `json:"players"`
	Rounds    []round  `json:"rounds"`
	frames    []frame
}

type snapshot struct {
	ID  string  `json:"id"`
	X   float64 `json:"x"`
	Y   float64 `json:"y"`
	Z   float64 `json:"z"`
	Yaw float32 `json:"yaw"`
	HP  int     `json:"hp"`
}

type frame struct {
	Tick    int        `json:"tick"`
	Players []snapshot `json:"players"`
}

type replay struct {
	ContentID string  `json:"contentId"`
	Number    int     `json:"number"`
	Frames    []frame `json:"frames"`
}

func side(team common.Team) string {
	switch team {
	case common.TeamTerrorists:
		return "T"
	case common.TeamCounterTerrorists:
		return "CT"
	default:
		return ""
	}
}

type liveRound struct {
	round
	roster   map[uint64]*roundPlayer
	names    map[string]string
	frames   []frame
	capture  bool
	lastTick int
}

func (r *liveRound) add(p *common.Player) *roundPlayer {
	if p == nil || p.IsBot || p.SteamID64 == 0 || (p.Entity != nil && p.IsControllingBot()) {
		return nil
	}
	// An event may arrive just after a disconnect. Prefer the side observed
	// in this live round, never the one from a subsequent side switch.
	if known := r.roster[p.SteamID64]; known != nil {
		return known
	}
	team := side(p.Team)
	if team == "" || len(r.roster) >= maxPlayers {
		return nil
	}
	id := strconv.FormatUint(p.SteamID64, 10)
	member := &roundPlayer{ID: id, Side: team}
	r.roster[p.SteamID64] = member
	r.names[id] = strings.TrimSpace(p.Name)
	return member
}

func (r *liveRound) id(p *common.Player) string {
	if member := r.add(p); member != nil {
		return member.ID
	}
	return ""
}

func (r *liveRound) hurt(e events.PlayerHurt) {
	if e.HealthDamageTaken <= 0 || e.HealthDamageTaken > 100 || e.Attacker == nil || e.Player == nil {
		return
	}
	attacker, victim := r.add(e.Attacker), r.add(e.Player)
	if attacker == nil || victim == nil || attacker.Side == victim.Side {
		return
	}
	// HealthDamageTaken accounts for remaining HP, including multiple hits
	// on the same tick. HealthDamage includes overkill on some server builds.
	attacker.Damage += e.HealthDamageTaken
}

func (r *liveRound) killed(tick int, e events.Kill) error {
	if tick < r.StartTick || len(r.Kills) >= maxEvents {
		return errDemo
	}
	r.Kills = append(r.Kills, kill{Tick: tick, Killer: r.id(e.Killer), Victim: r.id(e.Victim), Assister: r.id(e.Assister), Headshot: e.IsHeadshot})
	return nil
}

func finite(f float64) bool { return !math.IsNaN(f) && !math.IsInf(f, 0) }

func (r *liveRound) wantsFrame(tick int, rate float64) bool {
	return r.capture && tick >= r.StartTick && finite(rate) && rate > 0 && (len(r.frames) == 0 || tick-r.lastTick >= int(math.Ceil(rate/8)))
}

func (r *liveRound) sample(tick int, players []*common.Player) error {
	if len(r.frames) >= maxFrames {
		return errLimit
	}
	f := frame{Tick: tick, Players: make([]snapshot, 0, len(players))}
	for _, p := range players {
		member := r.roster[p.SteamID64]
		if member == nil || p.PlayerPawnEntity() == nil || p.IsControllingBot() || member.Side != side(p.Team) {
			continue
		}
		hp := p.Health()
		if hp <= 0 {
			continue
		}
		pos := p.Position()
		yaw := p.ViewDirectionX()
		if !finite(pos.X) || !finite(pos.Y) || !finite(pos.Z) || !finite(float64(yaw)) {
			continue
		}
		f.Players = append(f.Players, snapshot{ID: member.ID, X: pos.X, Y: pos.Y, Z: pos.Z, Yaw: yaw, HP: hp})
	}
	if len(f.Players) == 0 {
		return nil
	}
	sort.Slice(f.Players, func(i, j int) bool { return f.Players[i].ID < f.Players[j].ID })
	r.frames = append(r.frames, f)
	r.lastTick = tick
	return nil
}

type collector struct {
	q       request
	current *liveRound
	// A round is provisional until the next freeze or end of match. The
	// server's completed-round counter, not event count, determines its slot.
	accepted []round
	names    []map[string]string
	selected []frame
}

func (c *collector) begin(tick, played int, players []*common.Player) error {
	if tick < 0 || played < 0 || played >= maxRounds {
		return errDemo
	}
	if c.current != nil && c.current.StartTick == tick && c.current.Number == played+1 {
		return nil
	}
	if err := c.finish(tick - 1); err != nil {
		return err
	}
	// Server restarts and round restores invalidate previously collected
	// results, including players and a captured replay of the aborted run.
	cut := sort.Search(len(c.accepted), func(i int) bool { return c.accepted[i].Number > played })
	c.accepted = c.accepted[:cut]
	c.names = c.names[:cut]
	if c.q.round > played {
		c.selected = nil
	}
	r := &liveRound{
		round:  round{Number: played + 1, StartTick: tick, Kills: []kill{}},
		roster: make(map[uint64]*roundPlayer), names: make(map[string]string),
		capture: played+1 == c.q.round && (c.q.start < 0 || tick == c.q.start),
	}
	for _, p := range players {
		r.add(p)
	}
	c.current = r
	return nil
}

func (c *collector) decide(tick, played int, winner common.Team) error {
	r := c.current
	if r == nil {
		return nil
	}
	if side(winner) == "" {
		c.current = nil
		return nil
	}
	if tick < r.StartTick || played != r.Number {
		return errDemo
	}
	if r.Winner != "" && (r.Winner != side(winner) || tick != r.DecisionTick) {
		return errDemo
	}
	r.Winner = side(winner)
	r.DecisionTick = tick
	return nil
}

func (c *collector) finish(tick int) error {
	r := c.current
	c.current = nil
	if r == nil || r.Winner == "" {
		return nil
	}
	if tick < r.DecisionTick || tick <= r.StartTick || len(r.roster) == 0 {
		return errDemo
	}
	for _, k := range r.Kills {
		if k.Tick > tick {
			return errDemo
		}
	}
	r.EndTick = tick
	for _, p := range r.roster {
		r.Players = append(r.Players, *p)
	}
	sort.Slice(r.Players, func(i, j int) bool { return r.Players[i].ID < r.Players[j].ID })
	c.accepted = append(c.accepted, r.round)
	c.names = append(c.names, r.names)
	if r.capture && (c.q.end < 0 || r.EndTick == c.q.end) {
		for _, f := range r.frames {
			if f.Tick < r.StartTick || f.Tick > tick {
				return errDemo
			}
		}
		c.selected = r.frames
	}
	return nil
}

func (c *collector) result(mapName string, rate float64) (summary, error) {
	out := summary{MapName: mapName, TickRate: rate, Rounds: c.accepted, frames: c.selected}
	if len(c.accepted) == 0 {
		return out, errNoRounds
	}
	if mapName == "" || !finite(rate) || rate <= 0 || rate > 1024 {
		return out, errDemo
	}
	names := make(map[string]string)
	found := false
	for i, r := range c.accepted {
		if r.Number != i+1 || (i > 0 && r.StartTick <= c.accepted[i-1].EndTick) {
			return out, errDemo
		}
		if r.Number == c.q.round && (c.q.start < 0 || (r.StartTick == c.q.start && r.EndTick == c.q.end)) {
			found = true
		}
		for id, n := range c.names[i] {
			if n == "" {
				n = names[id]
			}
			names[id] = n
		}
	}
	if c.q.round != 0 && !found {
		return out, errMissingRound
	}
	if c.q.round != 0 && len(c.selected) == 0 {
		return out, errNoFrames
	}
	for id, n := range names {
		out.Players = append(out.Players, player{ID: id, Name: n})
	}
	sort.Slice(out.Players, func(i, j int) bool { return out.Players[i].ID < out.Players[j].ID })
	return out, nil
}
