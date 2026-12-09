"""Stage 1B synthetic-cover acceptance, restricted to the project portable player.

    python -B scripts/stage1b_portable.py fixtures
    python -B scripts/stage1b_portable.py visual [--panel-id GUID]

No track/cover messages are injected. WAV metadata and embedded APIC artwork must
travel through foobar2000's decoder and the component's album_art_manager_v2 path.
Only this project's existing opt-in portable probe and Scratchbox are controlled.
"""
from pathlib import Path
import argparse
import ctypes as C
from ctypes import wintypes as W
import io
import json
import struct
import sys
import time
import wave

import physical_space_acceptance as physical
from portable_acceptance import commands

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
FIXTURES = ROOT / 'tests/fixtures/stage1b'
EVIDENCE = ROOT / 'evidence'
MANIFEST = FIXTURES / 'manifest.json'
U = C.windll.user32
U.GetAncestor.argtypes = [W.HWND, W.UINT]
U.GetAncestor.restype = W.HWND
U.GetWindowRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.GetWindowTextW.argtypes = [W.HWND, W.LPWSTR, C.c_int]
U.MoveWindow.argtypes = [W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.BOOL]
U.GetForegroundWindow.restype = W.HWND
U.GetDpiForWindow.argtypes = [W.HWND]
U.GetDpiForWindow.restype = W.UINT
U.MonitorFromWindow.argtypes = [W.HWND, W.DWORD]
U.MonitorFromWindow.restype = W.HANDLE


class MONITORINFO(C.Structure):
    _fields_ = [('cbSize', W.DWORD), ('rcMonitor', W.RECT),
                ('rcWork', W.RECT), ('dwFlags', W.DWORD)]


U.GetMonitorInfoW.argtypes = [W.HANDLE, C.POINTER(MONITORINFO)]


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def wave_fixture(name, image_bytes):
    """Write a silent RIFF PCM file with INFO metadata and an ID3v2.3 APIC tag."""
    path = FIXTURES / f'{name}.wav'
    title = f'NeoESLyric Stage1B {name}'
    artist = 'NeoESLyric Synthetic'
    album = 'Stage 1B Isolation Fixtures'
    with wave.open(str(path), 'wb') as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(b'\0\0' * (16000 * 90))

    def riff_chunk(key, payload):
        return key + struct.pack('<I', len(payload)) + payload + (b'\0' if len(payload) % 2 else b'')

    def text_frame(key, value):
        payload = b'\x01' + value.encode('utf-16')
        return key + struct.pack('>I', len(payload)) + b'\0\0' + payload

    info = b'INFO' + b''.join(riff_chunk(key, value.encode('utf-8') + b'\0')
                            for key, value in [(b'INAM', title), (b'IART', artist), (b'IPRD', album)])
    body = text_frame(b'TIT2', title) + text_frame(b'TPE1', artist) + text_frame(b'TALB', album)
    picture = b'\0image/png\0\x03\0' + image_bytes
    body += b'APIC' + struct.pack('>I', len(picture)) + b'\0\0' + picture
    size = len(body)
    syncsafe = bytes([(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127])
    tag = b'ID3\x03\0\0' + syncsafe + body
    data = path.read_bytes() + riff_chunk(b'LIST', info) + riff_chunk(b'id3 ', tag)
    data = data[:4] + struct.pack('<I', len(data) - 8) + data[8:]
    path.write_bytes(data)
    lyrics = '[00:00.00]今日は君へ想いを\n[00:08.00]願い叶え\n[00:16.00]駆け抜けてく\n[00:24.00]一輪の徒花\n[00:32.00]静かな夜に\n'
    path.with_suffix('.lrc').write_text(lyrics, encoding='utf-8')
    return path, title


def create_fixtures():
    from PIL import Image, ImageDraw
    FIXTURES.mkdir(parents=True, exist_ok=True)
    records = []
    for name, color in [('colour', '#295F77'), ('white', '#FFFFFF'),
                        ('yellow', '#FFFF66'), ('pink', '#FFD9E8')]:
        image = Image.new('RGB', (512, 512), color)
        if name == 'colour':
            drawing = ImageDraw.Draw(image)
            drawing.rectangle((256, 0, 511, 255), fill='#825B94')
            drawing.rectangle((256, 256, 511, 383), fill='#B27F55')
            drawing.rectangle((256, 384, 511, 511), fill='#547D6F')
        stream = io.BytesIO()
        image.save(stream, format='PNG')
        path, title = wave_fixture(name, stream.getvalue())
        records.append({'name': name, 'path': str(path), 'title': title,
                        'dominantColor': color, 'seconds': 90, 'format': 'line_synced',
                        'synthetic': True, 'embeddedArtwork': 'ID3v2.3 APIC PNG 512x512'})
    manifest = {'schemaVersion': 1, 'purpose': 'NeoESLyric Stage1B isolated synthetic fixtures',
                'fixtures': records}
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


SNAPSHOT = r"""(() => {
  const d=window.neoDiagnostics();
  const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();
    return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,visible:!!(r.width&&r.height)&&getComputedStyle(e).display!=='none'};};
  const image=document.querySelector('#album-cover');
  return {diagnostic:{origin:d.origin,trackId:d.trackId,workerReady:d.workerReady,lineCount:d.lineCount,
    activeLine:d.activeLine,positionMs:d.positionMs,settings:d.settings,theme:d.theme,
    timingModes:d.timingModes,errors:d.errors,sourceLabel:d.sourceLabel},
    title:document.querySelector('#track-title')?.textContent,
    artist:document.querySelector('#track-artist')?.textContent,
    quality:document.querySelector('#track-quality')?.textContent,
    innerWidth,innerHeight,devicePixelRatio,
    image:{visible:!!image&&!image.hidden,complete:!!image?.complete,naturalWidth:image?.naturalWidth||0},
    geometry:{album:box('#album-header'),cover:box('#album-cover'),viewport:box('#viewport')},
    oldBars:document.querySelectorAll('.topbar,.footer,#settings-open,#search-open').length,
    horizontalOverflow:document.documentElement.scrollWidth>innerWidth,
    transition:document.querySelector('.mesh-layer')?getComputedStyle(document.querySelector('.mesh-layer')).transitionDuration:'',
    background:getComputedStyle(document.querySelector('#app')).backgroundColor,
    blobColors:[...document.querySelectorAll('.mesh-layer.visible .mesh-blob')].map(e=>getComputedStyle(e).backgroundColor),
    ruby:[...document.querySelectorAll('.lyric-line rt')].slice(0,12).map(e=>e.textContent)};
})()"""


def snapshot(timeout=8):
    return physical.probe(SNAPSHOT, timeout=timeout)


def window_title(hwnd):
    caption = C.create_unicode_buffer(512)
    U.GetWindowTextW(hwnd, caption, len(caption))
    return caption.value


def known_panel_ids(first_id):
    ids = [first_id] if first_id else []
    path = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
    if path.exists():
        with path.open('rb') as stream:
            stream.seek(0, 2)
            stream.seek(max(0, stream.tell() - 131072))
            lines = stream.read().decode('utf-8', errors='replace').splitlines()
        for line in reversed(lines):
            try:
                row = json.loads(line)
                panel_id = row.get('panelId') if row.get('event') == 'panel_created' else None
                if panel_id and panel_id not in ids:
                    ids.append(panel_id)
            except ValueError:
                continue
    return ids[:6]


def select_scratchbox(panel_id=None):
    first = snapshot()
    candidates = [panel_id] if panel_id else known_panel_ids(first.get('panelId'))
    for candidate in candidates:
        physical.panel_id = candidate
        try:
            response = snapshot(timeout=1.8)
        except TimeoutError:
            continue
        hwnd = response['panelHwnd']
        physical.validate_panel(hwnd)
        root = U.GetAncestor(hwnd, 2)
        if 'scratchbox' in window_title(root).lower():
            return hwnd, root, response
    raise RuntimeError('No live project-owned Scratchbox panel found; keep the isolated test Scratchbox open')


def size_scratchbox(hwnd, root):
    monitor = MONITORINFO(cbSize=C.sizeof(MONITORINFO))
    require(U.GetMonitorInfoW(U.MonitorFromWindow(root, 2), C.byref(monitor)), 'Cannot identify target monitor work area')
    work = monitor.rcWork
    dpi = U.GetDpiForWindow(root) or 96
    scale = dpi / 96
    height = min(round(900 * scale), work.bottom - work.top - 32)
    width = min(round(376 * scale), work.right - work.left - 64)
    x, y = work.left + 24, work.top + 16
    U.ShowWindow(root, 9)
    require(U.MoveWindow(root, x, y, width, height, True), 'Cannot resize portable Scratchbox')
    physical.activate_target(root)
    time.sleep(.35)
    response = snapshot()
    inner_width = response['result']['innerWidth']
    client = W.RECT()
    require(U.GetClientRect(hwnd, C.byref(client)), 'Cannot read panel client size')
    ratio = (client.right - client.left) / max(1, inner_width)
    width += round((360 - inner_width) * ratio)
    require(U.MoveWindow(root, x, y, width, height, True), 'Cannot adjust Scratchbox to a narrow CSS width')
    time.sleep(.35)
    response = snapshot()
    require(280 <= response['result']['innerWidth'] <= 400,
            f'Portable panel CSS width outside 280..400: {response["result"]["innerWidth"]}')
    return response


def post_message(message):
    require(message.get('type') in ('settings', 'seek', 'host_key'), 'Visual test message outside the bounded allow-list')
    script = '(() => {window.chrome.webview.postMessage(' + json.dumps(message, ensure_ascii=False) + ');return true;})()'
    physical.probe(script)


def wait_until(predicate, description, timeout=25):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = snapshot()
        if predicate(last):
            return last
        time.sleep(.15)
    summary = None if last is None else last.get('result')
    raise TimeoutError(f'{description}: {json.dumps(summary, ensure_ascii=False)}')


def save_screenshot(root, filename):
    from PIL import ImageGrab
    physical.validate_panel(root)
    U.ShowWindow(root, 9)
    physical.activate_target(root)
    time.sleep(.2)
    require(U.GetAncestor(U.GetForegroundWindow(), 2) == root, 'Portable Scratchbox lost foreground before screenshot')
    bounds = W.RECT()
    require(U.GetWindowRect(root, C.byref(bounds)), 'Cannot locate portable Scratchbox')
    path = EVIDENCE / filename
    ImageGrab.grab(bbox=(bounds.left, bounds.top, bounds.right, bounds.bottom)).save(path)
    return str(path)


def rgb(hex_color):
    return [int(hex_color[index:index + 2], 16) / 255 for index in (1, 3, 5)]


def luminance(hex_color):
    linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb(hex_color)]
    return sum(weight * value for weight, value in zip((.2126, .7152, .0722), linear))


def validate_visual(response, fixture):
    data = response['result']
    diagnostic = data['diagnostic']
    theme = diagnostic['theme']
    geometry = data['geometry']
    lightness = [(max(rgb(color)) + min(rgb(color))) / 2 for color in theme['backgroundColors']]
    contrast = (luminance(theme['accent']) + .05) / (luminance(theme['backgroundPeak']) + .05)
    transition = float(data['transition'].split(',')[0].strip().removesuffix('s'))
    checks = {
        'localVirtualHost': diagnostic['origin'] == 'https://neoeslyric.local',
        'workerReady': diagnostic['workerReady'] and diagnostic['lineCount'] == 5,
        'localLrcSource': diagnostic['sourceLabel'] in ('本地歌词', '离线缓存'),
        'ordinaryLrcMora': diagnostic['timingModes'] == ['mora'],
        'nativeArtworkLoaded': data['image']['visible'] and data['image']['complete'] and data['image']['naturalWidth'] == 512,
        'nativeTitleLoaded': data['title'] == fixture['title'],
        'nativeArtistLoaded': data['artist'] == 'NeoESLyric Synthetic',
        'nativeQualityLoaded': bool(data['quality']),
        'coverPaletteMatches': theme['palette'][0].upper() == fixture['dominantColor'],
        'backgroundLightnessClamped': all(value <= .16 for value in lightness),
        'wcagContrast': contrast >= 4.5 and theme['contrast'] >= 4.5,
        'albumTransition': .8 <= transition <= 1.2,
        'narrowPanel': 280 <= data['innerWidth'] <= 400,
        'twoZones': geometry['album']['visible'] and geometry['cover']['visible'] and geometry['album']['bottom'] <= geometry['viewport']['y'] + 1 and geometry['viewport']['height'] >= 100,
        'noPermanentBars': data['oldBars'] == 0,
        'noHorizontalOverflow': not data['horizontalOverflow'],
        'noFrontendErrors': not diagnostic['errors'],
        'pausedAtFixtureTime': not response['host']['isPlaying'] and abs(response['host']['positionMs'] - 1450) < 100,
        'rubyRendered': any(data['ruby']),
    }
    return checks, {'backgroundLightness': lightness, 'independentContrast': contrast,
                    'transitionSeconds': transition}


def run_visual(panel_id):
    for marker in ('portable_mode_enabled', 'neo-test-mode'):
        require((PLAYER / marker).is_file(), f'Project portable test marker missing: {marker}')
    require((PLAYER / 'foobar2000.exe').is_file(), 'Project portable player not found')
    manifest = json.loads(MANIFEST.read_text(encoding='utf-8'))
    require(manifest.get('purpose') == 'NeoESLyric Stage1B isolated synthetic fixtures', 'Fixture manifest identity mismatch')
    for item in manifest['fixtures']:
        path = Path(item['path']).resolve()
        require(path.parent == FIXTURES.resolve() and item.get('synthetic') is True, 'Fixture is outside the generated synthetic directory')
        require(path.is_file() and path.with_suffix('.lrc').is_file(), f'Synthetic fixture missing: {path.name}')
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    try:
        U.SetProcessDpiAwarenessContext.argtypes = [C.c_void_p]
        U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    except AttributeError:
        pass
    report = {'scope': 'Original project portable foobar2000 x64, real decoder/album_art_manager_v2/Worker',
              'portablePath': str(PLAYER), 'fixtureSource': 'Generated silent WAV + ID3 APIC and local LRC',
              'trackOrCoverInjection': False, 'fixtures': [], 'passed': False}
    try:
        hwnd, target, first = select_scratchbox(panel_id)
        report.update({'panelId': first['panelId'], 'panelHwnd': hwnd,
                       'scratchboxHwnd': int(target), 'initial': first['result']})
        size_scratchbox(hwnd, target)
        settings = first['result']['diagnostic']['settings']
        settings.update({'fontSize': 24, 'showAlbumCover': True, 'adaptiveHighlight': True,
                         'syntheticSweep': True, 'depthBlur': True, 'readingMode': 'romaji_all',
                         'romajiSource': 'local_engine', 'backgroundMode': 'cover', 'backgroundClamp': .16,
                         'sources': {'netease': False, 'qqmusic': False, 'lrclib': False}})
        post_message({'type': 'settings', 'value': settings})
        wait_until(lambda row: row['result']['diagnostic']['settings']['sources'] == settings['sources'], 'Isolated source settings not acknowledged')
        current = snapshot()['result']
        previous = current['diagnostic']['trackId']
        # Make repeat runs start with a genuine track change as well.
        if current['title'] == manifest['fixtures'][0]['title']:
            last_fixture = manifest['fixtures'][-1]
            require(commands('/immediate', last_fixture['path']) == 0, 'Portable reset track failed')
            reset = wait_until(lambda row: row['result']['diagnostic']['trackId'] != previous
                               and row['result']['title'] == last_fixture['title'], 'Reset fixture did not load')
            previous = reset['result']['diagnostic']['trackId']
        for fixture in manifest['fixtures']:
            require(commands('/immediate', fixture['path']) == 0, 'Portable player rejected the synthetic WAV')
            ready = wait_until(lambda row: row['result']['diagnostic']['trackId'] != previous
                               and row['result']['title'] == fixture['title']
                               and row['result']['diagnostic']['workerReady']
                               and row['result']['image']['complete'] and row['result']['image']['naturalWidth'] == 512
                               and row['result']['diagnostic']['theme']['palette'][0].upper() == fixture['dominantColor'],
                               f'Native track, Worker or embedded artwork did not become ready: {fixture["name"]}')
            previous = ready['result']['diagnostic']['trackId']
            if ready['host']['isPlaying']:
                post_message({'type': 'host_key', 'keyCode': 32, 'repeat': False, 'shiftKey': False,
                              'ctrlKey': False, 'altKey': False, 'metaKey': False})
                wait_until(lambda row: not row['host']['isPlaying'], 'Synthetic playback did not pause', timeout=6)
            post_message({'type': 'seek', 'positionMs': 1450, 'trackId': previous})
            wait_until(lambda row: abs(row['host']['positionMs'] - 1450) < 100, 'Synthetic seek did not complete', timeout=6)
            # Permit the one-second album fade and damped lyric scroll to settle.
            time.sleep(1.3)
            final = snapshot()
            checks, measures = validate_visual(final, fixture)
            screenshot = save_screenshot(target, f'stage1b-portable-{fixture["name"]}.png')
            entry = {'name': fixture['name'], 'fixture': fixture, 'checks': checks, 'measurements': measures,
                     'screenshot': screenshot, 'probe': final, 'passed': all(checks.values())}
            report['fixtures'].append(entry)
            require(entry['passed'], f'Portable {fixture["name"]} failed: {[key for key, passed in checks.items() if not passed]}')
        report['passed'] = bool(report['fixtures']) and all(row['passed'] for row in report['fixtures'])
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
    output = EVIDENCE / 'stage1b-portable.json'
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'fixtures': len(report['fixtures']),
                      'failure': report.get('failure'), 'evidence': str(output)}, ensure_ascii=False, indent=2))
    return 0 if report['passed'] else 1


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('fixtures', 'visual'))
    parser.add_argument('--panel-id', help='Optional live Scratchbox NeoESLyric panel GUID')
    args = parser.parse_args()
    if args.mode == 'fixtures':
        create_fixtures()
        return 0
    return run_visual(args.panel_id)


if __name__ == '__main__':
    raise SystemExit(main())
