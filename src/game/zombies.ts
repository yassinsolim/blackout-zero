import { BOARDS, separate, Zombie, type Barrier, type ZombieEnv } from '../ai/zombie';
import type { NavGraph } from '../ai/navgraph';
import { Character } from '../engine/characters';
import { clamp, dist, dist2D, yawTo, type Rng, type Vec3 } from '../engine/math';
import type { InputFrame } from '../input/input';
import type { FixtureSpot, ZombiesMap } from '../maps/compound';
import {
  ammoCost, CRATE_COST, MysteryCrate, PERKS, perkHealth, perkMods, POINTS, UPGRADE_COST, WALL_COST, Wallet, type PerkId,
} from '../modes/economy';
import { KINDS, pickKind, WaveDirector, type ZombieKind } from '../modes/waves';
import type { CollisionWorld, HitZone, Target } from '../physics/collision';
import { TRACER_COLORS, WEAPONS, type WeaponId } from '../weapons/defs';
import { Weapon } from '../weapons/weapon';
import { Fixtures } from './fixtures';
import { Session, type GameContext } from './session';

const MAX_WEAPONS = 2;
const REACH = 2.1;
const CORPSE_TIME = 6;
const RISE_TIME = 1.1;
/** Boards that still pay in one round, so rebuilding cannot be farmed. */
const PAID_BOARDS = 12;

/** Something the player can use from `pos`. `label` returns null when there is nothing to do. */
interface Station {
  pos: Vec3;
  label(): { text: string; cost: number } | null;
  use(): void;
}

interface Walker {
  z: Zombie;
  body: Character;
  age: number;
}

const infront = (s: FixtureSpot, d: number): Vec3 => ({ x: s.x + Math.sin(s.yaw) * d, y: 0, z: s.z + Math.cos(s.yaw) * d });

/** Endless rounds of the dead. */
export class ZombiesSession extends Session implements ZombieEnv {
  readonly world: CollisionWorld;
  readonly nav: NavGraph;
  readonly rng: Rng;
  readonly field: Float32Array;
  readonly waves = new WaveDirector();
  readonly wallet = new Wallet();
  readonly crate = new MysteryCrate();
  readonly perks = new Set<PerkId>();
  readonly barriers: Barrier[];
  private readonly fixtures: Fixtures;
  private readonly stations: Station[];
  private walkers: Walker[] = [];
  private zombies: Zombie[] = [];
  private readonly spare = new Map<ZombieKind, Character[]>();
  private nextId = 1;
  private fieldNode = -1;
  private fieldTimer = 0;
  private groan = 3;
  private paidBoards = 0;
  private near: Station | null = null;
  kills = 0;
  headshots = 0;

  constructor(ctx: GameContext, private readonly map: ZombiesMap) {
    super(ctx);
    this.barriers = map.windows.map((w) => ({ x: w.x, z: w.z, nx: w.nx, nz: w.nz, boards: BOARDS, climber: null }));
    this.fixtures = new Fixtures(map);
    this.world = ctx.stage.world;
    this.nav = ctx.stage.nav;
    this.rng = ctx.rng;
    this.field = new Float32Array(this.nav.nodes.length);
    this.dynamic.add(this.fixtures.group);
    // Ready-made bodies, so the first waves never build one mid-fight.
    for (const [kind, n] of [['walker', 10], ['sprinter', 4], ['brute', 2]] as const)
      this.spare.set(kind, Array.from({ length: n }, () => this.makeBody(kind)));
    this.stations = this.buildStations();

    const p = this.player;
    p.weapons = [new Weapon('usp45')];
    p.place(map.spawn, map.spawn.yaw);
    p.weapon.raise();
    this.equipped();
    ctx.hud.zombies.perks.replaceChildren();
    ctx.hud.zombies.round.text('');
    ctx.hud.banner(map.name.toUpperCase(), 'HOLD THE WINDOWS', 'danger', 3.4);
  }

  override dispose(): void {
    for (const w of this.walkers) w.body.dispose();
    for (const list of this.spare.values()) for (const b of list) b.dispose();
    this.fixtures.dispose();
    super.dispose();
  }

  get prey(): { pos: Vec3; alive: boolean } {
    return this.player;
  }

  private makeBody(kind: ZombieKind): Character {
    const body = new Character(kind, KINDS[kind].scale);
    body.root.visible = false;
    this.dynamic.add(body.root);
    return body;
  }

  // --- what zombies do to the world ------------------------------------------

  strike(z: Zombie): void {
    if (this.hurtPlayer(KINDS[z.kind].damage, z.pos)) this.finish();
  }

  tear(b: Barrier): void {
    b.boards = Math.max(0, b.boards - 1);
    const at = { x: b.x, y: 1.5, z: b.z };
    this.ctx.audio.play('board', at, 1, 0.9 + Math.random() * 0.2);
    this.ctx.fx.splinters(at);
  }

  // --- session hooks ---------------------------------------------------------

  protected targets(): readonly Target[] {
    return this.zombies;
  }

  protected override isSoldier(): boolean {
    return false;
  }

  protected useStreak(): void {}

  protected hitTarget(target: Target, damage: number, zone: HitZone, melee: boolean): void {
    const z = target as Zombie;
    const { hud, audio } = this.ctx;
    const head = zone === 'head';
    const died = z.hurt(damage);
    const walker = this.walkers.find((w) => w.z === z)!;
    walker.body.hit();
    hud.hit(head ? 'head' : 'body', died);
    audio.play(died ? 'kill' : head ? 'headshot' : 'hit', null, 0.75);
    if (!died) {
      this.pay(POINTS.hit);
      return;
    }
    this.kills++;
    if (head) this.headshots++;
    const away = Math.cos(yawTo(z.pos, this.player.pos) - z.yaw);
    walker.body.die(away > 0 ? 1 : -1);
    audio.groan(z.pos, z.kind === 'brute' ? 0.6 : 1.15);
    this.pay(melee ? POINTS.melee : head ? POINTS.headshot : POINTS.kill, head ? 'head' : '');
  }

  protected interact(): boolean {
    const offer = this.near?.label();
    if (!offer) return false;
    if (this.wallet.points < offer.cost) {
      this.ctx.audio.play('deny');
      this.ctx.hud.popup('NOT ENOUGH POINTS', 'spend');
      return true;
    }
    this.near!.use();
    return true;
  }

  protected simulate(dt: number): void {
    const { audio, hud } = this.ctx;
    const alive = this.zombies.reduce((n, z) => n + (z.alive ? 1 : 0), 0);
    const event = this.waves.update(dt, alive);
    if (event === 'round-start') {
      this.paidBoards = 0;
      audio.play('wave', null, 0.9);
      hud.banner(`ROUND ${this.waves.round}`, this.waves.round === 5 ? 'SOMETHING HEAVY IS COMING' : '', 'danger', 3.2);
    } else if (event === 'spawn') this.spawn();

    this.fieldTimer -= dt;
    if (this.fieldTimer <= 0) {
      this.fieldTimer = 0.2;
      const node = this.nav.nearest(this.player.pos);
      if (node >= 0 && node !== this.fieldNode) {
        this.fieldNode = node;
        this.nav.flowField(this.player.pos, this.field);
      }
    }
    for (const w of this.walkers) {
      w.age += dt;
      if (w.age >= RISE_TIME || !w.z.alive) w.z.update(dt, this);
    }
    separate(this.zombies, dt, this.world);
    if (this.walkers.some((w) => w.z.deadFor > CORPSE_TIME)) this.bury();

    if (this.crate.update(dt)) audio.play('buy', infront(this.map.crate, 0), 1);
    this.groan -= dt;
    if (this.groan <= 0 && alive > 0) {
      this.groan = clamp(4.5 - alive * 0.18, 0.9, 4) * (0.6 + this.rng() * 0.8);
      const living = this.zombies.filter((z) => z.alive);
      const z = living[Math.floor(this.rng() * living.length)];
      audio.groan({ x: z.pos.x, y: z.pos.y + 1.5, z: z.pos.z }, z.kind === 'brute' ? 0.65 : z.kind === 'sprinter' ? 1.25 : 1);
    }
  }

  protected present(dt: number, input: InputFrame): void {
    const { hud } = this.ctx;
    for (const { z, body, age } of this.walkers) {
      const rise = Math.min(1, age / RISE_TIME);
      body.root.position.set(z.pos.x, z.pos.y - (1 - rise) * 1.9 * KINDS[z.kind].scale, z.pos.z);
      body.root.rotation.y = z.yaw;
      const v = z.body.vel;
      body.update(dt, { speed: z.state === 'climb' ? 1.4 : Math.hypot(v.x, v.z), forward: 1, crouch: 0, pitch: 0, attack: z.attack });
    }
    this.fixtures.update(dt, this.time, this.crate, this.barriers);

    this.near = this.player.alive ? this.findStation() : null;
    const offer = this.near?.label();
    const key = input.device === 'pad' ? '[X]' : input.device === 'touch' ? 'USE' : '[F]';
    hud.prompt(offer ? `${key}  ${offer.text}${offer.cost ? `  [${offer.cost}]` : ''}` : null);
    hud.zombies.points.text(String(this.wallet.points));
    hud.zombies.round.text(this.waves.round ? String(this.waves.round) : '');
    const left = this.waves.toSpawn + this.zombies.filter((z) => z.alive).length;
    hud.zombies.left.text(left ? `${left} LEFT` : this.result ? '' : `NEXT ROUND IN ${Math.max(0, Math.ceil(this.waves.intermission))}`);
  }

  // --- rules -----------------------------------------------------------------

  private pay(n: number, tone = ''): void {
    this.wallet.earn(n);
    this.ctx.hud.popup(`+${n}`, tone);
  }

  private charge(n: number): void {
    if (this.wallet.spend(n)) this.ctx.hud.popup(`-${n}`, 'spend');
  }

  private spawn(): void {
    // Near windows are likelier, so the player always has something to hold.
    const ranked = [...this.barriers].sort((a, b) => this.toPlayer(a) - this.toPlayer(b));
    const b = ranked[Math.floor(this.rng() ** 1.6 * ranked.length)];
    const out = 5 + this.rng() * 2.4;
    const side = (this.rng() - 0.5) * 5;
    const at = { x: b.x + b.nx * out + b.nz * side, y: 0, z: b.z + b.nz * out + b.nx * side };
    const kind = pickKind(this.waves.round, this.rng);
    const z = new Zombie(this.nextId++, kind, this.waves.round, b, at, this.rng);
    const body = this.spare.get(kind)!.pop() ?? this.makeBody(kind);
    body.revive();
    this.walkers.push({ z, body, age: 0 });
    this.zombies.push(z);
  }

  private toPlayer(b: Barrier): number {
    return Math.hypot(b.x - this.player.pos.x, b.z - this.player.pos.z);
  }

  private bury(): void {
    this.walkers = this.walkers.filter(({ z, body }) => {
      if (z.deadFor <= CORPSE_TIME) return true;
      body.root.visible = false;
      this.spare.get(z.kind)!.push(body);
      return false;
    });
    this.zombies = this.walkers.map((w) => w.z);
  }

  private findStation(): Station | null {
    const { pos, yaw } = this.player.body;
    let best: Station | null = null;
    let bestD = REACH;
    for (const s of this.stations) {
      const d = dist2D(s.pos, pos);
      if (d >= bestD) continue;
      const facing = d < 0.6 ? 1 : (-Math.sin(yaw) * (s.pos.x - pos.x) - Math.cos(yaw) * (s.pos.z - pos.z)) / d;
      if (facing < 0.35 || !s.label()) continue;
      best = s;
      bestD = d;
    }
    return best;
  }

  private buildStations(): Station[] {
    const p = this.player;
    const { audio, fx } = this.ctx;
    const list: Station[] = [];

    for (const w of this.map.wallBuys) {
      const id = w.weapon;
      list.push({
        pos: infront(w, 0),
        label: () => {
          const held = p.weapons.find((x) => x.id === id);
          if (!held) return { text: `Buy ${WEAPONS[id].name}`, cost: WALL_COST[id] };
          if (held.mag >= held.def.mag && held.reserve >= held.def.reserve) return null;
          return { text: `${held.def.name} ammo`, cost: ammoCost(id, held.upgraded) };
        },
        use: () => {
          const held = p.weapons.find((x) => x.id === id);
          this.charge(held ? ammoCost(id, held.upgraded) : WALL_COST[id]);
          audio.play('buy');
          if (held) held.refill();
          else this.give(id);
        },
      });
    }

    for (const s of this.map.perks) {
      const perk = PERKS[s.perk];
      list.push({
        pos: infront(s, 0.45),
        label: () => (this.perks.has(s.perk) ? null : { text: `${perk.name}  ${perk.effect}`, cost: perk.cost }),
        use: () => {
          this.charge(perk.cost);
          this.perks.add(s.perk);
          p.mods = perkMods(this.perks);
          p.maxHealth = perkHealth(this.perks);
          p.health = p.maxHealth;
          audio.play('perk');
          fx.burst({ x: s.x + Math.sin(s.yaw) * 0.6, y: 1.4, z: s.z + Math.cos(s.yaw) * 0.6 }, perk.color);
          const icon = document.createElement('div');
          icon.className = 'perk';
          icon.textContent = perk.glyph;
          icon.style.setProperty('--c', `#${perk.color.toString(16).padStart(6, '0')}`);
          this.ctx.hud.zombies.perks.append(icon);
        },
      });
    }

    list.push({
      pos: infront(this.map.crate, 0.45),
      label: () =>
        this.crate.state === 'idle'
          ? { text: 'Mystery crate', cost: CRATE_COST }
          : this.crate.state === 'offering'
            ? { text: `Take ${WEAPONS[this.crate.result].name}`, cost: 0 }
            : null,
      use: () => {
        const prize = this.crate.take();
        if (prize) {
          audio.play('buy');
          this.give(prize);
        } else if (this.crate.open(this.wallet, p.held, this.rng)) {
          this.ctx.hud.popup(`-${CRATE_COST}`, 'spend');
          audio.play('crate', { ...this.map.crate, y: 1 }, 1.4);
        }
      },
    });

    list.push({
      pos: infront(this.map.upgrade, 0.55),
      label: () => (p.weapon.upgraded ? null : { text: `Overcharge ${p.weapon.def.name}`, cost: UPGRADE_COST }),
      use: () => {
        this.charge(UPGRADE_COST);
        p.weapon.upgrade();
        p.weapon.raise();
        this.ctx.view.equip(p.weapon);
        this.fixtures.charge();
        audio.play('upgrade');
        fx.burst({ x: this.map.upgrade.x, y: 1.4, z: this.map.upgrade.z }, TRACER_COLORS[p.weapon.id]);
        this.ctx.hud.banner(p.weapon.def.name, 'OVERCHARGED', 'gold');
      },
    });

    for (const b of this.barriers) {
      list.push({
        pos: { x: b.x - b.nx * 0.5, y: 0, z: b.z - b.nz * 0.5 },
        label: () => (b.boards < BOARDS && !b.climber ? { text: 'Board up the window', cost: 0 } : null),
        use: () => {
          b.boards++;
          audio.play('hammer', { x: b.x, y: 1.4, z: b.z }, 1.2);
          if (this.paidBoards++ < PAID_BOARDS) this.pay(POINTS.board);
        },
      });
    }
    return list;
  }

  /** Adds a weapon, or swaps out the one in hand when both slots are full. */
  private give(id: WeaponId): void {
    const p = this.player;
    const weapon = new Weapon(id);
    if (p.weapons.length < MAX_WEAPONS) p.index = p.weapons.push(weapon) - 1;
    else p.weapons[p.index] = weapon;
    weapon.raise();
    this.equipped();
  }

  private finish(): void {
    this.ctx.audio.play('sting');
    const rounds = this.waves.round;
    this.result = {
      title: 'OVERRUN',
      won: false,
      lines: [
        ['Rounds survived', String(Math.max(0, rounds - 1))],
        ['Kills', String(this.kills)],
        ['Headshots', String(this.headshots)],
        ['Points earned', String(this.wallet.earned)],
      ],
    };
  }

  snapshot(): Record<string, unknown> {
    return {
      mode: 'zombies',
      round: this.waves.round,
      toSpawn: this.waves.toSpawn,
      points: this.wallet.points,
      kills: this.kills,
      headshots: this.headshots,
      perks: [...this.perks],
      crate: this.crate.state,
      held: this.player.weapons.map((w) => ({ id: w.id, upgraded: w.upgraded })),
      boards: this.barriers.map((b) => b.boards),
      near: this.near?.label()?.text ?? null,
      zombies: this.zombies.map((z) => ({
        id: z.id, kind: z.kind, state: z.state, alive: z.alive, x: z.pos.x, y: z.pos.y, z: z.pos.z, h: z.height, d: dist(z.pos, this.player.pos),
      })),
    };
  }
}
