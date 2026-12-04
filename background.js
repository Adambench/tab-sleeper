// Tab Sleeper: puts Brave tabs to sleep (Chromium's native tab discard), least
// recently used first, by three rules.
//  1. Tab limit: at most `maxLoadedTabs` web tabs stay loaded (respects grace periods).
//  2. Low memory: below `softFloorGB` available, sleep tabs past their grace period.
//  3. Emergency: below `memoryFloorGB`, ignore grace periods.
// Rules 2 and 3 may also sleep the visible tab of a window you're not using. Chromium
// won't discard a visible tab, so a tiny stand-in page (sleep.html) is shown in that
// window first (one window every few seconds, never pulling focus); clicking the stand-in
// brings the real tab back. Just switching to the window doesn't.
// Never sleeps: the visible tab of the last window you used, tabs playing audio, pinned
// tabs (optional), tabs with typed-but-unsent text (optional), sites on the never list,
// and tabs marked "not auto-discardable" in brave://discards.

import { DEFAULTS } from './defaults.js';

const GiB = 1024 ** 3;
const HEADROOM = 0.5 * GiB;
const PROBE_TIMEOUT_MS = 1500;
const SETTLE_MS = 1500; // let freed memory show up before re-measuring

const SLEEP_PAGE = chrome.runtime.getURL('sleep.html');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Activity log (diagnostic): each round's decisions, kept in storage.local ---
const LOG_KEY = 'activityLog';
const LOG_MAX = 200;
const NOTES_MAX = 40;
let round = null;
const host = (url) => { try { return new URL(url).hostname; } catch { return String(url).slice(0, 40); } };
function note(o) {
  if (round && round.notes.length < NOTES_MAX) round.notes.push(o);
}
async function saveRound() {
  if (!round) return;
  const r = round;
  round = null;
  try {
    const { [LOG_KEY]: log = [] } = await chrome.storage.local.get(LOG_KEY);
    log.push(r);
    await chrome.storage.local.set({ [LOG_KEY]: log.slice(-LOG_MAX) });
  } catch (e) { console.warn('Tab Sleeper log:', e); }
}

async function getSettings() {
  return chrome.storage.local.get(DEFAULTS);
}

async function availableBytes() {
  const { availableCapacity, capacity } = await chrome.system.memory.getInfo();
  return { available: availableCapacity, total: capacity };
}

const isWebTab = (t) => /^(https?|file):/.test(t.url || t.pendingUrl || '');
const isLoaded = (t) => isWebTab(t) && !t.discarded && t.status !== 'unloaded';

function onNeverList(url, list) {
  let host;
  try { host = new URL(url).hostname; } catch { return false; }
  return list.some((h) => host === h || host.endsWith('.' + h));
}

function isProtected(t, s) {
  return t.audible || t.autoDiscardable === false ||
    (s.protectPinned && t.pinned) || onNeverList(t.url, s.neverSleep);
}

// Asks the page's content script whether any frame holds text the user typed and
// hasn't sent. A page that doesn't answer in time is left alone this round.
async function hasUnsavedText(tabId) {
  const probe = chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => typeof globalThis.__tabSleeperHasUnsaved === 'function' && globalThis.__tabSleeperHasUnsaved(),
  }).then((results) => results.some((r) => r.result === true), () => false); // restricted page: nothing to protect
  return Promise.race([probe, wait(PROBE_TIMEOUT_MS).then(() => 'timeout')]);
}

async function trySleep(tab, s) {
  const n = { win: tab.windowId, tab: tab.id, host: host(tab.url), active: tab.active };
  note(n);
  const gapLeft = lastVisibleAt + VISIBLE_GAP_MS - Date.now();
  if (tab.active && gapLeft > 0) {
    n.result = 'rate-limited';
    retryAfterGap = gapLeft + 200;
    return false;
  }
  if (s.protectForms) {
    const unsent = await hasUnsavedText(tab.id);
    if (unsent) { n.result = unsent === 'timeout' ? 'probe-timeout' : 'unsent-text'; return false; }
  }
  try {
    // The list may be seconds old: skip tabs that changed since.
    const now = await chrome.tabs.get(tab.id);
    if (now.discarded || now.active !== tab.active || now.url !== tab.url || isProtected(now, s)) {
      n.result = 'changed-or-protected';
      return false;
    }
    if (now.active) {
      const r = await sleepVisible(now);
      n.result = r === true ? 'ok' : r;
      return r === true;
    }
    const ok = !!(await chrome.tabs.discard(now.id));
    n.result = ok ? 'ok' : 'discard-refused';
    return ok;
  } catch (e) {
    n.result = 'error: ' + (e?.message || e); // tab closed or already gone
    return false;
  }
}

// --- Sleeping a window's visible tab ---

const isStandIn = (t) => (t.url || t.pendingUrl || '').startsWith(SLEEP_PAGE);

// The stand-in is opened as a background tab and then switched to. Opening it as the
// active tab makes GNOME on Wayland flag the window ("Brave is ready" notification) and
// can pull you to its desktop; switching tabs doesn't (checked in a nested GNOME Shell).
// At most one window per VISIBLE_GAP_MS, so nothing can cascade.
// Returns true, or a short reason why not.
const VISIBLE_GAP_MS = 5000;
let lastVisibleAt = 0;
let retryAfterGap = 0; // set when a window had to wait; enforce() schedules a run for then
async function sleepVisible(tab) {
  if (await inUse(tab.windowId)) return 'in-use-before';
  lastVisibleAt = Date.now();
  const hash = new URLSearchParams({ url: tab.url, title: tab.title || '' });
  const standIn = await chrome.tabs.create({
    windowId: tab.windowId, index: tab.index + 1, active: false, url: `${SLEEP_PAGE}#${hash}`,
  });
  let ok = false;
  let why = 'in-use-after-standin';
  try {
    await wait(300);
    if (!(await inUse(tab.windowId))) {
      await chrome.tabs.update(standIn.id, { active: true });
      await wait(300); // let the real tab become hidden
      why = 'discard-refused';
      if (!(await inUse(tab.windowId))) ok = !!(await chrome.tabs.discard(tab.id));
      else why = 'in-use-after-standin';
    }
  } catch (e) { why = 'discard-error: ' + (e?.message || e); /* undone below */ }
  if (!ok || await inUse(tab.windowId)) {
    await wakeWindow(tab.windowId);
    return ok ? 'woken-right-after' : why;
  }
  return true;
}

// Puts the real tab back in front and removes the stand-in. Works from the stand-in's
// own URL, so it also works after a browser restart.
const waking = new Map();
function wakeWindow(windowId) {
  if (!waking.has(windowId)) {
    waking.set(windowId, doWake(windowId).catch((e) => console.warn('Tab Sleeper wake:', e))
      .finally(() => waking.delete(windowId)));
  }
  return waking.get(windowId);
}
async function doWake(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  for (const p of tabs.filter(isStandIn)) {
    if (p.active) {
      const url = new URLSearchParams(new URL(p.url || p.pendingUrl).hash.slice(1)).get('url');
      const same = (t) => t && !isStandIn(t) && (t.url || t.pendingUrl) === url;
      const before = tabs.find((t) => t.index === p.index - 1);
      const real = same(before) ? before : tabs.find(same);
      if (!real) { // the real tab is gone: turn the stand-in into it
        if (/^(https?|file):/.test(url || '')) await chrome.tabs.update(p.id, { url });
        continue;
      }
      await chrome.tabs.update(real.id, { active: true });
      // Showing a discarded tab normally reloads it, but not always on Wayland.
      await wait(200);
      const [shown] = await chrome.tabs.query({ windowId, active: true });
      if (shown?.discarded) await chrome.tabs.reload(shown.id);
    }
    await chrome.tabs.remove(p.id);
  }
}

// You switched to another tab in a sleeping window: the stand-in has done its job.
async function dropStandIns(windowId) {
  try {
    const tabs = await chrome.tabs.query({ windowId });
    if (tabs.some((t) => t.active && isStandIn(t))) return;
    const extra = tabs.filter(isStandIn).map((t) => t.id);
    if (extra.length) await chrome.tabs.remove(extra);
  } catch { /* window or tab already gone */ }
}

// --- Which window was used when (kept in session storage; the worker can be stopped) ---

let focusQueue = Promise.resolve();
function noteFocus(windowId) {
  focusQueue = focusQueue.then(async () => {
    const { lastWin, winUsed = {} } = await chrome.storage.session.get(['lastWin', 'winUsed']);
    const now = Date.now();
    if (lastWin !== undefined) winUsed[lastWin] = now; // in use until this moment
    const next = windowId === chrome.windows.WINDOW_ID_NONE ? lastWin : windowId;
    if (next !== undefined) {
      winUsed[next] = now;
      await chrome.storage.session.set({ lastWin: next, winUsed });
    }
  }).catch((e) => console.warn('Tab Sleeper focus:', e));
  return focusQueue;
}

async function inUse(windowId) {
  await focusQueue;
  const { lastWin } = await chrome.storage.session.get('lastWin');
  return windowId === lastWin || (await chrome.windows.get(windowId)).focused;
}

// Windows whose visible tab may sleep, with the time each was last used.
async function idleWindows() {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const focused = wins.find((w) => w.focused);
  let { lastWin } = await chrome.storage.session.get('lastWin');
  if (focused) await noteFocus(focused.id);
  else if (lastWin === undefined) await noteFocus((await chrome.windows.getLastFocused()).id);
  await focusQueue;
  const { winUsed = {}, ...rest } = await chrome.storage.session.get(['winUsed', 'lastWin']);
  lastWin = rest.lastWin;
  // First time we see a window: start its clock now. Forget closed ones.
  const used = Object.fromEntries(wins.map((w) => [w.id, winUsed[w.id] ?? Date.now()]));
  await chrome.storage.session.set({ winUsed: used });
  if (round) {
    round.windows = wins.map((w) => ({
      id: w.id, focused: w.focused, state: w.state, incognito: w.incognito,
      lastWin: w.id === lastWin, idleS: Math.round((Date.now() - used[w.id]) / 1000),
    }));
  }
  return new Map(wins
    .filter((w) => !w.focused && w.id !== lastWin && !w.incognito && w.state !== 'fullscreen')
    .map((w) => [w.id, used[w.id]]));
}

async function addToStats(count) {
  if (!count) return;
  const { slept = 0 } = await chrome.storage.session.get('slept');
  await chrome.storage.session.set({ slept: slept + count, lastSleptAt: Date.now() });
}

// Least-recently-used-first list of loaded tabs that are allowed to sleep.
async function candidates(s, { visible = false } = {}) {
  const idle = visible && s.sleepWindows ? await idleWindows() : new Map();
  const loaded = (await chrome.tabs.query({})).filter(isLoaded);
  const lastUsed = (t) => (t.active ? idle.get(t.windowId) : t.lastAccessed) ?? 0;
  const sleepable = loaded
    .filter((t) => !isProtected(t, s) && (!t.active || (idle.has(t.windowId) && !t.pinned)))
    .sort((a, b) => lastUsed(a) - lastUsed(b));
  const pastGrace = (t) =>
    Date.now() - lastUsed(t) >= (t.active ? s.windowIdleMinutes * 60 : s.minIdleSeconds) * 1000;
  if (visible && round) {
    round.visibleTabs = loaded.filter((t) => t.active).map((t) => ({
      win: t.windowId, host: host(t.url),
      why: isProtected(t, s)
        ? ['protected', t.audible && 'audible', t.autoDiscardable === false && 'not-discardable',
          t.pinned && 'pinned', onNeverList(t.url, s.neverSleep) && 'never-list'].filter(Boolean).join(' ')
        : !s.sleepWindows ? 'window-sleep-off'
        : !idle.has(t.windowId) ? 'window-not-idle'
        : t.pinned ? 'pinned'
        : !pastGrace(t) ? 'in-grace'
        : 'candidate',
    }));
  }
  return { loaded, sleepable, pastGrace };
}

async function enforce({ everything = false } = {}) {
  const s = await getSettings();
  const mem0 = await availableBytes();
  round = { t: new Date().toLocaleString('sv'), availGB: +(mem0.available / GiB).toFixed(2), rules: [], notes: [] };
  const { loaded, sleepable, pastGrace } = await candidates(s);
  let slept = 0;
  const done = new Set();

  round.loaded = loaded.length;
  if (everything) {
    round.rules.push('sleep-all');
    for (const t of sleepable) if (await trySleep(t, s)) slept++;
    await addToStats(slept);
    round.slept = slept;
    await saveRound();
    return slept;
  }

  // Rule 1: tab limit.
  if (s.maxLoadedTabs > 0) {
    let over = loaded.length - s.maxLoadedTabs;
    for (const t of sleepable) {
      if (over <= 0) break;
      if (!pastGrace(t)) continue;
      done.add(t.id);
      if (await trySleep(t, s)) { slept++; over--; }
    }
  }

  // Rules 2 and 3: low memory, then emergency.
  for (const [floorGB, useGrace] of [[s.softFloorGB, true], [s.memoryFloorGB, false]]) {
    if (!(floorGB > 0)) continue;
    const floor = floorGB * GiB;
    let { available } = await availableBytes();
    if (available >= floor) continue;
    round.rules.push(useGrace ? 'low-ram' : 'emergency');
    const c = await candidates(s, { visible: true });
    for (const t of c.sleepable) {
      if (available >= floor + HEADROOM) break;
      if (done.has(t.id) || (useGrace && !c.pastGrace(t))) continue;
      done.add(t.id); // one try per round
      if (await trySleep(t, s)) {
        slept++;
        await wait(SETTLE_MS);
        ({ available } = await availableBytes());
      }
      // Don't let the gentle pass hold up the emergency one.
      if (useGrace && available < s.memoryFloorGB * GiB) break;
    }
  }

  if (retryAfterGap) { schedule(retryAfterGap); retryAfterGap = 0; }
  await addToStats(slept);
  round.slept = slept;
  round.availGBEnd = +((await availableBytes()).available / GiB).toFixed(2);
  await saveRound();
  return slept;
}

// One run at a time; events arriving mid-run queue a single follow-up run.
let running = null;
let again = false;
let timer = null;

async function run() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do { again = false; await enforce(); } while (again);
    } catch (e) {
      console.error('Tab Sleeper:', e);
      if (!round) round = { t: new Date().toLocaleString('sv'), rules: [], notes: [] };
      round.error = String(e?.stack || e).slice(0, 500);
      await saveRound();
    } finally {
      running = null;
    }
  })();
  return running;
}

function schedule(delayMs = 1000) {
  clearTimeout(timer);
  timer = setTimeout(run, delayMs);
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get('tick'))) chrome.alarms.create('tick', { periodInMinutes: 0.5 });
}

// Tabs that were already open when the extension got installed have no content
// script yet; give them one so typed text in them is protected from now on.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ discarded: false });
  await Promise.allSettled(tabs.filter(isWebTab).map((t) =>
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] })));
}

// Google Meet joined the default never-sleep list in 1.1.1; saved lists need it added once.
async function addMeetOnce() {
  const { meetAdded, neverSleep } = await chrome.storage.local.get({ meetAdded: false, neverSleep: DEFAULTS.neverSleep });
  if (meetAdded) return;
  await chrome.storage.local.set({ meetAdded: true, neverSleep: [...new Set([...neverSleep, 'meet.google.com'])] });
}

chrome.runtime.onInstalled.addListener(async () => {
  ensureAlarm();
  injectIntoOpenTabs();
  await addMeetOnce();
  schedule();
});
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); schedule(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'tick') run(); });
chrome.windows.onFocusChanged.addListener((id) => noteFocus(id));
chrome.tabs.onCreated.addListener(() => schedule());
chrome.tabs.onActivated.addListener(({ windowId }) => {
  dropStandIns(windowId);
  schedule();
});
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.status === 'complete') schedule(); });
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && Object.keys(c).some((k) => k !== LOG_KEY)) schedule(300);
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'wake' && sender.tab) { // sent only when the stand-in is clicked
    noteFocus(sender.tab.windowId);
    wakeWindow(sender.tab.windowId);
    return;
  }
  if (msg?.type === 'status') {
    (async () => {
      const s = await getSettings();
      const { loaded } = await candidates(s);
      const mem = await availableBytes();
      const { slept = 0 } = await chrome.storage.session.get('slept');
      reply({ loaded: loaded.length, ...mem, slept });
    })();
    return true;
  }
  if (msg?.type === 'sleepAll') {
    enforce({ everything: true }).then((n) => reply({ slept: n }));
    return true;
  }
});

ensureAlarm();
