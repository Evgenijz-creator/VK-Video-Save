import {allowed} from './shared.js';
export class StreamError extends Error {}
function safe(path, base) {
  const url = new URL(path,base).href;
  if (!allowed(url)) throw new StreamError('Адрес потока вне поддерживаемых видеосерверов ВК.');
  return url;
}
function attrs(line) {
  return Object.fromEntries([...line.slice(line.indexOf(':')+1).matchAll(/([\w-]+)=("[^"]*"|[^,]*)/g)]
    .map(m => [m[1], m[2].replace(/^"|"$/g,'')]));
}
export function parse(text, base) {
  const lines = text.trim().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new StreamError('ВК не вернул список видео. Попробуйте снова открыть ролик.');
  if (lines.some(l => /^#EXT-X-(?:SESSION-)?KEY:/.test(l) && attrs(l).METHOD !== 'NONE'))
    throw new StreamError('Зашифрованные потоки не поддерживаются.');
  const audio = lines.filter(l=>l.startsWith('#EXT-X-MEDIA:')).map(attrs).filter(a=>a.TYPE==='AUDIO' && a.URI);
  const variants = [], parts = [];
  let variant, range, init = false, split = false;
  function part(path, spec) {
    const url = safe(path,base);
    let bytes;
    if (spec) {
      const match = spec.match(/^(\d+)(?:@(\d+))?$/);
      const last = parts.at(-1);
      const start = Number(match?.[2] ?? (last?.url === url ? last.bytes?.end+1 : NaN));
      const end = start + Number(match?.[1]) - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start)
        throw new StreamError('Некорректный диапазон фрагмента.');
      bytes = {start,end};
    }
    parts.push({url,bytes});
  }
  for (const l of lines) {
    if (l.startsWith('#EXT-X-STREAM-INF:')) variant = attrs(l);
    else if (l.startsWith('#EXT-X-MAP:')) {
      if (parts.length) throw new StreamError('Смена формата внутри ролика не поддерживается.');
      const a = attrs(l);
      if (!a.URI) throw new StreamError('Не найден заголовок MP4.');
      part(a.URI,a.BYTERANGE);
      init = true;
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) range = l.split(':')[1];
    else if (l === '#EXT-X-DISCONTINUITY' || l === '#EXT-X-GAP')
      throw new StreamError('В потоке есть разрыв. Выберите другой вариант видео.');
    else if (!l.startsWith('#')) {
      if (variant) {
        const height = Number(variant.RESOLUTION?.split('x')[1]) || 0;
        const bitrate = Number(variant.BANDWIDTH) || 0;
        if (variant.AUDIO && audio.some(a=>a['GROUP-ID']===variant.AUDIO)) split=true;
        else if (height || !variant.CODECS || /avc|hvc|hev|vp0|av01/i.test(variant.CODECS))
          variants.push({url:safe(l,base),height,bitrate});
        variant = undefined;
      } else {
        part(l,range);
        range = undefined;
      }
    }
  }
  if (variants.length) return {variants:variants.sort((a,b)=>b.height-a.height || b.bitrate-a.bitrate)};
  if (split) throw new StreamError('Звук и видео идут отдельно. Выберите прямой MP4 в расширении.');
  if (!lines.includes('#EXT-X-ENDLIST')) throw new StreamError('Прямые трансляции не поддерживаются. Дождитесь публикации записи.');
  if (parts.length <= Number(init)) throw new StreamError('В потоке нет фрагментов.');
  return {parts,ext:init ? 'mp4' : 'ts'};
}

export async function request(url, signal, bytes, playlist = false) {
  const headers = bytes ? {Range:'bytes='+bytes.start+'-'+bytes.end} : {};
  for (let attempt=0;attempt<3;attempt++) {
    signal.throwIfAborted();
    try {
      const r = await fetch(safe(url), {headers, credentials:'omit', referrerPolicy:'no-referrer',
        signal:playlist==='stream' ? signal : AbortSignal.any([signal,AbortSignal.timeout(45000)])});
      if (!allowed(r.url || url)) throw new StreamError('ВК перенаправил запрос за пределы видеосервера.');
      if (!r.ok) {
        if (r.status >= 500 || r.status === 429) throw Error();
        throw new StreamError('Видеосервер ответил кодом '+r.status+'. Откройте видео заново.');
      }
      if (playlist === 'dash') return {text:await r.text(),url:r.url || url};
      if (playlist === 'stream') return r;
      if (playlist) return parse(await r.text(), r.url || url);
      if (bytes && (r.status !== 206 || !r.headers.get('content-range')?.startsWith('bytes '+bytes.start+'-'+bytes.end+'/')))
        throw new StreamError('Сервер не подтвердил нужную часть файла.');
      const data = new Uint8Array(await r.arrayBuffer());
      if (!data.length || (bytes && data.length !== bytes.end-bytes.start+1)) throw Error();
      return data;
    } catch (e) {
      if (signal.aborted || e instanceof StreamError) throw e;
      if (attempt === 2) throw new StreamError('Не удалось получить видео. Проверьте соединение и повторите попытку.');
      await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
    }
  }
}
export const playlist = (url,signal) => request(url,signal,null,true);

// Retain no more than four fragments at a time and write in playlist order.
export async function save(media, writer, signal, progress) {
  let total = 0;
  for (let i=0;i<media.parts.length;i+=4) {
    const block = await Promise.all(media.parts.slice(i,i+4).map(p=>request(p.url,signal,p.bytes)));
    for (const [j, data] of block.entries()) {
      signal.throwIfAborted();
      const box = String.fromCharCode(...data.slice(4,8));
      const ok = media.ext === 'mp4' ? (i+j===0 ? ['ftyp','moov'].includes(box) :
        ['styp','moof','sidx','emsg','prft','free'].includes(box)) :
        data[0]===0x47 && data[188]===0x47;
      if (!ok) throw new StreamError('Не удалось подтвердить формат видеофрагмента. Попробуйте другой вариант.');
      await writer.write(data);
      total += data.length;
      progress(i+j+1,media.parts.length,total);
    }
  }
}
