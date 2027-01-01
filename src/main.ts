import { loadSettings } from './engine/settings';
import type { App } from './game/app';
import type { StageId } from './maps/stage';
import { Menu } from './ui/menu';

declare global {
  interface Window {
    /** Read-only diagnostics; `scripts/verify.mjs` reads it. */
    blackout?: { snapshot(): Record<string, unknown> };
  }
}

const settings = loadSettings();
let app: App | null = null;
let queued: StageId | null = null;

// The menu is up before the engine has downloaded; an early click waits for it.
const menu = new Menu(document.getElementById('menu')!, settings, {
  play: (id) => {
    if (app) void app.play(id).catch(fail);
    else {
      queued = id;
      menu.loading('LOADING');
    }
  },
  resume: () => app?.resume(),
  restart: () => app?.restart(),
  quit: () => app?.quit(),
  fullscreen: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
  changed: (key) => app?.changed(key),
  click: () => app?.click(),
});
menu.main();

function fail(e: unknown): void {
  console.error(e);
  menu.failed(`The game needs WebGL2 and hardware acceleration. ${e instanceof Error ? e.message : ''}`);
}

try {
  const game = await import('./game/app');
  // Let the menu paint before the map is built.
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
  app = new game.App(document.getElementById('game') as HTMLCanvasElement, document.getElementById('hud')!, menu, settings);
  window.blackout = { snapshot: () => app!.snapshot() };
  if (queued) void app.play(queued).catch(fail);
} catch (e) {
  fail(e);
}
