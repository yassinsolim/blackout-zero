export type ArenaRules = 'tdm' | 'ffa';
export type Streak = 'uav' | 'airstrike' | 'gunship';

export const STREAKS: readonly { kills: number; streak: Streak; name: string }[] = [
  { kills: 3, streak: 'uav', name: 'UAV Radar Sweep' },
  { kills: 5, streak: 'airstrike', name: 'Precision Airstrike' },
  { kills: 7, streak: 'gunship', name: 'Gunship Support' },
];

export const RULES: Record<ArenaRules, { scoreLimit: number; timeLimit: number }> = {
  tdm: { scoreLimit: 50, timeLimit: 600 },
  ffa: { scoreLimit: 20, timeLimit: 600 },
};

/** Counts kills in one life and banks the rewards until they are called in. */
export class StreakTracker {
  kills = 0;
  readonly banked: Streak[] = [];

  /** Returns the streak just earned. Thresholds repeat after the last one. */
  onKill(): Streak | null {
    this.kills++;
    const last = STREAKS[STREAKS.length - 1].kills;
    const inCycle = ((this.kills - 1) % last) + 1;
    const earned = STREAKS.find((s) => s.kills === inCycle);
    if (!earned) return null;
    this.banked.push(earned.streak);
    return earned.streak;
  }

  /** Banked rewards survive death; progress does not. */
  onDeath(): void {
    this.kills = 0;
  }

  /** Uses the most recent reward. */
  use(): Streak | null {
    return this.banked.pop() ?? null;
  }
}

export interface ScoreEntry {
  id: number;
  name: string;
  team: number;
  kills: number;
  deaths: number;
}

/** Score, clock and win condition. In free-for-all every player is their own team. */
export class Match {
  readonly scores = new Map<number, number>();
  timeLeft: number;
  winner: number | null = null;
  ended = false;

  constructor(
    readonly rules: ArenaRules,
    readonly entries: ScoreEntry[],
  ) {
    this.timeLeft = RULES[rules].timeLimit;
    for (const e of entries) this.scores.set(e.team, 0);
  }

  get limit(): number {
    return RULES[this.rules].scoreLimit;
  }

  score(team: number): number {
    return this.scores.get(team) ?? 0;
  }

  /** Killing yourself counts as a death and nothing else. */
  kill(killerId: number, victimId: number): void {
    if (this.ended) return;
    const victim = this.entries.find((e) => e.id === victimId);
    const killer = this.entries.find((e) => e.id === killerId);
    if (victim) victim.deaths++;
    if (!killer || killer === victim) return;
    killer.kills++;
    const score = this.score(killer.team) + 1;
    this.scores.set(killer.team, score);
    if (score >= this.limit) this.finish();
  }

  tick(dt: number): void {
    if (this.ended) return;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft === 0) this.finish();
  }

  /** Best rival score, for the HUD. */
  bestOther(team: number): number {
    let best = 0;
    for (const [t, s] of this.scores) if (t !== team && s > best) best = s;
    return best;
  }

  ranking(): ScoreEntry[] {
    return [...this.entries].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  }

  private finish(): void {
    this.ended = true;
    const sorted = [...this.scores].sort((a, b) => b[1] - a[1]);
    this.winner = sorted.length > 1 && sorted[0][1] === sorted[1][1] ? null : sorted[0][0];
  }
}
