# Tab Sleeper

A small Brave/Chromium extension that keeps the browser's RAM in check by putting
tabs to sleep (Chromium's native tab discard: the tab stays in the tab bar and
reloads when you click it).

## Rules

Tabs always sleep least recently used first.

- **Max loaded tabs** (default 20): when more web tabs than this are loaded, the
  oldest sleep, once past their grace period.
- **Low RAM** (default 4 GB free): below this, tabs past their grace period sleep.
- **Emergency** (default 2 GB free): below this, grace periods are ignored.
- Grace periods: 5 minutes for background tabs, 10 minutes for the visible tab of a
  window you aren't using.
- The two RAM rules stop once memory is 0.5 GB above their limit.
- Checks run on every tab switch/open/load and every 30 seconds.

**Unused windows:** Chromium won't discard a visible tab, so the RAM rules first show a
tiny stand-in page in that window, then sleep the real tab. This never focuses the window,
shows a notification, or switches desktops, and it handles at most one window every 5 seconds.
Click the stand-in page to bring the real tab back (it reloads); just switching to the
window leaves it asleep.

Never put to sleep: the visible tab of the last window you used, fullscreen and private
windows' visible tabs, tabs playing audio, pinned tabs (toggle; a visible pinned tab
never sleeps), tabs with text you typed but haven't sent (toggle; search boxes don't
count), sites on the "never sleep" list (Google Meet by default), and tabs marked not auto-discardable in
`brave://discards`.

Set a limit to 0 to turn that rule off. The popup also has a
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
