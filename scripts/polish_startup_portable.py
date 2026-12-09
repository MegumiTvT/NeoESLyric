"""Startup measurements and UI acceptance scoped to the project portable player.

The baseline uses the installed component unchanged. Diagnostic records in that
version have no timestamps, so a monotonic external observer records arrival
intervals rather than claiming native timestamp precision. OS caches are retained.
"""
from pathlib import Path
import argparse
import ctypes
import hashlib
import json
import shutil
import statistics
import subprocess
import sys
import time
import uuid

import physical_space_acceptance as physical
from portable_acceptance import windows
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
WORK = PLAYER / 'polish-startup-fixtures'
SOURCE = ROOT / 'tests/fixtures/polish/akane-bilingual-silent.wav'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
INSTALLED = PLAYER / 'profile/user-components-x64/foo_neo_eslyric'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
MARKERS = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]
LYRICS = '[00:00.00]雲の上に広がる空\n[00:12.00]今日は君へ想いを\n[00:30.00]静かな夜に\n'


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def is_link(path):
    return path.is_symlink() or getattr(path, 'is_junction', lambda: False)()


def owned_process(process):
    if process is None or process.poll() is not None:
        return False
    handle = physical.K.OpenProcess(0x1000, False, process.pid)
    if not handle:
        return False
    try:
        name = ctypes.create_unicode_buffer(32768)
        size = physical.W.DWORD(len(name))
        return bool(physical.K.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(size))) and Path(name.value).resolve() == (PLAYER / 'foobar2000.exe').resolve()
    finally:
        physical.K.CloseHandle(handle)


def cleanup(paths, reason):
    targets = [str(path) for path in paths if path.exists()]
    if not targets:
        return {'exitCode': 0, 'output': 'No temporary artifacts remained'}
    result = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *targets, '--reason', reason],
        cwd=ROOT.parents[1], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=30)
    return {'exitCode': result.returncode, 'output': result.stdout[-2000:], 'error': result.stderr[-600:]}


class Observer:
    def __init__(self):
        self.offset = LOG.stat().st_size if LOG.exists() else 0
        self.pending = b''
        self.events = []
        self.start = time.perf_counter()
        self.last_read_ms = 0.0
        self.max_poll_gap_ms = 0.0

    def poll(self):
        now = (time.perf_counter() - self.start) * 1000
        lower = self.last_read_ms
        self.max_poll_gap_ms = max(self.max_poll_gap_ms, now - lower)
        self.last_read_ms = now
        if not LOG.exists():
            return
        with LOG.open('rb') as stream:
            stream.seek(self.offset)
            data = stream.read()
            self.offset = stream.tell()
        self.pending += data
        while b'\n' in self.pending:
            line, self.pending = self.pending.split(b'\n', 1)
            try:
                event = json.loads(line.decode('utf-8'))
                if isinstance(event, dict):
                    self.events.append({**event, 'observedAfterMs': round(lower, 4), 'observedByMs': round(now, 4)})
            except (UnicodeError, ValueError):
                pass

    def wait(self, predicate, timeout=25):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            self.poll()
            value = predicate(self.events)
            if value:
                return value
            time.sleep(.001)
        raise TimeoutError('Bounded portable startup observation timed out')


def timing(events):
    created = next(event for event in events if event.get('event') == 'panel_created' and event.get('viewMode') == 'panel')
    painted = next(event for event in events if event.get('event') == 'first_paint_ready' and event.get('viewMode') == 'panel' and event.get('panelId') == created.get('panelId'))
    result = {'panelId': created['panelId'],
        'panelCreatedObservedMs': created['observedByMs'], 'firstPaintObservedMs': painted['observedByMs'],
        'panelCreatedToFirstPaintMs': round(painted['observedByMs'] - created['observedByMs'], 3),
        'elapsedLowerBoundMs': round(painted['observedAfterMs'] - created['observedByMs'], 3),
        'elapsedUpperBoundMs': round(painted['observedByMs'] - created['observedAfterMs'], 3)}
    if 'monotonicMs' in created and 'monotonicMs' in painted:
        result['nativePanelCreatedToFirstPaintMs'] = round(painted['monotonicMs'] - created['monotonicMs'], 3)
    return result


def stop(process, observer):
    browser_ids = {int(event['browserProcessId']) for event in observer.events if event.get('browserProcessId')}
    exited = False
    if process is not None:
        if owned_process(process):
            # This command addresses the verified portable executable/profile.
            subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER,
                check=True, timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        exited = await_exit(process.pid, 20)
        process.poll()
    browsers_exited = all(await_exit(pid, 20) for pid in browser_ids)
    observer.poll()
    return {'normalExit': exited and process.returncode == 0, 'exitCode': process.returncode if process else None,
            'browserProcessesExited': browsers_exited, 'browserPids': sorted(browser_ids)}


def measure_startup(index, ui=False):
    observer = Observer()
    process = None
    result = {'run': index, 'probeEnabled': ui, 'events': observer.events}
    try:
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 4
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe'), str(WORK / 'startup.wav')], cwd=PLAYER,
            startupinfo=startup, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if not owned_process(process):
            raise RuntimeError('Launched process is not the owned portable player')
        result['pid'] = process.pid
        observer.wait(lambda events: any(event.get('event') == 'first_paint_ready' and event.get('viewMode') == 'panel' for event in events))
        result.update(timing(observer.events))
        observer.wait(lambda events: any(event.get('event') == 'frontend' and event.get('detailEvent') == 'worker_ready' and event.get('viewMode') == 'fullscreen' and event.get('mode') == 'romaji_all' and event.get('lineCount') == 3 for event in events))
        if ui:
            result['ui'] = {}
            acceptance_ui(observer, result['panelId'], result['ui'])
        else:
            deadline = time.monotonic() + .3
            while time.monotonic() < deadline:
                observer.poll()
                time.sleep(.001)
        result['oneEnvironment'] = len([event for event in observer.events if event.get('event') == 'environment']) == 1
        result['errors'] = [event for event in observer.events if 'failed' in event.get('event', '').lower() or 'error' in event.get('event', '').lower() or event.get('detailEvent') in ('worker_error', 'error')]
        result['passed'] = result['oneEnvironment'] and not result['errors']
    except Exception as error:
        result.update(passed=False, failure=f'{type(error).__name__}: {error}')
    finally:
        result.update(stop(process, observer))
        result['maximumObserverPollGapMs'] = round(observer.max_poll_gap_ms, 3)
        result['passed'] = result.get('passed', False) and result['normalExit'] and result['browserProcessesExited']
    return result


def probe(script='true', message=None):
    if message is None:
        return physical.probe(script)
    identity = uuid.uuid4().hex
    physical.write_probe({'id': identity, 'panelId': physical.panel_id,
        'script': script, 'message': message})
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        try:
            response = json.loads((PLAYER / 'neo-probe-result.json').read_text(encoding='utf-8'))
            if response.get('id') == identity:
                if response.get('hr') != 0:
                    raise AssertionError('Portable native probe failed: ' + str(response.get('hr')))
                return response
        except (OSError, ValueError):
            pass
        time.sleep(.03)
    raise TimeoutError('Portable native probe timed out')


def wait_probe(predicate, label, script='neoDiagnostics()', timeout=20):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = probe(script)
        if predicate(last):
            return last
        time.sleep(.03)
    raise AssertionError(label + ': ' + json.dumps(last, ensure_ascii=False)[-1800:])


def installed_fonts_gdi():
    """Independent reference using the production EnumFontFamiliesExW contract."""
    C, W = physical.C, physical.W
    class LOGFONT(C.Structure):
        _fields_ = [('height', W.LONG), ('width', W.LONG), ('escapement', W.LONG), ('orientation', W.LONG),
            ('weight', W.LONG), ('italic', W.BYTE), ('underline', W.BYTE), ('strikeout', W.BYTE),
            ('charset', W.BYTE), ('outPrecision', W.BYTE), ('clipPrecision', W.BYTE), ('quality', W.BYTE),
            ('pitchAndFamily', W.BYTE), ('faceName', W.WCHAR * 32)]
    G = C.windll.gdi32
    U = physical.U
    U.GetDC.argtypes = [W.HWND]
    U.GetDC.restype = W.HDC
    U.ReleaseDC.argtypes = [W.HWND, W.HDC]
    callback_type = C.WINFUNCTYPE(C.c_int, C.POINTER(LOGFONT), C.c_void_p, W.DWORD, W.LPARAM)
    G.EnumFontFamiliesExW.argtypes = [W.HDC, C.POINTER(LOGFONT), callback_type, W.LPARAM, W.DWORD]
    names = set()
    def collect(font, _metric, _type, _data):
        name = font.contents.faceName
        if name and not name.startswith('@'):
            names.add(name)
        return 1
    dc = U.GetDC(None)
    if not dc:
        raise RuntimeError('Cannot get GDI DC for independent font enumeration')
    try:
        font = LOGFONT()
        font.charset = 1  # DEFAULT_CHARSET, same as installed_fonts.h
        G.EnumFontFamiliesExW(dc, C.byref(font), callback_type(collect), 0, 0)
    finally:
        U.ReleaseDC(None, dc)
    return names


def acceptance_ui(observer, panel_id, result):
    import stage2_polish_portable as panel_test
    from stage1b_portable import save_screenshot
    physical.U.SetProcessDpiAwarenessContext(physical.C.c_void_p(-4))
    checks = []
    result['checks'] = checks
    def check(name, passed, detail=None):
        checks.append({'name': name, 'passed': bool(passed), 'detail': detail})
        if not passed:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False, default=str))
    physical.panel_id = panel_id
    state = wait_probe(lambda value: any(view.get('viewMode') == 'settings' and view.get('firstPaintReady') for view in value.get('views', [])),
        'hidden settings prewarm ready')
    observer.poll()
    panel_view = next(view for view in state['views'] if view['panelId'] == panel_id)
    full_view = next(view for view in state['views'] if view.get('viewMode') == 'fullscreen')
    settings_view = next(view for view in state['views'] if view.get('viewMode') == 'settings')
    panel_hwnd = panel_view['panelHwnd']
    fullscreen_hwnd = state['fullscreen']['hwnd']
    settings_hwnd = state['settingsWindow']['window']
    for hwnd in (panel_hwnd, fullscreen_hwnd, settings_hwnd):
        physical.validate_panel(hwnd)
    ready = [view for view in state['views'] if view.get('ready')]
    check('on_init preinitializes the single environment successfully',
        len([event for event in observer.events if event.get('event') == 'environment_preinit']) == 1 and
        any(event.get('event') == 'environment_preinit_ready' and event.get('hr') == 0 for event in observer.events),
        [event for event in observer.events if event.get('event', '').startswith('environment')])
    check('panel/fullscreen/settings share one environment and browser process', len(ready) >= 3 and
        len({view.get('environmentIdentity') for view in ready}) == 1 and
        len({view.get('browserProcessId') for view in ready}) == 1 and
        all(view.get('environmentIdentity') and view.get('browserProcessId') for view in ready), ready)
    navigation_gates = [event for event in observer.events if event.get('event') == 'navigation_dark_gate']
    check('zero-white gate waits for styled first paint before controller visibility',
        len(navigation_gates) >= 3 and
        all(not view.get('controllerVisible') or view.get('firstPaintReady') for view in ready) and
        full_view.get('backgroundArgb') == [255, 13, 17, 23] and
        settings_view.get('transparentBackground') is True and settings_view.get('defaultBackgroundAlpha') == 0,
        {'views': ready, 'navigationGates': navigation_gates})
    check('fullscreen and captionless settings prewarm hidden', not state['fullscreen']['isOpen'] and
        not state['settingsWindow']['isOpen'] and not state['settingsWindow']['hasCaption'] and
        state['settingsWindow']['hasThickFrame'] and state['settingsWindow']['hasSystemMenu'],
        {'fullscreen': state['fullscreen'], 'settingsWindow': state['settingsWindow']})
    sentinel_views = {}
    for mode in ('fullscreen', 'settings'):
        relevant = [event for event in observer.events if event.get('viewMode') == mode]
        paint = next((event for event in relevant if event.get('detailEvent') == 'first_paint_ready'), {})
        dispatch = next((event for event in relevant if event.get('detailEvent') == 'first_paint_flush_dispatched'), {})
        sentinel_views[mode] = {'paint': paint, 'dispatch': dispatch}
    check('hidden fullscreen and settings acknowledge the MessageChannel sentinel without fallback', all(
        item['paint'].get('trigger') == 'host_sentinel' and
        item['dispatch'].get('trigger') == 'host_sentinel' and
        item['dispatch'].get('documentHidden') is True and
        item['dispatch'].get('firstPaintReady') is False
        for item in sentinel_views.values()), sentinel_views)
    front = state['result']
    check('panel renders local lyrics with annotations disabled and no font request',
        front.get('lineCount') == 3 and front.get('effectiveReadingMode') == 'off' and
        not front.get('fontsRequested') and front.get('installedFontCount') == 0, front)
    panel_paint = next(event for event in observer.events if event.get('event') == 'first_paint_ready' and event.get('panelId') == panel_id)
    front_paint = next(event for event in observer.events if event.get('detailEvent') == 'first_paint_ready' and event.get('viewMode') == 'panel')
    check('panel first styled paint contains local lyrics with no worker/dictionary/fonts',
        front_paint.get('workerStarted') is False and front_paint.get('dictionaryReady') is False and
        front_paint.get('fontsRequested') is False and front_paint.get('lineCount') == 3 and
        front_paint.get('layoutWidth', 0) > 0 and front_paint.get('layoutHeight', 0) > 0, front_paint)
    panel_warm = next((event for event in observer.events if event.get('detailEvent') == 'dictionary_warmup_started' and event.get('viewMode') == 'panel'), None)
    check('panel dictionary starts only after its first paint with deferred reason', panel_warm is not None and
        observer.events.index(panel_warm) > observer.events.index(panel_paint) and panel_warm.get('firstPaintReady') is True and
        panel_warm['observedByMs'] - panel_paint['observedByMs'] >= 350,
        {'paint': panel_paint, 'warm': panel_warm,
         'observedDelayMs': round(panel_warm['observedByMs'] - panel_paint['observedByMs'], 3) if panel_warm else None})
    check('no font enumeration before opening settings', not any(event.get('event') in ('fonts_requested', 'fonts_loaded') for event in observer.events))
    physical.panel_id = settings_view['panelId']
    settings_front = probe('neoDiagnostics()')['result']
    check('hidden settings does not request fonts or start a dictionary', not settings_front.get('fontsRequested') and
        settings_front.get('installedFontCount') == 0 and not settings_front.get('workerStarted'), settings_front)

    # Use the actual panel context-menu route. Visibility is read from only the
    # independently verified portable settings HWND, before any font probing.
    physical.panel_id = panel_id
    identity = uuid.uuid4().hex
    script = """(() => {document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',
      {bubbles:true,cancelable:true,clientX:240,clientY:160}));
      const item=[...document.querySelectorAll('#menu [role=menuitem]')].find(e=>e.textContent.includes('面板外观与设置'));
      if(!item)throw Error('settings menu item missing');item.click();return true})()"""
    start = time.perf_counter()
    physical.write_probe({'id': identity, 'panelId': panel_id, 'script': script})
    deadline = time.monotonic() + 5
    while not physical.U.IsWindowVisible(settings_hwnd) and time.monotonic() < deadline:
        time.sleep(.001)
    visible_ms = (time.perf_counter() - start) * 1000
    check('first settings open shows warmed surface within 600ms', physical.U.IsWindowVisible(settings_hwnd) and visible_ms < 600,
        {'requestToVisibleMs': round(visible_ms, 3)})
    physical.panel_id = settings_view['panelId']
    fonts = wait_probe(lambda value: value['result'].get('installedFontCount', 0) > 0,
        'first settings open loads fonts')['result']
    expected_fonts = installed_fonts_gdi()
    font_list = probe("(() => {document.querySelector('#font-picker-toggle').click();return [...document.querySelectorAll('#font-options .font-option')].map(e=>e.textContent)})()")['result']
    check('first settings open asynchronously populates the complete GDI font list', fonts.get('fontsRequested') is True and
        len(font_list) == len(expected_fonts) and set(font_list) == expected_fonts and fonts['installedFontCount'] == len(expected_fonts),
        {'frontendCount': fonts['installedFontCount'], 'options': len(font_list), 'gdiCount': len(expected_fonts),
         'missing': sorted(expected_fonts - set(font_list)), 'unexpected': sorted(set(font_list) - expected_fonts)})
    observer.poll()
    requested = [event for event in observer.events if event.get('event') == 'fonts_requested']
    loaded = [event for event in observer.events if event.get('event') == 'fonts_loaded']
    check('font request is on-demand and all fonts arrive successfully', len(requested) == 1 and len(loaded) == 1 and
        loaded[0].get('fontCount') == len(expected_fonts), {'requested': requested, 'loaded': loaded})
    physical.U.PostMessageW(settings_hwnd, 0x0010, 0, 0)
    deadline = time.monotonic() + 5
    while physical.U.IsWindowVisible(settings_hwnd) and time.monotonic() < deadline:
        time.sleep(.01)
    check('settings close preserves hidden resident', not physical.U.IsWindowVisible(settings_hwnd) and physical.U.IsWindow(settings_hwnd))

    physical.panel_id = panel_id
    probe(message={'type': 'seek', 'positionMs': 1000})
    snapshot = probe('neoDiagnostics()')
    if not snapshot['host']['isPaused']:
        probe(message={'type': 'play_pause'})
    wait_probe(lambda value: value['host']['isPaused'], 'pause isolated fixture')
    physical.panel_id = full_view['panelId']
    full_front = probe('neoDiagnostics()')['result']
    check('hidden fullscreen already has ready dictionary and romaji before opening', full_front.get('dictionaryReady') is True and
        full_front.get('workerReady') is True and full_front.get('effectiveReadingMode') == 'romaji_all' and full_front.get('lineCount') == 3,
        full_front)
    physical.panel_id = panel_id
    entry = panel_test.trusted_fullscreen_entry(panel_hwnd, fullscreen_hwnd)
    result['fullscreenEntry'] = entry
    check('physical F11 reveals current lyrics within 100ms without white frames', entry['visibleMs'] < 100 and
        entry['frames'][0]['contentFraction'] > .01 and all(frame['whiteFraction'] < .01 for frame in entry['frames']), entry)
    physical.panel_id = full_view['panelId']
    ruby = probe("""(() => {
      const row=document.querySelector('.lyric-line'),line=row.querySelector('.original'),c=line.querySelector('.cluster'),rb=c.querySelector('rb'),rt=c.querySelector('rt');
      const r=e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,width:b.width,center:(b.left+b.right)/2}};
      const text=e=>{const range=document.createRange();range.selectNodeContents(e);const b=range.getBoundingClientRect();return {left:b.left,right:b.right,width:b.width,center:(b.left+b.right)/2}};
      return {base:rb.textContent,reading:rt.textContent,rb:r(rb),rt:r(rt),baseText:text(rb),readingText:text(rt),cluster:r(c),line:r(line),
        textAlign:getComputedStyle(rt).textAlign,rubyAlign:getComputedStyle(c).rubyAlign,marginStart:getComputedStyle(c).marginInlineStart,d:neoDiagnostics()};
    })()""")['result']
    check('first Japanese word kumo stays centered above its kanji with zero leading gap', ruby['base'] == '雲' and
        ruby['reading'] == 'kumo' and ruby['textAlign'] == 'center' and
        abs(ruby['baseText']['center'] - ruby['readingText']['center']) <= 1 and
        abs(ruby['cluster']['left'] - ruby['line']['left']) <= 1 and ruby['marginStart'] == '0px', ruby)
    result['fullscreenScreenshot'] = save_screenshot(fullscreen_hwnd, 'polish-startup-fullscreen-ruby.png')
    probe(message={'type': 'exit_fullscreen'})
    wait_probe(lambda value: not value['fullscreen']['isOpen'], 'fullscreen closes normally')
    physical.panel_id = panel_id
    # Exercise the actual preview renderer with an explicitly opted-in host-to-
    # frontend message. This never invokes tag writing; native matcher boundary
    # tests separately cover service-side filtering.
    preview = []
    for identity, title, score in [('empty', '「」', 95), ('blank', '  ', 99), ('noise', 'Unrelated noise', 10),
            ('manual-low', '雲の上', 30), ('manual-medium', '雲の上', 60), ('high', '雲の上', 95)]:
        preview.append({'id': identity, 'title': title, 'score': score, 'artist': 'Isolated Test Artist',
            'album': 'Isolated Test Album', 'confidence': 'high' if score >= 85 else 'medium' if score >= 60 else 'low',
            'requiresConfirmation': score < 85, 'autoQueue': score >= 85, 'patchPreview': {'album': 'Isolated Test Album'}})
    physical.probe('true', host_message={'type': 'metadata_candidates', 'status': 'ready', 'manual': True,
        'trackId': front['trackId'], 'missingFields': ['album'], 'items': preview})
    cards = wait_probe(lambda value: len(value['result']['cards']) == 3, 'clean metadata preview',
        "({open:document.querySelector('#metadata-dialog').open,cards:[...document.querySelectorAll('.metadata-candidate')].map(e=>({id:e.dataset.candidateId,title:e.querySelector('strong').textContent,confirm:!!e.querySelector('.metadata-confirm')}))})")['result']
    check('2D preview filters empty titles and score-10 noise while retaining low/medium/high', cards['open'] and
        [card['id'] for card in cards['cards']] == ['manual-low', 'manual-medium', 'high'] and
        [card['confirm'] for card in cards['cards']] == [True, True, False], cards)
    probe("(() => {document.querySelector('#metadata-dialog').close();return true})()")
    observer.poll()
    result['settingsRequestToVisibleMs'] = round(visible_ms, 3)
    result['checksPassed'] = sum(item['passed'] for item in checks)
    result['checksTotal'] = len(checks)
    result['passed'] = all(item['passed'] for item in checks)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--baseline', action='store_true')
    args = parser.parse_args()
    output = ROOT / ('evidence/polish-startup-before.json' if args.baseline else 'evidence/polish-startup-after.json')
    if not (PLAYER / 'portable_mode_enabled').is_file() or any(is_link(path) for path in (PLAYER, INSTALLED, SOURCE, SOURCE.parent)):
        raise RuntimeError('Portable directory, marker and source fixtures must be ordinary project-owned paths')
    if WORK.exists() or any(path.exists() for path in MARKERS):
        raise RuntimeError('Preserve existing temporary media/probe artifacts before running')
    owned_windows = []
    for item in windows():
        if 'foobar2000' in item['title'].lower():
            try:
                physical.validate_panel(item['hwnd'])
                owned_windows.append(item)
            except RuntimeError:
                pass
    if owned_windows:
        raise RuntimeError('The project portable player is already running')
    original = SETTINGS.read_bytes()
    source_hash = sha256(SOURCE)
    report = {'scope': str(PLAYER), 'writableMediaScope': str(WORK), 'mode': 'baseline' if args.baseline else 'optimized',
        'clock': 'External monotonic observer of appended JSONL; 1ms requested poll interval with recorded event arrival bounds',
        'cachePolicy': 'Three fresh player/WebView process launches; OS file and existing WebView profile disk caches retained; no reboot/cache purge',
        'installedDllSha256': sha256(INSTALLED / 'foo_neo_eslyric.dll'), 'sourceFixtureSha256': source_hash,
        'runs': [], 'passed': False}
    try:
        settings = json.loads(original.decode('utf-8'))
        settings.update(panelReadingMode='off', fullscreenReadingMode='romaji_all', autoCompleteMissingInfo=False,
            sources={'netease': False, 'qqmusic': False, 'kugou': False, 'lrclib': False})
        for item in settings.get('overlayWindows', {}).values():
            item['open'] = False
        encoded = json.dumps(settings, ensure_ascii=False, indent=2).encode('utf-8')
        WORK.mkdir()
        shutil.copy2(SOURCE, WORK / 'startup.wav')
        (WORK / 'startup.lrc').write_text(LYRICS, encoding='utf-8')
        for index in range(1, 4):
            SETTINGS.write_bytes(encoded)
            run = measure_startup(index)
            report['runs'].append(run)
            print(json.dumps({'run': index, 'passed': run['passed'], 'panelCreatedToFirstPaintMs': run.get('panelCreatedToFirstPaintMs'), 'failure': run.get('failure')}, ensure_ascii=False), flush=True)
            if not run['passed']:
                raise AssertionError('Portable startup measurement failed: ' + str(run.get('failure')))
        values = [run['panelCreatedToFirstPaintMs'] for run in report['runs']]
        report['summaryMs'] = {'min': min(values), 'median': statistics.median(values), 'max': max(values), 'all': values}
        if not args.baseline:
            report['comparison'] = {'beforeMedianMs': json.loads((ROOT / 'evidence/polish-startup-before.json').read_text(encoding='utf-8'))['summaryMs']['median'],
                'afterMedianMs': report['summaryMs']['median']}
            before, after = report['comparison']['beforeMedianMs'], report['comparison']['afterMedianMs']
            report['comparison'].update(savedMs=round(before - after, 3), reductionPercent=round((before - after) * 100 / before, 2))
            report['comparison']['medianImproved'] = after < before
            SETTINGS.write_bytes(encoded)
            (PLAYER / 'neo-test-mode').write_text('NeoESLyric startup polish isolated UI acceptance\n', encoding='utf-8')
            ui_run = measure_startup(4, ui=True)
            report['uiRun'] = ui_run
            if not ui_run['passed']:
                raise AssertionError('Portable startup UI acceptance failed: ' + str(ui_run.get('failure')))
            if not report['comparison']['medianImproved']:
                raise AssertionError('Startup median did not improve relative to the unchanged baseline')
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
    finally:
        SETTINGS.write_bytes(original)
        report['portableSettingsRestored'] = SETTINGS.read_bytes() == original
        report['sourceFixtureUnchanged'] = sha256(SOURCE) == source_hash
        all_runs = [*report['runs'], *([report['uiRun']] if 'uiRun' in report else [])]
        safe_exit = all(run.get('normalExit') and run.get('browserProcessesExited') for run in all_runs)
        report['cleanup'] = cleanup([*MARKERS, WORK], '清理启动优化便携验收的隔离媒体副本和探针') if safe_exit else {'exitCode': None, 'reason': 'Preserved because process exit was not verified'}
        report['passed'] = report['passed'] and report['portableSettingsRestored'] and report['sourceFixtureUnchanged'] and report['cleanup']['exitCode'] == 0
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'summaryMs': report.get('summaryMs'), 'failure': report.get('failure'), 'evidence': str(output)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
