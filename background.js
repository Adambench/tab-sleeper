// Tab Sleeper: puts Brave tabs to sleep (Chromium's native tab discard) by two rules.
//  1. Tab limit: at most `maxLoadedTabs` web tabs stay loaded; the least recently
//     used ones sleep first, once they've been idle for `minIdleSeconds`.
//  2. Memory floor: when the system's available memory drops below `memoryFloorGB`,
//     sleep tabs oldest-first until it's back above the floor (+0.5 GB headroom).
// Never sleeps: the visible tab of each window, tabs playing audio, pinned tabs
// (optional), tabs with typed-but-unsent text (optional), sites on the never list,
// and tabs marked "not auto-discardable" in brave://discards.
// A sleeping tab stays in the tab bar and reloads when clicked.

import { DEFAULTS } from './defaults.js';

const GiB = 1024 ** 3;
const HEADROOM = 0.5 * GiB;
const PROBE_TIMEOUT_MS = 1500;
const SETTLE_MS = 1500; // let freed memory show up before re-measuring

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
  return t.active || t.audible || t.autoDiscardable === false ||
    (s.protectPinned && t.pinned) || onNeverList(t.url, s.neverSleep);
}

// Asks the page's content script whether any frame holds text the user typed and
// hasn't sent. A page that doesn't answer in time is left alone this round.
async function hasUnsavedText(tabId) {
  const probe = chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => typeof globalThis.__tabSleeperHasUnsaved === 'function' && globalThis.__tabSleeperHasUnsaved(),
  }).then((results) => results.some((r) => r.result === true), () => false); // restricted page: nothing to protect
  return Promise.race([probe, wait(PROBE_TIMEOUT_MS).then(() => true)]);
}

async function trySleep(tab, s) {
  if (s.protectForms && await hasUnsavedText(tab.id)) return false;
  try {
    return !!(await chrome.tabs.discard(tab.id));
  } catch {
    return false; // tab closed or already gone
  }
}

async function addToStats(count) {
  if (!count) return;
  const { slept = 0 } = await chrome.storage.session.get('slept');
  await chrome.storage.session.set({ slept: slept + count, lastSleptAt: Date.now() });
}

// Oldest-first list of loaded tabs that are allowed to sleep.
async function candidates(s) {
  const tabs = await chrome.tabs.query({});
  const loaded = tabs.filter(isLoaded);
  const sleepable = loaded
    .filter((t) => !isProtected(t, s))
    .sort((a, b) => (a.lastAccessed ?? 0) - (b.lastAccessed ?? 0));
  return { loaded, sleepable };
}

async function enforce({ everything = false } = {}) {
  const s = await getSettings();
  let { loaded, sleepable } = await candidates(s);
  let slept = 0;
  const done = new Set();

  if (everything) {
    for (const t of sleepable) if (await trySleep(t, s)) slept++;
    await addToStats(slept);
    return slept;
  }

  // Rule 1: tab limit.
  if (s.maxLoadedTabs > 0) {
    let over = loaded.length - s.maxLoadedTabs;
    const idleCutoff = Date.now() - s.minIdleSeconds * 1000;
    for (const t of sleepable) {
      if (over <= 0) break;
      if ((t.lastAccessed ?? 0) > idleCutoff) continue;
      done.add(t.id);
      if (await trySleep(t, s)) { slept++; over--; }
    }
  }

  // Rule 2: memory floor. Ignores idle time: a near-full RAM is the emergency.
  if (s.memoryFloorGB > 0) {
    const floor = s.memoryFloorGB * GiB;
    let { available } = await availableBytes();
    if (available < floor) {
      ({ sleepable } = await candidates(s));
      for (const t of sleepable) {
        if (available >= floor + HEADROOM) break;
        if (done.has(t.id)) continue; // already tried (and protected) this round
        if (await trySleep(t, s)) {
          slept++;
          await wait(SETTLE_MS);
          ({ available } = await availableBytes());
        }
      }
    }
  }

  await addToStats(slept);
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

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(); injectIntoOpenTabs(); schedule(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); schedule(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'tick') run(); });
chrome.tabs.onCreated.addListener(() => schedule());
chrome.tabs.onActivated.addListener(() => schedule());
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.status === 'complete') schedule(); });
chrome.storage.onChanged.addListener((_c, area) => { if (area === 'local') schedule(300); });

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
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
