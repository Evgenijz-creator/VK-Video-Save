import {StreamError} from './hls.js';

const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const u32=(b,p)=>view(b).getUint32(p);
const u64=(b,p)=>Number(view(b).getBigUint64(p));
const write32=(b,p,x)=>view(b).setUint32(p,x);
const tag=(b,p=4)=>String.fromCharCode(...b.subarray(p,p+4));
const fail=(msg='Неподдерживаемая структура MP4 в DASH. Выберите другой вариант потока.')=>{throw new StreamError(msg);};

function container(type,...children) {
  const size=children.reduce((n,b)=>n+b.length,8);
  const bytes=new Uint8Array(size);
  write32(bytes,0,size);
  bytes.set(new TextEncoder().encode(type),4);
  let p=8;
  for (const b of children) {bytes.set(b,p); p+=b.length;}
  return bytes;
}
function boxes(parent,type) {
  const result=[];
  for (let p=8;p<parent.length;) {
    if (p+8>parent.length) fail();
    const length=u32(parent,p);
    if (length<8 || p+length>parent.length) fail();
    if (tag(parent,p+4)===type) result.push(parent.subarray(p,p+length));
    p+=length;
  }
  return result;
}
const one=(parent,type)=>boxes(parent,type)[0] || fail();
const offset=b=>b[8]===1 ? 28 : 20;

// A network chunk can end in the middle of any ISO BMFF box, even its size field.
class Reader {
  constructor(input) {this.input=input; this.chunk=new Uint8Array(); this.position=0;}
  async take(n,optional=false) {
    if (!Number.isSafeInteger(n) || n<0 || n>134217728) fail();
    const out=new Uint8Array(n);
    let at=0;
    while (at<n) {
      if (!this.chunk.length) {
        const {value,done}=await this.input.next();
        if (done) {
          if (optional && !at) return null;
          fail('Поток оборвался. Повторите скачивание.');
        }
        this.chunk=value;
      }
      const k=Math.min(n-at,this.chunk.length);
      out.set(this.chunk.subarray(0,k),at);
      this.chunk=this.chunk.subarray(k);
      this.position+=k;
      at+=k;
    }
    return out;
  }
  async header() {
    let head=await this.take(8,true);
    if (!head) return null;
    let size=u32(head,0);
    if (size===1) {
      const ext=await this.take(8);
      size=u64(ext,0);
      const full=new Uint8Array(16);
      full.set(head); full.set(ext,8); head=full;
    }
    if (!Number.isSafeInteger(size) || size<head.length) fail();
    return {type:tag(head),head,size,remaining:size-head.length};
  }
  async box(h) {
    if (h.head.length!==8 || h.size>33554432) fail();
    const b=new Uint8Array(h.size);
    b.set(h.head);
    b.set(await this.take(h.remaining),8);
    return b;
  }
  async copy(n,write) {
    while (n>0) {
      const count=Math.min(n,524288);
      await write(await this.take(count));
      n-=count;
    }
  }
}

function check(moov) {
  if (boxes(moov,'pssh').length) fail('Защищённые дорожки не поддерживаются.');
  for (const track of boxes(moov,'trak')) {
    const mdia=one(track,'mdia');
    const stsd=one(one(one(mdia,'minf'),'stbl'),'stsd');
    if (['encv','enca'].includes(tag(stsd,20))) fail('Зашифрованные дорожки не поддерживаются.');
  }
}
async function initialize(reader,id) {
  let ftyp;
  for (;;) {
    const h=await reader.header();
    if (!h || h.type==='mdat' || h.type==='moof') fail();
    const box=await reader.box(h);
    if (h.type==='ftyp') ftyp=box;
    if (h.type!=='moov') continue;
    check(box);
    if (boxes(box,'trak').length!==1 || !boxes(box,'mvex').length) fail();
    const trak=one(box,'trak'), mdia=one(trak,'mdia');
    if (tag(one(mdia,'hdlr'),16)!==(id===1?'vide':'soun')) fail();
    const tkhd=one(trak,'tkhd'), mdhd=one(mdia,'mdhd'), mvhd=one(box,'mvhd');
    const trex=one(one(box,'mvex'),'trex');
    write32(tkhd,offset(tkhd),id);
    write32(trex,12,id);
    const scale=u32(mdhd,offset(mdhd));
    if (!scale) fail();
    return {reader,id,ftyp,trak,mvhd,trex,scale};
  }
}
async function fragment(t) {
  for (;;) {
    const h=await t.reader.header();
    if (!h) return null;
    if (h.type==='mdat') fail();
    const moof=await t.reader.box(h);
    if (h.type!=='moof') continue;
    const traf=one(moof,'traf');
    if (boxes(moof,'traf').length!==1 || boxes(traf,'senc').length) fail();
    const tfhd=one(traf,'tfhd'),tfdt=one(traf,'tfdt');
    const time=(tfdt[8]===1 ? u64(tfdt,12) : u32(tfdt,12))/t.scale;
    write32(tfhd,12,t.id);
    const data=await t.reader.header();
    if (data?.type!=='mdat') fail();
    return {time,moof,tfhd,data};
  }
}
async function single(reader,write) {
  let found=false, media=false;
  for (;;) {
    const h=await reader.header();
    if (!h) break;
    if (h.type==='moov') {
      const moov=await reader.box(h);
      check(moov);
      found=boxes(moov,'trak').some(t=>tag(one(one(t,'mdia'),'hdlr'),16)==='vide');
      await write(moov);
    } else {
      media ||= h.type==='mdat';
      await write(h.head);
      await reader.copy(h.remaining,write);
    }
  }
  if (!found || !media) fail();
}

// Combine independent fMP4 tracks without decoding. Preserve original decode timestamps
// and per-track timescales. Obsolete single-track seek indexes are not copied.
export async function mux(inputs,write,duration) {
  const readers=inputs.map(i=>new Reader(i));
  if (readers.length===1) return single(readers[0],write);
  const tracks=await Promise.all(readers.map((r,i)=>initialize(r,i+1)));
  const {ftyp,mvhd}=tracks[0];
  if (!ftyp) fail();
  write32(mvhd,mvhd.length-4,3);
  const clock=u32(mvhd,offset(mvhd));
  if (duration>0 && duration*clock<0xffffffff && mvhd[8]===0)
    write32(mvhd,24,Math.round(duration*clock));
  const init=container('moov',mvhd,...tracks.map(t=>t.trak),container('mvex',...tracks.map(t=>t.trex)));
  await write(ftyp);
  await write(init);
  let position=ftyp.length+init.length, seq=1;
  await Promise.all(tracks.map(async t=>{t.next=await fragment(t);if(!t.next) fail();}));
  while (true) {
    const t=tracks.filter(t=>t.next).sort((a,b)=>a.next.time-b.next.time)[0];
    if (!t) break;
    const {moof,tfhd,data}=t.next;
    write32(one(moof,'mfhd'),12,seq++);
    if (u32(tfhd,8)&1) view(tfhd).setBigUint64(16,BigInt(position));
    await write(moof);
    await write(data.head);
    await t.reader.copy(data.remaining,write);
    position+=moof.length+data.size;
    t.next=await fragment(t);
  }
}
