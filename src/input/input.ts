import type { Settings } from '../engine/settings';
import { activePad, PAD, shapeStick } from './gamepad';
import type { TouchControls } from './touch';

/** What the player wants this frame, whichever device it came from. */
export interface InputFrame {
  moveX: number;
  moveZ: number;
  /** Radians of look from mouse and touch. */
  lookX: number;
  lookY: number;
  /** Stick deflection, -1..1; the player turns it into a rate. */
  stickX: number;
  stickY: number;
  fire: boolean;
  ads: boolean;
  sprint: boolean;
  crouch: boolean;
  jump: boolean;
  reload: boolean;
  melee: boolean;
  interact: boolean;
  streak: boolean;
  /** Weapon slot pressed (0-based), or -1. */
  slot: number;
  /** Scroll direction or swap button. */
  cycle: number;
  scoreboard: boolean;
  pause: boolean;
  device: 'mouse' | 'pad' | 'touch';
}

const MOUSE_RAD = 0.0021;
const GAME_KEYS = new Set(['Tab', 'Space', 'ControlLeft', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Quote', 'Slash']);

/** Merges keyboard, mouse, gamepad and touch into one frame. */
export class Input {
  private readonly held = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly buttons = new Set<number>();
  private dx = 0;
  private dy = 0;
  private wheel = 0;
  private padPrev: boolean[] = [];
  private padCrouch = false;
  private padSprint = false;
  private device: InputFrame['device'] = 'mouse';
  /** Set while a match runs; otherwise events belong to the menus. */
  active = false;

  constructor(
    private readonly canvas: HTMLElement,
    private readonly settings: Settings,
    private readonly touch: TouchControls,
  ) {
    addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (GAME_KEYS.has(e.code) || (e.ctrlKey && e.code !== 'KeyR')) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.held.add(e.code);
      this.device = 'mouse';
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => this.reset());
    addEventListener('mousemove', (e) => {
      if (!this.active || !this.locked) return;
      // Chromium occasionally reports one huge jump on Windows; a real flick is never this fast.
      if (Math.abs(e.movementX) > 600 || Math.abs(e.movementY) > 600) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
      if (e.movementX || e.movementY) this.device = 'mouse';
    });
    canvas.addEventListener('mousedown', (e) => {
      if (!this.active) return;
      if (!this.locked && this.device !== 'touch') {
        this.lock();
        return;
      }
      this.buttons.add(e.button);
      this.device = 'mouse';
    });
    addEventListener('mouseup', (e) => this.buttons.delete(e.button));
    addEventListener('contextmenu', (e) => this.active && e.preventDefault());
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        e.preventDefault();
        this.wheel = Math.sign(e.deltaY);
      },
      { passive: false },
    );
    addEventListener('touchstart', () => (this.device = 'touch'), { passive: true });
  }

  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  get current(): InputFrame['device'] {
    return this.device;
  }

  lock(): void {
    if (this.device === 'touch' || !this.canvas.requestPointerLock) return;
    // Chromium refuses for a moment after Esc; the next click on the canvas asks again.
    const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    r?.catch(() => {});
  }

  unlock(): void {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  reset(): void {
    this.held.clear();
    this.pressed.clear();
    this.buttons.clear();
    this.dx = this.dy = this.wheel = 0;
    this.padCrouch = this.padSprint = false;
    this.touch.reset();
  }

  /** Reads and clears everything gathered since the last call. */
  poll(): InputFrame {
    const key = (...codes: string[]): boolean => codes.some((c) => this.held.has(c));
    const hit = (...codes: string[]): boolean => codes.some((c) => this.pressed.has(c));
    const sens = MOUSE_RAD * this.settings.sensitivity;
    const flip = this.settings.invertY ? -1 : 1;
    const f: InputFrame = {
      moveX: (key('KeyD', 'ArrowRight') ? 1 : 0) - (key('KeyA', 'ArrowLeft') ? 1 : 0),
      moveZ: (key('KeyW', 'ArrowUp') ? 1 : 0) - (key('KeyS', 'ArrowDown') ? 1 : 0),
      lookX: -this.dx * sens,
      lookY: -this.dy * sens * flip,
      stickX: 0,
      stickY: 0,
      fire: this.buttons.has(0),
      ads: this.buttons.has(2),
      sprint: key('ShiftLeft', 'ShiftRight'),
      crouch: key('ControlLeft', 'KeyC'),
      jump: hit('Space'),
      reload: hit('KeyR'),
      melee: hit('KeyV'),
      interact: hit('KeyF'),
      streak: hit('KeyQ'),
      slot: [1, 2, 3, 4, 5].findIndex((n) => this.pressed.has(`Digit${n}`)),
      cycle: this.wheel,
      scoreboard: key('Tab'),
      pause: hit('Escape', 'KeyP'),
      device: this.device,
    };
    this.pollPad(f, flip);
    this.touch.apply(f, this.settings.sensitivity, flip);
    f.device = this.device;
    this.pressed.clear();
    this.dx = this.dy = this.wheel = 0;
    return f;
  }

  private pollPad(f: InputFrame, flip: number): void {
    const pad = activePad();
    if (!pad) return;
    const down = (b: number): boolean => pad.buttons[b]?.pressed ?? false;
    const edge = (b: number): boolean => down(b) && !this.padPrev[b];
    const move = shapeStick(pad.axes[0], pad.axes[1]);
    const look = shapeStick(pad.axes[2], pad.axes[3], 1.7);
    if (move.x || move.y || look.x || look.y || pad.buttons.some((b) => b.pressed)) this.device = 'pad';
    f.moveX += move.x;
    f.moveZ -= move.y;
    f.stickX = -look.x;
    f.stickY = -look.y * flip;
    f.fire ||= (pad.buttons[PAD.RT]?.value ?? 0) > 0.25;
    f.ads ||= (pad.buttons[PAD.LT]?.value ?? 0) > 0.25;
    if (edge(PAD.L3)) this.padSprint = true;
    if (f.moveZ < 0.4) this.padSprint = false;
    f.sprint ||= this.padSprint;
    if (edge(PAD.B)) this.padCrouch = !this.padCrouch;
    if (edge(PAD.A)) this.padCrouch = false;
    f.crouch ||= this.padCrouch;
    f.jump ||= edge(PAD.A);
    // One button for both, as on a console: the game prefers interact when something is in reach.
    f.reload ||= edge(PAD.X);
    f.interact ||= edge(PAD.X);
    f.cycle ||= edge(PAD.Y) ? 1 : 0;
    f.melee ||= edge(PAD.R3) || edge(PAD.RB);
    f.streak ||= edge(PAD.LB) || edge(PAD.RIGHT);
    f.scoreboard ||= down(PAD.BACK);
    f.pause ||= edge(PAD.START);
    this.padPrev = pad.buttons.map((b) => b.pressed);
  }
}
