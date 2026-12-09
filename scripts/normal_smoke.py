"""Normal portable DUI smoke test with the test seam disabled; no keyboard/mouse input.

Starts only this project's portable executable with SW_SHOWNOACTIVATE, reads only
the appended diagnostics range, and closes normally through the player's /exit.
It preserves the diagnostic log and never forces a process to terminate.
"""
from pathlib import Path
import argparse
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import shutil
import subprocess
import sys
import time
import zipfile

from portable_acceptance import windows
from portable_process_guard import (
    PORTABLE_EXE, player_processes, portable_player_processes,
    primary_player_processes, require_portable_pid, unresolved_player_processes,
    verified_windows,
)
from stage2b_portable import await_exit
import physical_space_acceptance as physical

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
OUTPUT = ROOT / 'evidence/fix-panel-bg-normal-smoke.json'
FIXTURE_COPY = PLAYER / 'normal-smoke-fixtures'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
WM_CLOSE = 0x0010
physical.U.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
physical.U.PostMessageW.restype = W.BOOL


def is_link(path):
    return path.is_symlink() or getattr(path, 'is_junction', lambda: False)()


def fixture_hashes(paths):
    return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in paths}


def incremental_events(offset):
    if not LOG.exists():
        return []
    with LOG.open('rb') as stream:
        stream.seek(offset)
        text = stream.read().decode('utf-8', errors='replace')
    result = []
    for line in text.splitlines():
        try:
            value = json.loads(line)
            if isinstance(value, dict):
                result.append(value)
        except ValueError:
            pass  # A writer can still be appending the final JSONL record.
    return result


def package_matches():
    installed = PLAYER / 'profile/user-components-x64/foo_neo_eslyric'
    with zipfile.ZipFile(ROOT / 'dist/foo_neo_eslyric.fb2k-component') as package:
        names = [name for name in package.namelist() if name.startswith('x64/') and not name.endswith('/')]
        return len(names), all((installed / name.removeprefix('x64/')).read_bytes() == package.read(name) for name in names)


def request_portable_close(process):
    require_portable_pid(process.pid)
    owned = verified_windows(process.pid, windows)
    visible = [item for item in owned if item['visible'] and item['class'] not in ('#32768',)]
    roots = [item for item in visible if 'foobar2000' in item['title'].lower()]
    if not roots:
        roots = [item for item in visible if item['class'] != 'NeoESLyricFullscreen']
    if roots:
        for item in roots:
            require_portable_pid(process.pid)
            pid = item['pid']
            if pid != process.pid or not physical.U.PostMessageW(item['hwnd'], WM_CLOSE, 0, 0):
                raise RuntimeError('Could not close a visible window owned by the verified portable PID')
        return {'method': 'WM_CLOSE', 'hwnds': [item['hwnd'] for item in roots]}

    processes = player_processes()
    if primary_player_processes(processes) or unresolved_player_processes(processes):
        raise RuntimeError('Skipped executable /exit because the main player is running or a player path is unresolved')
    require_portable_pid(process.pid)
    result = subprocess.run([str(PORTABLE_EXE), '/exit'], cwd=PLAYER,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    if result.returncode != 0:
        raise RuntimeError(f'Portable /exit returned {result.returncode}')
    return {'method': 'portable executable /exit', 'exitCode': result.returncode}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', default='fix-panel-bg-normal-smoke.json')
    args = parser.parse_args()
    if Path(args.report).name != args.report or not args.report.endswith('.json'):
        raise RuntimeError('Smoke report must be one JSON filename inside project evidence')
    output = ROOT / 'evidence' / args.report
    markers = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]
    if any(marker.exists() for marker in markers):
        raise RuntimeError('Remove the existing portable test switch/probe using safe_clean before normal smoke')
    if not (PLAYER / 'portable_mode_enabled').exists():
        raise RuntimeError('Expected original portable-player marker is missing')
    processes_before = player_processes()
    main_before = primary_player_processes(processes_before)
    portable_before = portable_player_processes(processes_before)
    unresolved_before = unresolved_player_processes(processes_before)
    if main_before or portable_before or unresolved_before:
        raise RuntimeError('Portable smoke stopped before launch; '
                           f'main={main_before}, portable={portable_before}, unresolved={unresolved_before}')
    settings = json.loads((PLAYER / 'profile/neo_eslyric/settings.json').read_text(encoding='utf-8'))
    if any(value.get('open') for value in settings.get('overlayWindows', {}).values()):
        raise RuntimeError('Close the project overlays before the no-unexpected-restore smoke test')
    offset = LOG.stat().st_size if LOG.exists() else 0
    manifest = json.loads((ROOT / 'tests/fixtures/stage1b/manifest.json').read_text(encoding='utf-8'))
    fixture = Path(manifest['fixtures'][0]['path'])
    if not fixture.resolve().is_relative_to(ROOT / 'tests/fixtures'):
        raise RuntimeError('Smoke fixture must remain project-owned')
    if is_link(PLAYER) or FIXTURE_COPY.exists() or is_link(FIXTURE_COPY):
        raise RuntimeError('Preserve and inspect the existing portable smoke fixture directory/link')
    for path in (fixture, fixture.parent):
        if is_link(path):
            raise RuntimeError('Smoke source fixtures must be ordinary project-owned files')
    source_files = sorted(path for path in fixture.parent.iterdir() if path.stem == fixture.stem)
    if not source_files or any(is_link(path) or not path.is_file() for path in source_files):
        raise RuntimeError('Smoke audio and same-name sidecars must be ordinary files')
    source_hashes = fixture_hashes(source_files)
    FIXTURE_COPY.mkdir()
    for path in source_files:
        shutil.copy2(path, FIXTURE_COPY / path.name)
    copy_matches = fixture_hashes([FIXTURE_COPY / path.name for path in source_files]) == source_hashes
    if not copy_matches:
        raise RuntimeError('Portable smoke fixture copies differ from project sources')
    playback_fixture = FIXTURE_COPY / fixture.name
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 4  # SW_SHOWNOACTIVATE; do not take the user's foreground.
    executable = PLAYER / 'foobar2000.exe'
    process = None
    report = {'scope': str(PLAYER), 'diagnosticsStartBytes': offset,
              'playbackFixture': str(playback_fixture), 'sourceFixtureHashes': source_hashes,
              'fixtureCopiesMatch': copy_matches,
              'startupShowCommand': 'SW_SHOWNOACTIVATE', 'testInputSent': False, 'passed': False}
    events = []
    browser_pids = set()
    known_windows = []
    close_request = None
    try:
        process = subprocess.Popen([str(executable), str(playback_fixture)], cwd=PLAYER,
            startupinfo=startup, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        report['pid'] = process.pid
        report['verifiedExecutable'] = str(require_portable_pid(process.pid))
        report['playerProcessesBefore'] = processes_before
        report['preexistingPortableProcesses'] = portable_before
        deadline = time.monotonic() + 30
        panel_ready = False
        warm_ready = False
        visible_main_ready = False
        while time.monotonic() < deadline:
            require_portable_pid(process.pid)
            if process.poll() is not None:
                raise RuntimeError(f'Portable player exited during startup ({process.returncode})')
            events = incremental_events(offset)
            browser_pids.update(event['browserProcessId'] for event in events if event.get('browserProcessId'))
            panel_ready = any(event.get('event') == 'frontend' and event.get('detailEvent') == 'worker_ready'
                              and event.get('lineCount') == 5 for event in events)
            warm_ready = any(event.get('event') == 'first_paint_ready' and event.get('viewMode') == 'fullscreen'
                             and event.get('hostVisible') is False
                             and event.get('controllerVisible') is True for event in events)
            known_windows = verified_windows(process.pid, windows)
            visible_main_ready = any(item['visible'] and item['class'] not in ('#32768',)
                                     for item in known_windows)
            if panel_ready and warm_ready and visible_main_ready:
                time.sleep(1.5)
                break
            time.sleep(.15)
        require_portable_pid(process.pid)
        known_windows = verified_windows(process.pid, windows)
        if not known_windows:
            raise RuntimeError('The launched portable player has no verifiable window')
        if not (panel_ready and warm_ready and visible_main_ready):
            raise TimeoutError('Portable readiness timed out; '
                               f'pid={process.pid}, image={require_portable_pid(process.pid)}, '
                               f'panelReady={panel_ready}, warmReady={warm_ready}, '
                               f'visibleMainReady={visible_main_ready}, ownedWindows={known_windows}')
        for item in known_windows:
            physical.validate_panel(item['hwnd'])
        report['windowReadiness'] = {'pid': process.pid, 'image': str(require_portable_pid(process.pid)),
                                     'ownedVisibleWindows': [item for item in known_windows if item['visible']]}
        events = incremental_events(offset)
        environment_events = [event for event in events if event.get('event') == 'environment']
        errors = [event for event in events if 'error' in event.get('event', '').lower()
                  or 'failed' in event.get('event', '').lower()
                  or (event.get('event') == 'frontend' and event.get('detailEvent') in ('error', 'worker_error'))]
        warm_windows = [item for item in known_windows if item['class'] == 'NeoESLyricFullscreen']
        warm_events = [event for event in events if event.get('event') == 'fullscreen_prewarmed']
        ready_views = [event for event in events if event.get('event') == 'web_ready'
                       and event.get('viewMode') in ('panel', 'fullscreen')]
        checks = {
            'testSeamDisabled': all(not marker.exists() for marker in markers),
            'normalDuiWebReady': any(event.get('event') == 'web_ready' and event.get('viewMode') == 'panel' for event in events),
            'oneEnvironment': len(environment_events) == 1 and environment_events[0].get('hr') == 0,
            'virtualHostReady': any(event.get('event') == 'virtual_host' and event.get('hr') == 0 and event.get('host') == 'https://neoeslyric.local/' for event in events)
                and any(event.get('event') == 'frontend' and event.get('detailEvent') == 'page_ready' and event.get('origin') == 'https://neoeslyric.local' for event in events),
            'realWorkerReady': any(event.get('event') == 'frontend' and event.get('detailEvent') == 'worker_ready' and event.get('lineCount') == 5 for event in events),
            'noInitializationErrors': not errors,
            'noTestScratchbox': not any(event.get('event') == 'test_dui_scratchbox' for event in events),
            'fullscreenPrewarmedHidden': len(warm_windows) == 1 and not warm_windows[0]['visible']
                and len(warm_events) == 1 and warm_events[0].get('hidden') is True
                and any(event.get('event') == 'first_paint_ready' and event.get('viewMode') == 'fullscreen'
                        and event.get('controllerVisible') is True for event in events),
            'prewarmSharesEnvironment': any(event.get('viewMode') == 'panel' for event in ready_views)
                and any(event.get('viewMode') == 'fullscreen' for event in ready_views)
                and len({event.get('environmentIdentity') for event in ready_views}) == 1
                and len({event.get('browserProcessId') for event in ready_views}) == 1
                and all(event.get('environmentIdentity') and event.get('browserProcessId') for event in ready_views),
            'noUnexpectedOverlay': not any(event.get('event') in ('overlay_opened', 'fullscreen_opened', 'overlay_restore_error') or event.get('event') == 'web_ready' and event.get('viewMode') in ('desktop', 'floating') for event in events),
        }
        report.update(checks=checks, events=events, errors=errors, browserPids=sorted(browser_pids))
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
    finally:
        if process is not None:
            try:
                close_request = request_portable_close(process)
                report['closeRequest'] = close_request
            except Exception as error:
                report['closeRequestFailure'] = f'{type(error).__name__}: {error}'
            normal_exit = await_exit(process.pid, 20)
            process.poll()
        else:
            normal_exit = False
        browsers_exited = all(await_exit(pid, 20) for pid in browser_pids)
        count, match = package_matches()
        after_hashes = fixture_hashes(source_files)
        report['sourceFixtureHashesAfter'] = after_hashes
        cleanup = {'exitCode': None, 'reason': 'Preserved because the portable player did not exit normally'}
        if (process is None or normal_exit and process.returncode == 0) and browsers_exited:
            cleaned = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), str(FIXTURE_COPY),
                '--reason', '清理正常启动冒烟的隔离便携音频与旁挂副本'], cwd=ROOT.parents[1],
                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=30)
            cleanup = {'exitCode': cleaned.returncode, 'output': cleaned.stdout[-1500:], 'error': cleaned.stderr[-500:]}
        report['temporaryFixtureCleanup'] = cleanup
        checks = report.setdefault('checks', {})
        checks.update(normalExit=normal_exit and process is not None and process.returncode == 0, browserExited=browsers_exited,
                      lyricWindowsGone=all(not physical.U.IsWindow(item['hwnd']) for item in known_windows),
                      finalPackageBytesMatch=match, noProbeRecreated=all(not marker.exists() for marker in markers),
                      writableMediaInsidePortable=copy_matches and playback_fixture.resolve().is_relative_to(PLAYER.resolve()),
                      sourceFixturesUnchanged=after_hashes == source_hashes,
                      temporaryFixtureCopyCleaned=cleanup['exitCode'] == 0 and not FIXTURE_COPY.exists() and not is_link(FIXTURE_COPY))
        try:
            processes_after = player_processes()
            main_after = primary_player_processes(processes_after)
            unresolved_after = unresolved_player_processes(processes_after)
            report['playerProcessesAfter'] = processes_after
            checks['mainPlayerPathAndPidUnchanged'] = not main_after and not unresolved_after
        except Exception as error:
            report['processSnapshotFailure'] = f'{type(error).__name__}: {error}'
            checks['mainPlayerPathAndPidUnchanged'] = False
        report.update(exitCode=process.returncode if process is not None else None, packageFilesVerified=count,
                      checksPassed=sum(checks.values()), checksTotal=len(checks))
        report['passed'] = not report.get('failure') and all(checks.values())
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
                      'checksTotal': report['checksTotal'], 'failure': report.get('failure'), 'evidence': str(output)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
