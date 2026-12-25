import {inspectPlayer} from './scan.js';
import {allowed, filename} from './shared.js';
const $ = id => document.getElementById(id);
let sources = [], title;
function message(s, error = false) {
  $('status').className = error ? 'error' : '';
  $('status').textContent = s;
}
function update() {
  const item = sources[$('source').selectedIndex];
  $('go').textContent = item.type === 'mp4' ? 'Скачать MP4' : 'Выбрать качество ' + item.type.toUpperCase();
  message(item.type === 'mp4' ? 'Файл появится в загрузках Chrome.' :
    'В отдельной вкладке можно будет выбрать качество и папку.');
}
async function scan() {
  $('panel').hidden = true;
  $('refresh').disabled = true;
  $('title').textContent = 'Ищу видео…';
  message('Проверяю открытый плеер.');
  try {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!allowed(tab?.url,true)) {
      $('title').textContent = 'Откройте видео в ВК';
      return message('Перейдите на vk.com, vk.ru или vkvideo.ru и нажмите на значок расширения.');
    }
    const frames = await chrome.scripting.executeScript({
      target:{tabId:tab.id,allFrames:true}, world:'MAIN', func:inspectPlayer
    });
    const main = frames[0]?.result;
    if (main?.changed) throw Error();
    const results = frames.map(f=>f.result).filter(r=>r?.sources?.length && (!main?.target || r.target === main.target));
    const data = results.find(r=>r.target) || results[0];
    const seen = new Set();
    const types = ['mp4','hls','dash'];
    sources = (data?.sources || []).filter(s => {
      if (!allowed(s.url) || !types.includes(s.type) || !Number.isInteger(s.height) ||
          s.height < 0 || s.height > 10000 || seen.has(s.url)) return false;
      seen.add(s.url);
      return true;
    }).sort((a,b) => types.indexOf(a.type)-types.indexOf(b.type) || b.height-a.height);
    if (!sources.length) {
      $('title').textContent = 'Нет доступного файла';
      return message(main?.dash ? 'Не удалось определить адрес потока DASH. Откройте ролик отдельно и обновите страницу.' :
        'Откройте ролик отдельно, запустите на несколько секунд и нажмите ↻. Для некоторых видео ВК не отдаёт подходящий файл.');
    }
    title = String(data.title || ('Видео ВК ' + (data.target || ''))).trim().slice(0,220);
    $('title').textContent = title;
    $('source').replaceChildren();
    const labels = new Map();
    for (const item of sources) {
      const label = item.type === 'dash' ? 'DASH · сохранить в MP4' : item.type === 'hls' ? 'HLS · потоковое видео' :
        (item.height ? item.height + 'p' : 'Из плеера') + ' · MP4';
      const n = (labels.get(label) || 0) + 1;
      labels.set(label,n);
      $('source').add(new Option(label + (n > 1 ? ' · вариант ' + n : '')));
    }
    $('panel').hidden = false;
    update();
  } catch {
    $('title').textContent = 'Не удалось прочитать страницу';
    message('Обновите вкладку с видео и попробуйте ещё раз.',true);
  } finally { $('refresh').disabled = false; }
}
$('source').onchange = update;
$('refresh').onclick = scan;
$('go').onclick = async () => {
  const item = sources[$('source').selectedIndex];
  $('go').disabled = true;
  try {
    if (item.type === 'mp4') {
      await chrome.downloads.download({url:item.url,filename:filename(title,item.height,'mp4'),conflictAction:'uniquify'});
      message('Загрузка отправлена в Chrome. Проверить её можно по Ctrl + J.');
    } else {
      const id = crypto.randomUUID();
      await chrome.storage.session.set({[id]:{title,url:item.url,type:item.type}});
      await chrome.tabs.create({url:chrome.runtime.getURL('stream.html#'+id)});
    }
  } catch { message('Не удалось начать загрузку. Обновите страницу и повторите попытку.',true); }
  finally { $('go').disabled = false; }
};
scan();
