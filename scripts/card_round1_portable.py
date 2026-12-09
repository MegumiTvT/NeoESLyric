"""Exercise the three fixed card-link commands in this project's portable player."""
from pathlib import Path
import json
import os
import subprocess
import sys
import time
import zipfile

import physical_space_acceptance as physical
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence/card-round1-menu-runtime.json'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
MARKERS = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
SNAPSHOT = """(() => {const diagnostic=window.neoDiagnostics();return {diagnostic,href:location.href};})()"""
MENU_INDEX = {'ensureFullscreenOpen': 4, 'ensureDesktopRomajiOpen': 5, 'ensureDesktopClosed': 6}


def read_events(offset):
    if not LOG.exists():
        return []
    with LOG.open('rb') as stream:
        stream.seek(offset)
        raw = stream.read().decode('utf-8', errors='replace')
    events = []
    for line in raw.splitlines():
        try:
            value = json.loads(line)
            if isinstance(value, dict):
                events.append(value)
        except ValueError:
            pass
    return events


def package_matches():
    installed = PLAYER / 'profile/user-components-x64/foo_neo_eslyric'
    with zipfile.ZipFile(ROOT / 'dist/foo_neo_eslyric.fb2k-component') as package:
        files = [name for name in package.namelist() if name.startswith('x64/') and not name.endswith('/')]
        return bool(files) and all((installed / name.removeprefix('x64/')).read_bytes() == package.read(name) for name in files)


def main():
    checks = []
    report = {'scope': str(PLAYER), 'testMode': 'project portable marker and allowlisted GUID probe', 'checks': checks, 'passed': False}
    process = None
    panel_id = None
    original_settings = None
    original_settings_bytes = None
    test_marker_created = False
    log_offset = LOG.stat().st_size if LOG.exists() else 0
    browser_pids = set()
    cleanup = {'status': 'not-run'}

    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))

    def probe(menu_index=None, host_message=None, native_message=None, query_index=None, script=SNAPSHOT):
        result = physical.probe(script, timeout=12, host_message=host_message,
            menu_command_index=menu_index, native_message=native_message, menu_query_index=query_index)
        if result.get('browserProcessId'):
            browser_pids.add(result['browserProcessId'])
        for view in result.get('views', []):
            if view.get('browserProcessId'):
                browser_pids.add(view['browserProcessId'])
        return result

    def post_desktop_mode(mode):
        return probe(native_message={'type': 'settings', 'value': {'desktopReadingMode': mode}})

    def wait_for(predicate, label, timeout=18):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            last = probe()
            if predicate(last):
                return last
            time.sleep(.15)
        raise AssertionError(label + ': ' + json.dumps(last, ensure_ascii=False)[:3000])

    try:
        if not (PLAYER / 'portable_mode_enabled').is_file():
            raise RuntimeError('project portable marker missing')
        if PLAYER.is_symlink() or getattr(PLAYER, 'is_junction', lambda: False)():
            raise RuntimeError('project portable root must be an ordinary directory')
        if not PLAYER.resolve().is_relative_to(ROOT.resolve()):
            raise RuntimeError('project portable path resolves outside NeoESLyric')
        if any(path.exists() for path in MARKERS):
            raise RuntimeError('portable test markers or probe already exist')
        if not package_matches():
            raise RuntimeError('installed component does not match the current build')
        if SETTINGS.is_symlink() or getattr(SETTINGS, 'is_junction', lambda: False)():
            raise RuntimeError('portable settings path must be an ordinary file')
        original_settings_bytes = SETTINGS.read_bytes()
        original_settings = json.loads(SETTINGS.read_text(encoding='utf-8'))
        if any(value.get('open') for value in original_settings.get('overlayWindows', {}).values()):
            raise RuntimeError('close project portable overlays before command acceptance')
        report['originalDesktopReadingMode'] = original_settings.get('desktopReadingMode', '<missing>')
        (PLAYER / 'neo-test-mode').write_text('fixed main-menu command acceptance\n', encoding='utf-8')
        test_marker_created = True

        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 4
        executable = PLAYER / 'foobar2000.exe'
        process = subprocess.Popen([str(executable)], cwd=PLAYER, startupinfo=startup,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        report['pid'] = process.pid

        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            events = read_events(log_offset)
            ready = next((event for event in events if event.get('event') == 'web_ready' and event.get('viewMode') == 'panel'), None)
            if ready:
                panel_id = ready['panelId']
                break
            if process.poll() is not None:
                raise RuntimeError(f'project portable exited during startup ({process.returncode})')
            time.sleep(.2)
        if not panel_id:
            raise TimeoutError('project portable panel did not become ready')
        report['panelId'] = panel_id
        physical.panel_id = panel_id
        baseline = probe()
        check('portable panel and test seam ready', baseline.get('viewMode') == 'panel' and baseline.get('result', {}).get('diagnostic', {}).get('viewMode') == 'panel')
        check('fullscreen starts closed', not baseline.get('fullscreen', {}).get('isOpen'), baseline.get('fullscreen'))
        before_settings = baseline['result']['diagnostic']['settings']

        # Force an observable starting value through the regular native settings path.
        post_desktop_mode('off')
        baseline = wait_for(lambda value: value['result']['diagnostic']['settings'].get('desktopReadingMode') == 'off', 'desktop mode test setup')
        before_settings = baseline['result']['diagnostic']['settings']
        disk_before = json.loads(SETTINGS.read_text(encoding='utf-8'))

        first_fullscreen = probe(MENU_INDEX['ensureFullscreenOpen'])
        first_fullscreen_state = first_fullscreen['fullscreen']
        first_menu = first_fullscreen['menuCommand']
        check('GUID A executes and checked state reports fullscreen open', first_menu['executed'] and first_menu['checked'] and first_fullscreen_state['isOpen'], first_menu)
        fullscreen_view = next((view for view in first_fullscreen.get('views', []) if view.get('viewMode') == 'fullscreen'), None)
        if fullscreen_view:
            fullscreen_panel_id = fullscreen_view['panelId']
            physical.panel_id = fullscreen_panel_id
        else:
            fullscreen_panel_id = None
        second_fullscreen = probe(MENU_INDEX['ensureFullscreenOpen'])
        second_state = second_fullscreen['fullscreen']
        check('GUID A repeated call keeps the same fullscreen window open', second_fullscreen['menuCommand']['checked'] and second_state['isOpen']
              and second_state['hwnd'] == first_fullscreen_state['hwnd']
              and second_state['createCount'] == first_fullscreen_state['createCount'], second_state)

        opened_desktop = probe(MENU_INDEX['ensureDesktopRomajiOpen'])
        desktop_state = opened_desktop['overlays']['desktop']
        after_settings = opened_desktop['result']['diagnostic']['settings']
        check('GUID B executes and opens desktop lyrics', opened_desktop['menuCommand']['executed'] and desktop_state['isOpen'], desktop_state)
        check('GUID B changes desktop mode to romaji_all', after_settings.get('desktopReadingMode') == 'romaji_all', after_settings.get('desktopReadingMode'))
        preserved = {key: after_settings.get(key) == before_settings.get(key) for key in before_settings
                     if key not in ('desktopReadingMode', 'overlayWindows')}
        check('GUID B preserves all other effective settings', all(preserved.values()), preserved)
        disk_after = json.loads(SETTINGS.read_text(encoding='utf-8'))
        disk_preserved = {key: disk_after.get(key) == disk_before.get(key) for key in disk_before
                          if key not in ('desktopReadingMode', 'overlayWindows')}
        check('GUID B persists only the desktop reading mode change', all(disk_preserved.values())
              and disk_after.get('desktopReadingMode') == 'romaji_all', disk_preserved)
        check('GUID B records only the expected desktop window open state',
              disk_after.get('overlayWindows', {}).get('desktop', {}).get('open') is True
              and disk_after.get('overlayWindows', {}).get('floating') == disk_before.get('overlayWindows', {}).get('floating'),
              disk_after.get('overlayWindows'))
        toggle_open_state = probe(query_index=0)['menuCommand']
        check('existing desktop toggle reports checked while desktop lyrics are open',
              toggle_open_state['queried'] and toggle_open_state['checked'] and (toggle_open_state['flags'] & 2) != 0,
              toggle_open_state)

        desktop_panel_id = desktop_state.get('panelId')
        if not desktop_panel_id:
            desktop_state = wait_for(lambda value: value['overlays']['desktop'].get('panelId'), 'desktop WebView creation')['overlays']['desktop']
            desktop_panel_id = desktop_state['panelId']
        physical.panel_id = desktop_panel_id
        desktop_view = wait_for(lambda value: value['result']['diagnostic'].get('effectiveReadingMode') == 'romaji_all', 'desktop WebView romaji update')
        check('desktop WebView immediately displays romaji mode', desktop_view['result']['diagnostic']['effectiveReadingMode'] == 'romaji_all', desktop_view['result']['diagnostic'])

        physical.panel_id = fullscreen_panel_id or panel_id
        repeated_desktop = probe(MENU_INDEX['ensureDesktopRomajiOpen'])
        repeated_state = repeated_desktop['overlays']['desktop']
        check('GUID B repeated call retains the same desktop window and view', repeated_state['isOpen']
              and repeated_state['hwnd'] == desktop_state['hwnd'] and repeated_state.get('panelId') == desktop_panel_id, repeated_state)

        first_close = probe(MENU_INDEX['ensureDesktopClosed'])
        closed = wait_for(lambda value: not value['overlays']['desktop']['isOpen'], 'GUID C closes desktop lyrics')
        check('GUID C closes an open desktop window', first_close['menuCommand']['executed'] and not closed['overlays']['desktop']['isOpen'])
        repeated_close = probe(MENU_INDEX['ensureDesktopClosed'])
        check('GUID C repeated call remains closed', repeated_close['menuCommand']['executed'] and not repeated_close['overlays']['desktop']['isOpen'])
        toggle_closed_state = probe(query_index=0)['menuCommand']
        check('existing desktop toggle clears checked state after close',
              toggle_closed_state['queried'] and not toggle_closed_state['checked'] and (toggle_closed_state['flags'] & 2) == 0,
              toggle_closed_state)

        original_mode = original_settings.get('desktopReadingMode', None)
        valid_modes = ('romaji_all', 'furigana_kanji', 'off')
        expected_effective_mode = original_mode if original_mode in valid_modes else 'romaji_all'
        physical.panel_id = panel_id
        post_desktop_mode(original_mode)
        wait_for(lambda value: value['result']['diagnostic']['settings'].get('desktopReadingMode') == expected_effective_mode,
                 'restore project portable desktop mode')
        restored_on_disk = json.loads(SETTINGS.read_text(encoding='utf-8'))
        mode_restored = restored_on_disk.get('desktopReadingMode') == original_settings.get('desktopReadingMode')
        other_settings_restored = all(restored_on_disk.get(key) == value for key, value in original_settings.items()
                                      if key != 'desktopReadingMode')
        report['settingsRestoredBeforeExit'] = mode_restored and other_settings_restored
        check('project portable settings values restored before shutdown', report['settingsRestoredBeforeExit'],
              {'desktopMode': mode_restored, 'otherOriginalKeys': other_settings_restored})

        probe(script="(() => {window.chrome.webview.postMessage({type:'exit_fullscreen'});return true;})()")
        physical.panel_id = panel_id
        hidden = wait_for(lambda value: not value['fullscreen']['isOpen'], 'close fullscreen test window')
        check('fullscreen test window closed and retained one warmed instance', not hidden['fullscreen']['isOpen'] and hidden['fullscreen']['isResident'])
        report['passed'] = all(item['passed'] for item in checks)
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
    finally:
        if process is not None and process.poll() is None and panel_id and original_settings is not None:
            try:
                physical.panel_id = locals().get('fullscreen_panel_id') or panel_id
                probe(menu_index=MENU_INDEX['ensureDesktopClosed'])
                post_desktop_mode(original_settings.get('desktopReadingMode', None))
                probe(script="(() => {window.chrome.webview.postMessage({type:'exit_fullscreen'});return true;})()")
            except Exception as error:
                report['inProcessRestoreError'] = f'{type(error).__name__}: {error}'
        if process is not None:
            try:
                subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            except Exception as error:
                report['exitError'] = f'{type(error).__name__}: {error}'
            player_stopped = await_exit(process.pid, 20)
            player_exited = player_stopped and process.poll() == 0
        else:
            player_stopped = test_marker_created
            player_exited = test_marker_created
        browsers_exited = all(await_exit(pid, 15) for pid in browser_pids)
        report['normalExit'] = player_exited
        report['browserProcessesExited'] = browsers_exited
        if player_stopped and browsers_exited and original_settings_bytes is not None:
            SETTINGS.write_bytes(original_settings_bytes)
            report['profileSettingsRestoredExactly'] = SETTINGS.read_bytes() == original_settings_bytes
        else:
            report['profileSettingsRestoredExactly'] = False
        markers_to_clean = [path for path in MARKERS if path.exists()]
        if player_stopped and browsers_exited and markers_to_clean:
            cleaned = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *map(str, markers_to_clean),
                '--reason', '清理固定主菜单命令验收使用的项目便携测试标记与探针'],
                cwd=ROOT.parents[1], capture_output=True, text=True, encoding='utf-8', timeout=30)
            cleanup = {'exitCode': cleaned.returncode, 'output': cleaned.stdout[-1000:], 'error': cleaned.stderr[-500:]}
        else:
            cleanup = {'exitCode': None, 'reason': 'Preserved test markers because player/browser did not exit normally'}
        report['markerCleanup'] = cleanup
        report['checksPassed'] = sum(item['passed'] for item in checks)
        report['checksTotal'] = len(checks)
        report['passed'] = report.get('passed', False) and player_exited and browsers_exited and report['profileSettingsRestoredExactly'] and cleanup.get('exitCode') == 0
        EVIDENCE.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
        'checksTotal': report['checksTotal'], 'failure': report.get('failure'), 'evidence': str(EVIDENCE)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
