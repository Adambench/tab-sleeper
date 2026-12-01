# Tab Sleeper

A small Brave/Chromium extension that keeps the browser's RAM in check by putting
tabs to sleep (Chromium's native tab discard: the tab stays in the tab bar and
reloads when you click it).

## Rules

- **Max loaded tabs** (default 20): when more web tabs than this are loaded, the
  least recently used ones sleep, once they've been unused for the grace period (60 s).
- **Keep free RAM above** (default 2 GB): when the system's available memory drops
  below this, tabs sleep oldest-first until it's back above (+0.5 GB headroom),
  regardless of the tab limit or grace period.
- Checks run on every tab switch/open/load and every 30 seconds.

Never put to sleep: the visible tab in each window, tabs playing audio, pinned tabs
(toggle), tabs with text you typed but haven't sent (toggle; search boxes don't
count), sites on the "never sleep" list, and tabs marked not auto-discardable in
`brave://discards`.

Set either number to 0 to turn that rule off. The popup also has a
"Sleep all background tabs now" button.

## Install

1. Open `brave://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder.
3. Pin it from the puzzle-piece menu to see the popup.

Brave loads it from this folder, so don't move or delete the folder. After editing
the code, hit the reload icon on the extension's card.

## Privacy

Nothing leaves the machine; there's no network code. The "read and change all your
data on all websites" permission is for the unsent-text check: `content.js` notes
which text fields you typed into, and the worker asks each page "do you have unsent
text?" right before sleeping it.
