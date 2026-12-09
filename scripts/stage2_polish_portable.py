"""Polish acceptance, restricted to this project's silent portable fixtures.

prepare installs no code and starts no process; run requires the opt-in probe.
Every input/screenshot verifies the original project-owned executable first.
"""
from pathlib import Path
import argparse
import ctypes as C
from ctypes import wintypes as W
import hashlib
import io
import json
import struct
import time
import wave

import physical_space_acceptance as physical
import stage2a_portable as a
from portable_acceptance import commands, windows
from stage1b_portable import save_screenshot

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence'
FIXTURES = ROOT / 'tests/fixtures/polish'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
OUTPUT = EVIDENCE / 'polish-portable.json'
JP = '枯れ葉舞う町角を 駆け抜けてく乾いた風'
ZH = '在落叶飞舞的街角，干爽的秋风吹拂而过'
LRC = '\n'.join(['[00:00.00]作词：Aimer', '[00:04.00]作曲：釣俊輔',
    '[00:08.00]编曲：釣俊輔/玉井健二', '[00:12.00]' + JP,
    '[00:12.00]' + ZH, '[00:30.00]今日は君へ想いを', '[00:30.00]今天也向你传达心意',
    '[00:50.00]静かな夜に', '[00:50.00]在安静的夜里'])
SNAPSHOT = r"""(() => {
 const d=window.neoDiagnostics();
 const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect(),c=getComputedStyle(e);
 return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,transform:c.transform,transition:c.transitionDuration,opacity:c.opacity};};
 return {d,classes:document.querySelector('#app').className,title:document.querySelector('#track-title')?.textContent,
  lines:[...document.querySelectorAll('.lyric-line')].map(e=>({text:e.querySelector('.original')?.textContent,
   original:[...e.querySelectorAll('rb')].map(x=>x.textContent).join(''),ruby:[...e.querySelectorAll('rt')].map(x=>x.textContent).join(''),
   translation:e.querySelector('.translation')?.textContent,translationRuby:e.querySelectorAll('.translation rt').length})),
  album:box('#album-presentation'),controls:box('#playback-controls'),viewport:box('#viewport'),
  font:getComputedStyle(document.querySelector('#app')).fontFamily,
  lyricFont:getComputedStyle(document.querySelector('.original')||document.body).fontSize,innerWidth,innerHeight,
  errors:d.errors||[]};
})()"""


def fixture():
    from PIL import Image, ImageDraw
    FIXTURES.mkdir(exist_ok=True)
    image = Image.new('RGB', (512, 512), '#392a44')
    draw = ImageDraw.Draw(image)
    for y in range(512):
        draw.line((0, y, 511, y), fill=(47 + y // 9, 38 + y // 14, 65 + y // 12))
    draw.ellipse((110, 90, 402, 382), fill='#b17a70')
    draw.ellipse((165, 145, 347, 327), fill='#55465f')
    stream = io.BytesIO(); image.save(stream, format='PNG')
    path = FIXTURES / 'akane-bilingual-silent.wav'
    with wave.open(str(path), 'wb') as f:
        f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000)
        f.writeframes(b'\0\0' * (16000 * 90))
    def chunk(key, data):
        return key + struct.pack('<I', len(data)) + data + (b'\0' if len(data) % 2 else b'')
    def frame(key, data):
        return key + struct.pack('>I', len(data)) + b'\0\0' + data
    values = [('TIT2', '茜さす · 双语样例'), ('TPE1', 'Aimer · 无声音频隔离测试'), ('TALB', 'NeoESLyric Polish')]
    body = b''.join(frame(key.encode(), b'\x01' + value.encode('utf-16')) for key, value in values)
    body += frame(b'APIC', b'\0image/png\0\x03\0' + stream.getvalue())
    n = len(body); tag = b'ID3\x03\0\0' + bytes([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]) + body
    data = path.read_bytes() + chunk(b'id3 ', tag)
    data = data[:4] + struct.pack('<I', len(data) - 8) + data[8:]
    path.write_bytes(data)
    path.with_suffix('.lrc').write_text(LRC, encoding='utf-8')
    return path


def prepare():
    if not (PLAYER / 'portable_mode_enabled').exists():
        raise RuntimeError('Missing isolated portable marker')
    settings = json.loads(SETTINGS.read_text(encoding='utf-8'))
    # Exercise fresh defaults while retaining all unrelated portable settings.
    for key in ('fontSize', 'readingMode', 'panelFontSize', 'fullscreenFontSize',
                'panelReadingMode', 'fullscreenReadingMode', 'desktopReadingMode', 'floatingReadingMode'):
        settings.pop(key, None)
    settings['sources'] = {'netease': False, 'qqmusic': False, 'lrclib': False}
    for value in settings.get('overlayWindows', {}).values():
        value['open'] = False
    SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
    (PLAYER / 'neo-test-mode').write_text('NeoESLyric Polish isolated acceptance\n', encoding='utf-8')
    path = fixture()
    print(json.dumps({'prepared': True, 'scope': str(PLAYER), 'fixture': str(path)}, ensure_ascii=False))


def snap():
    return physical.probe(SNAPSHOT)


def wait(predicate, label, timeout=20):
    end = time.monotonic() + timeout; value = None
    while time.monotonic() < end:
        value = snap()
        if predicate(value):
            return value
        time.sleep(.10)
    raise AssertionError(label + ': ' + json.dumps(value, ensure_ascii=False)[-3500:])


def send(kind, **fields):
    return physical.probe('(() => {chrome.webview.postMessage(' + json.dumps({'type': kind, **fields}) + ');return true})()')


def change(patch):
    return physical.probe('(() => {const s={...neoDiagnostics().settings,...' + json.dumps(patch) + '};chrome.webview.postMessage({type:"settings",value:s});return s})()')


def panel_ids():
    value = snap()
    return value['views']


def mode_view(mode, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        for item in panel_ids():
            if item['viewMode'] == mode and item.get('firstPaintReady'):
                physical.panel_id = item['panelId']
                return snap()
        time.sleep(.10)
    raise AssertionError('No ready ' + mode + ' view')


def sample_reload(hwnd):
    from PIL import ImageGrab
    physical.validate_panel(hwnd)
    root = physical.activate_target(hwnd)
    physical.probe('(() => {setTimeout(()=>location.reload(),150);return true})()')
    samples = []
    for _ in range(35):
        physical.require_foreground()
        r = W.RECT(); physical.U.GetClientRect(hwnd, C.byref(r)); p = W.POINT(0, 0)
        physical.U.ClientToScreen(hwnd, C.byref(p))
        image = ImageGrab.grab(bbox=(p.x, p.y, p.x + r.right, p.y + r.bottom)).resize((40, 40)).convert('RGB')
        pixels = list(image.get_flattened_data())
        samples.append({'elapsedMs': round(time.monotonic() * 1000, 2),
            'whiteFraction': sum(min(rgb) >= 240 for rgb in pixels) / len(pixels)})
        time.sleep(.012)
    return {'samples': samples, 'maxWhiteFraction': max(x['whiteFraction'] for x in samples),
            'scope': '35 verified foreground host client samples during actual location.reload', 'root': int(root)}


def trusted_fullscreen_entry(panel_hwnd, fullscreen_hwnd):
    """Measure physical F11 to Win32 visible state and sample its first content.

    Pixel sampling has its own measured time; it is not native show-call time.
    """
    from PIL import ImageGrab
    physical.validate_panel(fullscreen_hwnd)
    a.focus_webview(panel_hwnd)
    start = time.perf_counter()
    physical.emit([physical.key(0x7A), physical.key(0x7A, True)])
    while not physical.U.IsWindowVisible(fullscreen_hwnd):
        if time.perf_counter() - start > 2:
            raise AssertionError('Physical F11 did not display prewarmed fullscreen')
        time.sleep(.001)
    visible_ms = (time.perf_counter() - start) * 1000
    # ShowWindow sets WS_VISIBLE before the native call finishes assigning focus.
    # Wait read-only for that transition; send no further input during it.
    while physical.U.GetAncestor(physical.U.GetForegroundWindow(), 2) != fullscreen_hwnd:
        if time.perf_counter() - start > .75:
            raise RuntimeError('Fullscreen did not acquire foreground after physical F11; no pixel sample taken')
        time.sleep(.002)
    C.windll.dwmapi.DwmFlush.restype = C.c_long
    flush_hr = C.windll.dwmapi.DwmFlush()
    frames = []
    for _ in range(4):
        if physical.U.GetAncestor(physical.U.GetForegroundWindow(), 2) != fullscreen_hwnd:
            raise RuntimeError('Fullscreen lost foreground before its bounded pixel sample')
        r = W.RECT(); physical.U.GetWindowRect(fullscreen_hwnd, C.byref(r))
        capture_start_ms = (time.perf_counter() - start) * 1000
        image = ImageGrab.grab(bbox=(r.left, r.top, r.right, r.bottom)).resize((160, 100)).convert('RGB')
        pixels = list(image.get_flattened_data())
        frames.append({'captureStartMs': capture_start_ms, 'elapsedMs': (time.perf_counter() - start) * 1000,
            'whiteFraction': sum(min(p) >= 240 for p in pixels) / len(pixels),
            'contentFraction': sum(max(p) > 100 for p in pixels) / len(pixels),
            'cornerRgb': [image.getpixel(p) for p in ((2, 2), (157, 2), (2, 97), (157, 97))]})
        time.sleep(.008)
    return {'physicalKey': 'F11', 'visibleMs': visible_ms, 'dwmFlushHr': flush_hr, 'frames': frames}


def run():
    physical.U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    if not (PLAYER / 'neo-test-mode').exists():
        raise RuntimeError('Prepare the isolated test seam first')
    checks = []; report = {'scope': str(PLAYER), 'checks': checks, 'passed': False}
    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))
    original_id = None
    try:
        initial = physical.probe(SNAPSHOT)
        panel = next(v for v in initial['views'] if v['viewMode'] == 'panel' and v['ready'])
        physical.panel_id = original_id = panel['panelId']; hwnd = panel['panelHwnd']
        physical.validate_panel(hwnd); physical.activate_target(hwnd)
        if initial['fullscreen']['isOpen']:
            send('exit_fullscreen')
            wait(lambda v: not v['fullscreen']['isOpen'], 'close prior interrupted fullscreen')
        commands('/immediate', str(FIXTURES / 'akane-bilingual-silent.wav'))
        value = wait(lambda v: v['result']['d']['lineCount'] == 6 and '茜さす' in v['result']['title'], 'real bilingual fixture parsed')
        if not value['host']['isPaused']:
            send('play_pause')
        send('seek', positionMs=16000)
        value = wait(lambda v: v['host']['isPaused'] and abs(v['host']['positionMs'] - 16000) < 30, 'paused screenshot position')
        d = value['result']['d']; settings = d['settings']
        check('fresh panel defaults 18px/off and fullscreen defaults 36px/romaji_all',
              [settings['panelFontSize'], settings['panelReadingMode'], settings['fullscreenFontSize'], settings['fullscreenReadingMode']] == [18, 'off', 36, 'romaji_all'], settings)
        check('panel original renders with six merged lines and no reading', all(not line['ruby'] for line in value['result']['lines']), value['result']['lines'])
        check('same-timestamp Chinese translation is separate and contains no ruby',
              any(line['original'] == JP and line.get('translation') == ZH and line['translationRuby'] == 0 for line in value['result']['lines']))
        check('panel first-paint gate releases only on dark controller', all(v.get('backgroundArgb') == [255, 13, 17, 23] and (not v.get('controllerVisible') or v.get('firstPaintReady')) for v in value['views'] if v['viewMode'] == 'panel') and next(v for v in value['views'] if v['panelId'] == original_id)['firstPaintReady'], value['views'])
        panel_root = physical.U.GetAncestor(hwnd, 2)
        # This is the isolated player's own window, resized to a real small panel.
        physical.U.SetWindowPos(panel_root, None, 100, 100, 400, 900, 0x0004)
        time.sleep(.25)
        report['screenshots'] = {'panel': save_screenshot(panel_root, 'polish-panel.png')}
        report['reloadFrames'] = sample_reload(hwnd)
        check('actual panel reload has no all-white frame in 35 samples', report['reloadFrames']['maxWhiteFraction'] < .35, report['reloadFrames'])
        value = wait(lambda v: v['result']['d'].get('firstPaintReady') and v['result']['d']['lineCount'] == 6, 'reload first paint')
        value = wait(lambda v: v['fullscreen'].get('isReady'), 'hidden fullscreen fully prewarmed')
        resident = value['fullscreen']; report['prewarm'] = resident
        fullscreen_id = next(v['panelId'] for v in value['views'] if v['viewMode'] == 'fullscreen')
        check('fullscreen prewarms hidden and shares global environment/browser process',
              not resident['isOpen'] and len({v['environmentIdentity'] for v in value['views']}) == 1 and len({v['browserProcessId'] for v in value['views']}) == 1, value['views'])
        report['firstWarmEntry'] = trusted_fullscreen_entry(hwnd, resident['hwnd'])
        check('physical F11 displays prewarmed fullscreen within 100ms without a sampled white frame',
              report['firstWarmEntry']['visibleMs'] < 100 and report['firstWarmEntry']['frames'][0]['elapsedMs'] < 100 and report['firstWarmEntry']['frames'][0]['contentFraction'] > .01 and all(v['whiteFraction'] < .01 and all(max(rgb) < 100 for rgb in v['cornerRgb']) for v in report['firstWarmEntry']['frames']), report['firstWarmEntry'])
        fs = mode_view('fullscreen')
        fs = wait(lambda v: v['fullscreen']['isOpen'] and v['result']['d']['workerReady'] and v['result']['d']['lineCount'] == 6, 'warmed fullscreen current state')
        fhwnd = fs['panelHwnd']; physical.activate_target(fhwnd)
        check('fullscreen default adds Japanese ruby while Chinese and producer lines stay clean',
              any(line['original'] == JP and line['ruby'] for line in fs['result']['lines']) and
              all(not line['ruby'] for line in fs['result']['lines'] if line['original'].startswith(('作词', '作曲', '编曲'))) and
              all(line['translationRuby'] == 0 for line in fs['result']['lines']), fs['result']['lines'])
        report['screenshots']['active'] = save_screenshot(physical.U.GetAncestor(fhwnd, 2), 'polish-fullscreen-active.png')
        active = snap()['result']['album']
        physical.probe('(() => {document.querySelector("#app").dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:100,clientY:100}));return true})()')
        idle = wait(lambda v: v['result']['d']['controlsHidden'], 'fullscreen controls idle', timeout=8)
        time.sleep(.65); idle = snap()
        check('idle album moves down via transform with 550ms GPU transition',
              idle['result']['album']['y'] > active['y'] + 5 and idle['result']['album']['transform'] != 'none' and '0.55s' in idle['result']['album']['transition'], {'active': active, 'idle': idle['result']['album']})
        report['screenshots']['idle'] = save_screenshot(physical.U.GetAncestor(fhwnd, 2), 'polish-fullscreen-idle.png')
        physical.probe('(() => {document.querySelector("#app").dispatchEvent(new PointerEvent("pointermove",{bubbles:true,clientX:110,clientY:110}));return true})()')
        wait(lambda v: not v['result']['d']['controlsHidden'], 'controls restored'); time.sleep(.65)
        restored = snap()
        check('mouse movement returns album smoothly to original position', abs(restored['result']['album']['y'] - active['y']) < 2, restored['result']['album'])
        change({'panelFontSize': 12, 'fullscreenFontSize': 12, 'fontFamily': 'Microsoft YaHei UI'})
        value = wait(lambda v: v['result']['d']['effectiveFontSize'] == 12, 'fullscreen 12px')
        check('fullscreen really permits 12px and installed local fonts arrive', value['result']['d']['installedFontCount'] > 0 and 'Microsoft YaHei UI' in value['result']['font'], value['result']['d'])
        change({'panelFontSize': 15, 'fullscreenFontSize': 28, 'panelReadingMode': 'furigana_kanji', 'fullscreenReadingMode': 'off'})
        value = wait(lambda v: v['result']['d']['effectiveFontSize'] == 28 and v['result']['d']['effectiveReadingMode'] == 'off', 'fullscreen independent settings')
        check('fullscreen reading off is independent', all(not line['ruby'] for line in value['result']['lines']))
        send('exit_fullscreen'); physical.panel_id = original_id
        value = wait(lambda v: not v['fullscreen']['isOpen'] and v['fullscreen'].get('isResident'), 'fullscreen hidden resident')
        check('exit preserves exact preheated instance', any(v['panelId'] == fullscreen_id for v in value['views']), value['fullscreen'])
        value = wait(lambda v: v['result']['d']['effectiveFontSize'] == 15 and v['result']['d']['effectiveReadingMode'] == 'furigana_kanji', 'panel independent settings')
        check('panel keeps its independent size/reading after fullscreen edits', True, value['result']['d'])
        openings = []
        for _ in range(3):
            send('enter_fullscreen'); physical.panel_id = fullscreen_id
            value = wait(lambda v: v['fullscreen']['isOpen'], 'warm reopen')
            openings.append(value['fullscreen'])
            send('exit_fullscreen'); physical.panel_id = original_id
            wait(lambda v: not v['fullscreen']['isOpen'], 'warm hide')
        report['warmOpenings'] = openings
        check('all three reused fullscreen native show calls finish within 100ms', all(v['lastShowElapsedMs'] < 100 and v['lastShowWasWarm'] and v['createCount'] == 1 for v in openings), openings)
        persisted = json.loads(SETTINGS.read_text(encoding='utf-8'))
        check('independent size/mode and local font persist natively',
              [persisted['panelFontSize'], persisted['fullscreenFontSize'], persisted['panelReadingMode'], persisted['fullscreenReadingMode'], persisted['fontFamily']] == [15, 28, 'furigana_kanji', 'off', 'Microsoft YaHei UI'])
        change({'panelFontSize': 18, 'fullscreenFontSize': 36, 'panelReadingMode': 'off', 'fullscreenReadingMode': 'romaji_all', 'fontFamily': '"Yu Gothic UI", "Microsoft YaHei UI", sans-serif'})
        value = wait(lambda v: v['result']['d']['effectiveFontSize'] == 18, 'restore polish defaults')
        check('no frontend error during actual native test', not value['result']['errors'], value['result']['errors'])
        report['final'] = value; report['passed'] = True
    except Exception as error:
        report['failure'] = repr(error)
        raise
    finally:
        physical.panel_id = original_id
        OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'passed': report['passed'], 'checks': len(checks), 'failure': report.get('failure'), 'report': str(OUTPUT)}, ensure_ascii=False))


if __name__ == '__main__':
    import sys
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(); parser.add_argument('action', choices=['prepare', 'run'])
    args = parser.parse_args()
    prepare() if args.action == 'prepare' else run()
