import type { ScoreEntry } from '../modes/tdm';

const el = (cls: string, parent: HTMLElement, tag = 'div'): HTMLElement => {
  const e = document.createElement(tag);
  e.className = cls;
  parent.append(e);
  return e;
};

/** Touches the DOM only when a value changed, so an idle HUD costs nothing. */
class Live {
  private last = '';
  constructor(readonly node: HTMLElement) {}
  text(v: string): void {
    if (v === this.last) return;
    this.last = v;
    this.node.textContent = v;
  }
}

/** Restarts a CSS animation. */
const replay = (e: HTMLElement, cls: string): void => {
  e.classList.remove(cls);
  void e.offsetWidth;
  e.classList.add(cls);
};

export type HitKind = 'body' | 'head' | 'kill';

export class Hud {
  private readonly cross: HTMLElement;
  private readonly marker: HTMLElement;
  private readonly scopeEl: HTMLElement;
  private readonly vignette: HTMLElement;
  private readonly flash: HTMLElement;
  private readonly arcs: HTMLElement[];
  private arc = 0;
  private readonly name: Live;
  private readonly mag: Live;
  private readonly reserve: Live;
  private readonly ammo: HTMLElement;
  private readonly note: Live;
  private readonly bar: HTMLElement;
  private readonly feedEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly promptEl: HTMLElement;
  private readonly promptText: Live;
  private readonly popups: HTMLElement;
  private readonly board: HTMLElement;
  private readonly targetName: Live;
  private readonly fps: Live;
  private bannerTimer = 0;
  private gap = -1;
  private crossAlpha = -1;
  private healthShown = -1;
  private vignetteShown = -1;
  readonly mapCanvas: HTMLCanvasElement;
  readonly arena: { root: HTMLElement; clock: Live; us: Live; them: Live; usBar: HTMLElement; themBar: HTMLElement; streaks: HTMLElement[]; limit: Live };
  readonly zombies: { root: HTMLElement; round: Live; points: Live; left: Live; perks: HTMLElement };

  constructor(private readonly root: HTMLElement) {
    this.vignette = el('vignette', root);
    this.flash = el('hurt-flash', root);
    this.scopeEl = el('scope', root);
    this.scopeEl.innerHTML = '<i></i><b></b><u></u>';
    this.cross = el('cross', root);
    this.cross.innerHTML = '<i></i><i></i><i></i><i></i><b></b>';
    this.marker = el('marker', root);
    this.marker.innerHTML = '<i></i><i></i><i></i><i></i>';
    this.arcs = Array.from({ length: 4 }, () => el('arc', root));
    this.targetName = new Live(el('target-name', root));

    const ammo = (this.ammo = el('ammo', root));
    this.name = new Live(el('gun', ammo));
    const row = el('row', ammo);
    this.mag = new Live(el('mag', row, 'span'));
    this.reserve = new Live(el('reserve', row, 'span'));
    this.note = new Live(el('note', ammo));

    const hp = el('hp', root);
    hp.innerHTML = '<label>HEALTH</label>';
    this.bar = el('fill', el('track', hp));

    this.feedEl = el('feed', root);
    this.bannerEl = el('banner', root);
    this.promptEl = el('prompt', root);
    this.promptEl.hidden = true;
    this.promptText = new Live(el('', this.promptEl, 'span'));
    this.popups = el('popups', root);

    const map = el('minimap', root);
    this.mapCanvas = document.createElement('canvas');
    this.mapCanvas.width = this.mapCanvas.height = 336;
    map.append(this.mapCanvas);

    const a = el('score', root);
    const us = el('side us', a);
    const clock = el('clock', a);
    const them = el('side them', a);
    const streaks = el('streaks', root);
    this.arena = {
      root: a,
      us: new Live(el('n', us, 'span')),
      usBar: el('fill', el('track', us)),
      clock: new Live(el('time', clock)),
      limit: new Live(el('limit', clock)),
      them: new Live(el('n', them, 'span')),
      themBar: el('fill', el('track', them)),
      streaks: [['3', 'UAV'], ['5', 'AIRSTRIKE'], ['7', 'GUNSHIP']].map(([n, t]) => {
        const s = el('streak', streaks);
        s.innerHTML = `<b>${n}</b><span>${t}</span><kbd>Q</kbd>`;
        return s;
      }),
    };

    const z = el('zombies', root);
    this.zombies = {
      root: z,
      points: new Live(el('points', z)),
      perks: el('perks', z),
      round: new Live(el('round', z)),
      left: new Live(el('left', z)),
    };
    this.board = el('board', root);
    this.board.hidden = true;
    this.fps = new Live(el('fps', root));
  }

  show(mode: 'arena' | 'zombies' | null): void {
    this.root.hidden = mode === null;
    this.root.dataset.mode = mode ?? '';
    this.feedEl.replaceChildren();
    this.popups.replaceChildren();
    this.bannerEl.className = 'banner';
    this.board.hidden = true;
    this.prompt(null);
    this.target(null);
  }

  crosshair(alpha: number, spread: number): void {
    const gap = Math.round(Math.max(3, spread));
    if (gap !== this.gap) {
      this.gap = gap;
      this.cross.style.setProperty('--gap', `${gap}px`);
    }
    const a = Math.round(alpha * 20) / 20;
    if (a !== this.crossAlpha) {
      this.crossAlpha = a;
      this.cross.style.opacity = String(a);
    }
  }

  scope(on: boolean): void {
    this.scopeEl.classList.toggle('on', on);
  }

  weapon(name: string, mag: number, reserve: number, size: number, reloading: boolean, upgraded: boolean): void {
    this.name.text(name);
    this.mag.text(String(mag));
    this.reserve.text(`/ ${reserve}`);
    this.ammo.classList.toggle('low', mag <= size * 0.25);
    this.ammo.classList.toggle('plasma', upgraded);
    this.note.text(reloading ? 'RELOADING' : mag === 0 && reserve === 0 ? 'NO AMMO' : mag <= size * 0.25 && reserve > 0 ? 'RELOAD' : '');
  }

  health(fraction: number, sinceHurt: number): void {
    const f = Math.round(fraction * 100) / 100;
    if (f !== this.healthShown) {
      this.healthShown = f;
      this.bar.style.transform = `scaleX(${f})`;
      this.bar.classList.toggle('low', f < 0.35);
    }
    const pulse = f < 0.35 && f > 0 ? 0.08 * Math.sin(sinceHurt * 7) : 0;
    const v = Math.round((Math.max(0, 1 - fraction * 1.25) * 0.95 + pulse) * 50) / 50;
    if (v !== this.vignetteShown) {
      this.vignetteShown = v;
      this.vignette.style.opacity = String(v);
    }
  }

  hit(kind: HitKind, kill: boolean): void {
    this.marker.className = `marker ${kind}${kill ? ' kill' : ''}`;
    replay(this.marker, 'go');
  }

  /** `angle` is the source's bearing relative to the view, positive to the left. */
  damageFrom(angle: number): void {
    const a = this.arcs[this.arc];
    this.arc = (this.arc + 1) % this.arcs.length;
    a.style.setProperty('--a', `${-angle}rad`);
    replay(a, 'go');
    replay(this.flash, 'go');
  }

  feed(killer: string, victim: string, weapon: string, head: boolean, side: 'us' | 'them', mine: boolean): void {
    const row = el(`kill${mine ? ' mine' : ''}`, this.feedEl);
    const a = el(side, row, 'b');
    a.textContent = killer;
    const w = el('w', row, 'span');
    w.textContent = head ? `${weapon} ◎` : weapon;
    const v = el(side === 'us' ? 'them' : 'us', row, 'b');
    v.textContent = victim;
    while (this.feedEl.childElementCount > 5) this.feedEl.firstElementChild!.remove();
    setTimeout(() => row.remove(), 5500);
  }

  banner(title: string, sub = '', tone: 'info' | 'danger' | 'gold' = 'info', seconds = 2.6): void {
    this.bannerEl.replaceChildren();
    el('t', this.bannerEl).textContent = title;
    el('s', this.bannerEl).textContent = sub;
    this.bannerEl.className = `banner ${tone}`;
    replay(this.bannerEl, 'go');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.bannerEl.classList.remove('go'), seconds * 1000);
  }

  prompt(text: string | null): void {
    if (this.promptEl.hidden !== (text === null)) this.promptEl.hidden = text === null;
    if (text !== null) this.promptText.text(text);
  }

  target(name: string | null): void {
    this.targetName.text(name ?? '');
  }

  popup(text: string, tone = ''): void {
    const p = el(`pop ${tone}`, this.popups);
    p.textContent = text;
    while (this.popups.childElementCount > 7) this.popups.firstElementChild!.remove();
    setTimeout(() => p.remove(), 1100);
  }

  scoreboard(rows: readonly ScoreEntry[] | null, teams: boolean, scores: readonly [number, number]): void {
    if (!rows) {
      if (!this.board.hidden) this.board.hidden = true;
      return;
    }
    this.board.hidden = false;
    this.board.replaceChildren();
    const table = (title: string, list: readonly ScoreEntry[], cls: string): void => {
      const t = el(`table ${cls}`, this.board);
      el('head', t).textContent = title;
      const header = el('line th', t);
      for (const h of ['OPERATOR', 'KILLS', 'DEATHS', 'K/D']) el('', header, 'span').textContent = h;
      for (const r of list) {
        const line = el(`line${r.id === 0 ? ' me' : ''}`, t);
        for (const c of [r.name, r.kills, r.deaths, (r.kills / Math.max(1, r.deaths)).toFixed(2)]) el('', line, 'span').textContent = String(c);
      }
    };
    if (teams) {
      table(`TASK FORCE  ${scores[0]}`, rows.filter((r) => r.team === 0), 'us');
      table(`BLACK CELL  ${scores[1]}`, rows.filter((r) => r.team === 1), 'them');
    } else table('FREE-FOR-ALL', rows, 'us');
  }

  frameRate(text: string): void {
    this.fps.text(text);
  }
}
