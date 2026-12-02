import { DEFAULTS } from './defaults.js';

const $ = (id) => document.getElementById(id);
const GiB = 1024 ** 3;
const NUMBERS = ['maxLoadedTabs', 'softFloorGB', 'memoryFloorGB', 'minIdleSeconds', 'windowIdleMinutes'];
const CHECKS = ['sleepWindows', 'protectPinned', 'protectForms'];

async function refreshStatus() {
  const st = await chrome.runtime.sendMessage({ type: 'status' });
  if (!st) return;
  $('loaded').textContent = st.loaded;
  $('free').textContent = (st.available / GiB).toFixed(1) + ' GB';
  $('slept').textContent = st.slept;
  $('used').style.width = (100 * (1 - st.available / st.total)).toFixed(0) + '%';
}

async function load() {
  const s = await chrome.storage.local.get(DEFAULTS);
  for (const k of NUMBERS) $(k).value = s[k];
  for (const k of CHECKS) $(k).checked = s[k];
  $('neverSleep').value = s.neverSleep.join('\n');
}

let savedTimer;
async function save() {
  const s = {};
  for (const k of NUMBERS) {
    const v = Number($(k).value);
    s[k] = Number.isFinite(v) && v >= 0 ? v : DEFAULTS[k];
  }
  s.maxLoadedTabs = Math.round(s.maxLoadedTabs);
  for (const k of CHECKS) s[k] = $(k).checked;
  s.neverSleep = $('neverSleep').value
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
  await chrome.storage.local.set(s);
  await load(); // show the cleaned-up values
  $('saved').textContent = 'Saved';
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('saved').textContent = ''), 1200);
}

for (const k of [...NUMBERS, ...CHECKS]) $(k).addEventListener('change', save);
$('neverSleep').addEventListener('change', save);

$('sleepAll').addEventListener('click', async () => {
  const btn = $('sleepAll');
  btn.disabled = true;
  btn.textContent = 'Sleeping…';
  const { slept } = await chrome.runtime.sendMessage({ type: 'sleepAll' });
  btn.textContent = `Put ${slept} tab${slept === 1 ? '' : 's'} to sleep`;
  await refreshStatus();
  setTimeout(() => { btn.disabled = false; btn.textContent = 'Sleep all background tabs now'; }, 1500);
});

load();
refreshStatus();
setInterval(refreshStatus, 2000);
