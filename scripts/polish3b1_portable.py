"""Polish 3B-1 palette coupling acceptance, restricted to the project portable player."""
from pathlib import Path
import json
import math
import struct
import subprocess
import sys
import time
import wave

import physical_space_acceptance as physical
import stage2_polish2_portable as p2
from portable_acceptance import commands, windows
from stage1b_portable import save_screenshot

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
SETTINGS = PLAYER / 'profile/neo_eslyric/settings.json'
EVIDENCE = ROOT / 'evidence/polish3b1-portable.json'
FIXTURE_A = ROOT / 'tests/fixtures/polish3b1-cover-a.wav'
FIXTURE_B = ROOT / 'tests/fixtures/polish3b1-cover-b.wav'
THEMES = [
    {'name': '浅粉', 'background': '#ead8d5', 'text': '#322a29', 'highlight': '#afbbd4'},
    {'name': '浅白', 'background': '#fafafa', 'text': '#202124', 'highlight': '#9bc2df'},
    {'name': '深色', 'background': '#101722', 'text': '#e5eaf0', 'highlight': '#7186ac'},
]
SNAPSHOT = p2.SNAPSHOT


def png(color):
    from PIL import Image
    import io
    image = Image.new('RGB', (96, 96), color)
    output = io.BytesIO()
    image.save(output, format='JPEG', quality=92)
    return output.getvalue()


def id3_frame(name, payload):
    return name + struct.pack('>I', len(payload)) + b'\0\0' + payload


def syncsafe(value):
    return bytes(((value >> 21) & 127, (value >> 14) & 127, (value >> 7) & 127, value & 127))


def make_tone(path, title, color, frequency):
    rate, seconds = 48000, 18
    with wave.open(str(path), 'wb') as output:
        output.setnchannels(2)
        output.setsampwidth(2)
        output.setframerate(rate)
        frames = bytearray()
        for i in range(rate * seconds):
            t = i / rate
            sample = int(.27 * (math.sin(2 * math.pi * frequency * t)
                                + .43 * math.sin(2 * math.pi * (frequency * 2.7) * t)) * 32767)
            frames.extend(struct.pack('<hh', sample, int(sample * .92)))
        output.writeframes(frames)

    artwork = png(color)
    body = b''.join([
        id3_frame(b'TIT2', b'\x01' + title.encode('utf-16')),
        id3_frame(b'TPE1', b'\x01' + 'NeoESLyric 3B1 isolated test'.encode('utf-16')),
        id3_frame(b'TALB', b'\x01' + 'Palette coupling'.encode('utf-16')),
        id3_frame(b'APIC', b'\0image/jpeg\0\x03\0' + artwork),
    ])
    tag = b'ID3\x03\0\0' + syncsafe(len(body)) + body
    data = path.read_bytes()
    chunk = b'id3 ' + struct.pack('<I', len(tag)) + tag + (b'\0' if len(tag) & 1 else b'')
    data += chunk
    data = data[:4] + struct.pack('<I', len(data) - 8) + data[8:]
    path.write_bytes(data)
    path.with_suffix('.lrc').write_text(
        '[00:00.00]Palette coupling test\n[00:05.00]Second spectrum line\n[00:10.00]Third spectrum line\n',
        encoding='utf-8')


def contrast(foreground, background):
    def luminance(color):
        channels = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in channels]
        return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2]
    a, b = luminance(foreground), luminance(background)
    return (max(a, b) + .05) / (min(a, b) + .05)


def readable(color, background, minimum=4.5):
    if contrast(color, background) >= minimum:
        return color.lower()
    black, white = '#000000', '#ffffff'
    target = black if contrast(black, background) > contrast(white, background) else white
    source_rgb = [int(color[i:i + 2], 16) for i in (1, 3, 5)]
    target_rgb = [int(target[i:i + 2], 16) for i in (1, 3, 5)]
    for amount in range(1, 101):
        value = '#' + ''.join(f'{round(a + (b - a) * amount / 100):02x}' for a, b in zip(source_rgb, target_rgb))
        if contrast(value, background) >= minimum:
            return value
    return target


def check(report, name, condition, detail=None):
    report['checks'].append({'name': name, 'passed': bool(condition), 'detail': detail})
    if not condition:
        raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))


def run():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('The project portable player marker is missing')
    if (PLAYER / 'neo-test-mode').exists() or (PLAYER / 'neo-probe.json').exists() or (PLAYER / 'neo-probe-result.json').exists():
        raise RuntimeError('A portable test marker or probe is already present; preserve and inspect it first')
    if FIXTURE_A.exists() or FIXTURE_A.with_suffix('.lrc').exists() or FIXTURE_B.exists() or FIXTURE_B.with_suffix('.lrc').exists():
        raise RuntimeError('A named 3B1 fixture already exists; preserve and inspect it first')

    report = {'scope': str(PLAYER), 'syntheticScope': 'Host colours are injected only through the existing doubly opted-in portable probe; artwork and FFT audio are synthetic fixtures.',
              'checks': [], 'themeRuns': [], 'passed': False}
    original_settings = SETTINGS.read_bytes()
    process = None
    test_marker = PLAYER / 'neo-test-mode'
    created_paths = []
    original_panel_id = physical.panel_id
    try:
        created_paths.extend([FIXTURE_A, FIXTURE_A.with_suffix('.lrc'), FIXTURE_B, FIXTURE_B.with_suffix('.lrc')])
        make_tone(FIXTURE_A, 'Rose album palette', '#c6537a', 440)
        make_tone(FIXTURE_B, 'Blue album palette', '#347bc1', 660)
        settings = json.loads(original_settings.decode('utf-8'))
        settings.update({'panelBackgroundMode': 'host_theme', 'panelSpectrumEnabled': True,
                         'adaptiveHighlight': True, 'highlightColor': '#c6f4e6', 'backgroundMode': 'cover'})
        settings['sources'] = {'netease': False, 'qqmusic': False, 'lrclib': False}
        for item in settings.get('overlayWindows', {}).values():
            item['open'] = False
        SETTINGS.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding='utf-8')
        test_marker.write_text('Polish3B1 isolated portable acceptance\n', encoding='utf-8')
        created_paths.append(test_marker)

        # Any enumerated window must either be outside the project's portable executable or fail the test.
        for item in windows():
            try:
                physical.validate_panel(item['hwnd'])
                raise RuntimeError('The isolated player is already running')
            except RuntimeError as error:
                if 'already running' in str(error):
                    raise

        process = subprocess.Popen([str(PLAYER / 'foobar2000.exe')], cwd=PLAYER,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        initial = p2.p.wait(lambda value: any(v.get('viewMode') == 'panel' and v.get('ready') for v in value.get('views', [])),
                            'isolated panel ready', timeout=35)
        panel = next(v for v in initial['views'] if v.get('viewMode') == 'panel' and v.get('ready'))
        physical.panel_id = panel['panelId']
        physical.validate_panel(panel['panelHwnd'])
        check(report, 'only the project-owned portable executable hosts the tested panel', True,
              {'exe': str(PLAYER / 'foobar2000.exe'), 'panelId': panel['panelId']})

        check(report, 'fixture A is accepted by the isolated player', commands('/immediate', str(FIXTURE_A)) == 0)
        first = p2.p.wait(lambda value: value['result']['d']['spectrum']['drawFrames'] > 5
                          and max(value['result']['d']['spectrum']['target'], default=0) > 0
                          and value['result']['d']['theme']['palette'][0] != '#527f9e',
                          'first cover and real FFT frames', timeout=25)
        first_theme = first['result']['d']['theme']
        first_palette = first['result']['d']['spectrum']['colors']
        check(report, 'real audio reaches the visible small-panel spectrum canvas',
              first['result']['d']['spectrum']['visible'] and first['result']['d']['spectrum']['messages'] > 0
              and first['result']['d']['spectrum']['drawFrames'] > 5 and max(first['result']['d']['spectrum']['target']) > 0,
              first['result']['d']['spectrum'])

        for theme in THEMES:
            p2.native({'type': 'test_host_theme_colors', **theme})
            def settled(item):
                diag = item['result']['d']
                if diag['hostTheme']['background'] != theme['background']:
                    return False
                expected_now = readable(diag['theme']['palette'][0], theme['background'])
                return diag['effectiveHighlight'] == expected_now and contrast(diag['effectiveHighlight'], theme['background']) >= 4.5
            value = p2.p.wait(settled, theme['name'] + ' host colours and readable accent settled', timeout=10)
            diag = value['result']['d']
            source = diag['theme']['palette'][0]
            expected = readable(source, theme['background'])
            spectrum = diag['spectrum']['colors']
            check(report, theme['name'] + ' adaptive highlight follows album primary with WCAG >= 4.5',
                  diag['settings']['adaptiveHighlight'] is True and diag['effectiveBackgroundMode'] == 'host_theme'
                  and diag['effectiveHighlight'] == expected and contrast(diag['effectiveHighlight'], theme['background']) >= 4.5,
                  {'source': source, 'hostHighlight': theme['highlight'], 'actual': diag['effectiveHighlight'],
                   'expected': expected, 'contrast': contrast(diag['effectiveHighlight'], theme['background'])})
            check(report, theme['name'] + ' spectrum uses readable album colours and soft glow',
                  spectrum['startContrast'] >= 3 and spectrum['endContrast'] >= 3
                  and .1 <= spectrum['glowAlpha'] <= .16 and 5 <= spectrum['glowBlur'] <= 8,
                  spectrum)
            report['themeRuns'].append({'name': theme['name'], 'host': theme,
                                        'albumPalette': diag['theme']['palette'],
                                        'effectiveHighlight': diag['effectiveHighlight'],
                                        'contrast': contrast(diag['effectiveHighlight'], theme['background']),
                                        'spectrum': spectrum})

        manual = '#c92657'
        p2.p.change({'adaptiveHighlight': False, 'highlightColor': manual})
        value = p2.p.wait(lambda item: item['result']['d']['settings']['adaptiveHighlight'] is False
                          and item['result']['d']['effectiveHighlight'] == readable(manual, item['result']['d']['hostTheme']['background']),
                          'manual highlight enabled and settled', timeout=10)
        host = value['result']['d']['hostTheme']['background']
        actual = value['result']['d']['effectiveHighlight']
        check(report, 'manual highlight disables album following and preserves WCAG >= 4.5',
              actual == readable(manual, host) and contrast(actual, host) >= 4.5,
              {'selected': manual, 'actual': actual, 'background': host, 'contrast': contrast(actual, host)})

        # Restore adaptive mode, change album art using a second real APIC-tagged audio file,
        # then sample the transition rather than relying on a static end-state screenshot.
        p2.p.change({'adaptiveHighlight': True})
        before = p2.p.wait(lambda item: item['result']['d']['settings']['adaptiveHighlight'] is True,
                           'adaptive highlight restored', timeout=8)
        old_palette = before['result']['d']['theme']['palette'][0]
        old_spectrum = before['result']['d']['spectrum']['colors']['end']
        check(report, 'fixture B is accepted by the isolated player', commands('/immediate', str(FIXTURE_B)) == 0)
        frames = []
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            value = p2.p.snap()
            diag = value['result']['d']
            palette = diag['theme']['palette'][0]
            if palette != old_palette:
                frames.append({'atMs': round((6 - max(0, deadline - time.monotonic())) * 1000),
                               'palette': palette, 'highlight': diag['effectiveHighlight'],
                               'spectrumEnd': diag['spectrum']['colors']['end'],
                               'contrast': contrast(diag['effectiveHighlight'], diag['hostTheme']['background'])})
            if frames and len(frames) >= 10 and time.monotonic() > deadline - 5.45:
                break
            time.sleep(.04)
        final = p2.p.wait(lambda item: item['result']['d']['theme']['palette'][0] != old_palette,
                          'second album artwork loaded', timeout=12)
        final_diag = final['result']['d']
        final_highlight = readable(final_diag['theme']['palette'][0], final_diag['hostTheme']['background'])
        spectrum_ends = {row['spectrumEnd'] for row in frames}
        max_step = max((max(abs(int(a['highlight'][i:i+2], 16) - int(b['highlight'][i:i+2], 16))
                             for i in (1, 3, 5)) for a, b in zip(frames, frames[1:])), default=0)
        check(report, 'album switch changes the dominant palette and spectrum hue',
              final_diag['theme']['palette'][0] != old_palette and final_diag['spectrum']['colors']['end'] != old_spectrum,
              {'from': old_palette, 'to': final_diag['theme']['palette'][0],
               'spectrumFrom': old_spectrum, 'spectrumTo': final_diag['spectrum']['colors']['end']})
        check(report, 'album highlight crossfade is sampled across multiple readable intermediate frames',
              len(frames) >= 4 and max_step <= 90 and all(row['contrast'] >= 4.5 for row in frames)
              and final_diag['effectiveHighlight'] == final_highlight,
              {'frames': frames, 'maxChannelStep': max_step, 'target': final_highlight})
        check(report, 'spectrum follows the album transition with non-empty intermediate colour samples',
              len(spectrum_ends) >= 3 and final_diag['spectrum']['colors']['end'] in spectrum_ends,
              {'sampledEnds': sorted(spectrum_ends), 'final': final_diag['spectrum']['colors']})

        p2.native({'type': 'test_host_theme_colors', **THEMES[0]})
        final = p2.p.wait(lambda item: item['result']['d']['hostTheme']['background'] == THEMES[0]['background']
                          and item['result']['d']['effectiveHighlight'] == readable(item['result']['d']['theme']['palette'][0], THEMES[0]['background']),
                          'return to pink for final frame', timeout=10)
        final_diag = final['result']['d']
        report['screenshot'] = save_screenshot(physical.U.GetAncestor(panel['panelHwnd'], 2), 'polish3b1-panel-spectrum.png')
        check(report, 'portable panel has no frontend errors', not final_diag['errors'], final_diag['errors'])
        report['final'] = {'theme': final_diag['theme'], 'effectiveHighlight': final_diag['effectiveHighlight'],
                           'hostTheme': final_diag['hostTheme'], 'spectrum': final_diag['spectrum'],
                           'trackId': final_diag['trackId'], 'lineCount': final_diag['lineCount']}
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            try:
                subprocess.run([str(PLAYER / 'foobar2000.exe'), '/exit'], cwd=PLAYER, timeout=15,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except Exception as error:
                report['exitRequestError'] = f'{type(error).__name__}: {error}'
            try:
                report['exitCode'] = process.wait(timeout=20)
            except Exception as error:
                report['exitError'] = f'{type(error).__name__}: {error}'
        SETTINGS.write_bytes(original_settings)
        report['portableSettingsRestored'] = SETTINGS.read_bytes() == original_settings
        physical.panel_id = original_panel_id
        clean_targets = created_paths + [PLAYER / 'neo-probe.json', PLAYER / 'neo-probe-result.json']
        cleanup = subprocess.run([sys.executable, '-B', str(ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'),
                                  *[str(path) for path in clean_targets], '--reason', '清理 NeoESLyric 3B1 隔离便携验收临时夹具与探针'],
                                 cwd=ROOT.parents[1], capture_output=True, text=True, encoding='utf-8', errors='replace')
        report['temporaryCleanup'] = {'exitCode': cleanup.returncode, 'output': cleanup.stdout[-2000:],
                                      'error': cleanup.stderr[-1000:]}
        report['checks'].append({'name': 'portable settings restored and temporary probe/fixtures cleaned',
                                 'passed': report['portableSettingsRestored'] and cleanup.returncode == 0,
                                 'detail': report['temporaryCleanup']})
        report['checksPassed'] = sum(1 for row in report['checks'] if row['passed'])
        report['checksTotal'] = len(report['checks'])
        report['passed'] = report.get('passed', False) and all(row['passed'] for row in report['checks'])
        EVIDENCE.parent.mkdir(parents=True, exist_ok=True)
        EVIDENCE.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
                      'checksTotal': report['checksTotal'], 'evidence': str(EVIDENCE),
                      'failure': report.get('failure')}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    run()
