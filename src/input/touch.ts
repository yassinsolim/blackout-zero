import { clamp } from '../engine/math';
import type { InputFrame } from './input';

type Action = 'fire' | 'ads' | 'reload' | 'jump' | 'crouch' | 'swap' | 'interact' | 'streak' | 'pause';

const LAYOUT: readonly [Action, string][] = [
  ['fire', 'FIRE'], ['ads', 'ADS'], ['reload', 'RELOAD'], ['jump', 'JUMP'], ['crouch', 'CROUCH'],
  ['swap', 'SWAP'], ['interact', 'USE'], ['streak', 'STREAK'], ['pause', 'II'],
];
const STICK_RADIUS = 52;
const LOOK_RAD = 0.0055;

/** Floating joystick on the left, drag-to-look on the right, buttons on top. */
export class TouchControls {
  private readonly root: HTMLElement;
  private readonly stick: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly tapped = new Set<Action>();
  private stickId = -1;
  private originX = 0;
  private originY = 0;
  private x = 0;
  private y = 0;
  private readonly looks = new Map<number, { x: number; y: number }>();
  private dx = 0;
  private dy = 0;
  private fireId = -1;
  private aiming = false;
  private crouching = false;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'touch';
    this.root.hidden = true;
    this.stick = document.createElement('div');
    this.stick.className = 'stick';
    this.knob = document.createElement('div');
    this.stick.append(this.knob);
    this.root.append(this.stick);
    for (const [action, label] of LAYOUT) {
      const b = document.createElement('button');
      b.className = `tbtn t-${action}`;
      b.textContent = label;
      b.dataset.action = action;
      this.root.append(b);
    }
    parent.append(this.root);
    this.root.addEventListener('pointerdown', (e) => this.down(e));
    this.root.addEventListener('pointermove', (e) => this.move(e));
    for (const type of ['pointerup', 'pointercancel'] as const) this.root.addEventListener(type, (e) => this.up(e));
  }

  show(on: boolean): void {
    this.root.hidden = !on;
  }

  reset(): void {
    this.tapped.clear();
    this.looks.clear();
    this.stickId = this.fireId = -1;
    this.x = this.y = this.dx = this.dy = 0;
    this.aiming = this.crouching = false;
    this.stick.classList.remove('on');
    for (const b of this.root.querySelectorAll('.on')) b.classList.remove('on');
  }

  private down(e: PointerEvent): void {
    e.preventDefault();
    this.root.setPointerCapture(e.pointerId);
    const button = (e.target as HTMLElement).closest<HTMLElement>('.tbtn');
    const action = button?.dataset.action as Action | undefined;
    if (action) {
      this.tapped.add(action);
      if (action === 'ads') button!.classList.toggle('on', (this.aiming = !this.aiming));
      else if (action === 'crouch') button!.classList.toggle('on', (this.crouching = !this.crouching));
      else if (action === 'fire') {
        this.fireId = e.pointerId;
        button!.classList.add('on');
      }
      // Dragging from a button still turns the view, so firing and aiming need one thumb.
      this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (e.clientX < innerWidth * 0.42 && this.stickId < 0) {
      this.stickId = e.pointerId;
      this.originX = e.clientX;
      this.originY = e.clientY;
      this.stick.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      this.stick.classList.add('on');
      this.knob.style.transform = '';
      return;
    }
    this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  private move(e: PointerEvent): void {
    if (e.pointerId === this.stickId) {
      const dx = e.clientX - this.originX;
      const dy = e.clientY - this.originY;
      const k = Math.min(1, STICK_RADIUS / Math.max(1, Math.hypot(dx, dy)));
      this.x = (dx * k) / STICK_RADIUS;
      this.y = (-dy * k) / STICK_RADIUS;
      this.knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
      return;
    }
    const look = this.looks.get(e.pointerId);
    if (!look) return;
    this.dx += e.clientX - look.x;
    this.dy += e.clientY - look.y;
    look.x = e.clientX;
    look.y = e.clientY;
  }

  private up(e: PointerEvent): void {
    if (e.pointerId === this.stickId) {
      this.stickId = -1;
      this.x = this.y = 0;
      this.stick.classList.remove('on');
      return;
    }
    this.looks.delete(e.pointerId);
    if (e.pointerId === this.fireId) {
      this.fireId = -1;
      this.root.querySelector('.t-fire')!.classList.remove('on');
    }
  }

  apply(f: InputFrame, sensitivity: number, flip: number): void {
    if (this.root.hidden) return;
    f.moveX = clamp(f.moveX + this.x, -1, 1);
    f.moveZ = clamp(f.moveZ + this.y, -1, 1);
    f.sprint ||= this.y > 0.88;
    f.lookX -= this.dx * LOOK_RAD * sensitivity;
    f.lookY -= this.dy * LOOK_RAD * sensitivity * flip;
    f.fire ||= this.fireId >= 0 || this.tapped.has('fire');
    f.ads ||= this.aiming;
    f.crouch ||= this.crouching;
    f.reload ||= this.tapped.has('reload');
    f.jump ||= this.tapped.has('jump');
    f.interact ||= this.tapped.has('interact');
    f.streak ||= this.tapped.has('streak');
    f.pause ||= this.tapped.has('pause');
    if (this.tapped.has('swap')) f.cycle = 1;
    this.tapped.clear();
    this.dx = this.dy = 0;
  }
}
