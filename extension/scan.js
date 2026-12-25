// Executed once, on demand, in the VK tab. Only title, ID and media locations leave the page.
export async function inspectPlayer() {
  if (!/(^|\.)(vk\.com|vk\.ru|vkvideo\.ru|vkvideo\.com)$/i.test(location.hostname)) return;
  const page = new URL(location.href);
  const overlay = page.searchParams.get('z') || '';
  const token = /(?:video|clip|live|broadcast)(-?\d+_\d+)/i;
  const id = overlay.match(token)?.[1] || page.pathname.match(token)?.[1] ||
    (page.pathname.endsWith('/video_ext.php') ? page.searchParams.get('oid') + '_' + page.searchParams.get('id') : '');
  const validID = /^-?\d+_\d+$/.test(id);
  const videos = [...document.querySelectorAll('video')].map(v => {
    const r = v.getBoundingClientRect();
    const area = Math.max(0,Math.min(innerWidth,r.right)-Math.max(0,r.left)) *
      Math.max(0,Math.min(innerHeight,r.bottom)-Math.max(0,r.top));
    return {v, score: area * (v.paused ? 1 : 4)};
  }).filter(x => x.score > 0).sort((a,b) => b.score-a.score);
  const video = videos[0]?.v;
  const parent = video?.closest('[data-video-id],[data-full-id],[data-video],[id^="video_box"],a[href*="video"],a[href*="clip"]');
  const localID = [...(parent?.attributes || [])].filter(a => /^(id|data-video-id|data-video|data-full-id|href)$/.test(a.name))
    .map(a => a.value.match(/(?:^|video|clip|box_?)(-?\d+_\d+)/)?.[1]).find(Boolean);
  const target = validID ? id : localID;
  let title = '', dash = false;
  const sources = new Map();
  function add(raw, height = 0, type = 'mp4') {
    if (typeof raw !== 'string' || raw.length > 16384 || !/^(?:https:)?\/\//i.test(raw)) return;
    try {
      const u = new URL(raw.replaceAll('&amp;', '&'), location.href);
      if (u.protocol !== 'https:') return;
      if (/\.mpd(?:$|[?#])/i.test(u.href)) type = 'dash';
      if (type === 'dash') dash = true;
      if (/\.m3u8(?:$|[?#])/i.test(u.href)) type = 'hls';
      if (/\.(?:m4s|ts|aac|mp3|webm|jpg|html|php)$/i.test(u.pathname)) return;
      if (type === 'mp4' && /(?:[?&](?:range|bytes|segment|start_byte)=|\/(?:segment|chunk)[-_]?\d+)/i.test(u.href)) return;
      const h = Number(height) || Number(u.pathname.match(/[._-](144|240|360|480|720|1080|1440|2160|4320)(?:p)?\.mp4/i)?.[1]) || 0;
      if (!sources.has(u.href) || h) sources.set(u.href, {url:u.href, height:h, type});
    } catch {}
  }
  function clean(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ').trim().slice(0,220);
  }
  function consume(obj, trusted = false) {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.slice(0,10).forEach((p,i) => {if (!Array.isArray(p)) consume(p, trusted && i===0);});
      return;
    }
    const owner = obj.oid ?? obj.owner_id;
    const vid = obj.vid ?? obj.video_id ?? obj.id;
    if (target && ((owner != null && String(owner) !== target.split('_')[0]) ||
      (vid != null && String(vid) !== target && String(vid) !== target.split('_')[1]))) return;
    if (!trusted && (!target || owner == null || vid == null)) return;
    if (obj.drm || obj.drm_info || obj.is_drm || +obj.live === 2) return;
    const before = sources.size;
    for (const [k,v] of Object.entries(obj)) {
      const q = k.match(/^(?:cache_?url|cache|url|mp4)_?(\d{3,4})(?:p|_h264|_av1|_hevc)?$/i);
      if (q) add(v, +q[1]);
      else if (/^(postlive_mp4|extra_data|live_mp4)$/.test(k)) add(v);
      else if (/^(url|mp4)$/.test(k) && typeof v === 'string' && /\.mp4\b/i.test(v)) add(v);
      else if (/^hls(?!_live)/i.test(k)) add(v,0,'hls');
      else if (/^dash(?!_live)/i.test(k) && v) add(v,0,'dash');
    }
    if (sources.size > before) title ||= clean(obj.md_title || obj.title);
  }
  const hasMP4 = () => [...sources.values()].some(s => s.type === 'mp4');
  if (target && !page.pathname.endsWith('/video_ext.php')) {
    try {
      const body = new URLSearchParams({act:'show', al:'1', video:target});
      const list = page.searchParams.get('list') || overlay.split('/')[1];
      if (list && /^[\w-]+$/.test(list)) body.set('list',list);
      const response = await fetch('/al_video.php', {
        method:'POST', credentials:'same-origin', redirect:'error', body,
        headers:{'X-Requested-With':'XMLHttpRequest'}, signal:AbortSignal.timeout(4500)
      });
      if (response.ok) {
        const bytes = await response.arrayBuffer();
        const charset = response.headers.get('content-type')?.match(/charset=([\w-]+)/i)?.[1] || 'utf-8';
        const raw = new TextDecoder(charset).decode(bytes).replace(/^\s*<!--\s*/, '');
        const [code, data] = JSON.parse(raw).payload;
        if (+code === 0 && Array.isArray(data)) {
          const opts = data.at(-1);
          consume(opts?.player?.params, true);
          if (sources.size) title ||= clean(opts?.mvData?.title);
        }
      }
    } catch { /* The player embedded in the page can still provide the file. */ }
  }
  if (!hasMP4()) {
    for (const p of [window.playerParams,window.cur?.playerParams,window.cur?.videoPlayer?.params,
      window.mvcur?.player?.params,window.mvcur?.playerParams,window.cur?.videoPlayer?.vars]) {
      if (p) consume(p.params || p, Boolean(target || (video && videos.length === 1)));
    }
    // Read literal JSON objects, never evaluate inline script text.
    for (const script of document.querySelectorAll('script:not([src])')) {
      const s = script.textContent;
      if (s.length > 8000000 || !/(?:url_?\d{3}|cache_?\d{3}|mp4_\d{3}|hls|dash)/i.test(s)) continue;
      let prev = -1;
      for (const m of s.matchAll(/"(?:cache_?url|cache|url|mp4|hls|dash)\w*"\s*:\s*"(?:https:|\/)/gi)) {
        const start = s.lastIndexOf('{', m.index);
        if (start < 0 || start === prev) continue;
        prev = start;
        const end = s.indexOf('}',m.index);
        if (end < 0 || end-start > 250000) continue;
        try { consume(JSON.parse(s.slice(start,end+1))); } catch {}
      }
      if (hasMP4()) break;
    }
  }
  if (video && (!target || localID === target || (!localID && !sources.size && videos.length === 1)) && !video.mediaKeys) {
    for (const raw of [video.currentSrc,video.src,...[...video.querySelectorAll('source')].map(s=>s.src)]) {
      if (/\.(mp4|m3u8|mpd)(?:$|[?#])/i.test(raw)) add(raw,video.videoHeight);
    }
    if (!sources.size && videos.length === 1) {
      const entries = performance.getEntriesByType('resource').map(e => e.name);
      const lists = entries.filter(u => /\.m3u8(?:$|[?#])/i.test(u));
      const masters = lists.filter(u => /(?:master|index|video)\.m3u8/i.test(u));
      const candidates = [...new Set(masters.length ? masters : lists)];
      if (candidates.length === 1 && (!target || candidates[0].includes(target.split('_')[1]))) add(candidates[0],0,'hls');
      const manifests = [...new Set(entries.filter(u => /\.mpd(?:$|[?#])|\/dash(?:_sep)?\/manifest(?:$|[?#])/i.test(u)))];
      dash ||= manifests.length > 0;
      const matches = target ? manifests.filter(u=>u.includes(target.split('_')[1])) : [];
      if (matches.length) matches.slice(-3).reverse().forEach(u=>add(u,0,'dash'));
      else if (manifests.length === 1) add(manifests[0],0,'dash');
    }
  }
  title ||= clean(document.querySelector('.mv_title, .VideoPageTitle, [data-testid="video_title"], h1')?.textContent)
    || clean(document.querySelector('meta[property="og:title"]')?.content)
    || clean(document.title.replace(/\s*[-–—|]\s*(?:VK Видео|ВКонтакте|VK).*$/i,''));
  if (location.href !== page.href) return {changed:true};
  return {title, target, dash, sources:[...sources.values()].slice(0,40)};
}
