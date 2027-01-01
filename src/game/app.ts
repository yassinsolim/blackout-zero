import { Audio } from '../audio/audio';
import { Fx } from '../engine/fx';
import { mulberry32 } from '../engine/math';
import { Screen } from '../engine/screen';
import { saveSettings, type Settings } from '../engine/settings';
import { Input } from '../input/input';
import { TouchControls } from '../input/touch';
import { MAPS, type StageId } from '../maps';
import { Stage } from '../maps/stage';
import { Hud } from '../ui/hud';
import type { Menu } from '../ui/menu';
import { WEAPON_ORDER } from '../weapons/defs';
import { Viewmodel } from '../weapons/viewmodel';
import { ArenaSession } from './arena';
import { Session, type GameContext } from './session';
import { ZombiesSession } from './zombies';

/** How each map sounds, and how it lights the gun: key colour and power, sky, ground, fill power. */
const MOODS: Record<StageId, { reverb: number; bed: 'wind' | 'rain'; gun: readonly [number, number, number, number, number] }> = {
  killhouse: { reverb: 0.2, bed: 'wind', gun: [0xffb784, 2.3, 0x9db4dd, 0x54463c, 1.25] },
  yard: { reverb: 0.3, bed: 'wind', gun: [0xfff0d8, 2.5, 0xbfd6e6, 0x5a5850, 1.3] },
  bunker: { reverb: 0.42, bed: 'rain', gun: [0xffb47a, 1.5, 0x7f93b5, 0x3a2a20, 1.1] },
  outpost: { reverb: 0.26, bed: 'wind', gun: [0xb4ccff, 2, 0x86a0d6, 0x4a3420, 1.1] },
};
const END_DELAY = 2.2;
const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));

type State = 'menu' | 'loading' | 'playing' | 'paused' | 'ended';

/** Owns the loop and moves between menu, match and pause. */
export class App {
  state: State = 'menu';
  private readonly view = new Viewmodel();
  private readonly screen: Screen;
  private readonly fx = new Fx();
  private readonly audio = new Audio();
  private readonly hud: Hud;
  private readonly touch: TouchControls;
  private readonly input: Input;
  private readonly stages = new Map<StageId, Stage>();
  private stage: Stage | null = null;
  private session: Session | null = null;
  private last = 0;
  private endTimer = 0;
  private orbit = 0;
  private wasLocked = false;
  private frames = 0;
  private fpsTime = 0;
  private fps = 0;
  private worst = 0;

  constructor(
    canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    private readonly menu: Menu,
    private readonly settings: Settings,
  ) {
    this.screen = new Screen(canvas, this.view);
    this.hud = new Hud(hudRoot);
    this.touch = new TouchControls(document.body);
    this.touch.show(false);
    this.input = new Input(canvas, settings, this.touch);
    this.fx.onCasing = (p) => this.audio.play('casing', p, 0.5, 0.9 + Math.random() * 0.25);
    this.screen.onQuality = (q) => {
      this.fx.density = q.particles;
      this.stage?.applyQuality(q);
    };
    this.screen.setQuality(settings.quality);
    this.view.setCamo(settings.camo);
    document.addEventListener('pointerlockchange', () => {
      if (this.wasLocked && !this.input.locked && this.state === 'playing') this.pause();
      this.wasLocked = this.input.locked;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.leave();
      this.menu.failed('The graphics driver reset. Reload the page to continue.');
    });
    this.enterStage('killhouse');
    requestAnimationFrame((t) => this.loop(t));
  }

  changed(key: keyof Settings): void {
    saveSettings(this.settings);
    if (key === 'quality') this.screen.setQuality(this.settings.quality);
    else if (key === 'volume') this.audio.setVolume(this.settings.volume);
    else if (key === 'camo') this.view.setCamo(this.settings.camo);
    else if (key === 'showFps') this.hud.frameRate('');
  }

  click(): void {
    this.audio.unlock();
    this.audio.play('ui');
  }

  private enterStage(id: StageId): Stage {
    let stage = this.stages.get(id);
    if (!stage) {
      stage = new Stage(id, this.screen.renderer);
      this.stages.set(id, stage);
    }
    this.stage = stage;
    stage.applyQuality(this.screen.profile);
    stage.scene.add(this.fx.group);
    this.view.setLighting(stage.scene.environment, ...MOODS[id].gun);
    return stage;
  }

  async play(id: StageId): Promise<void> {
    if (this.state === 'loading') return;
    // Both must start inside the click that got us here.
    this.audio.unlock();
    this.audio.setVolume(this.settings.volume);
    this.input.lock();
    this.leave();
    this.state = 'loading';
    this.menu.loading(MAPS[id].title);
    await nextFrame();
    const stage = this.enterStage(id);
    await nextFrame();
    await this.audio.prepare();
    this.audio.setRoom(MOODS[id].reverb, MOODS[id].bed);
    this.view.preload(WEAPON_ORDER);

    this.fx.clear();
    const ctx: GameContext = {
      stage, camera: this.screen.camera, view: this.view, fx: this.fx, audio: this.audio, hud: this.hud, settings: this.settings,
      rng: mulberry32((Math.random() * 2 ** 32) >>> 0),
    };
    const { map } = stage;
    this.hud.show(map.kind);
    const session = map.kind === 'zombies' ? new ZombiesSession(ctx, map) : new ArenaSession(ctx, map, this.settings.rules);
    this.session = session;
    // Compile every shader now instead of on the first shot.
    this.view.showAll(true);
    await Promise.all([
      this.screen.renderer.compileAsync(stage.scene, this.screen.camera),
      this.screen.renderer.compileAsync(this.view.scene, this.view.camera),
    ]);
    this.view.showAll(false);
    this.begin();
  }

  private begin(): void {
    this.menu.hide();
    this.input.reset();
    this.input.active = true;
    this.touch.show(matchMedia('(pointer: coarse)').matches || this.input.current === 'touch');
    document.body.classList.toggle('is-touch', this.input.current === 'touch');
    this.state = 'playing';
    this.last = performance.now();
  }

  private halt(): void {
    this.input.active = false;
    this.input.reset();
    this.input.unlock();
    this.touch.show(false);
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.halt();
    this.audio.suspend();
    this.menu.paused();
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.audio.resume();
    this.input.lock();
    this.begin();
  }

  restart(): void {
    if (this.stage) void this.play(this.stage.id);
  }

  quit(): void {
    this.leave();
    this.audio.resume();
    this.audio.setRoom(0.2, null);
    this.menu.main();
  }

  private leave(): void {
    this.session?.dispose();
    this.session = null;
    this.hud.show(null);
    this.fx.clear();
    this.input.active = false;
    this.touch.show(false);
    this.state = 'menu';
  }

  private loop(now: number): void {
    requestAnimationFrame((t) => this.loop(t));
    const real = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    const dt = Math.min(real, 0.1);
    const { stage, session, screen } = this;
    this.menu.pollPad();
    if (!stage || this.state === 'loading') return;

    if (this.state === 'playing' && session) {
      const frame = this.input.poll();
      if (frame.pause) {
        this.pause();
        return;
      }
      screen.pace(real);
      session.frame(dt, frame);
      if (session.result && (this.endTimer += dt) > END_DELAY) {
        this.endTimer = 0;
        this.state = 'ended';
        this.halt();
        this.hud.show(null);
        this.menu.ended(session.result);
      }
      this.fpsMeter(real);
    } else if (this.state === 'menu') {
      // Slow fly-around behind the menu.
      this.orbit += dt * 0.05;
      const { camera } = screen;
      camera.fov = 58;
      camera.position.set(Math.sin(this.orbit) * 17, 6.2 + Math.sin(this.orbit * 2) * 0.8, Math.cos(this.orbit) * 12);
      camera.rotation.set(0, 0, 0);
      camera.lookAt(-Math.sin(this.orbit) * 4, 1.2, -Math.cos(this.orbit) * 3);
      camera.updateProjectionMatrix();
    }
    if (this.state === 'playing' || this.state === 'menu') {
      const { camera } = screen;
      this.fx.update(dt, screen.pixelHeight / (2 * Math.tan((camera.fov * Math.PI) / 360)));
      stage.update(session ? session.time : now / 1000);
    }
    screen.render(stage.scene, session !== null && this.state !== 'ended');
  }

  private fpsMeter(real: number): void {
    this.frames++;
    this.fpsTime += real;
    this.worst = Math.max(this.worst, real);
    if (this.fpsTime < 0.5) return;
    this.fps = this.frames / this.fpsTime;
    if (this.settings.showFps)
      this.hud.frameRate(`${Math.round(this.fps)} FPS  ${(this.worst * 1000).toFixed(1)} ms max  ${this.screen.level} x${this.screen.scale}`);
    this.frames = this.fpsTime = this.worst = 0;
  }

  /** Read-only state for bug reports and the end-to-end check. */
  snapshot(): Record<string, unknown> {
    const { info } = this.screen.renderer;
    const base = {
      state: this.state, fps: this.fps, gpu: this.screen.gpu, quality: this.screen.level, scale: this.screen.scale,
      calls: info.render.calls, triangles: info.render.triangles, sounds: this.audio.played, audio: this.audio.state,
      locked: this.input.locked, map: this.stage?.id ?? null, camo: this.settings.camo,
    };
    const s = this.session;
    if (!s) return base;
    const p = s.player;
    return {
      ...base,
      time: s.time, shots: s.shotsFired, ended: s.result?.title ?? null,
      player: {
        x: p.pos.x, y: p.pos.y, z: p.pos.z, yaw: p.body.yaw, pitch: p.pitch, eye: p.body.height - 0.17, alive: p.alive, health: p.health,
        ads: p.ads, weapon: p.weapon.id, upgraded: p.weapon.upgraded, mag: p.weapon.mag, reserve: p.weapon.reserve, reloading: p.weapon.reloading,
      },
      game: s.snapshot(),
    };
  }
}
