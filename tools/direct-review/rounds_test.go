package main

import (
	"encoding/json"
	"math"
	"reflect"
	"testing"

	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/common"
	"github.com/markus-wa/demoinfocs-golang/v4/pkg/demoinfocs/events"
)

func person(id uint64, team common.Team) *common.Player {
	return &common.Player{SteamID64: id, Team: team, Name: "p"}
}

func requireOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestEffectiveEnemyDamageCountsOnlyRemovedHP(t *testing.T) {
	c := collector{}
	attacker := person(76561199000000011, common.TeamTerrorists)
	victim := person(22, common.TeamCounterTerrorists)
	team := person(33, common.TeamTerrorists)
	bot := person(44, common.TeamCounterTerrorists)
	bot.IsBot = true
	requireOK(t, c.begin(70, 0, []*common.Player{attacker, victim, team}))
	r := c.current
	for _, hit := range []events.PlayerHurt{
		{Attacker: attacker, Player: victim, HealthDamage: 39, HealthDamageTaken: 40},
		{Attacker: attacker, Player: victim, HealthDamage: 131, HealthDamageTaken: 60},
		{Attacker: attacker, Player: team, HealthDamageTaken: 10},
		{Attacker: attacker, Player: attacker, HealthDamageTaken: 20},
		{Attacker: attacker, Player: bot, HealthDamageTaken: 10},
		{Attacker: attacker, Player: nil, HealthDamageTaken: 3},
		{Attacker: nil, Player: victim, HealthDamageTaken: 14},
		{Attacker: attacker, Player: victim, HealthDamageTaken: -1},
	} {
		r.hurt(hit)
	}
	if r.roster[attacker.SteamID64].Damage != 100 || len(r.roster) != 3 {
		t.Errorf("bad damage: %+v", r.roster[attacker.SteamID64])
	}
	if r.id(attacker) != "76561199000000011" {
		t.Fatal("lost precision in Steam ID")
	}
}

func TestDecisionAndSideSwitch(t *testing.T) {
	c := collector{}
	a, b := person(1, common.TeamCounterTerrorists), person(2, common.TeamTerrorists)
	requireOK(t, c.begin(100, 0, []*common.Player{b, a, person(4, common.TeamSpectators)}))
	requireOK(t, c.current.killed(115, events.Kill{Killer: b, Victim: a, IsHeadshot: true}))
	requireOK(t, c.decide(115, 1, common.TeamTerrorists))
	requireOK(t, c.current.killed(117, events.Kill{Victim: b}))
	requireOK(t, c.finish(130))
	a.Team, b.Team = b.Team, a.Team
	requireOK(t, c.begin(220, 1, []*common.Player{a, b}))
	requireOK(t, c.decide(235, 2, common.TeamCounterTerrorists))
	requireOK(t, c.finish(260))
	out, err := c.result("de_test", 64)
	requireOK(t, err)
	r := out.Rounds[0]
	if len(out.Players) != 2 || out.Players[0].ID != "1" || r.Players[0].Side != "CT" || out.Rounds[1].Players[0].Side != "T" {
		t.Fatalf("side switch or roster lost: %+v", out)
	}
	if r.StartTick != 100 || r.DecisionTick != 115 || r.EndTick != 130 || r.Winner != "T" || len(r.Kills) != 2 || r.Kills[1].Tick <= r.DecisionTick || r.Kills[1].Killer != "" {
		t.Fatalf("bad round bounds or death events %+v", r)
	}
	if b, err := json.Marshal(out.Rounds[1].Kills); err != nil || string(b) != "[]" {
		t.Fatal("empty kill array must be encoded as []")
	}
}

func TestRoundRestoreRemovesStaleNamesAndFrames(t *testing.T) {
	c := collector{q: request{round: 2, start: -1, end: -1}}
	a, b, late := person(1, common.TeamCounterTerrorists), person(2, common.TeamTerrorists), person(9, common.TeamCounterTerrorists)
	requireOK(t, c.begin(20, 0, []*common.Player{a, b}))
	if c.current.capture {
		t.Fatal("captured the wrong round")
	}
	requireOK(t, c.decide(28, 1, b.Team))
	requireOK(t, c.begin(40, 1, []*common.Player{late, b}))
	c.current.frames = []frame{{Tick: 43}}
	requireOK(t, c.decide(48, 2, b.Team))
	requireOK(t, c.finish(51))
	requireOK(t, c.begin(60, 1, []*common.Player{a, b}))
	if len(c.selected) != 0 || !c.current.capture {
		t.Fatal("stale replay retained")
	}
	c.current.frames = []frame{{Tick: 62}}
	requireOK(t, c.decide(68, 2, a.Team))
	requireOK(t, c.finish(75))
	out, err := c.result("de_test", 64)
	requireOK(t, err)
	if len(out.Rounds) != 2 || len(out.Players) != 2 || out.Rounds[1].StartTick != 60 || out.Rounds[1].Winner != "CT" || !reflect.DeepEqual(out.frames, []frame{{Tick: 62}}) {
		t.Fatalf("restore failed %+v", out)
	}
}

func TestSkipAbortedDrawsAndRejectMissingRounds(t *testing.T) {
	c := collector{}
	p := person(1, common.TeamTerrorists)
	requireOK(t, c.begin(40, 0, []*common.Player{p}))
	requireOK(t, c.decide(50, 0, common.TeamSpectators))
	requireOK(t, c.finish(55))
	requireOK(t, c.begin(60, 0, []*common.Player{p}))
	requireOK(t, c.finish(75))
	if _, err := c.result("de_test", 64); err != errNoRounds {
		t.Fatalf("unfinished round: %v", err)
	}
	requireOK(t, c.begin(80, 1, []*common.Player{p}))
	requireOK(t, c.decide(88, 2, p.Team))
	requireOK(t, c.finish(95))
	if _, err := c.result("de_test", 64); err != errDemo {
		t.Fatalf("accepted a missing round: %v", err)
	}
}

func TestNoInferredFramesAndNoMismatchedBounds(t *testing.T) {
	c := collector{q: request{round: 1, start: 25, end: 52}}
	p := person(1, common.TeamTerrorists)
	requireOK(t, c.begin(25, 0, []*common.Player{p}))
	r := c.current
	if !r.capture || r.wantsFrame(24, 64) || !r.wantsFrame(25, 64) || r.wantsFrame(25, math.NaN()) {
		t.Fatal("bad replay capture start")
	}
	requireOK(t, r.sample(25, []*common.Player{p}))
	if len(r.frames) != 0 {
		t.Fatal("created a frame without a pawn")
	}
	r.frames = []frame{{Tick: 25}}
	r.lastTick = 25
	if r.wantsFrame(32, 64) || !r.wantsFrame(33, 64) || r.wantsFrame(40, 128) || !r.wantsFrame(41, 128) {
		t.Fatal("unexpected sampling interval")
	}
	requireOK(t, c.decide(48, 1, p.Team))
	requireOK(t, c.finish(53))
	if _, err := c.result("de_test", 64); err != errMissingRound {
		t.Fatalf("mismatched end tick accepted: %v", err)
	}
}

func TestSameTickFriendlyAndSuicideDeathsRemainOrdered(t *testing.T) {
	c := collector{}
	a, b := person(1, common.TeamTerrorists), person(2, common.TeamTerrorists)
	requireOK(t, c.begin(12, 0, []*common.Player{a, b}))
	for _, v := range []*common.Player{b, a} {
		requireOK(t, c.current.killed(30, events.Kill{Killer: a, Victim: v}))
	}
	if c.current.Kills[0].Victim != "2" || c.current.Kills[1].Victim != "1" {
		t.Errorf("order changed: %+v", c.current.Kills)
	}
	if err := c.decide(30, 2, common.TeamCounterTerrorists); err != errDemo {
		t.Fatal("wrong completed counter")
	}
}
