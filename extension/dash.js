import {allowed} from './shared.js';
import {StreamError,request} from './hls.js';
import {mux} from './mp4.js';

const children = (node,key) => [...(node?.children || [])].filter(e => e.localName === key);
const first = (node,key) => children(node,key)[0];
const attr = (node,key) => node?.getAttribute(key);
function seconds(value) {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(value);
  return match ? (+match[1]||0)*86400+(+match[2]||0)*3600+(+match[3]||0)*60+(+match[4]||0) : 0;
}
function resolve(ref,base) {
  const url = new URL(ref,base).href;
  if (!allowed(url)) throw new StreamError('Адрес DASH вне поддерживаемых видеосерверов ВК.');
  return url;
}
function byteRange(value) {
  if (!value) return;
  const [start,end] = value.split('-').map(Number);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end<start)
    throw new StreamError('Некорректный диапазон DASH.');
  return {start,end};
}

function parts(track) {
  const {path,duration,id,bitrate,base} = track;
  const templates = path.map(p=>first(p,'SegmentTemplate')).filter(Boolean);
  const list = path.map(p=>first(p,'SegmentList')).filter(Boolean).at(-1);
  if (list) {
    const init = first(list,'Initialization');
    const refs = children(list,'SegmentURL');
    if (!refs.length || refs.length>100000) throw new StreamError('Некорректный список DASH.');
    if (init) refs.unshift(init);
    return refs.map(r=>({url:resolve(attr(r,'media') || attr(r,'sourceURL') || '',base),
      bytes:byteRange(attr(r,'range') || attr(r,'mediaRange'))}));
  }
  // With SegmentBase the entire representation is already a fragmented MP4.
  // Read it once in order, ignoring the optional seeking index.
  if (!templates.length) {
    if (base===track.manifest) throw new StreamError('Не найден адрес видеодорожки DASH.');
    return [{url:base}];
  }
  const opts = Object.assign({},...templates.map(t=>Object.fromEntries([...t.attributes].map(a=>[a.name,a.value]))));
  const timeline = templates.map(t=>first(t,'SegmentTimeline')).filter(Boolean).at(-1);
  const timescale = +(opts.timescale || 1);
  const start = +(opts.startNumber ?? 1);
  const offset = +(opts.presentationTimeOffset || 0);
  const fill = (pattern,number,time) => resolve(pattern.replace(/\$\$|\$(Number|Time|RepresentationID|Bandwidth)(?:%0(\d{1,2})d)?\$/g,
    (m,key,width)=>m==='$$' ? '$' : String(({Number:number,Time:time,RepresentationID:id,Bandwidth:bitrate})[key]).padStart(+width||0,'0')),base);
  if (!opts.media || !opts.initialization || !(timescale>0)) throw new StreamError('Неполное описание сегментов DASH.');
  const result = [{url:fill(opts.initialization,start,0)}];
  let number = start, time = 0;
  function repeat(d,count) {
    if (!(d>0) || !Number.isSafeInteger(count) || count<1 || result.length+count>100001)
      throw new StreamError('Не удалось определить длительность дорожки DASH.');
    for (let i=0;i<count;i++) {
      result.push({url:fill(opts.media,number++,time)});
      time += d;
    }
  }
  if (timeline) {
    const items = children(timeline,'S');
    for (const [i,s] of items.entries()) {
      if (s.hasAttribute('t')) time = +attr(s,'t');
      const d = +attr(s,'d'), r = +attr(s,'r');
      const stop = +(attr(items[i+1],'t') ?? (duration*timescale+offset));
      repeat(d,r<0 ? Math.ceil((stop-time)/d) : r+1);
    }
  } else {
    const d = +opts.duration;
    repeat(d,opts.endNumber ? +opts.endNumber-start+1 : Math.ceil(duration*timescale/d));
  }
  if (result.length<2) throw new StreamError('Список фрагментов DASH пуст.');
  return result;
}

export async function dashPlaylist(url,signal) {
  const {text,url:manifest} = await request(url,signal,null,'dash');
  if (text.length>10000000 || /<!DOCTYPE/i.test(text)) throw new StreamError('Некорректный документ DASH.');
  const root = new DOMParser().parseFromString(text,'application/xml').documentElement;
  if (root.localName!=='MPD') throw new StreamError('Видеосервер не вернул описание DASH. Откройте ролик заново.');
  if (attr(root,'type')==='dynamic') throw new StreamError('Прямой эфир. Дождитесь публикации записи.');
  const periods = children(root,'Period');
  if (periods.length!==1) throw new StreamError('DASH с несколькими периодами не поддерживается.');
  const period=periods[0];
  const duration=seconds(attr(period,'duration')) || seconds(attr(root,'mediaPresentationDuration'));
  const video=[], audio=[];
  let hasAudio=false, protectedTrack=false;
  for (const set of children(period,'AdaptationSet')) {
    for (const rep of children(set,'Representation')) {
      const path=[root,period,set,rep];
      const field = key=>attr(rep,key) || attr(set,key) || '';
      const mime=field('mimeType'), codec=field('codecs');
      const kind=field('contentType') || mime.split('/')[0] || (field('height') ? 'video' : 'audio');
      if (kind==='audio') hasAudio=true;
      if (path.some(n=>first(n,'ContentProtection'))) {protectedTrack=true; continue;}
      if (/webm|mpeg2t/i.test(mime) || /vorbis/i.test(codec)) continue;
      if (!['video','audio'].includes(kind)) continue;
      const base = path.reduce((base,n)=>{
        const ref=first(n,'BaseURL')?.textContent.trim();
        return ref ? resolve(ref,base) : base;
      },manifest);
      const track={path,base,manifest,duration,id:attr(rep,'id'),bitrate:+field('bandwidth')||0,
        height:+field('height')||0,codec,lang:field('lang'),kind};
      (kind==='audio'?audio:video).push(track);
    }
  }
  if (!video.length || (hasAudio && !audio.length)) throw new StreamError(protectedTrack ?
    'Защищённые дорожки DASH не поддерживаются.' : 'Совместимые дорожки MP4 не найдены.');
  const score=t=>(/^ru/i.test(t.lang)?4:0)+(/mp4a/i.test(t.codec)?2:0);
  audio.sort((a,b)=>score(b)-score(a) || b.bitrate-a.bitrate);
  video.sort((a,b)=>b.height-a.height || +/^avc/i.test(b.codec)- +/^avc/i.test(a.codec) || b.bitrate-a.bitrate);
  return {variants:video.map(v=>({dash:true,ext:'mp4',height:v.height,bitrate:v.bitrate,
    tracks: audio.length && !/mp4a/i.test(v.codec) ? [v,audio[0]] : [v]}))};
}

async function* buffers(refs,signal,advance) {
  for (const [i,ref] of refs.entries()) {
    signal.throwIfAborted();
    if (ref.bytes) {
      yield await request(ref.url,signal,ref.bytes);
    } else {
      const idle=new AbortController();
      const timeout=()=>setTimeout(()=>idle.abort(),60000);
      let timer=timeout();
      const response=await request(ref.url,AbortSignal.any([signal,idle.signal]),null,'stream')
        .finally(()=>clearTimeout(timer));
      const total=Number(response.headers.get('content-length'));
      let done=0;
      const reader=response.body.getReader();
      try {
        for (;;) {
          timer=timeout();
          const {value,done:end}=await reader.read().finally(()=>clearTimeout(timer));
          if (end) break;
          done+=value.length;
          if (total) advance((i+done/total)/refs.length);
          yield value;
        }
      } finally { await reader.cancel().catch(()=>{}); }
    }
    advance((i+1)/refs.length);
  }
}

export async function saveDash(media,writer,signal,progress) {
  const completed=media.tracks.map(()=>0);
  const inputs=media.tracks.map((t,i)=>buffers(parts(t),signal,f=>{completed[i]=f;}));
  let bytes=0;
  let last=0;
  await mux(inputs,async data=>{
    signal.throwIfAborted();
    await writer.write(data);
    bytes+=data.length;
    if (performance.now()-last>100) {
      progress(completed.reduce((a,b)=>a+b,0),inputs.length,bytes);
      last=performance.now();
    }
  },media.tracks[0].duration);
  progress(1,1,bytes);
}
