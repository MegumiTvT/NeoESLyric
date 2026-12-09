"""Stage 2D-2 real-player acceptance. Every media write targets a portable test copy."""
from pathlib import Path
import ctypes
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import uuid

import physical_space_acceptance as physical
import stage2_polish_portable as player_test
from portable_acceptance import windows
from stage2b_portable import await_exit
from stage2d2_fixtures import create, read_flac

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
WORK = PLAYER / 'stage2d2-fixtures'
SOURCE = ROOT / 'tests/fixtures/stage2d2'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
BACKUPS = PLAYER / 'profile/neo_eslyric/tag_backups'
EVIDENCE = ROOT / 'evidence/stage2d2-portable.json'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
MARKERS = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]


def sha256(path): return hashlib.sha256(path.read_bytes()).hexdigest()


def is_owned_portable_process(process):
    if process is None or process.poll() is not None: return False
    handle = physical.K.OpenProcess(0x1000, False, process.pid)
    if not handle: return False
    try:
        name = ctypes.create_unicode_buffer(32768); size = physical.W.DWORD(len(name))
        return bool(physical.K.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(size))) and Path(name.value).resolve() == (PLAYER / 'foobar2000.exe').resolve()
    finally:
        physical.K.CloseHandle(handle)


def portable_window_running():
    for item in windows():
        if 'foobar2000' not in item['title'].lower(): continue
        try:
            physical.validate_panel(item['hwnd'])
            return True
        except RuntimeError:
            pass  # A different player's window is outside this test's scope.
    return False


def read_events(offset):
    if not LOG.exists(): return []
    with LOG.open('rb') as stream:
        stream.seek(offset); data = stream.read().decode('utf-8', errors='replace')
    result = []
    for line in data.splitlines():
        try:
            item = json.loads(line)
            if isinstance(item, dict): result.append(item)
        except ValueError: pass
    return result


def log_position(): return LOG.stat().st_size if LOG.exists() else 0


def probe(script='true', message=None, timeout=10):
    if message is None: return physical.probe(script, timeout=timeout)
    identity = uuid.uuid4().hex
    physical.write_probe({'id': identity, 'panelId': physical.panel_id,
      'script': script, 'message': message})
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            result = json.loads((PLAYER / 'neo-probe-result.json').read_text(encoding='utf-8'))
            if result.get('id') == identity:
                if result.get('hr') != 0: raise AssertionError('Native probe failed: ' + str(result.get('hr')))
                return result
        except (ValueError, OSError): pass
        time.sleep(.08)
    raise TimeoutError('Portable native message timed out')


def state():
    response = probe("({d:neoDiagnostics(),title:document.querySelector('#track-title').textContent,dialog:document.querySelector('#metadata-dialog').open,status:document.querySelector('#metadata-status').textContent,candidates:[...document.querySelectorAll('.metadata-candidate')].map(x=>({id:x.dataset.candidateId,fields:[...x.querySelectorAll('input[type=checkbox]')].map(i=>({value:i.value,checked:i.checked})),confirm:!!x.querySelector('.metadata-confirm')})),notice:document.querySelector('#notice').textContent})")
    return {**response, **response['result']}


def wait_for(predicate, label, timeout=20):
    deadline = time.monotonic() + timeout; last = None
    while time.monotonic() < deadline:
        last = state()
        if predicate(last): return last
        time.sleep(.12)
    raise AssertionError(label + ': ' + json.dumps(last, ensure_ascii=False)[-2000:])


def await_event(offset, name, status=None, timeout=20):
    deadline = time.monotonic() + timeout; last = []
    while time.monotonic() < deadline:
        last = read_events(offset)
        for event in last:
            if event.get('event') == name and event.get('result', {}).get('status') == 'error' and status != 'error':
                raise AssertionError(name + ': ' + json.dumps(event['result'], ensure_ascii=False))
            if event.get('event') == name and (status is None or event.get('result', {}).get('status') == status): return event
        time.sleep(.1)
    raise AssertionError(f'{name} status={status} not received: ' + json.dumps(last[-10:], ensure_ascii=False))


def play(path, expected_title):
    probe("(() => {const d=document.querySelector('#metadata-dialog');if(d.open)d.close();return true})()")
    resolved = path.resolve()
    if not resolved.is_relative_to(WORK.resolve()): raise RuntimeError('All writable test media must be inside portable fixture directory')
    subprocess.run([str(PLAYER / 'foobar2000.exe'), '/immediate', str(resolved)], cwd=PLAYER,
      check=True, timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return wait_for(lambda current: current['title'] == expected_title and current['d'].get('trackId'), 'native media loaded: ' + path.name)


def injection(current, candidate_id, title=None, artist='Replacement Artist', album='Completed Album', auto=False):
    return {'type': 'test_metadata_candidate', 'auto': auto, 'candidate': {'id': candidate_id,
      'title': title or current['title'], 'artist': artist, 'album': album,
      'raw': '[00:00.00]Stage 2D-2 isolated lyric\n[00:03.00]Second test line',
      'coverPath': str(WORK / 'candidate-cover.jpg'), 'durationMs': 24000}}


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (PLAYER / 'portable_mode_enabled').is_file(): raise RuntimeError('Project portable marker missing')
    if WORK.exists(): raise RuntimeError('Existing Stage 2D-2 portable fixture directory must be inspected/preserved')
    if any(path.exists() for path in MARKERS): raise RuntimeError('Existing portable probes must be preserved')
    if portable_window_running(): raise RuntimeError('The project portable foobar2000 window is already running')
    original_sources = create(SOURCE)
    if WORK.is_symlink() or SOURCE.is_symlink(): raise RuntimeError('Fixture paths must be project-owned real directories')
    original_settings = SETTINGS.read_bytes(); process = None; offset = log_position()
    report = {'scope': str(PLAYER), 'writableMediaScope': str(WORK), 'sourceFixtures': original_sources,
              'primaryPlayerTouched': False, 'checks': [], 'passed': False}
    created_backups = set()
    original_backups = {path.name: sha256(path) for path in BACKUPS.glob('*.json')} if BACKUPS.exists() else {}
    latest_path = BACKUPS / 'latest.json'
    original_latest = latest_path.read_bytes() if latest_path.exists() else None
    report['originalBackupHashes'] = original_backups
    report['originalLatestWasPresent'] = original_latest is not None

    def check(name, passed, detail=None):
        report['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
        if not passed: raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False, default=str))

    def finish_write(write_offset, media_path, expected_mode):
        event = await_event(write_offset, 'metadata_tag_write', 'written'); result = event['result']
        snap_event = next((item for item in read_events(write_offset) if item.get('event') == 'metadata_snapshot_prepared'), None)
        snapshot_path = Path(result.get('snapshotPath') or (snap_event or {}).get('snapshotPath', ''))
        check('snapshot was durably prepared before ' + media_path.name + ' mutation',
          snap_event is not None and snapshot_path.is_file() and snapshot_path.resolve().is_relative_to(BACKUPS.resolve()) and
          read_events(write_offset).index(snap_event) < read_events(write_offset).index(event), {'result': result, 'snapshot': str(snapshot_path)})
        check('safe writer chose ' + expected_mode + ' for ' + media_path.name, result.get('mode') == expected_mode, result)
        created_backups.add(snapshot_path)
        return result, json.loads(snapshot_path.read_text(encoding='utf-8'))

    def undo(write_path, expected=None):
        undo_offset = log_position(); probe(message={'type': 'undo_metadata'}); event = await_event(undo_offset, 'metadata_undo', 'restored')
        if expected is not None:
            restored = read_flac(write_path)
            check('undo restores every original tag, front cover and audio frame for ' + write_path.name,
              all(restored[key] == expected[key] for key in ('tags', 'pictures', 'audioSha256')), {'expected': expected, 'actual': restored, 'result': event['result']})
        return event['result']

    try:
        shutil.copytree(SOURCE, WORK)
        settings = json.loads(original_settings.decode('utf-8')); settings['sources'] = {key: False for key in ('netease','qqmusic','kugou','lrclib')}
        settings['autoCompleteMissingInfo'] = True
        for name in ('autoCompleteArtist', 'autoCompleteAlbum', 'autoCompleteCover', 'autoCompleteLyrics'): settings[name] = True
        for state_value in settings.get('overlayWindows', {}).values(): state_value['open'] = False
        SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
        (PLAYER / 'neo-test-mode').write_text('Stage 2D-2 isolated portable acceptance\n', encoding='utf-8')
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe'), str(WORK / 'incomplete.flac')], cwd=PLAYER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        initial = player_test.wait(lambda value: any(view.get('viewMode') == 'panel' and view.get('ready') for view in value.get('views', [])), 'portable panel ready', timeout=35)
        panel = next(view for view in initial['views'] if view.get('viewMode') == 'panel' and view.get('ready'))
        physical.panel_id = panel['panelId']; physical.validate_panel(panel['panelHwnd'])
        current = wait_for(lambda value: value['title'] == 'NeoESLyric Tag Incomplete', 'synthetic FLAC decoded and title loaded')
        check('tested panel belongs only to project portable executable', True, {'pid': process.pid, 'panelId': panel['panelId'], 'media': str(WORK / 'incomplete.flac')})
        check('native FLAC decoder accepts synthetic 24-second lossless test copy', current['host'].get('durationMs', 0) >= 23900, current['host'])

        # High-confidence path uses real native matching and auto-write, with an existing ARTIST and custom multivalue fields.
        target = WORK / 'incomplete.flac'; before = read_flac(target); write_offset = log_position()
        probe(message=injection(current, 'high-embedded', artist='Preserved Artist', auto=True))
        result, snapshot = finish_write(write_offset, target, 'embedded'); after = read_flac(target)
        check('high confidence auto-fill preserves all nonempty tags and the lossless audio frames',
          all(after['tags'].get(key) == values for key, values in before['tags'].items()) and after['audioSha256'] == before['audioSha256'] and
          after['tags'].get('ALBUM') == ['Completed Album'] and bool(after['tags'].get('LYRICS')) and bool(after['pictures']), {'before': before, 'after': after, 'writtenFields': result.get('fields')})
        toast = wait_for(lambda value: '补' in value['notice'], 'auto-fill toast')
        check('automatic completion provides a visible one-click undo action', probe("!!document.querySelector('#notice .toast-undo')")['result'], toast['notice'])
        latest_before = (BACKUPS / 'latest.json').read_bytes()
        noop_offset = log_position(); current = state()
        probe(message=injection(current, 'high-noop', artist='Preserved Artist', auto=True))
        noop = await_event(noop_offset, 'metadata_tag_write', 'noop')
        check('a no-op on a completed track keeps the previous usable undo operation',
          (BACKUPS / 'latest.json').read_bytes() == latest_before and read_flac(target) == after, noop['result'])
        undo(target, before)

        # Existing embedded lyrics/front cover must stay byte-identical when a different payload is offered.
        target = WORK / 'preserved.flac'; current = play(target, 'NeoESLyric Preserve Existing'); before = read_flac(target); write_offset = log_position()
        check('existing cover fixture is distinct from the offered replacement image', bool(before['pictures']) and before['pictures'][0] != sha256(WORK / 'candidate-cover.jpg'), {'existing': before['pictures'], 'offered': sha256(WORK / 'candidate-cover.jpg')})
        probe(message=injection(current, 'preserve-existing', artist='Preserved Artist', auto=True))
        result, _ = finish_write(write_offset, target, 'embedded'); after = read_flac(target)
        check('existing artist, lyrics and embedded front cover remain unchanged',
          after['tags'].get('ARTIST') == before['tags']['ARTIST'] and after['tags'].get('LYRICS') == before['tags']['LYRICS'] and
          after['pictures'] == before['pictures'] and after['audioSha256'] == before['audioSha256'], {'before': before, 'after': after, 'result': result})
        undo(target, before)

        # Low confidence must show the actual confirmation UI and stay read-only until the checked fields are submitted.
        target = WORK / 'low.flac'; current = play(target, 'NeoESLyric Low Confidence'); before = read_flac(target); write_offset = log_position()
        probe(message=injection(current, 'low-confirm', title='Completely unrelated candidate', auto=False))
        low = wait_for(lambda value: value['dialog'] and any(item['id'] == 'low-confirm' and item['confirm'] for item in value['candidates']), 'low-confidence confirmation dialog')
        check('low confidence candidate never writes before explicit confirmation', read_flac(target) == before and not any(item.get('event') == 'metadata_tag_write' for item in read_events(write_offset)), low['candidates'])
        glass = probe("({filter:getComputedStyle(document.querySelector('#metadata-dialog')).backdropFilter,border:getComputedStyle(document.querySelector('#metadata-dialog')).borderTopColor})")['result']
        check('candidate confirmation keeps the Polish 3C liquid-glass surface', 'blur(28px)' in glass['filter'] and ('saturate(1.8)' in glass['filter'] or 'saturate(180%)' in glass['filter']) and '255' in glass['border'], glass)
        probe("(() => {const card=document.querySelector('.metadata-candidate[data-candidate-id=\"low-confirm\"]');for(const field of card.querySelectorAll('input[type=checkbox]')){field.checked=field.value==='album';field.dispatchEvent(new Event('change',{bubbles:true}));}card.querySelector('.metadata-confirm').click();return true})()")
        result, _ = finish_write(write_offset, target, 'embedded'); after = read_flac(target)
        check('low-confidence confirmation writes only the checked album field', after['tags'] == {**before['tags'], 'ALBUM': ['Completed Album']} and after['pictures'] == before['pictures'] and after['audioSha256'] == before['audioSha256'], {'after': after, 'result': result})
        undo(target, before)
        probe("document.querySelector('#metadata-dialog').close()")

        # WAV, CUE and a read-only FLAC are always sidecar/cache operations, with exact source-byte preservation.
        for filename, title in [('fallback.wav', 'fallback'), ('fallback.cue', 'NeoESLyric CUE Fallback'), ('readonly.flac', 'NeoESLyric Readonly Fallback')]:
            case = WORK / filename.replace('.', '-'); case.mkdir(exist_ok=True)
            target = case / filename; shutil.copy2(WORK / filename, target)
            if filename.endswith('.cue'): shutil.copy2(WORK / 'fallback.wav', case / 'fallback.wav')
            tracked = [path for path in case.iterdir() if path.is_file()]; hashes = {str(path): sha256(path) for path in tracked}
            if filename.startswith('readonly'): ctypes.windll.kernel32.SetFileAttributesW(str(target), 1)
            current = play(target, title); write_offset = log_position()
            probe(message=injection(current, 'sidecar-' + filename, title=current['title'], auto=True))
            result, snapshot = finish_write(write_offset, target, 'sidecar')
            generated = [Path(item['path']) for item in snapshot.get('files', []) if Path(item['path']).exists() and not item.get('existed')]
            check(filename + ' fallback keeps media bytes exact and writes usable sidecar/cache files',
              all(sha256(Path(path)) == value for path, value in hashes.items()) and any(path.suffix in ('.lrc','.yrc','.qrc','.krc') for path in generated) and any(path.name.startswith('cover.') for path in generated) and any(path.name.endswith('.neo-metadata.json') for path in generated),
              {'generated': [str(path) for path in generated], 'result': result})
            if filename == 'fallback.wav':
                lyric = next(path for path in generated if path.suffix in ('.lrc','.yrc','.qrc','.krc'))
                original_sidecars = {path: path.read_bytes() for path in generated}
                lyric.write_bytes(original_sidecars[lyric] + b'\nExternal edit after completion')
                conflict_offset = log_position(); probe(message={'type': 'undo_metadata'})
                conflict = await_event(conflict_offset, 'metadata_undo', 'error')
                check('rollback refuses a later sidecar edit before restoring any file',
                  lyric.read_bytes().endswith(b'External edit after completion') and
                  all(path.exists() and (path == lyric or path.read_bytes() == value) for path, value in original_sidecars.items()) and
                  all(sha256(Path(path)) == value for path, value in hashes.items()), conflict['result'])
                lyric.write_bytes(original_sidecars[lyric])  # restore this test's simulated external edit, then exercise successful undo
            undo(target)
            check(filename + ' undo removes created sidecars and preserves original media bytes', not any(path.exists() for path in generated) and all(sha256(Path(path)) == value for path, value in hashes.items()), {'generated': [str(path) for path in generated]})
            if filename.startswith('readonly'): ctypes.windll.kernel32.SetFileAttributesW(str(target), 128)

        # Keep 3C resident prewarm visible in the final native build.
        warm = wait_for(lambda value: value.get('settingsWindow', {}).get('isResident'), 'settings resident prewarm retained')
        settings_window = warm['settingsWindow']
        check('Polish 3C settings prewarm and captionless composition stay intact', settings_window.get('isResident') and not settings_window.get('isOpen') and settings_window.get('hasCaption') is False and settings_window.get('panel', {}).get('cursorChangedRegistered') is True, settings_window)
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            if process.poll() is None:
                report['exitProcessOwnershipVerified'] = is_owned_portable_process(process)
                if report['exitProcessOwnershipVerified']:
                    try:
                        requested = subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER, timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                        report['exitCommandCode'] = requested.returncode
                    except Exception as error:
                        report['exitError'] = f'{type(error).__name__}: {error}'
                else:
                    report['exitError'] = 'Live process could not be verified as this run\'s portable executable; no exit command sent'
                try: process.wait(timeout=20)
                except Exception as error: report['exitWaitError'] = f'{type(error).__name__}: {error}'
        report['playerExitedNormally'] = process is not None and process.poll() == 0
        report['sourceFixtureHashesAfter'] = {name: sha256(SOURCE / name) for name in original_sources}
        report['sourceFixturesUnchanged'] = report['sourceFixtureHashesAfter'] == original_sources
        browser_ids = {event.get('browserProcessId') for event in read_events(offset) if event.get('browserProcessId')}
        report['browserProcessesExited'] = all(await_exit(int(pid), 15) for pid in browser_ids)
        if report['playerExitedNormally'] and report['browserProcessesExited']:
            if SETTINGS.exists() and SETTINGS.read_bytes() != original_settings: SETTINGS.write_bytes(original_settings)
        report['portableSettingsRestored'] = SETTINGS.exists() and SETTINGS.read_bytes() == original_settings
        # A write can fail before finish_write returns, so retain every snapshot explicitly
        # attributed to this run's appended native events, never an unrecognized backup.
        for event in read_events(offset):
            if event.get('event') == 'metadata_snapshot_prepared' and event.get('snapshotPath'):
                path = Path(event['snapshotPath'])
                if path.resolve().parent == BACKUPS.resolve() and path.name not in original_backups:
                    created_backups.add(path)
        snapshots = []; capture_errors = []
        for path in sorted(created_backups):
            try:
                data = json.loads(path.read_text(encoding='utf-8'))
                if not Path(data['path']).resolve().is_relative_to(WORK.resolve()):
                    raise RuntimeError('Snapshot media is outside this test copy')
                mutated = bool(data.get('writes')) or bool(data.get('coverWritten')) or bool(data.get('metadataAttempted')) or any(entry.get('applied') for entry in data.get('files', []))
                snapshots.append({'path': str(path), 'sha256': sha256(path), 'requiresRollback': mutated, 'content': data})
            except Exception as error:
                capture_errors.append({'path': str(path), 'error': f'{type(error).__name__}: {error}'})
        report['createdBackupSnapshots'] = [str(path) for path in sorted(created_backups)]
        report['backupSnapshotEvidence'] = snapshots
        report['backupSnapshotCaptureErrors'] = capture_errors
        existing_preserved = all((BACKUPS / name).is_file() and sha256(BACKUPS / name) == digest
          for name, digest in original_backups.items() if name != 'latest.json')
        all_restored = not capture_errors and len(snapshots) == len(created_backups) and all(
          item['content'].get('status') == 'restored' or not item['requiresRollback'] for item in snapshots)
        normal_exit = report['playerExitedNormally'] and report['browserProcessesExited']
        cleanup_ready = report['passed'] and normal_exit and all_restored and existing_preserved and report['portableSettingsRestored'] and report['sourceFixturesUnchanged']
        report['allTestSnapshotsRestored'] = all_restored
        report['cleanupReady'] = cleanup_ready
        report['cleanupPending'] = cleanup_ready
        # Persist complete test snapshot contents before removing their now-restored files.
        EVIDENCE.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        targets = []
        if cleanup_ready:
            if original_latest is None:
                if latest_path.exists(): targets.append(str(latest_path))
            else:
                latest_path.write_bytes(original_latest)
            targets.extend(str(path) for path in sorted(created_backups) if path.name not in original_backups)
            targets.extend(str(path) for path in MARKERS if path.exists())
        if cleanup_ready and WORK.exists():
            for path in WORK.rglob('*'):
                if path.is_file(): ctypes.windll.kernel32.SetFileAttributesW(str(path), 128)
            targets.append(str(WORK))
        if targets:
            cleaned = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *targets, '--reason', '清理阶段2D-2隔离便携测试副本和探针'], cwd=ROOT.parents[1], capture_output=True, text=True, encoding='utf-8', errors='replace')
            report['temporaryCleanup'] = {'exitCode': cleaned.returncode, 'output': cleaned.stdout[-1500:], 'error': cleaned.stderr[-500:]}
        else: report['temporaryCleanup'] = {'exitCode': None, 'reason': 'Preserved test media, probes and backups because acceptance/rollback/normal exit is incomplete'}
        report['cleanupPending'] = False
        report['originalLatestRestored'] = latest_path.read_bytes() == original_latest if original_latest is not None and latest_path.exists() else original_latest is None and not latest_path.exists()
        report['originalBackupsPreserved'] = all((BACKUPS / name).is_file() and sha256(BACKUPS / name) == digest for name, digest in original_backups.items())
        report['testBackupsCleaned'] = cleanup_ready and all(not path.exists() for path in created_backups)
        report['checks'].append({'name': 'portable settings restored and source fixtures unchanged', 'passed': report['portableSettingsRestored'] and report['sourceFixturesUnchanged'], 'detail': report['sourceFixturesUnchanged']})
        report['checks'].append({'name': 'portable WebView exited and temporary test copy/probes cleaned', 'passed': report['browserProcessesExited'] and report['temporaryCleanup']['exitCode'] == 0 and not WORK.exists() and all(not path.exists() for path in MARKERS), 'detail': report['temporaryCleanup']})
        report['checks'].append({'name': 'restored test snapshots recorded and cleaned while original backups/latest remain exact', 'passed': report['allTestSnapshotsRestored'] and report['testBackupsCleaned'] and report['originalBackupsPreserved'] and report['originalLatestRestored'], 'detail': {'snapshotsRecorded': len(snapshots), 'originalLatestRestored': report['originalLatestRestored'], 'originalBackupsPreserved': report['originalBackupsPreserved'], 'testBackupsCleaned': report['testBackupsCleaned']}})
        report['checksPassed'] = sum(item['passed'] for item in report['checks']); report['checksTotal'] = len(report['checks'])
        report['passed'] = report['passed'] and all(item['passed'] for item in report['checks'])
        EVIDENCE.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'], 'checksTotal': report['checksTotal'], 'evidence': str(EVIDENCE)}, ensure_ascii=False))
    if not report['passed']: raise SystemExit(1)


if __name__ == '__main__': main()
