import type { DirectReplay, DirectRound, DirectSummary } from 'csdm/common/types/direct-review';

export type SummaryRecord = { summary: DirectSummary; contentId: string };
export type RoundWindow = Pick<DirectRound, 'number' | 'startTick' | 'endTick'>;

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('direct-invalid');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function tick(value: unknown): value is number {
  return isNumber(value) && value >= 0 && Number.isSafeInteger(value);
}

function steam(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
}

function optionalSteam(value: unknown): value is string {
  return value === '' || steam(value);
}

// Project the parser response onto the summary schema before persistence. In particular a
// malformed or future reader cannot append frame data to the small persistent summary.
export function decodeSummary(value: unknown): SummaryRecord {
  check(isObject(value));
  const { contentId, mapName, tickRate, players, rounds } = value;
  check(typeof contentId === 'string' && /^[0-9a-f]{64}$/.test(contentId));
  check(typeof mapName === 'string' && mapName.length > 0 && mapName.length <= 512);
  check(isNumber(tickRate) && tickRate > 0);
  check(isArray(players) && players.length && isArray(rounds) && rounds.length);
  const names = new Set<string>();
  const roster = players.map((player) => {
    check(isObject(player) && steam(player.id) && typeof player.name === 'string' && !names.has(player.id));
    names.add(player.id);
    return { id: player.id, name: player.name };
  });
  let lastNumber = 0;
  let previousEnd = -1;
  const decoded = rounds.map((round): DirectRound => {
    check(isObject(round));
    const { number, startTick, endTick, decisionTick, winner, players: participants, kills } = round;
    check(
      tick(number) &&
        number > lastNumber &&
        tick(startTick) &&
        startTick > previousEnd &&
        tick(endTick) &&
        endTick > startTick,
    );
    lastNumber = number;
    previousEnd = endTick;
    check(decisionTick === undefined || (tick(decisionTick) && decisionTick >= startTick && decisionTick <= endTick));
    check(winner === 'T' || winner === 'CT' || winner === '');
    check(isArray(participants) && participants.length && isArray(kills));
    const ids = new Set<string>();
    return {
      number,
      startTick,
      endTick,
      winner,
      ...(tick(decisionTick) ? { decisionTick } : {}),
      players: participants.map((player) => {
        check(isObject(player));
        const { id, side, damage } = player;
        check(steam(id) && names.has(id) && !ids.has(id) && (side === 'T' || side === 'CT') && tick(damage));
        ids.add(id);
        return { id, side, damage };
      }),
      kills: kills.map((kill) => {
        check(isObject(kill));
        const { tick: event, killer, victim, assister, headshot } = kill;
        check(tick(event) && event >= startTick && event <= endTick && typeof headshot === 'boolean');
        check(optionalSteam(killer) && optionalSteam(victim) && optionalSteam(assister));
        return { tick: event, killer, victim, assister, headshot };
      }),
    };
  });
  return { contentId, summary: { mapName, tickRate, players: roster, rounds: decoded } };
}

export function decodeReplay(value: unknown, contentId: string, round: RoundWindow): DirectReplay {
  check(isObject(value));
  if (value.contentId !== contentId) throw new Error('direct-stale');
  check(value.number === round.number && isArray(value.frames) && value.frames.length);
  let lastTick = round.startTick - 1;
  return {
    number: round.number,
    frames: value.frames.map((frame) => {
      check(isObject(frame) && tick(frame.tick) && frame.tick > lastTick && frame.tick <= round.endTick);
      lastTick = frame.tick;
      check(isArray(frame.players));
      const ids = new Set<string>();
      return {
        tick: frame.tick,
        players: frame.players.map((player) => {
          check(isObject(player));
          const { id, x, y, z, yaw, hp } = player;
          check(
            steam(id) &&
              !ids.has(id) &&
              isNumber(x) &&
              isNumber(y) &&
              isNumber(z) &&
              isNumber(yaw) &&
              isNumber(hp) &&
              hp > 0,
          );
          ids.add(id);
          return { id, x, y, z, yaw, hp };
        }),
      };
    }),
  };
}

export function decodeEntries(value: unknown) {
  check(isObject(value) && isArray(value.entries) && value.entries.length <= 512);
  const names = new Set<string>();
  return value.entries.map((entry) => {
    check(isObject(entry));
    const { name, size } = entry;
    check(typeof name === 'string' && name.length <= 4096 && /\.dem$/i.test(name));
    check(!/[:\0]/.test(name) && !name.split(/[\\/]/).some((part) => !part || part === '.' || part === '..'));
    check(!names.has(name) && tick(size) && size > 0 && size <= 2 * 1024 ** 3);
    names.add(name);
    return { name, size };
  });
}
