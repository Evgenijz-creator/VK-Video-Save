import {filename,allowed} from './shared.js';
import {playlist,save,StreamError} from './hls.js';
import {dashPlaylist,saveDash} from './dash.js';
const $ = id => document.getElementById(id);
let title, variants, current, running, controller;
// Some Chromium browsers have private file storage but no native save picker.
// Stage the file on disk in that case, then hand it to the downloads manager.
async function destination(name) {
  if (typeof window.showSaveFilePicker === 'function')
    return window.showSaveFilePicker({suggestedName:name});
  if (!navigator.storage?.getDirectory)
    throw new StreamError('В браузере нет доступа к записи файлов. Откройте расширение в настольном Chrome.');
  const root=await navigator.storage.getDirectory();
  const key='vk-save-'+crypto.randomUUID();
  const temp=await root.getFileHandle(key,{create:true});
  return {
    name,
    createWritable:()=>temp.createWritable(),
    cleanupPrivateCopy:()=>root.removeEntry(key).catch(()=>{}),
    async download() {
      status('Передаю файл в загрузки браузера…');
      const url=URL.createObjectURL(await temp.getFile());
      try {
        const id=await chrome.downloads.download({url,filename:name,conflictAction:'uniquify'});
        for (;;) {
          const [item]=await chrome.downloads.search({id});
          if (item?.state==='complete') break;
          if (item?.state!=='in_progress') throw new StreamError('Браузер прервал сохранение. Проверьте загрузки по Ctrl + J.');
          await new Promise(resolve=>setTimeout(resolve,400));
        }
      } finally { URL.revokeObjectURL(url); }
    }
  };
}
function status(text,error=false) {
  $('status').className = error ? 'error' : '';
  $('status').textContent = text;
}
function report(e) {
  if (e.name === 'AbortError') return status('Сохранение отменено.');
  status(e instanceof StreamError ? e.message : 'Не удалось сохранить файл. Проверьте доступ к папке и свободное место.',true);
}
async function select() {
  $('save').disabled = true;
  $('progress').hidden = true;
  controller?.abort();
  const task = controller = new AbortController();
  const v = variants[$('quality').selectedIndex];
  status('Проверяю формат видео…');
  try {
    const media = v.parts || v.dash ? v : await playlist(v.url,task.signal);
    if (!media.parts && !media.dash) throw new StreamError('Вложенный список вариантов не поддерживается.');
    if (task !== controller) return;
    current = {...media,height:v.height};
    $('save').disabled = false;
    $('save').textContent = 'Сохранить ' + media.ext.toUpperCase();
    status((media.tracks?.length===2 ? 'Видео и звук будут объединены в MP4. ' : '') +
      (typeof window.showSaveFilePicker==='function' ? 'Выберите папку и оставьте эту вкладку открытой до завершения.' :
        'Файл появится в загрузках браузера. Оставьте эту вкладку открытой до завершения.') +
      (media.ext === 'ts' ? ' Файл TS можно открыть в VLC.' : ''));
  } catch(e) { if (task === controller) report(e); }
}
async function init() {
  const id = location.hash.slice(1);
  const job = (await chrome.storage.session.get(id))[id];
  if (!job || !allowed(job.url)) throw new StreamError('Откройте расширение на вкладке с видео ещё раз.');
  await chrome.storage.session.remove(id);
  history.replaceState(null,'',location.pathname);
  title = $('title').textContent = job.title;
  const list = await (job.type==='dash' ? dashPlaylist : playlist)(job.url,new AbortController().signal);
  variants = list.variants || [list];
  for (const v of variants) {
    const label = v.height ? v.height + 'p' : 'Качество из плеера';
    $('quality').add(new Option(label + (v.bitrate ? ' · ' + (v.bitrate/1000000).toFixed(2) + ' Мбит/с' : '')));
  }
  $('panel').hidden = false;
  $('quality').onchange = select;
  await select();
}
$('save').onclick = async () => {
  if (running) { controller.abort(); return; }
  const name = filename(title,current.height,current.ext);
  let writer,handle;
  $('save').disabled = $('quality').disabled = true;
  try {
    handle = await destination(name);
    writer = await handle.createWritable();
    controller = new AbortController();
    running = true;
    $('save').disabled = false;
    $('save').textContent = 'Отменить';
    $('progress').hidden = false;
    $('progress').value = 0;
    status('Начинаю загрузку…');
    await (current.dash ? saveDash : save)(current,writer,controller.signal,(n,count,bytes)=>{
      $('progress').value = n/count;
      status(Math.floor(100*n/count) + '% · ' + (bytes/1048576).toFixed(1)+' МБ · Не закрывайте вкладку');
    });
    controller.signal.throwIfAborted();
    $('save').disabled = true;
    await writer.close();
    await handle.download?.();
    status('Готово. Файл «'+handle.name+'» сохранён. Вкладку можно закрыть.');
  } catch(e) {
    const cancelled = controller.signal.aborted;
    controller.abort();
    await writer?.abort().catch(()=>{});
    $('progress').hidden = true;
    if (cancelled) status('Сохранение отменено.');
    else report(e);
  } finally {
    await handle?.cleanupPrivateCopy?.();
    running = false;
    controller = new AbortController();
    $('save').disabled = $('quality').disabled = false;
    $('save').textContent = 'Сохранить '+current.ext.toUpperCase();
  }
};
window.onbeforeunload = e => { if (running) {e.preventDefault(); e.returnValue = true;} };
init().catch(e=>{ if (!$('panel').hidden) return report(e); $('title').textContent='Поток недоступен'; report(e); });
