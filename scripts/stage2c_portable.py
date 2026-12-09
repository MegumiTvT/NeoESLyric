"""Stage 2C local encrypted-lyric acceptance in the project portable player."""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import subprocess
import sys
import time

import physical_space_acceptance as physical
from portable_acceptance import commands, windows
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
FIXTURES = ROOT / 'tests/fixtures/stage2c'
EVIDENCE = ROOT / 'evidence'
U = C.windll.user32

SNAPSHOT = r"""(() => {
 const d=window.neoDiagnostics();
 const rows=[...document.querySelectorAll('.lyric-line')].map(row=>({
  start:Number(row.dataset.start),text:[...row.querySelectorAll('.cluster rb')].map(node=>node.textContent||'').join(''),
  translation:row.querySelector('.translation')?.textContent||'',
  active:row.classList.contains('active'),
  clusters:[...row.querySelectorAll('.cluster')].map(node=>({surface:node.querySelector('rb')?.textContent||'',
   ruby:node.querySelector('rt')?.textContent||'',progress:parseFloat(node.style.getPropertyValue('--progress'))/100}))
 }));
 return {diagnostic:d,rows,settingsText:[...document.querySelectorAll('#settings-body .setting-row')].map(e=>e.textContent.trim()),
  headings:[...document.querySelectorAll('#settings-body h3')].map(e=>e.textContent),
  settingsHidden:document.querySelector('#settings')?.hidden};
})()"""


def snap(timeout=10):
    value = physical.probe(SNAPSHOT, timeout=timeout)
    return {**value.get('result', {}), **{key: value[key] for key in
            ('host', 'fullscreen', 'views', 'overlays', 'panelId', 'panelHwnd', 'viewMode',
             'environmentIdentity', 'browserProcessId') if key in value}}


def send(kind, **fields):
    value = {'type': kind, **fields}
    script = '(() => {window.chrome.webview.postMessage(' + json.dumps(value, ensure_ascii=False) + ');return true})()'
    return physical.probe(script)


def wait(predicate, label, timeout=25):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = snap()
        if predicate(last):
            return last
        time.sleep(.12)
    raise AssertionError(f'{label}: {json.dumps(last, ensure_ascii=False)[:5000]}')


def set_view(panel_id):
    physical.panel_id = panel_id
    value = snap()
    physical.validate_panel(value['panelHwnd'])
    return value


def capture(hwnd, name):
    from PIL import ImageGrab
    physical.validate_panel(hwnd)
    physical.activate_target(hwnd)
    rect = W.RECT()
    if not U.GetWindowRect(hwnd, C.byref(rect)):
        raise RuntimeError('Cannot inspect isolated portable screenshot bounds')
    path = EVIDENCE / name
    ImageGrab.grab(bbox=(rect.left, rect.top, rect.right, rect.bottom)).save(path)
    return str(path)


def migrate_legacy_settings(original):
    final = json.loads(json.dumps(original))
    sources = final.setdefault('sources', {})
    sources.setdefault('netease', True)
    sources.setdefault('qqmusic', True)
    sources.setdefault('kugou', True)
    sources.setdefault('lrclib', True)
    default = ['netease', 'qqmusic', 'kugou', 'lrclib']
    priority = final.get('sourcePriority')
    if not isinstance(priority, list):
        priority = default.copy()
    priority = list(dict.fromkeys(x for x in priority if x in default))
    final['sourcePriority'] = priority + [x for x in default if x not in priority]
    return final


def verify_fixtures():
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    for value in manifest.values():
        if not isinstance(value, dict):
            continue
        for key in ('audio', 'sidecar'):
            path = FIXTURES / value[key]
            if not path.is_file() or not path.resolve().is_relative_to(FIXTURES.resolve()):
                raise RuntimeError(f'Missing or out-of-scope fixture: {path}')
    return manifest


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (PLAYER / 'portable_mode_enabled').is_file() or not (PLAYER / 'neo-test-mode').is_file():
        raise RuntimeError('Only the opted-in project portable player may be tested')
    manifest = verify_fixtures()
    settings_path = PLAYER / 'profile/neo_eslyric/settings.json'
    original_settings = json.loads(settings_path.read_text(encoding='utf-8')) if settings_path.exists() else {}
    if any(value.get('open') for value in original_settings.get('overlayWindows', {}).values()):
        raise RuntimeError('Close stale overlays in the isolated portable profile before starting Stage 2C')
    for item in windows():
        try:
            physical.validate_panel(item['hwnd'])
            raise RuntimeError('An existing process from the isolated portable player must be closed first')
        except RuntimeError as error:
            if 'An existing process' in str(error):
                raise
            # Other visible applications, including the primary player, are not controlled.

    checks = []
    report = {'scope': str(PLAYER), 'fixtureRoot': str(FIXTURES), 'checks': checks,
              'fixtureManifest': manifest, 'passed': False}
    process = None
    pid = None

    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))

    def test_fixture(key, source, expected_texts, expected_translations=None, expected_ruby=None):
        fixture = manifest[key]
        commands('/immediate', str(FIXTURES / fixture['audio']))
        value = wait(lambda x: x['diagnostic']['workerReady']
                     and x['diagnostic']['lineCount'] == len(expected_texts)
                     and x['diagnostic']['sourceLabel'] == '本地歌词', f'{key} local lyric decode')
        rows = value['rows']
        check(f'{key}: encrypted local sidecar decoded and rendered',
              [row['text'] for row in rows] == expected_texts and value['diagnostic']['timingModes'] == ['word'],
              {'source': value['diagnostic']['sourceLabel'], 'rows': rows,
               'timingModes': value['diagnostic']['timingModes'], 'errors': value['diagnostic']['errors']})
        if expected_translations:
            check(f'{key}: language translations are displayed on the matching lyric rows',
                  [row['translation'] for row in rows] == expected_translations, rows)
        if expected_ruby:
            joined = [''.join(cluster['ruby'] for cluster in row['clusters']) for row in rows]
            check(f'{key}: source romaji is rendered with the correct source text',
                  joined == expected_ruby and value['diagnostic']['rtCount'] > 0,
                  {'ruby': joined, 'rtCount': value['diagnostic']['rtCount']})
        check(f'{key}: frontend runtime error list is empty', not value['diagnostic']['errors'], value['diagnostic']['errors'])

        send('play_pause')
        wait(lambda x: x['host']['isPaused'], f'{key} pause')
        first = rows[0]['clusters'][0]
        start = rows[0]['start']
        send('seek', positionMs=int(start + 100))
        low = wait(lambda x: x['diagnostic']['positionMs'] >= start + 80, f'{key} first timed seek')['rows'][0]['clusters'][0]['progress']
        send('seek', positionMs=int(start + 450))
        high_snapshot = wait(lambda x: x['diagnostic']['positionMs'] >= start + 420, f'{key} second timed seek')
        high = high_snapshot['rows'][0]['clusters'][0]['progress']
        check(f'{key}: per-word highlight sweep follows the decoded timing spans',
              0 < low < high <= 1, {'lowProgress': low, 'highProgress': high, 'cluster': first,
                                    'positionMs': high_snapshot['diagnostic']['positionMs']})
        report[key] = {'snapshot': high_snapshot, 'sweep': {'low': low, 'high': high}}
        panel_hwnd = U.GetAncestor(high_snapshot['panelHwnd'], 2)
        report.setdefault('screenshots', {})[key] = capture(panel_hwnd, f'stage2c-{key}.png')

    try:
        start_log = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
        report['diagnosticsStartBytes'] = start_log.stat().st_size if start_log.exists() else 0
        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe')], cwd=PLAYER,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        pid = process.pid
        report['pid'] = pid
        physical.panel_id = None
        initial = None
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError(f'Isolated player exited during test startup ({process.returncode})')
            try:
                initial = snap()
                physical.validate_panel(initial['panelHwnd'])
                if initial['diagnostic']['firstPaintReady']:
                    break
            except (TimeoutError, ValueError, KeyError):
                time.sleep(.15)
        if not initial or not initial['diagnostic']['firstPaintReady']:
            raise RuntimeError('Isolated player did not reach its first ready paint')
        panel = next((view for view in initial['views'] if view['viewMode'] == 'panel' and view['ready']), None)
        if not panel:
            raise RuntimeError('Embedded panel did not become ready in the isolated portable player')
        physical.panel_id = panel['panelId']
        report['initial'] = snap()

        # Verify the migrated default and exercise the stored source-romanization path.
        original_priority = migrate_legacy_settings(original_settings)
        update = json.loads(json.dumps(snap()['diagnostic']['settings']))
        update['panelReadingMode'] = 'romaji_all'
        update['romajiSource'] = 'source_romaji'
        send('settings', value=update)
        value = wait(lambda x: x['diagnostic']['settings']['panelReadingMode'] == 'romaji_all'
                     and x['diagnostic']['settings']['romajiSource'] == 'source_romaji', 'KRC display settings')
        settings = value['diagnostic']['settings']
        check('Kugou source is enabled and present in migrated priority',
              settings['sources'].get('kugou') is True and 'kugou' in settings['sourcePriority'],
              {'sources': settings['sources'], 'sourcePriority': settings['sourcePriority'],
               'legacySourceOrder': original_priority['sourcePriority']})
        physical.probe("(() => {document.querySelector('#app').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:12,clientY:12}));const b=[...document.querySelectorAll('#menu button')].find(x=>x.textContent.includes('面板外观与设置'));if(!b)throw Error('settings menu entry missing');b.click();return true})()")
        source_ui = physical.probe("(() => ({headings:[...document.querySelectorAll('#settings-body h3')].map(x=>x.textContent),rows:[...document.querySelectorAll('#settings-body .setting-row')].map(row=>({text:row.textContent.trim(),aria:row.querySelector('input')?.getAttribute('aria-label'),checked:row.querySelector('input[type=checkbox]')?.checked})),priority:[...document.querySelectorAll('#settings-body .setting-row')].filter(row=>row.querySelector('button')?.textContent==='上移').map(row=>row.querySelector('label')?.textContent.trim())}))()")['result']
        kugou_row = next((row for row in source_ui['rows'] if row.get('aria') == '启用酷狗音乐'), None)
        check('settings drawer visibly presents Kugou enable switch and source priority',
              kugou_row is not None and kugou_row['checked'] is True and '酷狗音乐' in source_ui['priority'], source_ui)
        physical.probe("(() => {document.querySelector('#settings .close').click();return true})()")

        # The KRC fixture includes type-0 source romaji and type-1 translation rows.
        test_fixture('krc', 'kugou', manifest['krc']['expectedLines'],
                     manifest['krc']['expectedTranslations'], manifest['krc']['expectedSourceRomaji'])

        # QQ's encrypted QRC fixture wraps timed lyric data in XML and an escaped entity.
        update = json.loads(json.dumps(snap()['diagnostic']['settings']))
        update['romajiSource'] = 'local_engine'
        send('settings', value=update)
        wait(lambda x: x['diagnostic']['settings']['romajiSource'] == 'local_engine', 'QRC local reading mode')
        test_fixture('qrc', 'qqmusic', [manifest['qrc']['expectedText']], expected_ruby=['kimie'])

        # Re-open settings and verify the source remains visible after a track reload.
        physical.probe("(() => {document.querySelector('#app').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:12,clientY:12}));[...document.querySelectorAll('#menu button')].find(x=>x.textContent.includes('面板外观与设置'))?.click();return true})()")
        check('Kugou switch remains represented in settings after local loads',
              any('酷狗音乐' in item for item in snap()['settingsText']), snap()['settingsText'])
        physical.probe("(() => {document.querySelector('#settings .close').click();return true})()")

        # First-paint, fullscreen prewarm and all four views use the shared runtime.
        panel_state = snap()
        check('panel keeps host-theme background mode and first paint ready',
              panel_state['diagnostic']['firstPaintReady'] and panel_state['diagnostic']['effectiveBackgroundMode'] == 'host_theme'
              and not panel_state['diagnostic']['errors'], panel_state['diagnostic'])
        send('enter_fullscreen')
        deadline = time.monotonic() + 20
        fullscreen = None
        while time.monotonic() < deadline:
            all_views = physical.probe(SNAPSHOT)
            fullscreen = next((v for v in all_views['views'] if v['viewMode'] == 'fullscreen' and v['ready']), None)
            if fullscreen:
                break
            time.sleep(.15)
        check('fullscreen view opens and reaches ready state', fullscreen is not None, all_views.get('views'))
        physical.panel_id = fullscreen['panelId']
        fs = wait(lambda x: x['diagnostic']['workerReady'] and x['diagnostic']['firstPaintReady'], 'fullscreen lyrics readiness')
        check('fullscreen lyric, cover background and error-free rendering remain intact',
              fs['diagnostic']['effectiveBackgroundMode'] == 'cover' and fs['diagnostic']['lineCount'] == 1
              and not fs['diagnostic']['errors'], fs['diagnostic'])
        report.setdefault('screenshots', {})['fullscreen'] = capture(U.GetAncestor(fs['panelHwnd'], 2), 'stage2c-fullscreen.png')
        send('exit_fullscreen')
        physical.panel_id = panel['panelId']
        wait(lambda x: not x['fullscreen']['isOpen'], 'fullscreen return to embedded panel')

        log_path = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
        if log_path.exists():
            with log_path.open('rb') as stream:
                stream.seek(report['diagnosticsStartBytes'])
                events = [json.loads(line) for line in stream.read().decode('utf-8', 'replace').splitlines() if line.startswith('{')]
        else:
            events = []
        errors = [event for event in events if 'error' in event.get('event', '').lower()
                  or 'failed' in event.get('event', '').lower()
                  or (event.get('event') == 'frontend' and event.get('detailEvent') in ('error', 'worker_error'))]
        check('no native or frontend runtime errors during KRC/QRC and fullscreen tests', not errors, errors)
        report['diagnosticEvents'] = events
        report['errors'] = errors
        report['environmentIdentities'] = sorted({view['environmentIdentity'] for view in panel_state['views'] if view.get('environmentIdentity')})
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            try:
                subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            except Exception as error:
                report['exitRequestError'] = repr(error)
            report['normalExit'] = await_exit(pid, 20)
            process.poll()
            report['exitCode'] = process.returncode
            if not report['normalExit']:
                report['passed'] = False
        # Keep the portable profile's former reading choices while retaining the
        # native stage-2C source migration and every unrelated existing setting.
        restored = migrate_legacy_settings(original_settings)
        restored['panelReadingMode'] = original_settings.get('panelReadingMode', 'off')
        restored['romajiSource'] = original_settings.get('romajiSource', 'local_engine')
        settings_path.write_text(json.dumps(restored, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        report['restoredSettings'] = {'panelReadingMode': restored['panelReadingMode'],
                                      'romajiSource': restored['romajiSource'],
                                      'sources': restored['sources'], 'sourcePriority': restored['sourcePriority']}
        report['checksPassed'] = sum(item['passed'] for item in checks)
        report['checksTotal'] = len(checks)
        (EVIDENCE / 'stage2c-portable.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
                      'checksTotal': report['checksTotal'], 'evidence': str(EVIDENCE / 'stage2c-portable.json'),
                      'failure': report.get('failure')}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
