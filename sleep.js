// Stand-in page for a sleeping window. Clicking it wakes the window; nothing else does.
const info = new URLSearchParams(location.hash.slice(1));
document.title = '💤 ' + (info.get('title') || 'Sleeping');
document.getElementById('name').textContent = info.get('title') || info.get('url') || '';
addEventListener('click', () => chrome.runtime.sendMessage({ type: 'wake' }).catch(() => {}));
