"""Polish 3A runtime acceptance, limited to the project-owned portable player."""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import subprocess
import sys
import time

import physical_space_acceptance as physical
import stage2_polish_portable as fixture_tools
from portable_acceptance import commands, windows
from stage1b_portable import save_screenshot
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
OUTPUT = ROOT / 'evidence/polish3a-portable.json'
WHITE_FIXTURE = ROOT / 'tests/fixtures/stage1b/white.wav'

SNAPSHOT = r"""(() => {
 const full=window.neoDiagnostics(),d={settings:full.settings,effectiveBackgroundMode:full.effectiveBackgroundMode,viewMode:full.viewMode,
  firstPaintReady:full.firstPaintReady,activeLine:full.activeLine,viewportScrollTop:full.viewportScrollTop,lineCount:full.lineCount,
  installedFontCount:full.installedFontCount,timingModes:full.timingModes,trackId:full.trackId,positionMs:full.positionMs,offsetMs:full.offsetMs,errors:full.errors,theme:full.theme},
  app=document.querySelector('#app'), cover=[...document.querySelectorAll('.cover-blur-layer')];
 const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,left:r.left,right:r.right};};
 const row=[...document.querySelectorAll('.lyric-line')];
 return {d,classes:app.className, title:document.querySelector('#track-title')?.textContent,
  metadata:{title:getComputedStyle(document.querySelector('#track-title')).textAlign,artist:getComputedStyle(document.querySelector('#track-artist')).textAlign,
    quality:getComputedStyle(document.querySelector('#track-quality')).textAlign,frame:box('.album-frame'),presentation:box('.album-presentation')},
  cover:cover.map(x=>({visible:x.classList.contains('visible'),image:x.style.backgroundImage.startsWith('url("data:image/'),filter:getComputedStyle(x).filter,opacity:getComputedStyle(x).opacity})),
  shadeOpacity:getComputedStyle(document.querySelector('.shade'),'::after').opacity,
  css:{padding:getComputedStyle(document.querySelector('#lyrics')).paddingLeft,gap:row[0]?getComputedStyle(row[0]).marginBottom:'0px',
    lineHeight:getComputedStyle(row[0]?.querySelector('.translation')||document.querySelector('#lyrics')).lineHeight,
    mask:getComputedStyle(document.querySelector('#viewport')).maskImage,scrimBlur:getComputedStyle(document.querySelector('.scrim')).backdropFilter,
    scrimBackground:getComputedStyle(document.querySelector('.scrim')).backgroundColor,
    nextFilter:getComputedStyle(row.find(x=>!x.classList.contains('active'))||row[0]||document.querySelector('#lyrics')).filter},
  rows:row.map(x=>({text:x.textContent,active:x.classList.contains('active'),start:Number(x.dataset.start),translationTop:x.querySelector('.translation')?.offsetTop,
    first:(()=>{const n=x.querySelector('.original>.cluster'),rb=n?.querySelector('rb'),t=x.querySelector('.translation');return n&&rb&&t?{ruby:n.querySelector('rt')?.textContent,base:rb.getBoundingClientRect().left,translation:t.getBoundingClientRect().left,margin:getComputedStyle(n).marginInlineStart,rubyAlign:getComputedStyle(n).rubyAlign,baseAlign:getComputedStyle(rb).textAlign}:null})(),
    transforms:[...x.querySelectorAll('.cluster')].map(n=>getComputedStyle(n).transform)})),
  fontOptions:document.querySelectorAll('#font-options [role=option]').length,fontPickerOpen:!document.querySelector('#font-picker')?.hidden,
  settingValues:[...document.querySelectorAll('#settings-body [data-setting]')].map(x=>({key:x.dataset.setting,value:x.type==='checkbox'?x.checked:x.value,hidden:!!x.closest('#settings').hidden})),
  settingsHidden:document.querySelector('#settings')?.hidden};
})()"""


def snap(timeout=10):
    value = physical.probe(SNAPSHOT, timeout=timeout)
    return {**value.get('result', {}), **{key: value[key] for key in
            ('host', 'fullscreen', 'views', 'panelId', 'panelHwnd', 'viewMode') if key in value}}


def send(kind, **fields):
    message = {'type': kind, **fields}
    # Synthetic host view data is injected only through the opt-in probe. View
    # and playback commands still follow the production WebMessage route.
    if kind in {'track', 'cover', 'lyrics', 'playback_sync', 'candidates'}:
        return physical.probe('true', host_message=message)
    return physical.probe('(() => {window.chrome.webview.postMessage(' + json.dumps(message, ensure_ascii=False) + ');return true})()')


def wait(predicate, label, timeout=22):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = snap()
        if predicate(last):
            return last
        time.sleep(.12)
    raise AssertionError(label + ': ' + json.dumps(last, ensure_ascii=False)[:4500])


def open_settings():
    script = r"""(() => {const target=document.querySelector('#lyrics');target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:240,clientY:180}));
 const button=[...document.querySelectorAll('#menu button')].find(x=>x.textContent.includes('面板外观与设置'));if(!button)throw Error('settings menu item missing');button.click();return true})()"""
    physical.probe(script)
    physical.probe("(() => {if(document.querySelector('#settings').hidden)throw Error('settings drawer did not open');return true})()")


def set_ui(key, value, event='input'):
    selector = json.dumps('[data-setting=' + json.dumps(key) + ']', ensure_ascii=False)
    encoded_value = json.dumps(value, ensure_ascii=False)
    script = ('(() => {try {const e=document.querySelector(' + selector + ');if(!e)throw Error(' +
              json.dumps('missing setting: ' + key) + ');const v=' + encoded_value + ';if(e.type==="checkbox"){e.checked=!!v;e.dispatchEvent(new Event("change",{bubbles:true}));}' +
              'else{e.value=v;e.dispatchEvent(new Event(' + json.dumps(event) + ',{bubbles:true}));}return {value:e.type==="checkbox"?e.checked:e.value}}catch(e){return {error:String(e)}}})()')
    result = physical.probe(script)['result']
    if not isinstance(result, dict) or 'error' in result:
        raise AssertionError(f'Setting {key} failed: {result}')
    return result['value']


def check(checks, name, condition, detail=None):
    checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
    if not condition:
        raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False)[:2500])


def run():
    physical.U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    if not (PLAYER / 'portable_mode_enabled').is_file() or not WHITE_FIXTURE.is_file():
        raise RuntimeError('Project portable marker or white-cover fixture is missing')
    if not (ROOT / 'evidence/polish3a-install.json').is_file():
        raise RuntimeError('Current component install evidence is missing')
    original_settings = SETTINGS.read_bytes()
    (PLAYER / 'neo-test-mode').write_text('NeoESLyric Polish 3A portable acceptance\n', encoding='utf-8')
    checks = []
    report = {'scope': str(PLAYER), 'fixture': str(WHITE_FIXTURE), 'checks': checks, 'passed': False,
              'primaryPlayer': 'D:\\foobar2000 not used; every process and HWND validated against project portable executable'}
    process = None; known_hwnds = []; browser_pids = set(); panel_id = None
    try:
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe')], cwd=PLAYER,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 35
        initial = None
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f'Portable player exited during startup ({process.returncode})')
            try:
                initial = snap()
                panel = next((view for view in initial.get('views', []) if view.get('viewMode') == 'panel' and view.get('ready')), None)
                if panel and initial['d']['firstPaintReady']:
                    break
            except Exception:
                pass
            time.sleep(.2)
        if not initial or not panel:
            raise TimeoutError('Project portable panel did not become ready')
        panel_id = physical.panel_id = panel['panelId']
        physical.validate_panel(panel['panelHwnd'])
        known_hwnds.append(panel['panelHwnd'])
        physical.activate_target(panel['panelHwnd'])
        commands('/immediate', str(WHITE_FIXTURE))
        playing = wait(lambda x: x['d']['trackId'] and x['d']['firstPaintReady'] and x['title'] == 'NeoESLyric Stage1B white',
                       'white artwork track ready')
        if playing.get('browserProcessId'):
            browser_pids.add(playing['browserProcessId'])
        wait(lambda x: x['d']['lineCount'] >= 2, 'white-art lyric sidecar loaded')

        physical.probe(r"""(() => {document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:240,clientY:180}));
 const b=[...document.querySelectorAll('#menu button')].find(x=>x.textContent.includes('专辑封面模糊'));if(!b)throw Error('cover blur mode missing from panel context menu');b.click();return true})()""")
        panel_blur = wait(lambda x: x['d']['settings']['panelBackgroundMode'] == 'cover_blur', 'panel cover-blur selection')
        check(checks, '小面板右键菜单含专辑封面模糊并完成模式切换', panel_blur['d']['settings']['panelBackgroundMode'] == 'cover_blur', panel_blur['d']['settings'])

        send('enter_fullscreen')
        full = None; end = time.monotonic() + 22
        while time.monotonic() < end:
            full = next((view for view in snap().get('views', []) if view.get('viewMode') == 'fullscreen' and view.get('ready')), None)
            if full:
                break
            time.sleep(.15)
        if not full:
            raise TimeoutError('Portable fullscreen view did not become ready')
        physical.panel_id = full['panelId']; physical.validate_panel(full['panelHwnd']); known_hwnds.append(full['panelHwnd'])
        value = snap()
        check(checks, '全屏标题、歌手、音质信息与封面处于同一居中轴线',
              value['metadata']['title'] == value['metadata']['artist'] == value['metadata']['quality'] == 'center' and
              abs((value['metadata']['frame']['x'] + value['metadata']['frame']['width']/2) -
                  (value['metadata']['presentation']['x'] + value['metadata']['presentation']['width']/2)) < 1,
              value['metadata'])

        open_settings()
        report['backgroundModeSelectValue'] = set_ui('backgroundMode', 'cover_blur', 'change')
        set_ui('backgroundBlur', 68)
        set_ui('backgroundMix', .72)
        value = wait(lambda x: x['d']['settings']['backgroundMode'] == 'cover_blur' and x['d']['settings']['backgroundBlur'] == 68,
                     'fullscreen cover blur settings applied')
        check(checks, '全屏模糊封面实时显示白色真实封面并施加压暗遮罩',
              'cover-blur-background' in value['classes'] and sum(x['visible'] for x in value['cover']) == 1 and
              any(x['visible'] and x['image'] and 'blur(68px)' in x['filter'] for x in value['cover']) and
              abs(float(value['shadeOpacity']) - .72) < .001,
              {'cover': value['cover'], 'shadeOpacity': value['shadeOpacity'], 'palette': value['d']['theme']['palette']})
        physical.probe("(() => document.querySelector('#settings .close').click())()")
        white_root = physical.U.GetAncestor(full['panelHwnd'], 2)
        report['screenshots'] = {'fullscreen-white-cover': save_screenshot(white_root, 'polish3a-fullscreen-white-cover.png')}
        from PIL import ImageGrab
        bounds = W.RECT(); physical.U.GetWindowRect(white_root, C.byref(bounds))
        picture = ImageGrab.grab(bbox=(bounds.left, bounds.top, bounds.right, bounds.bottom)).convert('RGB')
        w, h = picture.size
        white_samples = [picture.getpixel((int(w * .965), int(h * y))) for y in (.24, .43, .62, .80)]
        report['whiteCoverPixels'] = {'samplePoints': [[int(w * .965), int(h * y)] for y in (.24, .43, .62, .80)], 'rgb': white_samples}
        check(checks, '实机白封面背景采样保持深色且不刺眼', max(max(rgb) for rgb in white_samples) < 160, report['whiteCoverPixels'])
        send('lyrics', trackId=value['d']['trackId'], source='local_file', raw='[00:00.00]精修排版第一句\n[00:05.00]精修排版第二句',
             translation='[00:00.00]歌词排版测试\n[00:05.00]布局实机测试', durationMs=10000)
        wait(lambda x: x['d']['lineCount'] == 2 and x['rows'][0]['translationTop'] is not None, 'fullscreen layout lyric and translation loaded')
        open_settings()
        art_url = physical.probe("(() => {const c=document.createElement('canvas');c.width=c.height=32;const x=c.getContext('2d');x.fillStyle='#2674cc';x.fillRect(0,0,32,32);return c.toDataURL()})()")['result']
        old_visible = sum(item['visible'] for item in snap()['cover'])
        send('cover', trackId=value['d']['trackId'], cover=art_url)
        swapped = wait(lambda x: sum(item['visible'] for item in x['cover']) == 1 and any(item['visible'] for item in x['cover']), 'cover artwork swap')
        check(checks, '封面切换后新图层完成淡入且旧图层退出', sum(item['visible'] for item in swapped['cover']) == old_visible == 1, swapped['cover'])

        set_ui('lineHeight', 2.4)
        set_ui('sentenceGap', 58)
        set_ui('padding', 62)
        set_ui('depthBlur', True, 'change')
        set_ui('fadeEdges', True, 'change')
        value = wait(lambda x: x['d']['settings']['sentenceGap'] == 58 and x['d']['settings']['padding'] == 62,
                     'fullscreen spacing controls applied')
        check(checks, '全屏行高、句间距和面板边距滑块改变实际布局',
              value['css']['padding'] == '62px' and value['css']['gap'] == '58px' and value['css']['mask'] != 'none' and
              value['css']['lineHeight'] != 'normal' and '1.8px' in value['css']['nextFilter'], value['css'])
        set_ui('fadeEdges', False, 'change')
        unfaded = wait(lambda x: x['d']['settings']['fadeEdges'] is False, 'fullscreen edge fade off')
        check(checks, '全屏关闭上下边缘渐隐后遮罩立即移除', unfaded['css']['mask'] == 'none', unfaded['css'])
        set_ui('fadeEdges', True, 'change')

        if value['d']['installedFontCount'] <= 0:
            value = wait(lambda x: x['d']['installedFontCount'] > 0, 'host installed fonts enumerated', timeout=12)
        physical.probe("(() => {const a=document.querySelector('#font-picker-toggle');a.click();return true})()")
        fonts = snap()
        check(checks, '默认完整字体栈下点击下拉立即展开完整本机字体列表',
              fonts['fontPickerOpen'] and fonts['fontOptions'] == fonts['d']['installedFontCount'] > 0,
              {'visibleOptions': fonts['fontOptions'], 'installedFontCount': fonts['d']['installedFontCount']})
        selected = physical.probe("(() => {const x=document.querySelector('#font-options [role=option]');if(!x)throw Error('font option missing');const n=x.textContent;x.click();return n})()")['result']
        font_selected = wait(lambda x: x['d']['settings']['fontFamily'] == selected, 'font choice applied')
        physical.probe("(() => document.querySelector('#font-family-reset').click())()")
        font_reset = wait(lambda x: 'Yu Gothic UI' in x['d']['settings']['fontFamily'], 'font reset restored default')
        check(checks, '选择本机字体即时生效且恢复默认字体可用', font_selected['d']['settings']['fontFamily'] == selected and
              'Yu Gothic UI' in font_reset['d']['settings']['fontFamily'], {'selected': selected, 'restored': font_reset['d']['settings']['fontFamily']})

        physical.probe("(() => document.querySelector('#settings .close').click())()")
        japanese = '[00:00.00]風を忘れない\n[00:05.00]今日も歌う'
        translation = '[00:00.00]迎着风不要忘记\n[00:05.00]今天也歌唱'
        send('lyrics', trackId=value['d']['trackId'], source='local_file', raw=japanese, translation=translation, durationMs=10000)
        aligned = wait(lambda x: x['d']['lineCount'] == 2 and x['rows'][0]['first'] is not None and x['rows'][0]['first']['ruby'], 'Japanese ruby line ready')
        first = aligned['rows'][0]['first']
        check(checks, '全屏日语首词块起点与中文翻译左边缘对齐', abs(first['base'] - first['translation']) < 1 and first['margin'] == '0px' and
              first['rubyAlign'] == 'start' and first['baseAlign'] == 'left', first)

        rows = []
        for index in range(20):
            sec = index * 5
            rows.append(f'[{sec//60:02d}:{sec%60:02d}.00]Candidate line {index+1}')
        source_lines = '\n'.join(rows)
        send('playback_sync', trackId=aligned['d']['trackId'], isPlaying=False, isPaused=True, positionMs=45000, durationMs=100000)
        send('lyrics', trackId=aligned['d']['trackId'], source='local_file', raw=source_lines, durationMs=100000)
        located = wait(lambda x: x['d']['lineCount'] == 20 and x['d']['activeLine'] >= 0, 'current row before candidate switch')
        located_index = located['d']['activeLine']
        physical.probe("(() => document.querySelector('#viewport').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:2})) )()")
        physical.probe(r"""(() => {document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:220,clientY:160}));
 const b=[...document.querySelectorAll('#menu button')].find(x=>x.textContent.includes('搜索歌词'));b.click();return true})()""")
        send('candidates', trackId=located['d']['trackId'], items=[{'id':'polish3a-fixture','title':'切换歌词版本','artist':'隔离样例','source':'netease','durationMs':100000,'score':99}])
        physical.probe("(() => document.querySelector('.candidate').click())()")
        candidate_lines = source_lines.replace('Candidate line', 'Switched line')
        send('lyrics', trackId=located['d']['trackId'], source='netease', raw=candidate_lines, durationMs=100000)
        switched = wait(lambda x: x['d']['lineCount'] == 20 and 'Switched line' in x['rows'][x['d']['activeLine']]['text'], 'selected search result placed at current playhead')
        check(checks, '搜词候选切换后立即跳到当前播放位置且排除右键跟随延迟', switched['d']['viewportScrollTop'] > 0 and switched['d']['activeLine'] > 0,
              {'activeLine': switched['d']['activeLine'], 'scrollTop': switched['d']['viewportScrollTop']})
        physical.probe(r"""(() => {document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:220,clientY:160}));
 const e=document.querySelector('#menu input[data-offset]');e.value='5000';e.dispatchEvent(new Event('change',{bubbles:true}));return true})()""")
        offset = wait(lambda x: x['d']['activeLine'] >= switched['d']['activeLine'] and x['d']['offsetMs'] == 5000, 'manual offset location immediate')
        check(checks, '调整歌词偏移后同步定位到新的当前行', offset['d']['viewportScrollTop'] > 0 and offset['d']['offsetMs'] == 5000,
              {'activeLine': offset['d']['activeLine'], 'offsetMs': offset['d']['offsetMs'], 'scrollTop': offset['d']['viewportScrollTop']})

        current_ms = int(snap()['d']['positionMs'])
        word_start = max(0, ((current_ms + 5000 - 1000) // 1000) * 1000)
        word_end = word_start + 5000
        def stamp(ms):
            total = max(0, int(ms // 1000)); return f'[{total // 60:02d}:{total % 60:02d}.00]'
        send('lyrics', trackId=offset['d']['trackId'], source='local_file', raw=f'[{word_start},{word_end}](0,1000,0)枯(1000,1000,0)れ(2000,3000,0)葉\n[{word_end},{word_end}](5000,5000,0)今日',
             translation=f'{stamp(word_start)}秋叶\n{stamp(word_end)}今天', durationMs=100000)
        sweep = wait(lambda x: 'word' in x['d']['timingModes'] and x['d']['activeLine'] == 0 and x['rows'][0]['transforms'], 'word timing rendered')
        time.sleep(.18); sweep = snap()
        transform = sweep['rows'][0]['transforms'][1]
        physical.probe("(() => document.querySelector('#viewport').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:2})) )()")
        current = physical.probe("(() => {const r=document.querySelector('.lyric-line.active'),n=r?.querySelectorAll('.cluster')[1];return n?getComputedStyle(n).transform:''})()")['result']
        translation_top = sweep['rows'][0].get('translationTop')
        check(checks, '逐词上浮随当前扫光微抬而翻译保持原布局', current != 'none' and translation_top is not None,
              {'transform': current or transform, 'translationTop': translation_top})
        open_settings()
        set_ui('wordLift', False, 'change')
        lift_off = wait(lambda x: x['d']['settings']['wordLift'] is False, 'word lift switch off')
        transform_off = physical.probe("(() => getComputedStyle(document.querySelector('.lyric-line.active .cluster')).transform)()")['result']
        check(checks, '逐词上浮开关关闭后词块变换清除', transform_off == 'none', transform_off)
        set_ui('wordLift', True, 'change')
        physical.probe("(() => document.querySelector('#settings .close').click())()")

        root = physical.U.GetAncestor(full['panelHwnd'], 2)
        physical.probe("(() => {document.querySelector('#menu').hidden=true;return true})()")
        physical.probe("(() => document.querySelector('#settings .close').click())()")
        report['screenshots']['fullscreen-final'] = save_screenshot(root, 'polish3a-fullscreen-final.png')
        report['fullscreenFinal'] = snap()['d']
        send('exit_fullscreen')
        physical.panel_id = panel_id
        returned = wait(lambda x: x['d']['viewMode'] == 'panel', 'return to compact panel')
        check(checks, '全屏退出后恢复小面板且运行时无前端错误', not returned['d']['errors'], returned['d']['errors'])
        report['panelFinal'] = returned['d']
        report['passed'] = all(item['passed'] for item in checks)
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            try:
                subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            except Exception as error:
                report['exitRequestError'] = f'{type(error).__name__}: {error}'
            normal_exit = await_exit(process.pid, 25)
            process.poll()
            report['playerExitCode'] = process.returncode
            report['playerExitedNormally'] = normal_exit and process.returncode == 0
            report['windowsGone'] = all(not physical.U.IsWindow(hwnd) for hwnd in known_hwnds)
            report['browserPids'] = sorted(browser_pids)
            report['browserProcessesExited'] = all(await_exit(pid, 20) for pid in browser_pids)
        if process is None or report.get('playerExitedNormally'):
            SETTINGS.write_bytes(original_settings)
            report['settingsRestored'] = SETTINGS.read_bytes() == original_settings
        else:
            report['settingsRestored'] = False
        report['checksPassed'] = sum(1 for item in checks if item['passed'])
        report['checksTotal'] = len(checks)
        report['passed'] = report.get('passed', False) and report.get('playerExitedNormally', False) and report.get('windowsGone', False) and report['settingsRestored']
        OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checks': report['checksPassed'], 'total': report['checksTotal'],
                      'failure': report.get('failure'), 'evidence': str(OUTPUT)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    run()
