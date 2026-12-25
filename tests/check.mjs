import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json',import.meta.url)));
globalThis.chrome = {runtime:{getManifest:()=>manifest}};
const {parse,StreamError} = await import('../extension/hls.js');
const {allowed,filename} = await import('../extension/shared.js');
const base='https://cdn.vkuservideo.net/v1/list.m3u8';
assert(allowed('https://vkvideo.ru/video-23_9',true));
assert(allowed('https://m.vk.com/feed',true));
assert(allowed(base));
assert(!allowed(base,true));
for (const url of ['https://evilvk.com','https://vk.com@evil.test','https://vk.ru.evil.org','file:///D:/','http://vk.ru/', 'https://x:pass@vk.com']) {
  assert(!allowed(url));
}
assert.equal(filename(' ../CON ',0,'mp4'),'_CON.mp4');
assert.equal(filename('Клип? «Трамвай»',720,'mp4'),'Клип «Трамвай» (720p).mp4');
const list = (...lines)=>parse(['#EXTM3U',...lines].join('\n'),base);
const simple = list('#EXT-X-MAP:URI="data.mp4",BYTERANGE="100@0"',
  '#EXT-X-BYTERANGE:200@100','data.mp4','#EXT-X-BYTERANGE:160','data.mp4','#EXT-X-ENDLIST');
assert.equal(simple.ext,'mp4');
assert.deepEqual(simple.parts[2],{url:'https://cdn.vkuservideo.net/v1/data.mp4',bytes:{start:300,end:459}});
const mixed = list('#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=640x360','a.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080','b.m3u8');
assert.deepEqual(mixed.variants.map(v=>v.height),[1080,360]);
for (const lines of [
 ['#EXT-X-KEY:METHOD=AES-128,URI="key"','a.ts','#EXT-X-ENDLIST'],
 ['#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group",URI="audio.m3u8"','#EXT-X-STREAM-INF:RESOLUTION=1280x720,AUDIO="group"','a.m3u8'],
 ['#EXTINF:1,','a.ts'],
 ['#EXT-X-GAP','a.ts','#EXT-X-ENDLIST'],
 ['https://evil.org/test.ts','#EXT-X-ENDLIST']
]) assert.throws(()=>list(...lines),StreamError);
console.log('URL, filename, HLS and unsupported stream checks passed.');
