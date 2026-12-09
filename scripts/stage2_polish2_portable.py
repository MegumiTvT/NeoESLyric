"""Stage 2 Polish-2: only the project-owned portable player and silent fixture.

Real DUI colour query and synthetic colour-change tests are labelled separately.
No process outside PLAYER is installed, controlled, or used for screenshots.
"""
from pathlib import Path
import argparse
import ctypes as C
import json
import subprocess
import sys
import time
import uuid

import physical_space_acceptance as physical
import stage2_polish_portable as p
from stage1b_portable import save_screenshot

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
OUTPUT = ROOT / 'evidence/fix-panel-bg-portable.json'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
LIGHT = {'background': '#fafafa', 'text': '#202124', 'highlight': '#bbddff'}
DARK = {'background': '#181818', 'text': '#eeeeee', 'highlight': '#193949'}
SNAPSHOT = r"""(() => {
 const d=neoDiagnostics(), app=document.querySelector('#app');
 return {d,background:getComputedStyle(document.documentElement).backgroundColor,classes:app.className,
 coverVisible:!!document.querySelector('#album-cover')?.getClientRects().length,
 pairs:[...document.querySelectorAll('.lyric-line')].map(row=>[...row.querySelectorAll('ruby')].map(n=>{
 const rt=n.querySelector('rt'),rb=n.querySelector('rb'),a=rb.getBoundingClientRect(),b=rt.getBoundingClientRect();
 return {surface:rb.textContent,ruby:rt.textContent,align:getComputedStyle(n).textAlign,rtAlign:getComputedStyle(rt).textAlign,
 rubyAlign:getComputedStyle(n).rubyAlign,centerDelta:Math.abs((a.left+a.right-b.left-b.right)/2),progress:n.style.getPropertyValue('--progress')};})),
 title:document.querySelector('#track-title')?.textContent};
})()"""
p.SNAPSHOT = SNAPSHOT


def native(message):
    request_id = uuid.uuid4().hex
    request = {'id': request_id, 'panelId': physical.panel_id, 'message': message, 'script': SNAPSHOT}
    (PLAYER / 'neo-probe.json').write_text(json.dumps(request), encoding='utf-8')
    end = time.monotonic() + 10
    while time.monotonic() < end:
        try:
            value = json.loads((PLAYER / 'neo-probe-result.json').read_text(encoding='utf-8'))
            if value.get('id') == request_id:
                if value.get('hr') != 0:
                    raise RuntimeError('Native probe failed: ' + str(value.get('hr')))
                return value
        except (ValueError, OSError):
            pass
        time.sleep(.08)
    raise TimeoutError('Native colour probe timed out')


def view(value):
    return next(v for v in value['views'] if v['panelId'] == physical.panel_id)


def prepare():
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Missing isolated portable marker')
    if not (p.FIXTURES / 'akane-bilingual-silent.wav').is_file():
        raise RuntimeError('Missing reusable project silent fixture')
    settings = json.loads(SETTINGS.read_text(encoding='utf-8'))
    for key in ('panelBackgroundMode', 'showAlbumCover'):
        settings.pop(key, None)
    settings['backgroundMode'] = 'cover'
    settings['sources'] = {'netease': False, 'qqmusic': False, 'lrclib': False}
    for item in settings.get('overlayWindows', {}).values():
        item['open'] = False
    SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
    (PLAYER / 'neo-test-mode').write_text('Stage2Polish2 isolated test opt-in\n', encoding='utf-8')
    print(json.dumps({'prepared': True, 'scope': str(PLAYER)}))


def run():
    physical.U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    checks = []
    report = {'scope': str(PLAYER), 'checks': checks, 'passed': False,
              'syntheticScope': 'light/dark native test seam; not a real foobox8 installation or theme-toggle claim'}
    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))
    panel_id = None
    try:
        initial = p.snap()
        panel = next(v for v in initial['views'] if v['viewMode'] == 'panel' and v['ready'])
        physical.panel_id = panel_id = panel['panelId']
        hwnd = panel['panelHwnd']
        physical.validate_panel(hwnd)
        if initial['fullscreen']['isOpen']:
            p.send('exit_fullscreen')
        p.commands('/immediate', str(p.FIXTURES / 'akane-bilingual-silent.wav'))
        value = p.wait(lambda v: v['result']['d']['lineCount'] == 6, 'bilingual silent fixture')
        time.sleep(1.15)
        value = p.snap()
        theme_view = view(value)
        check('new track schedules delayed host-theme sampling through both animation windows',
              theme_view['hostThemeQueries'] >= 2 and theme_view['hostBackgroundSamples'] >= 2,
              {key: theme_view[key] for key in ('hostThemeQueries', 'hostBackgroundSamples', 'hostThemeSource')})
        if not value['host']['isPaused']:
            p.send('play_pause')
        p.send('seek', positionMs=16000)
        value = p.wait(lambda v: v['host']['isPaused'] and abs(v['host']['positionMs'] - 16000) < 30, 'paused screenshot point')
        s = value['result']['d']['settings']
        check('fresh panel hides duplicate cover and defaults host_theme', not s['showAlbumCover'] and s['panelBackgroundMode'] == 'host_theme' and not value['result']['coverVisible'], s)
        value = native({'type': 'test_refresh_host_theme'})
        time.sleep(.4); value = p.snap()
        real = view(value); report['realHostQuery'] = real
        actual = real['nativeBackgroundRgb']
        actual_argb = [255, *[int(actual[i:i+2], 16) for i in (1, 3, 5)]]
        check('actual DUI query supplies native and WebView colour before/after readiness',
              real['hostThemeActive'] and not real['hostThemeSynthetic'] and real['hostThemeQueries'] >= 1 and
              real['backgroundArgb'] == actual_argb, real)
        check('frontend receives actual host background and readable highlight',
              value['result']['d']['hostTheme']['background'] == real['hostThemeColors']['background'] and value['result']['d']['hostTheme']['contrast'] >= 4.5, value['result']['d']['hostTheme'])
        root = physical.U.GetAncestor(hwnd, 2)
        physical.activate_target(hwnd)
        physical.U.SetWindowPos(root, None, 100, 100, 400, 900, 0x0004)
        time.sleep(.3)
        report['screenshots'] = {'panel': save_screenshot(root, 'fix-panel-bg-panel.png')}
        for label, colors in [('light', LIGHT), ('dark', DARK)]:
            native({'type': 'test_host_theme_colors', **colors})
            time.sleep(.4); value = p.snap(); v = view(value)
            expected = colors['background']
            check('synthetic ' + label + ' native brush/WebView/frontend agree with WCAG >=4.5',
                  v['hostThemeSynthetic'] and v['nativeBackgroundRgb'] == expected and v['backgroundArgb'] == [255, *[int(expected[i:i+2], 16) for i in (1, 3, 5)]] and
                  value['result']['d']['hostTheme']['background'] == colors['background'] and value['result']['d']['hostTheme']['contrast'] >= 4.5,
                  {'native': v, 'frontend': value['result']['d']['hostTheme']})
        report['darkReloadFrames'] = p.sample_reload(hwnd)
        check('dark native theme reload has no sampled white flash', report['darkReloadFrames']['maxWhiteFraction'] < .01, report['darkReloadFrames'])
        p.wait(lambda v: v['result']['d']['firstPaintReady'] and v['result']['d']['lineCount'] == 6, 'reload ready')
        p.change({'showAlbumCover': True})
        p.wait(lambda v: v['result']['coverVisible'], 'manual cover enabled')
        p.change({'showAlbumCover': False})
        p.wait(lambda v: not v['result']['coverVisible'], 'manual cover disabled')
        check('manual panel cover toggle remains available', True)
        p.wait(lambda v: v['fullscreen']['isReady'], 'fullscreen prewarm')
        p.send('enter_fullscreen')
        value = p.mode_view('fullscreen')
        value = p.wait(lambda v: v['result']['d']['workerReady'] and v['result']['d']['lineCount'] == 6, 'fullscreen ruby ready')
        check('fullscreen remains album cover mode with independent romaji defaults',
              value['result']['d']['effectiveBackgroundMode'] == 'cover' and value['result']['d']['effectiveReadingMode'] == 'romaji_all', value['result']['d'])
        pairs = value['result']['pairs'][3]
        for surface, ruby in [('枯', 'ka'), ('れ', 're'), ('葉', 'ha'), ('駆', 'ka'), ('抜', 'nu'), ('町角', 'machikado')]:
            check('real WebView ruby ' + surface + ' -> ' + ruby, any(x['surface'] == surface and x['ruby'] == ruby for x in pairs), pairs)
        check('all fullscreen annotations center over original blocks', all(x['align'] == 'center' and x['rtAlign'] == 'center' and x['rubyAlign'] == 'center' and x['centerDelta'] < 1 for row in value['result']['pairs'] for x in row if x['ruby']), value['result']['pairs'])
        report['screenshots']['fullscreen'] = save_screenshot(physical.U.GetAncestor(value['panelHwnd'], 2), 'fix-panel-bg-fullscreen-regression.png')
        p.send('exit_fullscreen'); physical.panel_id = panel_id
        p.wait(lambda v: not v['fullscreen']['isOpen'], 'fullscreen hidden')
        native({'type': 'test_refresh_host_theme'})
        time.sleep(.4); value = p.snap()
        check('real host palette restored and all runtime errors absent', not view(value)['hostThemeSynthetic'] and not value['result']['d']['errors'], view(value))
        report['final'] = value
        report['passed'] = True
    except Exception as error:
        report['failure'] = repr(error)
        raise
    finally:
        physical.panel_id = panel_id
        OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({'passed': report['passed'], 'checks': len(checks), 'failure': report.get('failure'), 'report': str(OUTPUT)}, ensure_ascii=False))


def accept():
    """Run the isolated test while restoring this portable profile's settings afterward."""
    original_settings = SETTINGS.read_bytes()
    installed = json.loads((ROOT / 'evidence/fix-panel-bg-install.json').read_text(encoding='utf-8'))
    pid = int(installed['pid'])
    try:
        prepare()
        run()
    finally:
        subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
        import stage2b_portable as lifecycle
        if not lifecycle.await_exit(pid, 25):
            raise RuntimeError('Portable test player did not exit normally; original settings were retained')
        SETTINGS.write_bytes(original_settings)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(); parser.add_argument('action', choices=['prepare', 'run', 'accept'])
    args = parser.parse_args()
    if args.action == 'prepare': prepare()
    elif args.action == 'accept': accept()
    else: run()
