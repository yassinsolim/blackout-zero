import { DIFFICULTY, type Difficulty } from '../ai/utility';
import type { Settings } from '../engine/settings';
import type { SessionResult } from '../game/session';
import { MAPS, type StageId } from '../maps';
import { CAMO_ORDER, CAMOS } from '../weapons/camos';
import { activePad, PAD } from '../input/gamepad';

export interface MenuActions {
  play(id: StageId): void;
  resume(): void;
  quit(): void;
  restart(): void;
  fullscreen(): void;
  changed(key: keyof Settings): void;
  click(): void;
}

type Child = Node | string;
const h = (tag: string, cls: string, ...kids: Child[]): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};

const KEYS: readonly [string, string][] = [
  ['WASD', 'move'], ['SHIFT', 'sprint'], ['C / CTRL', 'crouch, slide'], ['SPACE', 'jump'], ['LMB', 'fire'], ['RMB', 'aim'],
  ['R', 'reload'], ['1-5 / WHEEL', 'swap'], ['F', 'use, buy'], ['V', 'melee'], ['Q', 'scorestreak'], ['TAB', 'scoreboard'], ['ESC', 'pause'],
];

export class Menu {
  private padHeld = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly settings: Settings,
    private readonly act: MenuActions,
  ) {}

  get open(): boolean {
    return !this.root.hidden;
  }

  hide(): void {
    this.root.hidden = true;
    this.root.replaceChildren();
  }

  private show(screen: HTMLElement): void {
    this.root.hidden = false;
    this.root.replaceChildren(screen);
    if (activePad()) this.root.querySelector<HTMLElement>('button')?.focus();
  }

  private button(label: string, run: () => void, main = false): HTMLElement {
    const b = h('button', main ? 'btn main' : 'btn', label);
    b.onclick = () => {
      this.act.click();
      run();
    };
    return b;
  }

  private segment<K extends keyof Settings>(label: string, key: K, options: readonly (readonly [Settings[K], string])[]): HTMLElement {
    const seg = h('div', 'seg');
    const draw = (): void => {
      seg.replaceChildren(
        ...options.map(([value, text]) => {
          const b = h('button', '', text);
          b.dataset[key] = String(value);
          b.setAttribute('aria-pressed', String(this.settings[key] === value));
          b.onclick = () => {
            this.settings[key] = value;
            this.act.click();
            this.act.changed(key);
            draw();
          };
          return b;
        }),
      );
    };
    draw();
    return h('div', 'opt', h('label', '', label), seg);
  }

  private slider(label: string, key: 'sensitivity' | 'fov' | 'volume', min: number, max: number, step: number): HTMLElement {
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min, max, step, value: this.settings[key] });
    input.setAttribute('aria-label', label);
    const caption = h('label', '', '');
    const draw = (): void => {
      caption.textContent = `${label}  ${this.settings[key].toFixed(step < 1 ? 2 : 0)}`;
    };
    input.oninput = () => {
      this.settings[key] = Number(input.value);
      this.act.changed(key);
      draw();
    };
    draw();
    return h('div', 'opt', caption, input);
  }

  private camos(): HTMLElement {
    return this.segment('WEAPON CAMO', 'camo', CAMO_ORDER.map((id) => [id, CAMOS[id].label] as const));
  }

  private options(): HTMLElement {
    return h(
      'div', 'opts',
      this.segment('GRAPHICS', 'quality', [['auto', 'Auto'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]),
      this.slider('SENSITIVITY', 'sensitivity', 0.2, 3, 0.05),
      this.slider('FIELD OF VIEW', 'fov', 55, 85, 1),
      this.slider('VOLUME', 'volume', 0, 1, 0.05),
      this.segment('INVERT LOOK', 'invertY', [[false, 'Off'], [true, 'On']]),
      this.segment('FPS COUNTER', 'showFps', [[false, 'Off'], [true, 'On']]),
    );
  }

  main(): void {
    const mode = (id: StageId): HTMLElement => {
      const { title, blurb, kind } = MAPS[id];
      const b = h('button', kind === 'zombies' ? 'mode red' : 'mode', h('h2', '', title), h('p', '', blurb));
      b.dataset.play = id;
      b.onclick = () => this.act.play(id);
      return b;
    };
    const diffs = (Object.keys(DIFFICULTY) as Difficulty[]).map((d) => [d, DIFFICULTY[d].label] as const);
    const logo = h('div', 'logo', 'BLACKOUT ');
    logo.append(h('em', '', 'ZERO'));
    const keys = h('div', 'keys');
    for (const [k, t] of KEYS) keys.append(h('b', '', k), `${t}   `);
    this.show(
      h(
        'div', 'screen', logo, h('div', 'tag', 'TACTICAL ARENA  //  ZOMBIES SURVIVAL'),
        h('div', 'modes',
          ...(Object.keys(MAPS) as StageId[]).map(mode),
        ),
        h('div', 'opts',
          this.segment('ARENA RULES', 'rules', [['tdm', '6v6 Team Deathmatch'], ['ffa', 'Free-For-All']]),
          this.segment('BOT SKILL', 'difficulty', diffs),
          this.camos(),
        ),
        h('div', 'actions', this.button('Settings', () => this.options_()), this.button('Fullscreen', () => this.act.fullscreen())),
        keys,
      ),
    );
  }

  private options_(): void {
    this.show(h('div', 'screen', h('h1', '', 'SETTINGS'), this.options(), h('div', 'actions', this.button('Back', () => this.main(), true))));
  }

  loading(title: string): void {
    this.show(h('div', 'screen loading', h('h1', '', title), h('div', 'tag', 'DEPLOYING'), h('div', 'bar')));
  }

  paused(): void {
    this.show(
      h(
        'div', 'screen', h('h1', '', 'PAUSED'), this.camos(), this.options(),
        h('div', 'actions',
          this.button('Resume', () => this.act.resume(), true),
          this.button('Restart', () => this.act.restart()),
          this.button('Quit to menu', () => this.act.quit()),
        ),
      ),
    );
  }

  ended(r: SessionResult): void {
    const stats = h('dl', 'stats');
    for (const [k, v] of r.lines) stats.append(h('dt', '', k), h('dd', '', v));
    this.show(
      h(
        'div', `screen end${r.won ? '' : ' lost'}`, h('h1', '', r.title), stats,
        h('div', 'actions', this.button('Play again', () => this.act.restart(), true), this.button('Main menu', () => this.act.quit())),
      ),
    );
  }

  failed(message: string): void {
    this.show(h('div', 'screen', h('h1', '', 'CANNOT START'), h('div', 'error', message)));
  }

  /** D-pad or stick moves the focus, A presses, B resumes. */
  pollPad(): void {
    const pad = activePad();
    if (!pad || !this.open) return;
    const dir = pad.buttons[PAD.DOWN].pressed || pad.buttons[PAD.RIGHT].pressed || pad.axes[1] > 0.6 || pad.axes[0] > 0.6
      ? 1
      : pad.buttons[PAD.UP].pressed || pad.buttons[PAD.LEFT].pressed || pad.axes[1] < -0.6 || pad.axes[0] < -0.6
        ? -1
        : 0;
    const press = pad.buttons[PAD.A].pressed;
    const any = dir !== 0 || press;
    if (any && !this.padHeld) {
      const items = [...this.root.querySelectorAll<HTMLElement>('button, input')];
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (press && at >= 0) items[at].click();
      else if (items.length) items[(at + (dir || 1) + items.length) % items.length].focus();
    }
    this.padHeld = any;
  }
}
