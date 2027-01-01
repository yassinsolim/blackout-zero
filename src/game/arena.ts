import * as THREE from 'three';
import { Bot, type BotEnv, type Combatant } from '../ai/bot';
import type { Personality } from '../ai/human';
import type { NavGraph } from '../ai/navgraph';
import { DIFFICULTY, scoreSpawn } from '../ai/utility';
import { Character } from '../engine/characters';
import { GeoBatch } from '../engine/geo';
import { clamp, dirFromAngles, dist, yawTo, type Rng, type Vec3 } from '../engine/math';
import type { InputFrame } from '../input/input';
import type { ArenaMap, SpawnPoint } from '../maps/types';
import { Gunship, roundDamage, type Round } from '../modes/gunship';
import { Match, STREAKS, StreakTracker, type ArenaRules } from '../modes/tdm';
import { makeHit, type CollisionWorld, type HitZone, type Target } from '../physics/collision';
import { Minimap, type Blip } from '../ui/minimap';
import { shotDamage } from '../weapons/ballistics';
import { WEAPON_ORDER, type WeaponId } from '../weapons/defs';
import { Weapon } from '../weapons/weapon';
import { GunshipView } from './gunshipView';
import { Session, type GameContext } from './session';

const NAMES = ['Rook', 'Vandal', 'Sable', 'Mercer', 'Kestrel', 'Dagger', 'Halcyon', 'Brandt', 'Onyx', 'Wraith', 'Tully'];
const LOADOUTS: readonly WeaponId[] = ['m416', 'vx7', 'm416', 'm870', 'ax50', 'vx7'];
const PEOPLE: readonly Personality[] = ['entry', 'anchor', 'flanker'];
const RESPAWN = 3;
const UAV_TIME = 24;
const UAV_SWEEP = 2;
const PING_TIME = 2.2;
const BLAST_RADIUS = 6.5;
/** Bots trade fire with each other for a little longer, so the player decides matches. */
const BOT_VS_BOT = 0.6;

interface Ping {
  x: number;
  z: number;
  at: number;
}

interface Bomb extends Vec3 {
  at: number;
}

function buildJet(): THREE.Mesh {
  const g = new GeoBatch();
  g.tube(0.1, 0.75, 9, [0, 0, 0], 0x2a2f36, 12);
  g.sharp(9, 0.12, 2.4, [0, 0, 1], 0x23272d);
  g.sharp(3.8, 0.1, 1.3, [0, 0, 4], 0x23272d);
  for (const s of [-1, 1]) g.sharp(0.1, 1.7, 1.4, [s * 0.7, 0.9, 3.9], 0x23272d, [0, 0, s * -0.3]);
  const mesh = new THREE.Mesh(g.build(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
  mesh.visible = false;
  return mesh;
}

/** Team deathmatch or free-for-all against bots. */
export class ArenaSession extends Session implements BotEnv {
  readonly world: CollisionWorld;
  readonly nav: NavGraph;
  readonly rng: Rng;
  readonly match: Match;
  readonly streaks = new StreakTracker();
  readonly bots: Bot[] = [];
  private readonly everyone: Combatant[];
  private readonly foes = new Map<number, Combatant[]>();
  private readonly bodies = new Map<number, Character>();
  private readonly minimap: Minimap;
  private readonly pings = new Map<number, Ping>();
  private readonly blips: Blip[] = [];
  private uavLeft = 0;
  private bombs: Bomb[] = [];
  private readonly jet = buildJet();
  private readonly jetDir: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly jetAim: Vec3 = { x: 0, y: 0, z: 0 };
  private jetAt = -99;
  private readonly gunship: Gunship;
  private readonly gunshipView = new GunshipView();
  private droneIn = 0;
  private respawnIn = 0;
  private lookTimer = 0;
  private readonly aim: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly probe = makeHit();

  constructor(ctx: GameContext, private readonly map: ArenaMap, readonly rules: ArenaRules) {
    super(ctx);
    this.world = ctx.stage.world;
    this.nav = ctx.stage.nav;
    this.rng = ctx.rng;
    const teams = rules === 'tdm';
    const count = teams ? 11 : 7;
    for (let i = 0; i < count; i++) {
      const id = i + 1;
      const team = teams ? (i < 5 ? 0 : 1) : id;
      const bot = new Bot(id, NAMES[i], team, ctx.settings.difficulty, LOADOUTS[i % LOADOUTS.length], PEOPLE[i % PEOPLE.length]);
      this.bots.push(bot);
      const body = new Character(team === 0 ? 'ally' : 'enemy');
      this.bodies.set(id, body);
      this.dynamic.add(body.root);
    }
    this.everyone = [this.player, ...this.bots];
    for (const c of this.everyone) this.foes.set(c.id, this.everyone.filter((o) => o.team !== c.team));
    this.match = new Match(rules, this.everyone.map(({ id, name, team }) => ({ id, name, team, kills: 0, deaths: 0 })));

    this.gunship = new Gunship(this.world, this.rng);
    this.dynamic.add(this.jet, this.gunshipView.group);
    this.minimap = new Minimap(ctx.hud.mapCanvas, map);

    const used = [0, 0];
    for (const c of this.everyone) {
      const side = teams ? c.team : c.id % 2;
      const own = this.map.spawns.filter((s) => s.team === side);
      this.place(c, own[(3 + used[side]++) % own.length]);
    }
    ctx.hud.banner(teams ? 'TEAM DEATHMATCH' : 'FREE-FOR-ALL', `FIRST TO ${this.match.limit} KILLS`, 'info', 3.4);
  }

  override dispose(): void {
    for (const b of this.bodies.values()) b.dispose();
    this.jet.geometry.dispose();
    (this.jet.material as THREE.Material).dispose();
    this.gunshipView.dispose();
    super.dispose();
  }

  // --- what bots may ask for -------------------------------------------------

  enemiesOf(bot: Bot): readonly Combatant[] {
    return this.foes.get(bot.id)!;
  }

  shoot(bot: Bot, from: Vec3, dir: Vec3, first: boolean): void {
    const { fx, audio } = this.ctx;
    const def = bot.weapon.def;
    const hit = this.cast(from, dir, def.range, bot.team, bot.id);
    const muzzle = { x: from.x + dir.x * 0.85, y: from.y + dir.y * 0.85 - 0.14, z: from.z + dir.z * 0.85 };
    if (first) {
      audio.shot(bot.loadout, false, from);
      fx.botFlash(muzzle);
      if (bot.team !== this.player.team) this.ping(bot);
    }
    fx.tracer(muzzle, hit.point, bot.team === 0 ? 0x9fd0ff : 0xffb070, false);
    if (!hit.target) {
      if (hit.surface) this.impact(hit, 0.6, first);
      return;
    }
    const damage = shotDamage(def, hit.t, hit.zone);
    if (hit.target.id === this.player.id) {
      if (this.hurtPlayer(damage * DIFFICULTY[bot.difficulty].damage, bot.pos)) this.kill(bot, this.player, def.name, hit.zone === 'head');
      return;
    }
    fx.blood(hit.point, dir, false, hit.zone === 'head');
    this.hurtBot(hit.target as Bot, damage * BOT_VS_BOT, bot, def.name, hit.zone === 'head');
  }

  // --- session hooks ---------------------------------------------------------

  protected targets(): readonly Target[] {
    return this.everyone;
  }

  protected hitTarget(target: Target, damage: number, zone: HitZone, melee: boolean): void {
    const head = zone === 'head';
    const died = this.hurtBot(target as Bot, damage, this.player, melee ? 'MELEE' : this.player.weapon.def.name, head);
    this.ctx.hud.hit(head ? 'head' : 'body', died);
    this.ctx.audio.play(died ? 'kill' : head ? 'headshot' : 'hit', null, 0.8);
    if (died) this.ctx.hud.popup(head ? '+100 HEADSHOT' : '+100', head ? 'head' : '');
  }

  protected interact(): boolean {
    return false;
  }

  protected useStreak(): void {
    const streak = this.streaks.use();
    const { audio, hud } = this.ctx;
    if (!streak) {
      audio.play('deny', null, 0.6);
      return;
    }
    if (streak === 'uav') {
      this.uavLeft = UAV_TIME;
      hud.banner('UAV ONLINE', 'ENEMY POSITIONS ON RADAR', 'gold');
    } else if (streak === 'gunship') {
      this.gunship.call(this.player.pos);
      hud.banner('GUNSHIP ON STATION', 'STAY CLEAR OF THE LIGHT', 'gold');
    } else {
      this.callAirstrike();
      hud.banner('AIRSTRIKE INBOUND', 'DANGER CLOSE', 'danger');
    }
  }

  protected simulate(dt: number): void {
    this.match.tick(dt);
    for (const b of this.bots) {
      if (b.alive) b.update(dt, this);
      else if ((b.respawn -= dt) <= 0) this.place(b, this.pickSpawn(b));
    }
    if (!this.player.alive && (this.respawnIn -= dt) <= 0) this.place(this.player, this.pickSpawn(this.player));
    this.updateUav(dt);
    while (this.bombs.length && this.bombs[0].at <= this.time) this.detonate(this.bombs.shift()!);
    this.gunship.update(dt, this.foes.get(this.player.id)!, this.cannonFire, this.cannonHit);
    if (this.match.ended) this.finish();
  }

  protected present(dt: number, input: InputFrame): void {
    const { hud } = this.ctx;
    for (const b of this.bots) {
      const body = this.bodies.get(b.id)!;
      const v = b.body.vel;
      const speed = Math.hypot(v.x, v.z);
      if (b.alive) {
        body.root.position.set(b.pos.x, b.pos.y, b.pos.z);
        body.root.rotation.y = b.body.yaw;
      }
      const forward = speed > 0.1 ? (-Math.sin(b.body.yaw) * v.x - Math.cos(b.body.yaw) * v.z) / speed : 0;
      body.update(dt, { speed, forward, crouch: b.body.crouch, pitch: b.pitch, attack: 0 });
    }

    const t = this.time - this.jetAt;
    this.jet.visible = t > 0 && t < 3;
    if (this.jet.visible) {
      const d = (t - 1.5) * 75;
      this.jet.position.set(this.jetAim.x + this.jetDir.x * d, 24, this.jetAim.z + this.jetDir.z * d);
    }

    if (this.gunship.active && (this.droneIn -= dt) <= 0) {
      this.droneIn = 2.6;
      this.ctx.audio.play('gunship', this.gunship.pos, 2.4);
    }
    this.gunshipView.update(this.gunship, this.time);

    this.drawRadar();
    const { arena } = hud;
    const mine = this.match.score(this.player.team);
    const theirs = this.match.bestOther(this.player.team);
    arena.us.text(String(mine));
    arena.them.text(String(theirs));
    arena.usBar.style.transform = `scaleX(${mine / this.match.limit})`;
    arena.themBar.style.transform = `scaleX(${theirs / this.match.limit})`;
    const left = Math.ceil(this.match.timeLeft);
    arena.clock.text(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    arena.limit.text(`TO ${this.match.limit}`);
    STREAKS.forEach((s, i) => {
      arena.streaks[i].classList.toggle('ready', this.streaks.banked.includes(s.streak));
      arena.streaks[i].classList.toggle('active', (s.streak === 'uav' && this.uavLeft > 0) || (s.streak === 'gunship' && this.gunship.active));
    });
    hud.scoreboard(input.scoreboard ? this.match.ranking() : null, this.rules === 'tdm', [this.match.score(0), this.match.score(1)]);
    hud.prompt(this.player.alive || this.result ? null : `RESPAWNING IN ${Math.max(1, Math.ceil(this.respawnIn))}`);

    this.lookTimer -= dt;
    if (this.lookTimer <= 0) {
      this.lookTimer = 0.1;
      const p = this.player;
      const hit = p.alive ? this.cast(this.eye, dirFromAngles(p.body.yaw, p.pitch, this.aim), 60, p.team, p.id) : null;
      hud.target(hit?.target ? (hit.target as Bot).name : null);
    }
  }

  // --- rules -----------------------------------------------------------------

  private place(c: Combatant, at: SpawnPoint): void {
    if (c !== this.player) {
      (c as Bot).spawn(at, at.yaw);
      this.bodies.get(c.id)!.revive();
      return;
    }
    const p = this.player;
    p.place(at, at.yaw);
    p.weapons = WEAPON_ORDER.map((id) => new Weapon(id));
    p.weapon.raise();
    this.equipped();
  }

  private pickSpawn(c: Combatant): SpawnPoint {
    const living = this.everyone.filter((o) => o.alive && o !== c);
    const enemies = living.filter((o) => o.team !== c.team).map((o) => o.pos);
    const allies = living.filter((o) => o.team === c.team).map((o) => o.pos);
    let best: SpawnPoint = this.map.spawns[0];
    let bestScore = -Infinity;
    const consider = (s: SpawnPoint): void => {
      if (living.some((o) => dist(o.pos, s) < 1.3)) return;
      const eye = { x: s.x, y: s.y + 1.6, z: s.z };
      const score = scoreSpawn(s, enemies, allies, (e) => this.world.clear(eye, { x: e.x, y: e.y + 1.5, z: e.z })) + this.rng() * 4;
      if (score <= bestScore) return;
      bestScore = score;
      best = s;
    };
    for (const s of this.map.spawns) consider(s);
    if (this.rules === 'ffa') {
      for (let i = 0; i < 24; i++) {
        const id = Math.floor(this.rng() * this.nav.nodes.length);
        const n = this.nav.nodes[id];
        if (this.nav.isReachable(id) && n.y < 0.1) consider({ ...n, yaw: yawTo(n, { x: 0, y: 0, z: 0 }), team: 0 });
      }
    }
    return best;
  }

  /** Returns true when the bot dies. */
  private hurtBot(bot: Bot, damage: number, by: Combatant, weapon: string, head: boolean, streak = true): boolean {
    if (!bot.alive) return false;
    // Bombs and cannon rounds fall from the sky: they do not tell where the player is.
    bot.hurt(damage, streak ? by : null, this.rng);
    this.bodies.get(bot.id)!.hit();
    if (bot.health > 0) return false;
    this.kill(by, bot, weapon, head, streak);
    return true;
  }

  private kill(killer: Combatant, victim: Combatant, weapon: string, head: boolean, streak = true): void {
    const { hud, audio } = this.ctx;
    const me = this.player;
    this.match.kill(killer.id, victim.id);
    const mine = killer === me || victim === me;
    hud.feed(killer.name, victim.name, weapon, head, killer.team === me.team ? 'us' : 'them', mine);
    if (victim === me) {
      this.respawnIn = RESPAWN;
      this.streaks.onDeath();
      hud.banner('YOU DIED', `${killer.name.toUpperCase()}  //  ${weapon}`, 'danger', 2);
    } else {
      victim.alive = false;
      (victim as Bot).respawn = RESPAWN + this.rng() * 1.5;
      const away = Math.cos(yawTo(victim.pos, killer.pos) - victim.body.yaw);
      this.bodies.get(victim.id)!.die(away > 0 ? 1 : -1);
      this.pings.delete(victim.id);
    }
    if (killer !== me || !streak) return;
    const earned = this.streaks.onKill();
    if (!earned) return;
    const s = STREAKS.find((x) => x.streak === earned)!;
    audio.play('streak');
    hud.banner(s.name.toUpperCase(), `${this.streaks.kills} KILL STREAK  //  PRESS Q`, 'gold');
  }

  private ping(c: Combatant): void {
    const p = this.pings.get(c.id);
    if (p) Object.assign(p, { x: c.pos.x, z: c.pos.z, at: this.time });
    else this.pings.set(c.id, { x: c.pos.x, z: c.pos.z, at: this.time });
  }

  private updateUav(dt: number): void {
    if (this.uavLeft <= 0) return;
    const before = Math.ceil(this.uavLeft / UAV_SWEEP);
    if (this.uavLeft === UAV_TIME) this.sweep();
    this.uavLeft = Math.max(0, this.uavLeft - dt);
    if (this.uavLeft > 0 && Math.ceil(this.uavLeft / UAV_SWEEP) !== before) this.sweep();
  }

  private sweep(): void {
    this.ctx.audio.play('uav', null, 0.7);
    for (const e of this.foes.get(this.player.id)!) if (e.alive) this.ping(e);
  }

  private drawRadar(): void {
    const { blips } = this;
    blips.length = 0;
    for (const b of this.bots)
      if (b.alive && b.team === this.player.team) blips.push({ x: b.pos.x, z: b.pos.z, yaw: b.body.yaw, kind: 'ally', alpha: 1 });
    for (const p of this.pings.values()) {
      const alpha = clamp(1.3 - (this.time - p.at) / PING_TIME, 0, 1);
      if (alpha > 0) blips.push({ x: p.x, z: p.z, yaw: 0, kind: 'enemy', alpha });
    }
    const phase = this.uavLeft > 0 ? 1 - (this.uavLeft % UAV_SWEEP) / UAV_SWEEP : -1;
    this.minimap.draw(this.player.pos, this.player.body.yaw, blips, phase);
  }

  /** Five bombs in a line through the crosshair, or through the nearest enemy when it points at the sky. */
  private callAirstrike(): void {
    const p = this.player;
    const dir = dirFromAngles(p.body.yaw, p.pitch, this.aim);
    const hit = this.world.raycast(this.eye, dir, 90, this.probe);
    let at: Vec3 = { x: this.eye.x + dir.x * this.probe.t, y: 0, z: this.eye.z + dir.z * this.probe.t };
    if (!hit) {
      const alive = this.foes.get(p.id)!.filter((e) => e.alive).sort((a, b) => dist(a.pos, p.pos) - dist(b.pos, p.pos));
      if (alive.length) at = { ...alive[0].pos };
    }
    const { minX, maxX, minZ, maxZ } = this.ctx.stage.map.bounds;
    dirFromAngles(p.body.yaw, 0, this.jetDir);
    Object.assign(this.jetAim, at);
    this.jet.rotation.y = p.body.yaw;
    this.jetAt = this.time + 0.4;
    this.ctx.audio.play('jet', { x: at.x, y: 14, z: at.z }, 1.6);
    for (let i = 0; i < 5; i++) {
      const x = clamp(at.x + this.jetDir.x * (i - 2) * 3.4, minX + 0.5, maxX - 0.5);
      const z = clamp(at.z + this.jetDir.z * (i - 2) * 3.4, minZ + 0.5, maxZ - 0.5);
      this.world.raycast({ x, y: 15, z }, { x: 0, y: -1, z: 0 }, 16, this.probe);
      this.bombs.push({ x, y: 15 - this.probe.t, z, at: this.time + 1.9 + i * 0.15 });
    }
  }

  private detonate(b: Bomb): void {
    const { fx, audio } = this.ctx;
    fx.explosion(b);
    audio.play('explosion', b, 1.5, 0.9 + this.rng() * 0.2);
    this.shake(clamp(1.1 - dist(b, this.player.pos) / 38, 0.15, 0.9));
    const from = { x: b.x, y: b.y + 0.9, z: b.z };
    for (const e of this.foes.get(this.player.id)!) {
      const d = dist(e.pos, b);
      if (!e.alive || d > BLAST_RADIUS) continue;
      const shielded = !this.world.clear(from, { x: e.pos.x, y: e.pos.y + 1.1, z: e.pos.z });
      const damage = 260 * (1 - d / BLAST_RADIUS) * (shielded ? 0.35 : 1);
      if (this.hurtBot(e as Bot, damage, this.player, 'AIRSTRIKE', false, false)) {
        this.ctx.hud.hit('kill', true);
        this.ctx.hud.popup('+100');
      }
    }
  }

  private readonly cannonFire = (to: Round): void => {
    const from = this.gunship.pos;
    this.ctx.fx.tracer(from, to, 0xffc46a, true);
    this.ctx.audio.play('autocannon', from, 2, 0.92 + Math.random() * 0.16);
  };

  private readonly cannonHit = (at: Round): void => {
    const { fx, audio, hud } = this.ctx;
    fx.explosion(at, 0.35);
    audio.play('explosion', at, 0.6, 1.5 + Math.random() * 0.3);
    this.shake(clamp(0.35 - dist(at, this.player.pos) / 45, 0, 0.3));
    const from = { x: at.x, y: at.y + 0.6, z: at.z };
    for (const e of this.foes.get(this.player.id)!) {
      if (!e.alive) continue;
      const damage = roundDamage(dist(e.pos, at), !this.world.clear(from, { x: e.pos.x, y: e.pos.y + 1, z: e.pos.z }));
      if (damage > 0 && this.hurtBot(e as Bot, damage, this.player, 'GUNSHIP', false, false)) {
        hud.hit('kill', true);
        hud.popup('+100');
      }
    }
  };

  private finish(): void {
    const { winner, entries } = this.match;
    const me = entries.find((e) => e.id === this.player.id)!;
    const won = winner === this.player.team;
    this.ctx.audio.play(won ? 'win' : 'sting');
    this.result = {
      title: winner === null ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT',
      won,
      lines: [
        ['Score', `${this.match.score(this.player.team)} - ${this.match.bestOther(this.player.team)}`],
        ['Kills', String(me.kills)],
        ['Deaths', String(me.deaths)],
        ['K/D', (me.kills / Math.max(1, me.deaths)).toFixed(2)],
      ],
    };
  }

  snapshot(): Record<string, unknown> {
    return {
      mode: this.rules,
      score: [this.match.score(this.player.team), this.match.bestOther(this.player.team)],
      timeLeft: this.match.timeLeft,
      streak: this.streaks.kills,
      banked: [...this.streaks.banked],
      uav: this.uavLeft,
      gunship: { left: this.gunship.timeLeft, fired: this.gunship.fired, ...this.gunship.pos },
      radar: this.blips.filter((b) => b.kind === 'enemy').length,
      kills: this.match.entries[0].kills,
      deaths: this.match.entries[0].deaths,
      bots: this.bots.map((b) => ({
        id: b.id, team: b.team, personality: b.personality, alive: b.alive, action: b.action, health: b.health, x: b.pos.x, y: b.pos.y, z: b.pos.z, h: b.height,
      })),
    };
  }
}
