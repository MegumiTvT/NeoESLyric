"""Isolated portable acceptance for stage 2D-1 metadata detection and preview."""
from pathlib import Path
import hashlib
import json
import struct
import subprocess
import sys
import time

import physical_space_acceptance as physical
import stage2_polish_portable as player_test
from portable_acceptance import windows
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
LOG = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
FIXTURE = ROOT / 'tests/fixtures/stage2d1/metadata_incomplete.wav'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
MARKERS = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ensure_fixture():
    if FIXTURE.exists():
        return
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    fmt = b'fmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 16000, 32000, 2, 16)
    frames = b'\0\0' * 16000 * 24
    data = b'data' + struct.pack('<I', len(frames)) + frames
    info = b'INFO' + b'INAM' + struct.pack('<I', len('NeoESLyric Metadata Missing')) + b'NeoESLyric Metadata Missing'
    if len('NeoESLyric Metadata Missing') % 2: info += b'\0'
    list_chunk = b'LIST' + struct.pack('<I', len(info)) + info
    if len(info) % 2: list_chunk += b'\0'
    body = b'WAVE' + fmt + data + list_chunk
    FIXTURE.write_bytes(b'RIFF' + struct.pack('<I', len(body)) + body)


def read_events(offset):
    if not LOG.exists(): return []
    with LOG.open('rb') as stream:
        stream.seek(offset); text = stream.read().decode('utf-8', errors='replace')
    values = []
    for line in text.splitlines():
        try:
            item = json.loads(line)
            if isinstance(item, dict): values.append(item)
        except ValueError: pass
    return values


def check(report, name, passed, detail=None):
    report['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
    if not passed: raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False, default=str))


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (PLAYER / 'portable_mode_enabled').is_file(): raise RuntimeError('Project portable marker is missing')
    ensure_fixture()
    if any(path.exists() for path in MARKERS): raise RuntimeError('Existing portable test marker or probe must be preserved')
    if any(item['title'].lower().startswith('foobar2000') for item in windows()): raise RuntimeError('Portable player is already running')
    original_settings = SETTINGS.read_bytes()
    original_fixture_hash = sha256(FIXTURE)
    log_offset = LOG.stat().st_size if LOG.exists() else 0
    process = None
    report = {'scope': str(PLAYER), 'fixture': str(FIXTURE), 'primaryPlayerTouched': False,
              'fixtureSha256Before': original_fixture_hash, 'checks': [], 'passed': False}
    try:
        settings = json.loads(original_settings.decode('utf-8'))
        settings['autoCompleteMissingInfo'] = True
        settings['autoCompleteArtist'] = True; settings['autoCompleteAlbum'] = True
        settings['autoCompleteCover'] = True; settings['autoCompleteLyrics'] = True
        settings['sources'] = {'netease': False, 'qqmusic': False, 'kugou': False, 'lrclib': False}
        for state in settings.get('overlayWindows', {}).values(): state['open'] = False
        SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
        (PLAYER / 'neo-test-mode').write_text('NeoESLyric stage 2D-1 isolated portable acceptance\n', encoding='utf-8')
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe'), str(FIXTURE)], cwd=PLAYER,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        initial = player_test.wait(lambda value: any(view.get('viewMode') == 'panel' and view.get('ready')
          for view in value.get('views', [])) and value.get('result', {}).get('d', {}).get('trackId'),
          'isolated portable panel and metadata fixture ready', timeout=35)
        track_id = initial['result']['d']['trackId']
        panel = next(view for view in initial['views'] if view.get('viewMode') == 'panel' and view.get('ready'))
        physical.panel_id = panel['panelId']; physical.validate_panel(panel['panelHwnd'])
        check(report, 'only the project portable player owns the tested component panel', True,
          {'pid': process.pid, 'exe': str(PLAYER / 'foobar2000.exe'), 'panelId': panel['panelId']})

        open_and_scan = r"""(() => {
          document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:260,clientY:180}));
          const item=[...document.querySelectorAll('#menu [role="menuitem"]')].find(e=>e.textContent.includes('检查并预览歌曲信息'));
          if(!item)throw Error('metadata scan menu item missing');item.click();
          return {opened:document.querySelector('#metadata-dialog').open,track:window.neoDiagnostics().trackId};
        })()"""
        opened = physical.probe(open_and_scan, timeout=8)['result']
        check(report, 'real panel menu opens the metadata preview and requests the current track',
          opened['opened'] and opened['track'] == track_id, opened)

        def result_ready(value):
            state = physical.probe("({open:document.querySelector('#metadata-dialog').open,status:document.querySelector('#metadata-status').textContent,preview:document.querySelector('#metadata-candidates').innerText})")
            return state['result'] if state['result']['open'] and '没有找到匹配候选' in state['result']['status'] else None
        deadline = time.monotonic() + 12; dialog_state = None
        while time.monotonic() < deadline:
            dialog_state = result_ready(None)
            if dialog_state: break
            time.sleep(.12)
        if not dialog_state: raise AssertionError('metadata preview did not show the offline no-provider result')
        check(report, 'missing artist, album, cover and lyrics reach the preview without tag writes',
          all(name in dialog_state['status'] for name in ('歌手', '专辑', '高清封面', '歌词')),
          {'status': dialog_state['status'], 'preview': dialog_state['preview']})
        events = read_events(log_offset)
        manual_results = [event for event in events if event.get('event') == 'metadata_assist_result' and event.get('manual') is True]
        check(report, 'disabled offline sources produce zero provider queries and graceful no-candidate state',
          bool(manual_results) and manual_results[-1].get('providerQueriesLaunched') == 0 and
          manual_results[-1].get('candidateCount') == 0 and manual_results[-1].get('status') == 'no_candidates', manual_results[-1] if manual_results else events[-8:])

        check(report, 'metadata preview did not invoke any audio-tag write command',
          not any(event.get('event') in ('metadata_tag_write', 'save_tags') for event in events),
          {'tagWriteEvents': [event for event in events if event.get('event') in ('metadata_tag_write', 'save_tags')]})
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER, timeout=15,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try: process.wait(timeout=20)
            except Exception as error: report['exitError'] = f'{type(error).__name__}: {error}'
        if SETTINGS.exists() and SETTINGS.read_bytes() != original_settings: SETTINGS.write_bytes(original_settings)
        report['portableSettingsRestored'] = SETTINGS.read_bytes() == original_settings
        report['fixtureSha256After'] = sha256(FIXTURE)
        report['fixtureUnchanged'] = report['fixtureSha256After'] == original_fixture_hash
        browser_ids = {event.get('browserProcessId') for event in read_events(log_offset) if event.get('browserProcessId')}
        report['browserProcessesExited'] = all(await_exit(int(pid), 15) for pid in browser_ids)
        targets = [str(path) for path in MARKERS if path.exists()]
        if targets:
            cleanup = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *targets, '--reason',
              '清理 NeoESLyric 阶段 2D-1 隔离便携验收探针与测试开关'], cwd=ROOT.parents[1],
              capture_output=True, text=True, encoding='utf-8', errors='replace')
            report['temporaryCleanup'] = {'exitCode': cleanup.returncode, 'output': cleanup.stdout[-1200:], 'error': cleanup.stderr[-800:]}
        else: report['temporaryCleanup'] = {'exitCode': 0, 'output': 'No probe artifacts remained'}
        report['checks'].append({'name': 'portable settings restored and test markers cleaned',
          'passed': report['portableSettingsRestored'] and report['temporaryCleanup']['exitCode'] == 0,
          'detail': report['temporaryCleanup']})
        report['checks'].append({'name': 'fixture unchanged and WebView processes exited',
          'passed': report['fixtureUnchanged'] and report['browserProcessesExited'],
          'detail': {'fixtureUnchanged': report['fixtureUnchanged'], 'browserProcessesExited': report['browserProcessesExited'], 'browserPids': sorted(browser_ids)}})
        report['checksPassed'] = sum(1 for item in report['checks'] if item['passed'])
        report['checksTotal'] = len(report['checks'])
        report['passed'] = report.get('passed', False) and all(item['passed'] for item in report['checks'])
        (ROOT / 'evidence/stage2d1-portable.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'], 'checksTotal': report['checksTotal'],
      'evidence': str(ROOT / 'evidence/stage2d1-portable.json'), 'failure': report.get('failure')}, ensure_ascii=False))
    if not report['passed']: raise SystemExit(1)


if __name__ == '__main__': main()
