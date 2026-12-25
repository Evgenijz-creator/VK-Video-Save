const sites = ['vk.com','vk.ru','vkvideo.ru','vkvideo.com'];
const media = chrome.runtime.getManifest().host_permissions.map(p => p.slice(10, -2));

export function allowed(value, page = false) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      (page ? sites : media).some(d => u.hostname === d || u.hostname.endsWith('.' + d));
  } catch { return false; }
}

export function filename(title, height, ext) {
  let name = String(title || 'Видео ВК').normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g,' ').replace(/^[. ]+|[. ]+$/g, '') || 'Видео ВК';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = '_' + name;
  return Array.from(name).slice(0, 100).join('').trim() +
    (height ? ' (' + height + 'p)' : '') + '.' + ext;
}
