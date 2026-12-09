"""Polish 3C acceptance, limited to the project's isolated portable player."""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess
import sys
import time
import uuid

import physical_space_acceptance as physical
import stage2_polish_portable as panel_test
from portable_acceptance import windows
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
FIXTURE = ROOT / 'tests/fixtures/stage2d1/metadata_incomplete.wav'
FIXTURE_COPY = PLAYER / 'polish3c-fixtures'
EVIDENCE = ROOT / 'evidence/polish3c-portable.json'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
MARKERS = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]


def is_link(path):
    return path.is_symlink() or getattr(path, 'is_junction', lambda: False)()


def fixture_hashes(paths):
    return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in paths}


def probe_request(script):
    request_id = uuid.uuid4().hex
    physical.write_probe({'id': request_id, 'panelId': physical.panel_id, 'script': script})
    return request_id


def read_probe(request_id):
    path = PLAYER / 'neo-probe-result.json'
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
        return value if value.get('id') == request_id else None
    except (ValueError, OSError):
        return None


def wait_for(predicate, label, timeout=12):
    deadline = time.monotonic() + timeout
    value = None
    while time.monotonic() < deadline:
        value = panel_test.snap()
        if predicate(value):
            return value
        time.sleep(.12)
    raise AssertionError(label + ': ' + json.dumps(value, ensure_ascii=False)[-2500:])


def portable_window_running():
    for item in windows():
        if 'foobar2000' not in item['title'].lower(): continue
        try:
            physical.validate_panel(item['hwnd'])
            return True
        except RuntimeError:
            pass  # Preserve unrelated players and inspect only this portable.
    return False


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    physical.U.SetProcessDpiAwarenessContext(physical.C.c_void_p(-4))
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Project isolated portable marker is missing')
    if not FIXTURE.is_file():
        raise RuntimeError('Project-owned stage2d1 fixture is missing')
    if any(path.exists() for path in MARKERS):
        raise RuntimeError('Existing probe/test markers must be preserved')
    if portable_window_running():
        raise RuntimeError('The project portable foobar2000 window is already running; refusing to start another')
    if is_link(PLAYER) or FIXTURE_COPY.exists() or is_link(FIXTURE_COPY):
        raise RuntimeError('Preserve and inspect the existing portable Polish 3C fixture directory/link')
    if not FIXTURE.resolve().is_relative_to(ROOT / 'tests/fixtures') or is_link(FIXTURE) or is_link(FIXTURE.parent):
        raise RuntimeError('Polish 3C source fixture must be an ordinary project-owned file')
    source_files = sorted(path for path in FIXTURE.parent.iterdir() if path.stem == FIXTURE.stem)
    if not source_files or any(is_link(path) or not path.is_file() for path in source_files):
        raise RuntimeError('Polish 3C audio and same-name sidecars must be ordinary files')
    source_hashes = fixture_hashes(source_files)
    playback_fixture = FIXTURE_COPY / FIXTURE.name
    if not playback_fixture.resolve().is_relative_to(PLAYER.resolve()):
        raise RuntimeError('Polish 3C writable media must remain inside the project portable player')

    original_settings = SETTINGS.read_bytes()
    log_offset = LOG.stat().st_size if LOG.exists() else 0
    process = None
    report = {'scope': str(PLAYER), 'primaryPlayerTouched': False, 'checks': [], 'passed': False,
              'sourceFixtureHashesBefore': source_hashes, 'playbackFixture': str(playback_fixture)}
    copy_matches = False

    def check(name, passed, detail=None):
        report['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
        if not passed:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False, default=str))

    try:
        FIXTURE_COPY.mkdir()
        for source in source_files:
            shutil.copy2(source, FIXTURE_COPY / source.name)
        copy_matches = fixture_hashes([FIXTURE_COPY / path.name for path in source_files]) == source_hashes
        if not copy_matches:
            raise RuntimeError('Polish 3C portable audio/sidecar copy did not match the source hashes')
        settings = json.loads(original_settings.decode('utf-8'))
        settings['fontWeight'] = 400
        settings['sources'] = {'netease': False, 'qqmusic': False, 'kugou': False, 'lrclib': False}
        for state in settings.get('overlayWindows', {}).values():
            state['open'] = False
        SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
        (PLAYER / 'neo-test-mode').write_text('NeoESLyric Polish 3C isolated acceptance\n', encoding='utf-8')
        offset = LOG.stat().st_size if LOG.exists() else 0
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe'), str(playback_fixture)], cwd=PLAYER,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        initial = panel_test.wait(lambda value: any(view.get('viewMode') == 'panel' and view.get('ready')
            for view in value.get('views', [])) and bool(value.get('result', {}).get('d', {}).get('trackId')),
            'isolated portable panel ready', timeout=35)
        panel = next(view for view in initial['views'] if view.get('viewMode') == 'panel' and view.get('ready'))
        physical.panel_id = panel['panelId']
        physical.validate_panel(panel['panelHwnd'])

        # The panel and fullscreen prewarm timers are allowed to finish before
        # checking the hidden settings resident and foreground stability.
        foreground_before = int(physical.U.GetForegroundWindow() or 0)
        warmed = wait_for(lambda value: value.get('settingsWindow', {}).get('isResident') and
            next((view for view in value.get('views', []) if view.get('viewMode') == 'settings'), {}).get('firstPaintReady', False),
            'hidden settings view prewarmed', timeout=25)
        settings_window = warmed['settingsWindow']
        settings_view = next(view for view in warmed['views'] if view.get('viewMode') == 'settings')
        panel_view = next(view for view in warmed['views'] if view.get('viewMode') == 'panel')
        fullscreen_view = next((view for view in warmed['views'] if view.get('viewMode') == 'fullscreen'), None)
        physical.panel_id = settings_view['panelId']
        settings_frontend = physical.probe(r"""(() => {
          const style=s=>{const e=document.querySelector(s),c=getComputedStyle(e);return {
            background:c.backgroundImage,filter:c.backdropFilter,border:c.borderTopColor,
            cursor:c.cursor,color:c.color};};
          return {d:window.neoDiagnostics(),headerCursor:getComputedStyle(document.querySelector('#settings>header')).cursor,
            menu:style('#menu'),search:style('#search-dialog'),outputs:style('#audio-outputs'),toast:style('#notice')};
        })()""")['result']
        settings_diag = settings_frontend['d']
        warm_events = []
        if LOG.exists():
            with LOG.open('rb') as stream:
                stream.seek(log_offset)
                for line in stream.read().decode('utf-8', errors='replace').splitlines():
                    try:
                        event = json.loads(line)
                        if event.get('event') == 'settings_prewarmed': warm_events.append(event)
                    except ValueError:
                        pass
        foreground_after = int(physical.U.GetForegroundWindow() or 0)
        foreground_root_after = int(physical.U.GetAncestor(foreground_after, 2) or foreground_after)
        check('settings prewarm stayed hidden and did not steal foreground',
              settings_window.get('isResident') and not settings_window.get('isOpen') and
              warm_events and warm_events[-1].get('hidden') is True and
              foreground_after != int(settings_window.get('window', 0)) and
              foreground_root_after != int(settings_window.get('window', 0)),
              {'window': settings_window, 'foregroundBefore': foreground_before,
               'foregroundAfter': foreground_after, 'foregroundRootAfter': foreground_root_after,
               'prewarmEvents': warm_events})
        check('settings HWND has no caption and retains resize/system menu styles',
              settings_window.get('hasCaption') is False and settings_window.get('hasThickFrame') is True and
              settings_window.get('hasSystemMenu') is True,
              {key: settings_window.get(key) for key in ('style', 'hasCaption', 'hasThickFrame', 'hasSystemMenu')})
        glass = [settings_frontend[key] for key in ('menu', 'search', 'outputs', 'toast')]
        check('menu, search, output selector and toast use matching liquid-glass blur and highlight',
              settings_frontend['headerCursor'] == 'default' and all('blur(28px)' in item['filter'] and
              ('saturate(180%)' in item['filter'] or 'saturate(1.8)' in item['filter']) and
              '255' in item['border'] for item in glass),
              {'headerCursor': settings_frontend['headerCursor'], 'surfaces': glass})
        ready_views = [view for view in (panel_view, settings_view) if view.get('ready')]
        check('settings composition view shares one WebView2 process and environment with panel',
              len(ready_views) == 2 and len({view.get('environmentIdentity') for view in ready_views}) == 1 and
              len({view.get('browserProcessId') for view in ready_views}) == 1 and
              all(view.get('environmentIdentity') and view.get('browserProcessId') for view in ready_views),
              ready_views)
        check('settings startup skips lyric/cover hydration and worker work',
              settings_diag.get('viewMode') == 'settings' and settings_diag.get('firstPaintReady') and
              not settings_diag.get('workerReady') and settings_diag.get('lineCount') == 0 and
              not settings_diag.get('trackId'),
              {'frontend': settings_diag, 'settingsView': settings_view})
        check('CompositionController cursor change callback registered for native cursor stability',
              settings_window.get('panel', {}).get('cursorChangedRegistered') is True,
              settings_window.get('panel', {}))

        # Exercise the actual context-menu route and measure until Win32 reports
        # the previously warmed settings HWND visible.
        physical.panel_id = panel_view['panelId']
        request_id = uuid.uuid4().hex
        script = r"""(() => {
          document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',
            {bubbles:true,cancelable:true,clientX:240,clientY:160}));
          const item=[...document.querySelectorAll('#menu [role="menuitem"]')]
            .find(e=>e.textContent.includes('面板外观与设置'));
          if(!item)throw Error('settings menu item missing');item.click();return true;
        })()"""
        start = time.monotonic()
        physical.write_probe({'id': request_id, 'panelId': physical.panel_id, 'script': script})
        settings_hwnd = int(settings_window['window'])
        visible_ms = None
        deadline = start + 5
        while time.monotonic() < deadline:
            if physical.U.IsWindowVisible(settings_hwnd):
                visible_ms = (time.monotonic() - start) * 1000
                break
            time.sleep(.005)
        response = None
        if visible_ms is not None:
            probe_deadline = time.monotonic() + 5
            while time.monotonic() < probe_deadline and response is None:
                response = read_probe(request_id)
                time.sleep(.03)
        foreground_settings = int(physical.U.GetForegroundWindow() or 0)
        check('first settings open displays the prewarmed window promptly',
              visible_ms is not None and visible_ms < 600 and response is not None and response.get('hr') == 0,
              {'requestToVisibleMs': round(visible_ms, 2) if visible_ms is not None else None,
               'probeResponse': response, 'foreground': foreground_settings, 'settingsHwnd': settings_hwnd})
        check('opening settings keeps the prewarmed settings surface visible',
              physical.U.IsWindowVisible(settings_hwnd),
              {'foreground': foreground_settings, 'settingsHwnd': settings_hwnd,
               'foregroundRoot': physical.U.GetAncestor(foreground_settings, 2)})

        physical.U.PostMessageW(settings_hwnd, 0x0010, 0, 0)  # WM_CLOSE follows the window's normal hide/restore path.
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and physical.U.IsWindowVisible(settings_hwnd): time.sleep(.01)
        check('settings close returns to the embedded panel without destroying its resident',
              not physical.U.IsWindowVisible(settings_hwnd) and physical.U.IsWindow(settings_hwnd),
              {'visible': bool(physical.U.IsWindowVisible(settings_hwnd)), 'resident': bool(physical.U.IsWindow(settings_hwnd))})

        # Persist through the normal webview settings bridge, then inspect the
        # actual computed lyric weight in panel and the hidden fullscreen view.
        physical.panel_id = panel_view['panelId']
        request = physical.probe(r"""(() => {
          const value={...window.neoDiagnostics().settings,fontWeight:550};
          chrome.webview.postMessage({type:'settings',value});return true;
        })()""")
        check('fontWeight change reached the native settings bridge', request.get('hr') == 0, request)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if json.loads(SETTINGS.read_text(encoding='utf-8')).get('fontWeight') == 550: break
            time.sleep(.05)
        persisted_weight = json.loads(SETTINGS.read_text(encoding='utf-8')).get('fontWeight')
        panel_weight = physical.probe("({weight:getComputedStyle(document.querySelector('.lyrics')).fontWeight,settings:window.neoDiagnostics().settings.fontWeight})")['result']
        check('fontWeight persists and applies to the embedded lyric canvas',
              persisted_weight == 550 and panel_weight == {'weight': '550', 'settings': 550},
              {'persisted': persisted_weight, 'panel': panel_weight})
        if fullscreen_view:
            physical.panel_id = fullscreen_view['panelId']
            fullscreen_weight = physical.probe("({weight:getComputedStyle(document.querySelector('.lyrics')).fontWeight,settings:window.neoDiagnostics().settings.fontWeight})")['result']
            check('fontWeight synchronizes to the hidden fullscreen view',
                  fullscreen_weight == {'weight': '550', 'settings': 550}, fullscreen_weight)
        report['settingsOpenRequestToVisibleMs'] = round(visible_ms, 2) if visible_ms is not None else None
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        normal_exit = process is None
        if process is not None:
            subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER, timeout=15,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                process.wait(timeout=20)
                normal_exit = process.returncode == 0
            except Exception as error: report['exitError'] = f'{type(error).__name__}: {error}'
        if SETTINGS.exists() and SETTINGS.read_bytes() != original_settings:
            SETTINGS.write_bytes(original_settings)
        report['portableSettingsRestored'] = SETTINGS.read_bytes() == original_settings
        browser_ids = set()
        if LOG.exists():
            with LOG.open('rb') as stream:
                stream.seek(log_offset)
                for line in stream.read().decode('utf-8', errors='replace').splitlines():
                    try:
                        event = json.loads(line)
                        if event.get('browserProcessId'): browser_ids.add(int(event['browserProcessId']))
                    except (ValueError, TypeError):
                        pass
        report['browserProcessesExited'] = all(await_exit(pid, 15) for pid in browser_ids)
        report['sourceFixtureHashesAfter'] = fixture_hashes(source_files)
        report['sourceFixturesUnchanged'] = report['sourceFixtureHashesAfter'] == source_hashes
        report['writableMediaInsidePortable'] = copy_matches and playback_fixture.resolve().is_relative_to(PLAYER.resolve())
        targets = [str(path) for path in MARKERS if path.exists()]
        if FIXTURE_COPY.exists(): targets.append(str(FIXTURE_COPY))
        if targets and normal_exit and report['browserProcessesExited']:
            cleanup = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *targets, '--reason',
                '清理 NeoESLyric Polish 3C 隔离便携音频旁挂副本、验收探针与测试开关'], cwd=ROOT.parents[1],
                capture_output=True, text=True, encoding='utf-8', errors='replace')
            report['temporaryCleanup'] = {'exitCode': cleanup.returncode, 'output': cleanup.stdout[-1200:],
                                          'error': cleanup.stderr[-800:]}
        elif not targets:
            report['temporaryCleanup'] = {'exitCode': 0, 'output': 'No probe artifacts remained'}
        else:
            report['temporaryCleanup'] = {'exitCode': None, 'reason': 'Preserved because portable player/WebView did not exit normally'}
        report['temporaryFixturesCleaned'] = not FIXTURE_COPY.exists() and not is_link(FIXTURE_COPY)
        report['checks'].append({'name': 'portable settings restored and probes cleaned',
            'passed': report['portableSettingsRestored'] and report['temporaryCleanup']['exitCode'] == 0 and
                report['sourceFixturesUnchanged'] and report['writableMediaInsidePortable'] and report['temporaryFixturesCleaned'],
            'detail': {'restored': report['portableSettingsRestored'], 'cleanup': report['temporaryCleanup'],
                'sourceFixturesUnchanged': report['sourceFixturesUnchanged'], 'writableMediaInsidePortable': report['writableMediaInsidePortable'],
                'temporaryFixturesCleaned': report['temporaryFixturesCleaned']}})
        report['checks'].append({'name': 'all portable WebView processes exited normally',
            'passed': report['browserProcessesExited'], 'detail': sorted(browser_ids)})
        report['checksPassed'] = sum(1 for item in report['checks'] if item['passed'])
        report['checksTotal'] = len(report['checks'])
        report['passed'] = report.get('passed', False) and all(item['passed'] for item in report['checks'])
        EVIDENCE.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
        'checksTotal': report['checksTotal'], 'settingsOpenRequestToVisibleMs': report.get('settingsOpenRequestToVisibleMs'),
        'failure': report.get('failure'), 'evidence': str(EVIDENCE)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
