"""Offline integration check. Use a disposable Chromium profile and loopback VK fixtures only."""
import datetime, functools, json, os, ssl, subprocess, tempfile, threading, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from playwright.sync_api import sync_playwright

extension = Path(__file__).resolve().parents[1] / 'extension'
host = "https://test.vkuservideo.net/"
seen = []
class Site(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_POST(self):
        params = parse_qs(self.rfile.read(int(self.headers['content-length'])).decode())
        seen.append(params)
        if params.get('video') != ['-77_99']:
            self.send_error(404)
            return
        obj = {'oid':-77, 'vid':99,'md_title':'Кадр: проверка?', 'url360':host+'video.mp4?sd=1',
               'url720':host+'video.mp4?hd=1&token=somevalue','hls':host+'master.m3u8',
               'url1080':'https://notvk.com/video.mp4'}
        data = '<!--'+json.dumps({'payload':[0,[None,'',{'player':{'params':[obj]}}]]})
        self.send_response(200)
        self.send_header('Content-type','application/json')
        self.end_headers()
        self.wfile.write(data.encode())
    def do_GET(self):
        if self.path.startswith(('/feed','/clip','/video-')):
            self.send_response(200)
            self.send_header('Content-Type','text/html;charset=utf-8')
            self.end_headers()
            text = '<title>Проверка</title>'
            if self.path.startswith('/video-77_10'):
                source=['tpl','base','plain','drm'][int(self.path[-1])]
                text += '<script>window.playerParams={params:[{oid:-77,vid:'+self.path[-3:]+',dash_sep:"https://vkvd400.okcdn.ru/'+source+'.mpd?test=1"}]}</script>'
            elif self.path.startswith('/clip'):
                text += '<script>window.playerParams={params:[{oid:42,vid:3,url480:"'+host+'video.mp4"}]}</script>'
            elif self.path.startswith('/video-33_4'):
                text += '<script type="application/json">{"oid":-33,"vid":4,"cache720":"'+host+'video.mp4"}</script>'
            elif self.path.startswith('/video-'):
                text += '<script>window.playerParams={params:[{oid:42,vid:3,url480:"'+host+'video.mp4"}]}</script>'
            self.wfile.write(text.encode())
        else: super().do_GET()

def make_server(folder):
    key = rsa.generate_private_key(public_exponent=65537,key_size=2048)
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,"localhost")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(1).not_valid_before(now-datetime.timedelta(days=1)).not_valid_after(now+datetime.timedelta(days=1))
        .sign(key,hashes.SHA256()))
    pem = serialization.Encoding.PEM
    (folder/'cert.pem').write_bytes(cert.public_bytes(pem))
    (folder/'key.pem').write_bytes(key.private_bytes(pem,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    server=ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Site,directory=str(folder/'site')))
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(folder/'cert.pem',folder/'key.pem')
    server.socket=ctx.wrap_socket(server.socket,server_side=True)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    return server

def generate(folder):
    def ff(*args):
        subprocess.run(['ffmpeg','-loglevel','error',*args],cwd=folder,check=True)
    ff('-f','lavfi','-i','testsrc2=size=1280x720:rate=12','-f','lavfi','-i','anullsrc=r=44100:cl=stereo',
       '-t','5','-c:v','libx264','-preset','ultrafast','-g','12','-c:a','aac','video.mp4')
    for kind in ['mpegts','fmp4']:
        ff('-i','video.mp4','-c','copy','-f','hls','-hls_time','1','-hls_list_size','0','-hls_segment_type',kind,kind+'.m3u8')
    ff('-i','video.mp4','-c','copy','-f','dash','-seg_duration','1','tpl.mpd')
    ff('-i','video.mp4','-c','copy','-f','dash','-single_file','1','-seg_duration','1','base.mpd')
    import re
    content=(folder/'base.mpd').read_text()
    content=re.sub('<SegmentList.*?</SegmentList>','<SegmentBase/>',content,flags=re.S)
    (folder/'base.mpd').write_text(content)
    (folder/'drm.mpd').write_text(content.replace('<Representation ','<ContentProtection schemeIdUri="test"/><Representation '))
    (folder/'plain.mpd').write_text('<MPD><Period><AdaptationSet mimeType="video/mp4"><Representation height="720"><BaseURL>video.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>')
    (folder/'master.m3u8').write_text('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nfmp4.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720\nmpegts.m3u8\n')
def verify(file):
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',file]))
    print(file.suffix,info['format']['duration'],[s['codec_name'] for s in info['streams']])
    assert {s['codec_type'] for s in info['streams']}=={'audio','video'}
    assert 4.9<float(info['format']['duration'])<5.2
    subprocess.run(['ffmpeg','-v','error','-xerror','-i',file,'-f','null','-'],check=True)

def test(browser,folder):
    browser.set_default_timeout(8000)
    browser.on('page',lambda p: p.on('pageerror',lambda e: print('ERROR',e)))
    tab=browser.pages[0]
    tab.goto('chrome://extensions')
    ext = tab.locator('extensions-item').first.get_attribute('id')
    print('Loaded',ext)
    tab.goto('https://vk.com/feed?z=video-77_99%2Fpl_78')
    popup=browser.new_page()
    popup.on('console',lambda m:print(m.text))
    def scan():
        tab.bring_to_front()
        popup.goto('chrome-extension://'+ext+'/popup.html')
        popup.locator('#refresh:enabled').wait_for()
        print(popup.locator('body').inner_text())
    scan()
    assert seen[-1]['video']==['-77_99']
    assert popup.locator('option').all_text_contents()==['720p · MP4','360p · MP4','HLS · потоковое видео']
    popup.locator('#go').click()
    popup.locator('#go:enabled').wait_for()
    for _ in range(50):
        items=popup.evaluate("chrome.downloads.search({})")
        if items and items[0]['state']!='in_progress': break
        popup.wait_for_timeout(100)
    print('MP4 download',[(x['state'],x.get('error'),x['bytesReceived']) for x in items])
    assert items and items[0]['state']=='complete' and items[0]['bytesReceived']==(folder/'site/video.mp4').stat().st_size
    assert 'hd=1&token=somevalue' in items[0]['url']
    popup.select_option('select',index=2)
    with browser.expect_page() as opened: popup.locator('#go').click()
    stream=opened.value
    stream.wait_for_load_state()
    stream.locator('#panel:not([hidden]) #save:enabled, .error').first.wait_for()
    print(stream.locator('body').inner_text())
    # Replace only the interactive native dialog with a writable handle in origin-private storage.
    stream.evaluate("""() => {window.showSaveFilePicker = async ({suggestedName})=>
        (await navigator.storage.getDirectory()).getFileHandle(suggestedName,{create:true})}""")
    for index,fmt in [(0,'mp4'),(1,'ts')]:
        stream.select_option('select',index=index)
        stream.locator('#save').click()
        stream.locator('#status:has-text("Готово"), .error').first.wait_for()
        print(stream.locator('body').inner_text())
        assert not stream.locator('.error').count()
        data=stream.evaluate("""async ext=>{const dir=await navigator.storage.getDirectory();
          for await(const [name,h] of dir.entries()) if(name.endsWith(ext)) {
          const file=await h.getFile();return new Promise(resolve=>{const r=new FileReader(); r.onload=()=>resolve(r.result.split(',')[1]); r.readAsDataURL(file)})}}""",fmt)
        import base64
        output=folder/('check.'+fmt)
        output.write_bytes(base64.b64decode(data))
        verify(output)
    tab.goto('https://vkvideo.ru/clip42_3')
    scan()
    assert popup.locator('option').all_text_contents()==['480p · MP4']
    tab.goto('https://vkvideo.ru/video-33_4')
    scan()
    assert popup.locator('option').all_text_contents()==['720p · MP4']
    tab.goto('https://vkvideo.ru/video-99_999')
    scan()
    assert popup.locator('#panel').is_hidden()
    for index,name in enumerate(['tpl','base','plain','drm']):
        tab.goto('https://vkvideo.ru/video-77_10'+str(index))
        scan()
        assert popup.locator('option').all_text_contents()==['DASH · сохранить в MP4']
        with browser.expect_page() as opened: popup.locator('#go').click()
        stream=opened.value
        stream.locator('#panel:not([hidden]) #save:enabled, .error').first.wait_for()
        if name=='drm':
            assert 'Защищённые' in stream.inner_text('#status')
            print('Protected tracks rejected')
            continue
        print(name,stream.inner_text('body'))
        stream.evaluate("""() => {window.showSaveFilePicker = async ()=>
            (await navigator.storage.getDirectory()).getFileHandle('result.mp4',{create:true})}""")
        stream.locator('#save').click()
        stream.locator('#status:has-text("Готово"), .error').first.wait_for()
        print(stream.locator('#status').inner_text())
        assert not stream.locator('.error').count()
        data=stream.evaluate("""async () => {const dir=await navigator.storage.getDirectory();
          const file=await (await dir.getFileHandle('result.mp4')).getFile();
          return new Promise(resolve=>{const r=new FileReader(); r.onload=()=>resolve(r.result.split(',')[1]); r.readAsDataURL(file)})}""")
        output=folder/(name+'.mp4')
        output.write_bytes(base64.b64decode(data))
        verify(output)
        def hashes(p):
            return subprocess.check_output(['ffmpeg','-v','error','-i',p,'-map','0:v','-map','0:a','-c','copy','-f','streamhash','-'])
        assert hashes(output)==hashes(folder/'site/video.mp4')
        print('Video and audio match original')
        if name=='base':
            stream.evaluate("() => {window.showSaveFilePicker = undefined}")
            stream.locator('#save').click()
            stream.locator('#save:enabled:has-text("Сохранить MP4")').wait_for(timeout=16000)
            print('Fallback',stream.inner_text('#status'))
            assert 'Готово' in stream.inner_text('#status')
            fallback=stream.evaluate("chrome.downloads.search({orderBy:['-startTime'],limit:1})")[0]
            assert fallback['state']=='complete' and fallback['bytesReceived']==output.stat().st_size
            assert stream.evaluate("""async () => {const dir=await navigator.storage.getDirectory();
              for await(const k of dir.keys()) if(k.startsWith('vk-save-'))return false; return true}""")
    print('OK')
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, sync_playwright() as pw:
    folder=Path(tmp)
    (folder/'site').mkdir()
    generate(folder/'site')
    server=make_server(folder)
    rules=', '.join(f'MAP {domain} 127.0.0.1:{server.server_port}' for domain in ['vk.com','vkvideo.ru','test.vkuservideo.net','vkvd400.okcdn.ru'])
    profile=folder/'profile'
    (profile/'Default').mkdir(parents=True)
    (profile/'Default/Preferences').write_text(json.dumps({'download':{'default_directory':tmp,'prompt_for_download':False}}))
    browser=pw.chromium.launch_persistent_context(profile,channel='chromium',headless=True,downloads_path=tmp,
        args=['--no-proxy-server','--ignore-certificate-errors','--host-resolver-rules='+rules+', MAP * ~NOTFOUND',
        '--disable-extensions-except='+str(extension),'--load-extension='+str(extension)])
    try: test(browser,folder)
    finally:
        browser.close()
        server.shutdown()
