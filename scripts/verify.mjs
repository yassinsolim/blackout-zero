// Plays the built game in a real browser with real mouse and keyboard input.
//   node scripts/verify.mjs [--smoke] [--shots <dir>]
// --smoke skips the long hunt, for software-rendered CI machines.
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : 'shots';
await mkdir(shots, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
// The machines cost more than a scripted player reliably earns, so they are checked in a second match
// whose starting points are raised here, as the file is served. The build itself is untouched.
const FUNDS = 20_000;
let funded = false;
let fundedFiles = 0;
// Likewise seven kills in one life: the gunship is flown in a match where the first kill already earns it.
let quickGunship = false;
let quickFiles = 0;
const quicken = (js) => js.replace(/kills:7(,streak:.gunship.)/g, (_, rest) => (quickFiles++, `kills:1${rest}`));
const fund = (js) => js.replace(/=500(\)\{this\.points=)/g, (_, rest) => (fundedFiles++, `=${FUNDS}${rest}`));
const server = createServer(async (req, res) => {
  const path = normalize(new URL(req.url, 'http://x').pathname).replace(/^[\\/]+/, '') || 'index.html';
  try {
    let body = await readFile(join('dist', path));
    if (funded && path.endsWith('.js')) body = fund(body.toString());
    if (quickGunship && path.endsWith('.js')) body = quicken(body.toString());
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({
  channel: 'chromium',
  args: smoke ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await (await browser.newContext({ viewport: smoke ? { width: 960, height: 540 } : { width: 1920, height: 1080 } })).newPage();
page.setDefaultTimeout(smoke ? 120_000 : 30_000);
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
page.on('response', (r) => r.status() >= 400 && errors.push(`http ${r.status()}: ${r.url()}`));

const report = {};
let failed = 0;
const check = (name, ok, detail = '') => {
  report[name] = { ok: Boolean(ok), detail };
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
};
const snap = () => page.evaluate(() => window.blackout.snapshot());
const sleep = (ms) => page.waitForTimeout(ms);
const until = async (test, ms = 20_000) => {
  const end = Date.now() + ms * (smoke ? 4 : 1);
  for (;;) {
    const s = await snap();
    if (test(s)) return s;
    if (Date.now() > end) return null;
    await sleep(60);
  }
};
/** Waits in game time, which runs slower than the clock when frames take over 0.1 s. */
const play = async (seconds) => {
  const from = (await snap()).time;
  return until((v) => v.time >= from + seconds, seconds * 1000 + 8000);
};
const text = (sel) => page.locator(sel).first().textContent();

/** Share of distinct colours in the picture: a blank or dead canvas has one. */
async function shot(name) {
  const png = await page.screenshot({ path: join(shots, `${name}.png`) });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 160;
    c.height = 90;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 160, 90);
    const d = g.getImageData(0, 0, 160, 90).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4) seen.add(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
    return seen.size;
  }, png.toString('base64'));
}

let mx = 400;
let my = 300;
const look = async (dx, dy) => {
  await page.mouse.move((mx += dx), (my += dy));
};
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Turns towards a point with mouse movement alone; returns the remaining error in radians. */
async function aimAt(s, x, y, z) {
  const p = s.player;
  const ex = x - p.x;
  const ez = z - p.z;
  const dyaw = wrap(Math.atan2(-ex, -ez) - p.yaw);
  const dpitch = Math.atan2(y - (p.y + p.eye), Math.hypot(ex, ez)) - p.pitch;
  const zoom = 1 - p.ads * (1 - { m416: 0.7, vx7: 0.8, m870: 0.84, ax50: 0.2, usp45: 0.84 }[p.weapon]);
  const k = 1 / (0.0021 * zoom);
  const cap = (v) => Math.max(-500, Math.min(500, v));
  await look(cap(-dyaw * k), cap(-dpitch * k));
  return Math.hypot(dyaw, dpitch);
}

// --- boot ------------------------------------------------------------------
const t0 = Date.now();
await page.goto(url);
await page.locator('[data-play=killhouse]').waitFor();
const menuMs = Date.now() - t0;
await page.waitForFunction(() => window.blackout);
const engineMs = Date.now() - t0;
check('boots to menu in under 2 s', menuMs < 2000, `menu ${menuMs} ms, engine and backdrop ${engineMs} ms`);
await sleep(smoke ? 3000 : 800);
check('menu backdrop renders', (await shot('01-menu')) > 40);
const gpu = (await snap()).gpu;
console.log(`GPU: ${gpu}`);
await page.getByRole('button', { name: 'Recruit' }).click();

// --- arena -----------------------------------------------------------------
await page.locator('[data-play=killhouse]').click();
let s = await until((v) => v.state === 'playing' && v.time > 1, 30_000);
check('arena starts', s, s && `${s.calls} draw calls, ${s.triangles} triangles`);
check('pointer lock held', s?.locked);
check('11 bots in 6v6', s.game.bots.length === 11 && s.game.bots.filter((b) => b.team === 0).length === 5);
const startBots = s.game.bots;
const colours = await shot('02-arena-spawn');
check('arena canvas not blank', colours > 60, `${colours} colours`);

const from = s.player;
await page.keyboard.down('KeyW');
await sleep(smoke ? 2500 : 900);
await page.keyboard.up('KeyW');
s = await snap();
const walked = Math.hypot(s.player.x - from.x, s.player.z - from.z);
check('WASD moves the player', !s.player.alive || walked > 0.5, `${walked.toFixed(1)} m`);
const moved = s.game.bots.filter((b, i) => Math.hypot(b.x - startBots[i].x, b.z - startBots[i].z) > 1).length;
check('bots move', moved >= 6, `${moved} of 11`);

const yaw0 = s.player.yaw;
await look(200, 0);
s = await until((v) => Math.abs(v.player.yaw - yaw0) > 0.05, 3000);
check('mouse turns the view', s);

const names = { m416: '1', vx7: '2', m870: '3', ax50: '4', usp45: '5' };
let n = 3;
for (const [id, key] of Object.entries(names)) {
  await until((v) => v.player.alive, 8000);
  await page.keyboard.press(`Digit${key}`);
  await until((v) => v.player.weapon === id, 3000);
  await play(0.9);
  const before = await snap();
  await page.mouse.down();
  const fired = await until((v) => v.shots > before.shots, 4000);
  if (!smoke) await shot(`${String(n).padStart(2, '0')}-${id}-fire`);
  await page.mouse.up();
  check(`${id} fires`, fired && before.player.weapon === id, fired && `mag ${before.player.mag} -> ${fired.player.mag}`);
  if (!smoke) {
    await until((v) => v.player.alive, 8000);
    await sleep(1200);
    await page.mouse.down({ button: 'right' });
    await until((v) => v.player.ads > 0.98, 3000);
    await sleep(120);
    await shot(`${String(n).padStart(2, '0')}-${id}-ads`);
    await page.mouse.up({ button: 'right' });
  }
  n++;
}

await until((v) => v.player.alive, 8000);
await page.keyboard.press('Digit1');
await until((v) => v.player.weapon === 'm416', 3000);
await play(0.9);
await page.mouse.down();
await play(0.6);
await page.mouse.up();
s = await snap();
const mag = s.player.mag;
check('HUD ammo matches the gun', Math.abs(Number(await text('.ammo .mag')) - (await snap()).player.mag) <= 1, `HUD ${await text('.ammo .mag')}`);
await page.keyboard.press('KeyR');
const reloading = await until((v) => v.player.reloading || v.player.mag > mag, 3000);
if (!smoke) {
  await sleep(650);
  await shot('08-reload');
}
const reloaded = await until((v) => v.player.mag === 30, 8000);
check('reload refills the magazine', reloading && reloaded, `${mag} -> ${reloaded?.player.mag}`);

await page.keyboard.down('Tab');
await page.locator('.board').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
check('Tab shows the scoreboard', await page.locator('.board').isVisible(), `${await page.locator('.board .line').count()} rows`);
await shot('09-scoreboard');
await page.keyboard.up('Tab');

const held = new Set();
/** Holds exactly these movement keys. */
async function steer(keys) {
  for (const k of [...held]) if (!keys.includes(k)) (held.delete(k), await page.keyboard.up(k));
  for (const k of keys) if (!held.has(k)) (held.add(k), await page.keyboard.down(k));
}

/** Movement keys that lead away from the dead inside the yard's open middle, clear of cover and machines;
 *  in the courtyard, around the fountain. */
function retreat(v) {
  const near = v.game.zombies.filter((z) => z.alive && z.d < 9);
  if (!near.some((z) => z.d < 4.5)) return [];
  let best = -Infinity;
  let keys = [];
  for (const [f, r, k] of [
    [1, 0, ['KeyW']], [-1, 0, ['KeyS']], [0, 1, ['KeyD']], [0, -1, ['KeyA']],
    [1, 1, ['KeyW', 'KeyD']], [1, -1, ['KeyW', 'KeyA']], [-1, 1, ['KeyS', 'KeyD']], [-1, -1, ['KeyS', 'KeyA']],
  ]) {
    const n = 2 / Math.hypot(f, r);
    const { yaw } = v.player;
    const x = v.player.x + (-Math.sin(yaw) * f + Math.cos(yaw) * r) * n;
    const z = v.player.z + (-Math.cos(yaw) * f - Math.sin(yaw) * r) * n;
    let score = Math.min(...near.map((o) => Math.hypot(o.x - x, o.z - z)));
    const out = Math.hypot(x, z);
    score -= 3 * Math.max(0, v.map === 'outpost' ? Math.abs(out - 4.6) - 0.9 : out - 3.1);
    if (score > best) [best, keys] = [score, k];
  }
  return keys;
}

/** Chases the nearest enemy and fires whenever the crosshair is on one. */
async function hunt(seconds, stop) {
  const end = Date.now() + seconds * 1000;
  let firing = false;
  let forward = false;
  let aiming = false;
  const set = async (want, on, kind) => {
    if (want === on) return on;
    if (kind === 'fire') await (want ? page.mouse.down() : page.mouse.up());
    else if (kind === 'aim') await (want ? page.mouse.down({ button: 'right' }) : page.mouse.up({ button: 'right' }));
    else await (want ? page.keyboard.down('KeyW') : page.keyboard.up('KeyW'));
    return want;
  };
  let last = null;
  let stuck = 0;
  while (Date.now() < end) {
    const v = await snap();
    if (v.state !== 'playing' || stop(v)) break;
    const list = (v.game.bots ?? v.game.zombies).filter((b) => b.alive && (b.team ?? 1) !== 0);
    if (!v.player.alive || !list.length) {
      await steer([]);
      firing = await set(false, firing, 'fire');
      await sleep(60);
      continue;
    }
    const d = (b) => Math.hypot(b.x - v.player.x, b.z - v.player.z);
    // In the bunker, prefer the dead in the same room: the walls stop bullets.
    const room = (o) => (o.x < -5 ? -1 : o.x > 5 ? 1 : 0);
    const apart = (b) => (v.map === 'bunker' && room(b) !== room(v.player) ? 100 : 0);
    list.sort((a, b) => d(a) + apart(a) - d(b) - apart(b));
    const t = list[0];
    const err = await aimAt(v, t.x, t.y + t.h * (v.game.zombies ? 0.9 : 0.74), t.z);
    const on = Boolean(await text('.target-name')) || (v.game.zombies && !apart(t) && err < 0.2 / Math.max(1, d(t)) && d(t) < 16);
    // Guns that fire once per pull need the button released between shots.
    if (firing && ['usp45', 'm870', 'ax50'].includes(v.player.weapon)) firing = await set(false, firing, 'fire');
    else firing = await set(on && v.player.mag > 0, firing, 'fire');
    forward = await set(!v.game.zombies && !on, forward, 'walk');
    if (v.game.zombies) {
      // Sights at range, knife only when empty (a swing stops firing and cancels a reload), reload while there is room.
      const near = d(t);
      await steer(retreat(v));
      aiming = await set(near > 3.5 && !apart(t) && !v.player.reloading, aiming, 'aim');
      if (near < 2 && err < 0.4 && !v.player.mag && !v.player.reloading) await page.keyboard.press('KeyV');
      if (near > 7 && v.player.mag < 12 && !v.player.reloading) await page.keyboard.press('KeyR');
    }
    if (forward && last && Math.hypot(last.x - v.player.x, last.z - v.player.z) < 0.01) stuck++;
    else stuck = 0;
    if (stuck > 12) {
      const key = Math.random() < 0.5 ? 'KeyA' : 'KeyD';
      await page.keyboard.down(key);
      await page.keyboard.press('Space');
      await sleep(700);
      await page.keyboard.up(key);
      stuck = 0;
    }
    last = v.player;
    if (!v.player.reloading && (v.player.mag === 0 || (v.player.mag < 6 && !on && !v.game.zombies))) await page.keyboard.press('KeyR');
  }
  await set(false, firing, 'fire');
  await set(false, forward, 'walk');
  await set(false, aiming, 'aim');
  await steer([]);
  return snap();
}

/** Runs to a station and returns once its prompt is up. */
async function walkTo(points, label) {
  let ok = false;
  for (const [x, z] of points) {
    const end = Date.now() + 9000;
    while (Date.now() < end) {
      const v = await snap();
      if (v.ended) break;
      ok = Boolean(v.game.near?.includes(label));
      if (ok || Math.hypot(v.player.x - x, v.player.z - z) < 0.5) break;
      const err = await aimAt(v, x, v.player.y + v.player.eye, z);
      const go = err < 0.5;
      await steer(go ? ['KeyW', 'ShiftLeft'] : []);
    }
    if (ok) break;
  }
  await steer([]);
  return ok;
}

/** Runs to a station and presses the use key; returns the points before and after. */
async function buy(points, label, done) {
  const before = (await snap()).game.points;
  if (!(await walkTo(points, label))) return null;
  await page.keyboard.press('KeyF');
  const v = await until(done, 3000);
  return v && { v, spent: before - v.game.points };
}

if (!smoke) {
  s = await hunt(150, (v) => v.game.banked.includes('uav'));
  check('3 kills earn the UAV', s.game.banked.includes('uav'), `${s.game.kills} kills, ${s.game.deaths} deaths`);
  await shot('10-uav-earned');
  await until((v) => v.player.alive, 8000);
  await until((v) => v.player.alive && v.game.bots.some((b) => b.alive && b.team !== 0), 8000);
  await page.keyboard.press('KeyQ');
  s = await until((v) => v.game.uav > 0, 3000);
  const foes = s?.game.bots.filter((b) => b.alive && b.team !== 0).length;
  check('UAV marks every living enemy on the radar', s && foes > 0 && s.game.radar >= foes, `${s?.game.radar} marks, ${foes} alive`);
  await sleep(600);
  await shot('11-uav-radar');
  s = await hunt(240, (v) => v.game.banked.includes('airstrike'));
  check('5 kills earn the airstrike', s.game.banked.includes('airstrike'), `${s.game.kills} kills, ${s.game.deaths} deaths`);
  if (s.game.banked.includes('airstrike')) {
    await until((v) => v.player.alive, 8000);
    await page.keyboard.press('KeyQ');
    const called = (await snap()).time;
    await until((v) => v.time > called + 2.25, 5000);
    await shot('12-airstrike');
  }
  const f = await snap();
  check('arena frame rate', f.fps >= 55, `${f.fps.toFixed(0)} FPS at ${f.quality} x${f.scale}, ${f.calls} calls`);
}
s = await snap();
check('sounds play', s.sounds > 5 && s.audio === 'running', `${s.sounds} sounds`);

await page.keyboard.press('KeyP');
await page.getByRole('heading', { name: 'PAUSED' }).waitFor();
const t1 = (await snap()).time;
await sleep(500);
check('pause stops the match', (await snap()).time === t1);
await shot('13-paused');
await page.getByRole('button', { name: 'Resume' }).click();
check('resume continues', await until((v) => v.state === 'playing' && v.time > t1, 5000));
await sleep(1500);
await page.keyboard.press('KeyP');
await page.getByRole('button', { name: 'Quit to menu' }).click();

// --- zombies ---------------------------------------------------------------
await page.locator('[data-play=bunker]').click();
s = await until((v) => v.state === 'playing' && v.time > 1, 30_000);
check('zombies starts', s, s && `${s.calls} draw calls`);
check('starts with 500 points and the USP-45', s.game.points === 500 && s.player.weapon === 'usp45');
const bunkerColours = await shot('14-bunker-start');
check('bunker canvas not blank', bunkerColours > 40, `${bunkerColours} colours`);
s = await until((v) => v.game.round === 1 && v.game.zombies.length > 0, 20_000);
check('round 1 begins and the dead arrive', s, `HUD round ${await text('.zombies .round')}`);
if (!s) s = await snap();
const shotsBefore = s.shots;
if (smoke) {
  await page.mouse.down();
  s = await until((v) => v.shots > shotsBefore, 5000);
  await page.mouse.up();
  check('USP-45 fires in the bunker', s);
} else {
  s = await hunt(60, (v) => v.game.kills >= 2);
  check('hits and kills pay points', s.game.kills >= 2 && s.game.points >= 600, `${s.game.points} points, HUD ${await text('.zombies .points')}`);
  await shot('15-bunker-fight');
  s = await hunt(200, (v) => v.game.round >= 3 || v.ended);
  check('rounds advance', s.game.round >= 2, `round ${s.game.round}, ${s.game.kills} kills, ${s.game.headshots} headshots`);
  await shot('16-bunker-round');
  const f = await snap();
  check('bunker frame rate', f.state === 'playing' && !f.ended && f.fps >= 55, `${f.fps.toFixed(0)} FPS at ${f.quality} x${f.scale}, ${f.calls} calls`);
  s = await hunt(90, (v) => v.ended || (v.game.points >= 1250 && !v.game.zombies.some((z) => z.alive && z.d < 6)));
  const WALL = [[2.5, -5.4], [6.2, -5.4], [7.2, -7.6]];
  let b = await buy(WALL, 'Buy M416', (v) => v.player.weapon === 'm416');
  check('wall buy with earned points sells the M416', b?.spent === 1250, b && `${b.v.game.points} points left`);
  await shot('17-wall-buy');

  // --- machines --------------------------------------------------------------
  funded = true;
  await page.goto(url);
  await page.waitForFunction(() => window.blackout);
  await page.locator('[data-play=bunker]').click();
  s = await until((v) => v.state === 'playing' && v.time > 1, 30_000);
  check('second bunker match, starting points raised by this script', fundedFiles === 1 && s?.game.points === FUNDS, `${s?.game.points} points`);

  b = await buy([[0.5, -5.6], [-7, -5.6], [-13.8, -5]], 'Juggernaut', (v) => v.game.perks.includes('juggernaut'));
  s = await until((v) => v.player.health > 100, 9000);
  check('Juggernaut raises health', b?.spent === 2500 && s, s && `${s.player.health.toFixed(0)} HP`);
  await shot('18-juggernaut');
  await walkTo([[-7, -5.6], [0.5, -5.6]], 'nothing');
  await buy(WALL, 'Buy M416', (v) => v.player.weapon === 'm416');
  b = await buy([[7.2, -5.4], [7.6, 0]], 'Overcharge', (v) => v.player.upgraded);
  check('upgrade machine overcharges the gun', b?.spent === 5000 && b.v.player.mag === 45, b && `${b.v.player.weapon}, mag ${b.v.player.mag}`);
  await sleep(700);
  const n0 = (await snap()).shots;
  await page.mouse.down();
  check('overcharged gun fires', await until((v) => v.shots > n0, 2000));
  await shot('19-upgraded-fire');
  await page.mouse.up();
  await walkTo([[7.2, -5.4], [2.5, -5.4], [1, 2.5]], 'nothing');

  await page.keyboard.press('Digit1');
  b = await buy([[1.5, -0.9], [3.6, -0.9]], 'Mystery crate', (v) => v.game.crate !== 'idle');
  check('mystery crate costs 950', b?.spent === 950);
  await until((v) => v.game.crate === 'offering', 8000);
  await shot('20-mystery-crate');
  const ids = (v) => v.game.held.map((h) => h.id).join(' + ');
  const had = ids(await snap());
  await page.keyboard.press('KeyF');
  s = await until((v) => ids(v) !== had, 3000);
  check('crate weapon taken', s, s && `${had} -> ${ids(s)}`);
  b = await buy([[1, 1.5], [-1.5, 0], [-3.4, 0]], 'Double Tap', (v) => v.game.perks.includes('doubletap'));
  check('perk machine sells Double Tap', b?.spent === 2000);
  await shot('21-perk');
}

// --- container yard and camos ------------------------------------------------
funded = false;
await page.goto(url);
await page.waitForFunction(() => window.blackout);
await sleep(smoke ? 3000 : 800);
await page.locator('[data-camo=gold]').click();
check('camo picked in the menu', (await page.locator('[data-camo=gold]').getAttribute('aria-pressed')) === 'true' && (await snap()).camo === 'gold');
await shot('22-menu-camo');
await page.locator('[data-play=yard]').click();
s = await until((v) => v.state === 'playing' && v.time > 1, 30_000);
check('container yard starts', s?.map === 'yard', s && `${s.calls} draw calls, ${s.triangles} triangles`);
const yardColours = await shot('23-yard-spawn');
check('container yard canvas not blank', yardColours > 60, `${yardColours} colours`);
check('bots have three personalities', new Set(s.game.bots.map((b) => b.personality)).size === 3);
const yardBots = s.game.bots;
await play(smoke ? 2 : 3);
s = await snap();
const going = s.game.bots.filter((b, i) => Math.hypot(b.x - yardBots[i].x, b.z - yardBots[i].z) > 1).length;
check('bots move in the container yard', going >= 6, `${going} of 11`);

/** Changes camo from the pause menu, as a player would, and returns to the match. */
async function repaint(camo) {
  await page.keyboard.press('KeyP');
  await page.locator(`[data-camo=${camo}]`).click();
  await page.getByRole('button', { name: 'Resume' }).click();
  return until((v) => v.state === 'playing' && v.camo === camo, 5000);
}
for (const camo of ['gold', 'carbon', 'neon', 'damascus', 'factory']) {
  await until((v) => v.player.alive, 8000);
  const painted = await repaint(camo);
  await play(0.5);
  await shot(`24-camo-${camo}`);
  check(`${camo} camo applies during a match`, painted);
  await sleep(1300); // browsers refuse to lock the pointer again sooner
}
if (!smoke) {
  await repaint('damascus');
  for (const [id, key] of Object.entries(names)) {
    await until((v) => v.player.alive, 8000);
    await page.keyboard.press(`Digit${key}`);
    await until((v) => v.player.weapon === id && v.player.alive, 3000);
    await play(0.9);
    await shot(`25-damascus-${id}`);
  }
  await page.keyboard.press('Digit1');
  s = await hunt(45, (v) => v.game.kills >= 3);
  check('kills in the container yard', s.game.kills >= 1, `${s.game.kills} kills, ${s.game.deaths} deaths`);
  await shot('26-yard-fight');
  s = await snap();
  check('container yard frame rate', s.fps >= 55, `${s.fps.toFixed(0)} FPS at ${s.quality} x${s.scale}, ${s.calls} calls`);

  // --- gunship -----------------------------------------------------------------
  quickGunship = true;
  await page.goto(url);
  await page.waitForFunction(() => window.blackout);
  check('camo is remembered after a reload', (await snap()).camo === 'damascus');
  await page.locator('[data-play=killhouse]').click();
  await until((v) => v.state === 'playing' && v.time > 1, 30_000);
  s = await hunt(120, (v) => v.game.banked.includes('gunship'));
  check('gunship earned, threshold lowered by this script', quickFiles === 1 && s.game.banked.includes('gunship'), `${s.game.kills} kills`);
  await until((v) => v.player.alive, 8000);
  const before = (await snap()).game.kills;
  await page.keyboard.press('KeyQ');
  const called = await until((v) => v.game.gunship.left > 0, 3000);
  check('gunship arrives for 15 seconds', called?.game.gunship.left > 14, called && `${called.game.gunship.left.toFixed(1)} s left`);
  await until((v) => v.game.gunship.fired >= 4, 9000);
  for (let i = 0; i < 12; i++) {
    const v = await snap();
    await aimAt(v, v.game.gunship.x, v.game.gunship.y - 5, v.game.gunship.z);
    await sleep(40);
  }
  await shot('27-gunship');
  let rate = Infinity;
  while ((s = await snap()).game.gunship.left > 0) {
    rate = Math.min(rate, s.fps);
    await sleep(200);
  }
  const stayed = s.time - called.time;
  check('gunship leaves on time', stayed > 14 && stayed < 16, `${stayed.toFixed(1)} s`);
  check('gunship fires and kills', s.game.gunship.fired > 10 && s.game.kills > before, `${s.game.gunship.fired} rounds, ${s.game.kills - before} kills without the player shooting`);
  check('frame rate under the gunship', rate >= 55, `lowest ${rate.toFixed(0)} FPS`);
  quickGunship = false;
}

// --- outpost courtyard ---------------------------------------------------------
await page.goto(url);
await page.waitForFunction(() => window.blackout);
await page.locator('[data-play=outpost]').click();
s = await until((v) => v.state === 'playing' && v.time > 1, 30_000);
check('outpost courtyard starts', s?.map === 'outpost' && s.game.points === 500, s && `${s.calls} draw calls`);
const outpostColours = await shot('28-outpost-start');
check('outpost canvas not blank', outpostColours > 40, `${outpostColours} colours`);
s = await until((v) => v.game.round === 1 && v.game.zombies.length > 0, 20_000);
check('the dead arrive at the outpost', s);
if (!smoke) {
  s = await hunt(200, (v) => v.game.round >= 3 || v.ended);
  check('rounds advance at the outpost', s.game.round >= 2, `round ${s.game.round}, ${s.game.kills} kills`);
  await shot('29-outpost-fight');
  const f = await snap();
  check('outpost frame rate', f.fps >= 55, `${f.fps.toFixed(0)} FPS at ${f.quality} x${f.scale}, ${f.calls} calls`);

  funded = true;
  await page.goto(url);
  await page.waitForFunction(() => window.blackout);
  await page.locator('[data-play=outpost]').click();
  await until((v) => v.state === 'playing' && v.time > 1, 30_000);
  let b = await buy([[4.8, 9.5], [4.8, 10.4]], 'Double Tap', (v) => v.game.perks.includes('doubletap'));
  check('outpost perk machine sells Double Tap', b?.spent === 2000);
  await shot('30-outpost-perk');
  b = await buy([[7.2, 7], [7.2, 3], [7.2, -3.8], [9.8, -4.7], [13, -5], [13.6, -6.4]], 'Overcharge', (v) => v.player.upgraded);
  check('outpost upgrade machine overcharges the gun', b?.spent === 5000);
  await shot('31-outpost-upgrade');
  b = await buy([[11.5, -4.7], [7.2, -4.2], [6.6, -7], [0, -8.6], [-4.5, -9.6]], 'Mystery crate', (v) => v.game.crate !== 'idle');
  check('outpost mystery crate opens', b?.spent === 950);
  await sleep(700);
  await shot('32-outpost-crate');
}

check('no console or page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await writeFile(join(shots, 'report.json'), JSON.stringify({ gpu, smoke, report, errors }, null, 2));
await browser.close();
server.close();
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
