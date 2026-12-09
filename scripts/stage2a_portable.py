"""Stage 2A acceptance, bounded to the project-owned portable foobar2000.

Uses real native commands and decoded synthetic fixtures; no host state is mocked.
Run after installing the current package and enabling the existing portable probe.
"""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import time
import sys
import uuid

import physical_space_acceptance as physical
from portable_acceptance import commands, windows
from stage1b_portable import save_screenshot

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence'
U = C.windll.user32
U.GetWindowLongPtrW.argtypes = [W.HWND, C.c_int]
U.GetWindowLongPtrW.restype = C.c_ssize_t
U.GetWindowRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.MonitorFromWindow.argtypes = [W.HWND, W.DWORD]
U.MonitorFromWindow.restype = W.HANDLE


class Monitor(C.Structure):
    _fields_ = [('cbSize', W.DWORD), ('monitor', W.RECT), ('work', W.RECT), ('flags', W.DWORD)]


U.GetMonitorInfoW.argtypes = [W.HANDLE, C.POINTER(Monitor)]


SNAPSHOT = r"""(() => {
 const d=window.neoDiagnostics();
 const box=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();
 return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,hidden:e.hidden,display:getComputedStyle(e).display,opacity:getComputedStyle(e).opacity};};
 return {diagnostic:d,innerWidth,innerHeight,href:location.href,
 title:document.querySelector('#track-title')?.textContent,
 geometry:{album:box('#album-header'),viewport:box('#viewport'),controls:box('#playback-controls')},
 classes:document.querySelector('#app').className,
 image:{complete:document.querySelector('#album-cover')?.complete,naturalWidth:document.querySelector('#album-cover')?.naturalWidth},
 overflow:document.documentElement.scrollWidth>innerWidth};
})()"""


def snap():
    return physical.probe(SNAPSHOT)


def wait(predicate, label, timeout=20):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = snap()
        if predicate(last):
            return last
        time.sleep(.12)
    raise AssertionError(f'{label}: {json.dumps(last,ensure_ascii=False)[:3500]}')


def send(kind, **fields):
    message = {'type': kind, **fields}
    script = '(() => {window.chrome.webview.postMessage(' + json.dumps(message) + ');return true;})()'
    return physical.probe(script)


def panels():
    found = []
    old = physical.panel_id
    try:
        physical.panel_id = None
        seed = physical.probe(SNAPSHOT)
        ids = [item['panelId'] for item in seed['views'] if item['ready']]
        for id in ids:
            physical.panel_id = id
            try:
                value = physical.probe(SNAPSHOT, timeout=1)
                physical.validate_panel(value['panelHwnd'])
                found.append(value)
            except TimeoutError:
                pass
    finally:
        physical.panel_id = old
    return found


def rect(hwnd):
    r = W.RECT()
    if not U.GetWindowRect(hwnd, C.byref(r)):
        raise RuntimeError('Cannot inspect portable window geometry')
    return [r.left, r.top, r.right, r.bottom]


def focus_webview(hwnd):
    physical.activate_target(hwnd)
    g=physical.probe("(() => {const r=document.querySelector('#viewport').getBoundingClientRect();return {x:r.x+12,y:r.y+40,w:innerWidth,h:innerHeight};})()")['result']
    client=W.RECT()
    U.GetClientRect(hwnd,C.byref(client))
    point=W.POINT(round(g['x']*(client.right-client.left)/g['w']),round(g['y']*(client.bottom-client.top)/g['h']))
    if not U.ClientToScreen(hwnd,C.byref(point)):
        raise RuntimeError('Cannot locate trusted portable WebView click')
    U.SetCursorPos(point.x,point.y)
    physical.emit([physical.INPUT(type=0,mi=physical.MOUSEINPUT(dwFlags=2)),physical.INPUT(type=0,mi=physical.MOUSEINPUT(dwFlags=4))])
    time.sleep(.15)


def default_endpoints():
    """Read-only Core Audio enumeration; no policy-config or setter interfaces."""
    class GUID(C.Structure):
        _fields_ = [('raw', C.c_ubyte * 16)]
    def guid(value):
        return GUID((C.c_ubyte * 16).from_buffer_copy(uuid.UUID(value).bytes_le))
    ole = C.OleDLL('ole32')
    ole.CoInitializeEx(None, 2)
    obj = C.c_void_p()
    clsid = guid('BCDE0395-E52F-467C-8E3D-C4579291692E')
    iid = guid('A95664D2-9614-4F35-A746-DE8DB63617E6')
    ole.CoCreateInstance.argtypes = [C.POINTER(GUID), C.c_void_p, W.DWORD, C.POINTER(GUID), C.POINTER(C.c_void_p)]
    hr = ole.CoCreateInstance(C.byref(clsid), None, 1, C.byref(iid), C.byref(obj))
    if hr:
        raise RuntimeError(f'IMMDeviceEnumerator unavailable: {hr}')
    def method(ptr, index, restype, *args):
        table = C.cast(ptr, C.POINTER(C.POINTER(C.c_void_p))).contents
        return C.WINFUNCTYPE(restype, C.c_void_p, *args)(table[index])
    result = {}
    try:
        for role in range(3):
            dev = C.c_void_p()
            hr = method(obj, 4, C.c_long, C.c_int, C.c_int, C.POINTER(C.c_void_p))(obj, 0, role, C.byref(dev))
            if hr:
                result[str(role)] = {'hr': hr}
                continue
            value = C.c_void_p()
            try:
                hr = method(dev, 5, C.c_long, C.POINTER(C.c_void_p))(dev, C.byref(value))
                if hr:
                    raise RuntimeError(f'IMMDevice.GetId failed: {hr}')
                result[str(role)] = C.wstring_at(value)
            finally:
                if value.value:
                    ole.CoTaskMemFree(value)
                method(dev, 2, W.ULONG)(dev)
    finally:
        method(obj, 2, W.ULONG)(obj)
        ole.CoUninitialize()
    return result


def run():
    U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    checks = []
    report = {'scope': str(PLAYER), 'checks': checks, 'passed': False}
    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))
    defaults = default_endpoints()
    report['systemDefaultsBefore'] = defaults
    all_panels = panels()
    panel = next(p for p in all_panels if 'viewMode=fullscreen' not in p['result']['href'])
    physical.panel_id = panel['panelId']
    embedded_id = physical.panel_id
    hwnd = panel['panelHwnd']
    physical.validate_panel(hwnd)
    physical.activate_target(hwnd)
    try:
        manifest = json.loads((ROOT / 'tests/fixtures/stage1b/manifest.json').read_text(encoding='utf-8'))
        fixture = manifest['fixtures'][0]
        second = manifest['fixtures'][1]
        commands('/immediate', fixture['path'], second['path'])
        wait(lambda x: x['result']['title'] == fixture['title'] and x['result']['diagnostic']['workerReady'], 'native track/lyrics')
        send('next')
        wait(lambda x: x['result']['title']==second['title'], 'next track')
        send('previous')
        wait(lambda x: x['result']['title']==fixture['title'] and x['result']['diagnostic']['workerReady'], 'previous track')
        check('previous and next change real decoded tracks', True)
        send('play_pause')
        paused = wait(lambda x: x['host']['isPaused'], 'pause')
        check('play_pause pauses real playback', not paused['host']['isPlaying'])
        send('seek', positionMs=12456)
        value = wait(lambda x: abs(x['host']['positionMs']-12456)<30, 'seek precise landing')
        check('seek exact paused landing within 30ms', True, value['host']['positionMs'])
        send('play_pause')
        wait(lambda x: x['host']['isPlaying'], 'resume')
        later = wait(lambda x: x['host']['positionMs']>12700, 'native clock advancing')
        check('play_pause resumes real advancing playback', True, later['host']['positionMs'])
        send('set_volume', volumeDb=-23)
        volume = wait(lambda x: abs(x['host'].get('volumeDb',999)+23)<.1, 'native volume')
        check('set_volume reaches playback_control', True, volume['host'])
        send('toggle_mute')
        wait(lambda x: x['host'].get('muted') is True, 'mute')
        send('toggle_mute')
        restored = wait(lambda x: x['host'].get('muted') is False, 'unmute')
        check('native mute restores previous dB', abs(restored['host']['volumeDb']+23)<.1, restored['host'])
        send('list_audio_outputs')
        output = snap()['host']['outputs']
        devices = output['devices']
        report['devices'] = devices
        selected = next(d for d in devices if d['selected'])
        alternative = next(d for d in devices if d['id'] != selected['id'])
        send('select_audio_output', id=alternative['id'])
        chosen = wait(lambda x: x['host']['outputs']['selectedId']==alternative['id'], 'output switch')
        check('output_manager_v2 switches selected output', True, chosen['host']['outputs'])
        send('select_audio_output', id=selected['id'])
        wait(lambda x: x['host']['outputs']['selectedId']==selected['id'], 'output restoration')
        check('original player output restored', True, selected)
        send('enter_fullscreen')
        deadline=time.monotonic()+20
        fullscreen=None
        while time.monotonic()<deadline:
            fullscreen=next((p for p in panels() if 'viewMode=fullscreen' in p['result']['href']),None)
            if fullscreen: break
        check('native fullscreen view created', fullscreen is not None)
        physical.panel_id=fullscreen['panelId']
        f=wait(lambda x: x['result']['diagnostic']['workerReady'] and x['result']['image']['complete'] and x['result']['image']['naturalWidth']==512, 'fullscreen worker and artwork')
        fhwnd=U.GetAncestor(f['panelHwnd'],2)
        info=Monitor(cbSize=C.sizeof(Monitor))
        if not U.GetMonitorInfoW(U.MonitorFromWindow(fhwnd,2),C.byref(info)):
            raise RuntimeError('Cannot identify fullscreen monitor')
        bounds=[info.monitor.left,info.monitor.top,info.monitor.right,info.monitor.bottom]
        check('fullscreen covers full monitor including taskbar', rect(fhwnd)==bounds, {'actual':rect(fhwnd),'monitor':bounds})
        style=U.GetWindowLongPtrW(fhwnd,-16)
        check('fullscreen top-level is borderless popup', bool(style&0x80000000) and not bool(style&0x00C00000), style)
        check('fullscreen current artwork and lyrics', f['result']['image']['naturalWidth']==512 and f['result']['diagnostic']['lineCount']==5)
        check('fullscreen WCAG target', f['result']['diagnostic']['theme']['contrast']>=7, f['result']['diagnostic']['theme']['contrast'])
        check('both views share exact WebView2 environment and browser process',
              f['environmentIdentity']==panel['environmentIdentity'] and f['browserProcessId']==panel['browserProcessId'],
              {'panelEnvironment':panel['environmentIdentity'],'fullscreenEnvironment':f['environmentIdentity'],
               'panelBrowserPid':panel['browserProcessId'],'fullscreenBrowserPid':f['browserProcessId']})
        send('set_volume', volumeDb=-31)
        sync_full=wait(lambda x: abs(x['result']['diagnostic'].get('playback',{}).get('volumeDb',999)+31)<.1, 'fullscreen volume sync')
        physical.panel_id=embedded_id
        sync_panel=wait(lambda x: abs(x['result']['diagnostic'].get('playback',{}).get('volumeDb',999)+31)<.1, 'embedded volume sync')
        check('native volume callback synchronizes both WebViews', True,
              {'panel':sync_panel['result']['diagnostic'].get('playback'),'fullscreen':sync_full['result']['diagnostic'].get('playback')})
        send('next')
        wait(lambda x: x['result']['title']==second['title'] and x['result']['diagnostic']['workerReady'], 'embedded next-track lyrics')
        physical.panel_id=fullscreen['panelId']
        wait(lambda x: x['result']['title']==second['title'] and x['result']['diagnostic']['workerReady'], 'fullscreen next-track lyrics')
        check('track and lyric updates reach both views', True)
        send('previous')
        wait(lambda x: x['result']['title']==fixture['title'] and x['result']['diagnostic']['workerReady'] and x['result']['image']['naturalWidth']==512, 'fullscreen artwork track restoration')
        report['fullscreen']=f
        physical.activate_target(f['panelHwnd'])
        physical.probe("(() => {document.querySelector('#app').dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:120,clientY:120}));return true;})()")
        report['fullscreenScreenshot']=save_screenshot(fhwnd,'stage2a-fullscreen.png')
        time.sleep(4)
        check('fullscreen controls auto-hide after 3.5 seconds', snap()['result']['diagnostic']['controlsHidden'])
        physical.probe("(() => {document.querySelector('#app').dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:130,clientY:130}));return true;})()")
        wait(lambda x: not x['result']['diagnostic']['controlsHidden'], 'pointer reveals controls')
        # Use the real rendered device button; the selector is resolved by its Chinese accessible label.
        physical.probe("(() => {document.querySelector('#audio-outputs-open').click();return true;})()")
        time.sleep(.4)
        report['devicesScreenshot']=save_screenshot(fhwnd,'stage2a-devices.png')
        time.sleep(4)
        check('open device menu keeps controls visible', not snap()['result']['diagnostic']['controlsHidden'])
        # Closing via a trusted physical Escape exercises the native accelerator path.
        focus_webview(f['panelHwnd'])
        physical.press(0x1B)
        time.sleep(.45)
        if U.IsWindowVisible(fhwnd):
            physical.press(0x1B)
            time.sleep(.4)
        check('physical Escape hides resident fullscreen', U.IsWindow(fhwnd) and not U.IsWindowVisible(fhwnd))
        physical.panel_id=embedded_id
        check('embedded panel survives fullscreen close', snap()['panelHwnd']==hwnd)
        check('fullscreen close returns foreground to original owner',
              U.GetAncestor(U.GetForegroundWindow(),2)==U.GetAncestor(hwnd,2))
        # Exercise physical accelerators while reusing the warmed HWND/controller.
        focus_webview(hwnd)
        physical.press(0x7A)
        opened=wait(lambda x: x['fullscreen']['isOpen'], 'physical F11 opens fullscreen')
        roundtrip_hwnd=opened['fullscreen']['hwnd']
        check('physical F11 reuses the resident HWND without rebuilding', roundtrip_hwnd==fhwnd and opened['fullscreen']['lastShowWasWarm'] and opened['fullscreen']['lastShowElapsedMs']<100, opened['fullscreen'])
        deadline=time.monotonic()+15
        full_view=None
        while time.monotonic()<deadline:
            full_view=next((p for p in panels() if p['viewMode']=='fullscreen'),None)
            if full_view: break
        check('physical F11 reuses the same ready fullscreen view', full_view is not None and full_view['panelId']==fullscreen['panelId'])
        physical.panel_id=full_view['panelId']
        focus_webview(full_view['panelHwnd'])
        physical.emit([physical.key(0x12),physical.key(0x0D),physical.key(0x0D,True),physical.key(0x12,True)])
        time.sleep(.5)
        check('physical Alt+Enter hides reused fullscreen', U.IsWindow(roundtrip_hwnd) and not U.IsWindowVisible(roundtrip_hwnd))
        physical.panel_id=embedded_id
        cycle=snap()
        check('fullscreen cycles retain one hidden warm view and the embedded panel',
              not cycle['fullscreen']['isOpen'] and cycle['fullscreen']['isResident']
              and cycle['fullscreen']['isReady'] and cycle['fullscreen']['createCount']==1
              and len([v for v in cycle['views'] if v['viewMode']=='fullscreen'])==1
              and any(v['panelId']==embedded_id for v in cycle['views']), cycle['fullscreen'])
        log=[json.loads(s) for s in (PLAYER/'profile/neo_eslyric/diagnostics.jsonl').read_text(encoding='utf-8').splitlines() if s.startswith('{')]
        # The launcher saves the pre-run log offset, keeping earlier phases intact.
        log_start=int((EVIDENCE/'stage2a-log-start.txt').read_text())
        environments=[r for r in log[log_start:] if r.get('event')=='environment']
        check('single WebView2 environment creation', len(environments)==1, environments)
        report['systemDefaultsAfter']=default_endpoints()
        check('all Windows default endpoint roles unchanged', defaults==report['systemDefaultsAfter'])
        report['passed']=True
    except Exception as error:
        report['failure']=str(error)
        raise
    finally:
        report['checksPassed']=sum(x['passed'] for x in checks)
        report['checksTotal']=len(checks)
        (EVIDENCE/'stage2a-portable.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'passed':report['passed'],'checks':len(checks),'evidence':'evidence/stage2a-portable.json'},ensure_ascii=False))


if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8',errors='replace')
    run()
