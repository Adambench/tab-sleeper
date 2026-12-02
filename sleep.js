// Stand-in page for a sleeping window. The worker wakes the window when it gets
// focus; this page asks too, in case that event is missed.
const info = new URLSearchParams(location.hash.slice(1));
document.title = '💤 ' + (info.get('title') || 'Sleeping');
document.getElementById('name').textContent = info.get('title') || info.get('url') || '';
const wake = () => chrome.runtime.sendMessage({ type: 'wake' }).catch(() => {});
addEventListener('focus', wake);
addEventListener('click', wake);
addEventListener('keydown', wake);
