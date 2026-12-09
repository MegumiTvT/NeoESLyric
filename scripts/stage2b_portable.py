"""Real Stage 2B acceptance, limited to the project-owned portable player.

Run only after installing the current component and enabling ``neo-test-mode``.
The transparent-window backing surface is a separate-process Win32 application
(this Python process), so click-through cannot pass through a same-thread-only
HTTRANSPARENT implementation. Input is guarded by foreground and hit-window checks.
The script exits/restarts only the verified project portable executable when testing
restoration. It never writes the primary player's profile or changes system settings.
"""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import os
import subprocess
import sys
import threading
import time

import physical_space_acceptance as physical
from portable_acceptance import commands, windows

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence'
U = C.windll.user32
G = C.windll.gdi32
K = C.windll.kernel32
LRESULT = C.c_ssize_t
WNDPROC = C.WINFUNCTYPE(LRESULT, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
U.DefWindowProcW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
U.DefWindowProcW.restype = LRESULT
U.GetWindowLongPtrW.argtypes = [W.HWND, C.c_int]
U.GetWindowLongPtrW.restype = C.c_ssize_t
U.CreateWindowExW.argtypes = [W.DWORD, W.LPCWSTR, W.LPCWSTR, W.DWORD,
                            C.c_int, C.c_int, C.c_int, C.c_int, W.HWND,
                            W.HMENU, W.HINSTANCE, W.LPVOID]
U.CreateWindowExW.restype = W.HWND
U.SetWindowPos.argtypes = [W.HWND, W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT]
U.GetWindowRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.MoveWindow.argtypes = [W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.BOOL]
U.WindowFromPoint.argtypes = [W.POINT]
U.WindowFromPoint.restype = W.HWND
U.GetDC.argtypes = [W.HWND]
U.GetDC.restype = W.HDC
U.ReleaseDC.argtypes = [W.HWND, W.HDC]
U.FillRect.argtypes = [W.HDC, C.POINTER(W.RECT), W.HBRUSH]
U.GetMessageW.argtypes = [C.POINTER(W.MSG), W.HWND, W.UINT, W.UINT]
U.GetMessageW.restype = C.c_int
U.TranslateMessage.argtypes = [C.POINTER(W.MSG)]
U.DispatchMessageW.argtypes = [C.POINTER(W.MSG)]
U.DispatchMessageW.restype = LRESULT
U.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
U.DestroyWindow.argtypes = [W.HWND]
U.IsWindow.argtypes = [W.HWND]
U.IsWindow.restype = W.BOOL
K.GetModuleHandleW.argtypes = [W.LPCWSTR]
K.GetModuleHandleW.restype = W.HMODULE
G.CreateSolidBrush.argtypes = [W.DWORD]
G.CreateSolidBrush.restype = W.HBRUSH
G.DeleteObject.argtypes = [W.HGDIOBJ]
U.InvalidateRect.argtypes = [W.HWND, C.POINTER(W.RECT), W.BOOL]
U.ValidateRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.UpdateWindow.argtypes = [W.HWND]
U.LoadCursorW.argtypes = [W.HINSTANCE, C.c_void_p]
U.LoadCursorW.restype = W.HANDLE


class WNDCLASS(C.Structure):
    _fields_ = [('style', W.UINT), ('lpfnWndProc', WNDPROC), ('cbClsExtra', C.c_int),
                ('cbWndExtra', C.c_int), ('hInstance', W.HINSTANCE), ('hIcon', W.HICON),
                ('hCursor', W.HANDLE), ('hbrBackground', W.HBRUSH),
                ('lpszMenuName', W.LPCWSTR), ('lpszClassName', W.LPCWSTR)]


U.RegisterClassW.argtypes = [C.POINTER(WNDCLASS)]


class Backdrop:
    """Opaque, task-owned cross-process click/wheel receiver and pixel reference."""
    def __init__(self):
        self.hwnd = None
        self.color = (255, 255, 255)
        self.clicks = 0
        self.wheels = 0
        self.error = None
        self.ready = threading.Event()
        self.callback = WNDPROC(self._wndproc)
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()
        if not self.ready.wait(5) or self.error or not self.hwnd:
            raise RuntimeError(f'Cannot create isolated input backing window: {self.error}')

    def _paint(self, hwnd):
        dc = U.GetDC(hwnd)
        brush = G.CreateSolidBrush(self.color[0] | self.color[1] << 8 | self.color[2] << 16)
        r = W.RECT()
        try:
            U.GetClientRect(hwnd, C.byref(r))
            U.FillRect(dc, C.byref(r), brush)
        finally:
            G.DeleteObject(brush)
            U.ReleaseDC(hwnd, dc)
        U.ValidateRect(hwnd, None)

    def _wndproc(self, hwnd, msg, wp, lp):
        if msg in (0x000F, 0x0014):
            self._paint(hwnd)
            return 1 if msg == 0x0014 else 0
        if msg == 0x0201:
            self.clicks += 1
            return 0
        if msg == 0x020A:
            self.wheels += 1
            return 0
        if msg == 0x0010:
            U.DestroyWindow(hwnd)
            return 0
        if msg == 0x0002:
            U.PostQuitMessage(0)
            return 0
        return U.DefWindowProcW(hwnd, msg, wp, lp)

    def _run(self):
        try:
            instance = K.GetModuleHandleW(None)
            name = f'NeoESLyricStage2BBackdrop{os.getpid()}'
            cls = WNDCLASS(lpfnWndProc=self.callback, hInstance=instance,
                           hCursor=U.LoadCursorW(None, C.c_void_p(32512)), lpszClassName=name)
            if not U.RegisterClassW(C.byref(cls)):
                raise C.WinError()
            self.hwnd = U.CreateWindowExW(0x00000008 | 0x00000080, name,
                'NeoESLyric Stage2B task-owned input and transparency target',
                0x80000000 | 0x10000000, 0, 0, 640, 480, None, None, instance, None)
            if not self.hwnd:
                raise C.WinError()
            self.ready.set()
            msg = W.MSG()
            while U.GetMessageW(C.byref(msg), None, 0, 0) > 0:
                U.TranslateMessage(C.byref(msg))
                U.DispatchMessageW(C.byref(msg))
        except Exception as error:
            self.error = str(error)
            self.ready.set()

    def place(self, bounds, overlay_hwnd):
        left, top, right, bottom = bounds
        self.bounds = [left - 16, top - 16, right + 16, bottom + 16]
        U.SetWindowPos(self.hwnd, W.HWND(-1), left - 16, top - 16,
                       right - left + 32, bottom - top + 32, 0x0040)
        self.activate()
        U.SetWindowPos(overlay_hwnd, W.HWND(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010)
        time.sleep(.25)

    def activate(self):
        """Focus the task-owned bottom application without generating any input."""
        current = K.GetCurrentThreadId()
        foreground = U.GetForegroundWindow()
        threads = [U.GetWindowThreadProcessId(foreground, None) if foreground else 0,
                   U.GetWindowThreadProcessId(self.hwnd, None)]
        attached = []
        try:
            for thread in dict.fromkeys(threads):
                if thread and thread != current:
                    if not U.AttachThreadInput(current, thread, True):
                        raise RuntimeError('Cannot temporarily focus task-owned input bottom application')
                    attached.append(thread)
            U.SetForegroundWindow(self.hwnd)
            U.SetFocus(self.hwnd)
        finally:
            for thread in reversed(attached):
                U.AttachThreadInput(current, thread, False)

    def set_color(self, color):
        self.color = color
        U.InvalidateRect(self.hwnd, None, True)
        U.UpdateWindow(self.hwnd)
        time.sleep(.15)

    def close(self):
        if self.hwnd and U.IsWindow(self.hwnd):
            U.PostMessageW(self.hwnd, 0x0010, 0, 0)
        self.thread.join(3)


SNAPSHOT = r"""(() => {
 const d=window.neoDiagnostics();
 const line=document.querySelector('.lyric-line.active');
 const style=e=>e?{display:getComputedStyle(e).display,opacity:getComputedStyle(e).opacity,
   background:getComputedStyle(e).backgroundColor,shadow:getComputedStyle(e).textShadow,
   width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}:null;
 return {diagnostic:d,href:location.href,innerWidth,innerHeight,
 title:document.querySelector('#track-title')?.textContent,
 body:style(document.body),app:style(document.querySelector('#app')),activeText:line?.textContent,
 active:style(line),image:{complete:document.querySelector('#album-cover')?.complete,
 naturalWidth:document.querySelector('#album-cover')?.naturalWidth},
 ruby:[...document.querySelectorAll('rt')].slice(0,16).map(e=>e.textContent),
 menu:[...document.querySelectorAll('#menu button')].map(e=>e.textContent),
 physical:window.__neo2BInput||{clicks:0,wheels:0},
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
    raise AssertionError(f'{label}: {json.dumps(last, ensure_ascii=False)[:4500]}')


def send(kind, **fields):
    value = {'type': kind, **fields}
    return physical.probe('(() => {window.chrome.webview.postMessage(' + json.dumps(value) + ');return true;})()')


def overlay(target, action, **fields):
    return send('overlay_command', target=target, action=action, **fields)


def mode_view(mode, timeout=20):
    deadline = time.monotonic() + timeout
    old = physical.panel_id
    try:
        while time.monotonic() < deadline:
            physical.panel_id = old
            seed = snap()
            view = next((v for v in seed['views'] if v['viewMode'] == mode and v['ready']), None)
            if view:
                physical.panel_id = view['panelId']
                result = snap()
                physical.validate_panel(result['panelHwnd'])
                return result
            time.sleep(.15)
        raise AssertionError(f'{mode} ready view did not appear')
    finally:
        physical.panel_id = old


def rect(hwnd):
    value = W.RECT()
    if not U.GetWindowRect(hwnd, C.byref(value)):
        raise RuntimeError('Cannot inspect verified portable window geometry')
    return [value.left, value.top, value.right, value.bottom]


def state(snapshot, target):
    return snapshot.get('overlays', snapshot.get('windowState', snapshot.get('window_state', {})))[target]


def record_input():
    return physical.probe("""(() => {if(!window.__neo2BInput){window.__neo2BInput={clicks:0,wheels:0};
 document.addEventListener('pointerdown',()=>window.__neo2BInput.clicks++,true);
 document.addEventListener('wheel',()=>window.__neo2BInput.wheels++,{capture:true,passive:true});}
 return window.__neo2BInput;})()""")['result']


def guarded_input(backdrop, portable_hwnd, x, y, wheel=False):
    """Only send input over a task-created backdrop or verified portable overlay."""
    physical.validate_panel(portable_hwnd)
    overlay_root = U.GetAncestor(portable_hwnd, 2)
    allowed = {int(overlay_root), int(backdrop.hwnd)}
    if int(U.GetAncestor(U.GetForegroundWindow(), 2) or 0) not in allowed:
        raise RuntimeError('Task-owned input target lost foreground; no input emitted')
    hit = U.WindowFromPoint(W.POINT(x, y))
    if int(U.GetAncestor(hit, 2) or 0) not in allowed:
        raise RuntimeError('Input location is not over task-owned windows')
    U.SetCursorPos(x, y)
    time.sleep(.08)
    if wheel:
        values = [physical.INPUT(type=0, mi=physical.MOUSEINPUT(mouseData=120, dwFlags=0x0800))]
    else:
        values = [physical.INPUT(type=0, mi=physical.MOUSEINPUT(dwFlags=2)),
                  physical.INPUT(type=0, mi=physical.MOUSEINPUT(dwFlags=4))]
    inputs = (physical.INPUT * len(values))(*values)
    if U.SendInput(len(inputs), inputs, C.sizeof(physical.INPUT)) != len(inputs):
        raise RuntimeError('Windows did not accept every guarded input event')
    time.sleep(.25)


def transparency_pixels(backdrop, hwnd):
    from PIL import ImageGrab
    bounds = rect(hwnd)
    width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
    points = [(10, 10), (width - 11, 10), (10, height - 11), (width - 11, height - 11)]
    samples = []
    for color in [(255, 255, 255), (28, 34, 46)]:
        backdrop.set_color(color)
        U.SetCursorPos(backdrop.bounds[0] + 3, backdrop.bounds[1] + 3)
        time.sleep(.9)
        picture = ImageGrab.grab(bbox=tuple(bounds)).convert('RGB')
        values = [picture.getpixel(point) for point in points]
        errors = [max(abs(a - b) for a, b in zip(value, color)) for value in values]
        pixels = zip(*[iter(picture.tobytes())]*3)
        visible = sum(max(abs(a-b) for a,b in zip(pixel,color)) > 12 for pixel in pixels)
        samples.append({'backdrop': color, 'points': points, 'pixels': values, 'maximumChannelErrors': errors,
                        'visibleForegroundPixels': visible, 'pixelCount': width*height})
    return samples


def screenshot(backdrop, name):
    from PIL import ImageGrab
    output = EVIDENCE / name
    ImageGrab.grab(bbox=tuple(backdrop.bounds)).save(output)
    return str(output)


def floating_opacity_pixels(backdrop, panel):
    """Exercise the real range input with trusted keys and sample real DComp pixels."""
    from PIL import ImageGrab
    hwnd = panel['panelHwnd']
    root = U.GetAncestor(hwnd, 2)
    backdrop.place(rect(root), root)
    backdrop.set_color((255, 255, 255))
    physical.activate_target(hwnd)
    physical.probe("(() => {const s=document.querySelector('#floating-opacity');if(!s)throw Error('missing floating opacity range');s.focus();return true;})()")
    bounds = rect(root)
    width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
    points = [(20, height - 30), (width - 21, height - 30), (20, height // 2), (width - 21, height // 2)]
    samples = []
    for key, expected in [(0x24, .25), (0x23, 1)]:
        physical.press(key)  # Home/End on the focused native-rendered HTML range.
        sample = wait(lambda x: abs(state(x, 'floating')['opacity'] - expected) < .001, 'trusted opacity slider native synchronization')
        time.sleep(.3)
        picture = ImageGrab.grab(bbox=tuple(bounds)).convert('RGB')
        samples.append({'opacity': expected, 'pixels': [picture.getpixel(point) for point in points],
                        'nativeOpacity': state(sample, 'floating')['opacity']})
    differences = [sum(low) / 3 - sum(high) / 3 for low, high in zip(samples[0]['pixels'], samples[1]['pixels'])]
    return {'backdrop': [255, 255, 255], 'points': points, 'samples': samples, 'brightnessDifferences': differences}


def player_pid(hwnd):
    value = W.DWORD()
    U.GetWindowThreadProcessId(hwnd, C.byref(value))
    physical.validate_panel(hwnd)
    return value.value


def await_exit(pid, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        handle = K.OpenProcess(0x1000 | 0x00100000, False, pid)
        if not handle:
            return True
        try:
            K.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
            K.WaitForSingleObject.restype = W.DWORD
            if K.WaitForSingleObject(handle, 0) == 0:
                return True
        finally:
            K.CloseHandle(handle)
        time.sleep(.15)
    return False


def run():
    U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    for marker in ('portable_mode_enabled', 'neo-test-mode'):
        if not (PLAYER / marker).exists():
            raise RuntimeError(f'Isolated portable marker missing: {marker}')
    checks = []
    report = {'scope': str(PLAYER), 'inputMethod': 'guarded real Windows SendInput; separate-process Win32 backdrop',
              'checks': checks, 'passed': False}
    backdrop = None
    embedded_id = None
    player_process = None

    def check(name, condition, detail=None):
        checks.append({'name': name, 'passed': bool(condition), 'detail': detail})
        if not condition:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))

    try:
        physical.panel_id = None
        first = snap()
        embedded = next(v for v in first['views'] if v['viewMode'] == 'panel' and v['ready'])
        embedded_id = embedded['panelId']
        physical.panel_id = embedded_id
        pid = player_pid(embedded['panelHwnd'])
        manifest = json.loads((ROOT / 'tests/fixtures/stage1b/manifest.json').read_text(encoding='utf-8'))
        fixture, second = manifest['fixtures'][:2]
        commands('/immediate', fixture['path'], second['path'])
        wait(lambda x: x['result']['title'] == fixture['title'] and x['result']['diagnostic']['workerReady'], 'real local fixture lyrics')
        send('seek', positionMs=2500)
        send('play_pause')
        wait(lambda x: x['host']['isPaused'], 'pause fixture for transparent screenshot')
        overlay('desktop', 'close')
        wait(lambda x: not state(x, 'desktop')['open'], 'reset prior test overlay')
        overlay('desktop', 'unlock')
        overlay('desktop', 'open')
        desktop = mode_view('desktop')
        physical.panel_id = desktop['panelId']
        desktop = wait(lambda x: x['result']['diagnostic']['workerReady'], 'desktop annotation')
        desktop_native = next(view for view in desktop['views'] if view['panelId'] == desktop['panelId'])
        dhwnd = U.GetAncestor(desktop['panelHwnd'], 2)
        physical.validate_panel(dhwnd)
        report['desktop'] = desktop
        check('desktop uses CompositionController with transparent alpha',
              desktop_native.get('compositionEnabled') is True and desktop_native.get('defaultBackgroundAlpha') == 0,
              {key: desktop_native.get(key) for key in ('compositionEnabled', 'defaultBackgroundAlpha', 'directComposition')})
        ex_style, style = U.GetWindowLongPtrW(dhwnd, -20), U.GetWindowLongPtrW(dhwnd, -16)
        check('desktop popup is no-redirection topmost toolwindow without layered colorkey',
              bool(style & 0x80000000) and ex_style & 0x00200088 == 0x00200088 and not ex_style & 0x00080000,
              {'style': style, 'exStyle': ex_style})
        check('desktop current line ruby and Mora fallback render without errors',
              desktop['result']['diagnostic']['lineCount'] == 5 and desktop['result']['diagnostic']['rtCount'] > 0
              and 'mora' in desktop['result']['diagnostic']['timingModes']
              and not desktop['result']['diagnostic']['errors'], desktop['result']['diagnostic'])
        check('desktop CSS root background is fully transparent',
              desktop['result']['body']['background'] == 'rgba(0, 0, 0, 0)'
              and desktop['result']['app']['background'] == 'rgba(0, 0, 0, 0)',
              {'body': desktop['result']['body'], 'app': desktop['result']['app']})
        backdrop = Backdrop()
        backdrop.place(rect(dhwnd), dhwnd)
        overlay('desktop', 'unlock')
        wait(lambda x: not state(x, 'desktop')['locked'], 'desktop unlocked')
        counts = record_input()
        before = [backdrop.clicks, backdrop.wheels]
        bounds = rect(dhwnd)
        x, y = (bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2
        guarded_input(backdrop, desktop['panelHwnd'], x, y)
        guarded_input(backdrop, desktop['panelHwnd'], x, y, wheel=True)
        unlocked = snap()['result']['physical']
        check('unlocked desktop receives real pointer and wheel without leaking to background',
              unlocked['clicks'] > counts['clicks'] and unlocked['wheels'] > counts['wheels']
              and [backdrop.clicks, backdrop.wheels] == before,
              {'beforeBackdrop': before, 'afterBackdrop': [backdrop.clicks, backdrop.wheels], 'web': unlocked})
        overlay('desktop', 'lock')
        locked = wait(lambda x: state(x, 'desktop')['locked'], 'desktop locked')
        check('locked desktop sets WS_EX_TRANSPARENT', bool(U.GetWindowLongPtrW(dhwnd, -20) & 0x20))
        check('locked desktop enables cross-process input hit testing while retaining live composition',
              bool(U.GetWindowLongPtrW(dhwnd, -20) & 0x80000) and state(locked, 'desktop')['compositionEnabled'])
        backdrop.activate()
        U.SetWindowPos(dhwnd, W.HWND(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010)
        before = [backdrop.clicks, backdrop.wheels]
        guarded_input(backdrop, desktop['panelHwnd'], x, y)
        guarded_input(backdrop, desktop['panelHwnd'], x, y, wheel=True)
        check('locked desktop real clicks and wheels pass into separate-process application',
              backdrop.clicks == before[0] + 1 and backdrop.wheels == before[1] + 1,
              {'before': before, 'after': [backdrop.clicks, backdrop.wheels], 'backdropPid': os.getpid(), 'playerPid': pid})
        report['transparency'] = transparency_pixels(backdrop, dhwnd)
        check('DirectComposition preserves white and dark backing pixels at all four corners',
              all(error <= 2 for case in report['transparency'] for error in case['maximumChannelErrors']), report['transparency'])
        check('live lyric foreground remains visible on white and dark backgrounds',
              all(200 < case['visibleForegroundPixels'] < case['pixelCount']*.6 for case in report['transparency']), report['transparency'])
        backdrop.set_color((255, 255, 255))
        time.sleep(.3)
        report['desktopScreenshot'] = screenshot(backdrop, 'stage2b-desktop.png')
        physical.panel_id = embedded_id
        overlay('desktop', 'unlock')
        unlocked_state = wait(lambda x: not state(x, 'desktop')['locked'], 'DUI unlock while desktop click-through')
        check('DUI command unlocks desktop without touching locked window', not U.GetWindowLongPtrW(dhwnd, -20) & 0x20, state(unlocked_state, 'desktop'))
        physical.panel_id = desktop['panelId']
        original = rect(dhwnd)
        moved = [original[0] + 17, original[1] - 13, original[2] + 54, original[3] - 13]
        U.MoveWindow(dhwnd, moved[0], moved[1], moved[2] - moved[0], moved[3] - moved[1], True)
        time.sleep(.4)
        persisted_desktop = rect(dhwnd)
        overlay('desktop', 'lock')
        physical.panel_id = embedded_id
        overlay('desktop', 'close')
        wait(lambda x: not state(x, 'desktop')['open'], 'desktop close')
        check('desktop controller closes without destroying DUI', not U.IsWindow(dhwnd) and snap()['panelId'] == embedded_id)
        overlay('desktop', 'open')
        reopened = mode_view('desktop')
        dhwnd = U.GetAncestor(reopened['panelHwnd'], 2)
        physical.panel_id = reopened['panelId']
        wait(lambda x: x['result']['diagnostic']['workerReady'], 'desktop reopen lyrics')
        check('desktop position width and lock survive close/open', rect(dhwnd) == persisted_desktop and U.GetWindowLongPtrW(dhwnd, -20) & 0x20,
              {'expectedBounds': persisted_desktop, 'actualBounds': rect(dhwnd), 'exStyle': U.GetWindowLongPtrW(dhwnd, -20)})
        physical.panel_id = embedded_id
        overlay('floating', 'open')
        floating = mode_view('floating')
        physical.panel_id = floating['panelId']
        floating = wait(lambda x: x['result']['diagnostic']['workerReady'] and x['result']['diagnostic']['rtCount'] > 0, 'floating annotation')
        fhwnd = U.GetAncestor(floating['panelHwnd'], 2)
        physical.validate_panel(fhwnd)
        report['floating'] = floating
        check('floating popup is topmost toolwindow with compact multiline ruby',
              U.GetWindowLongPtrW(fhwnd, -16) & 0x80000000 and U.GetWindowLongPtrW(fhwnd, -20) & 0x88 == 0x88
              and floating['result']['diagnostic']['lineCount'] == 5 and not floating['result']['overflow'])
        report['floatingOpacitySamples'] = floating_opacity_pixels(backdrop, floating)
        check('trusted floating opacity slider changes actual white-backed composition pixels',
              all(value >= 15 for value in report['floatingOpacitySamples']['brightnessDifferences']),
              report['floatingOpacitySamples'])
        overlay('floating', 'opacity', value=.72)
        opacity = wait(lambda x: abs(state(x, 'floating')['opacity'] - .72) < .001, 'floating opacity adjustment')
        check('floating opacity updates native state', True, state(opacity, 'floating'))
        original = rect(fhwnd)
        U.MoveWindow(fhwnd, original[0] + 19, original[1] + 11,
                     original[2] - original[0] + 31, original[3] - original[1] + 23, True)
        time.sleep(.4)
        persisted_floating = rect(fhwnd)
        backdrop.place(persisted_floating, fhwnd)
        backdrop.set_color((28, 34, 46))
        U.SetCursorPos(backdrop.bounds[0] + 3, backdrop.bounds[1] + 3)
        time.sleep(.6)
        report['floatingScreenshot'] = screenshot(backdrop, 'stage2b-floating.png')
        backdrop.close()
        backdrop = None
        physical.panel_id = embedded_id
        send('enter_fullscreen')
        fullscreen = mode_view('fullscreen')
        views = [reopened, floating, fullscreen, snap()]
        check('all four views share one exact environment and browser PID',
              len({v['environmentIdentity'] for v in views}) == 1
              and len({v['browserProcessId'] for v in views}) == 1,
              [{'viewMode': v['viewMode'], 'environmentIdentity': v['environmentIdentity'], 'browserProcessId': v['browserProcessId']} for v in views])
        send('next')
        next_tracks = []
        for view in views:
            physical.panel_id = view['panelId']
            value = wait(lambda x: x['result']['title'] == second['title'] and x['result']['diagnostic']['workerReady']
                         and x['result']['image']['naturalWidth'] == 512, 'shared track lyrics and cover')
            next_tracks.append({'viewMode': value['viewMode'], 'trackId': value['result']['diagnostic']['trackId'],
                                'lines': value['result']['diagnostic']['lineCount'], 'positionMs': value['host']['positionMs']})
        check('four views receive same new track lyrics and cover', len({v['trackId'] for v in next_tracks}) == 1 and all(v['lines'] == 5 for v in next_tracks), next_tracks)
        physical.panel_id = fullscreen['panelId']
        send('exit_fullscreen')
        physical.panel_id = embedded_id
        wait(lambda x: not x['fullscreen']['isOpen'], 'fullscreen closure')
        overlay('floating', 'close')
        wait(lambda x: not state(x, 'floating')['open'], 'floating close')
        check('floating close releases its top-level window', not U.IsWindow(fhwnd))
        overlay('floating', 'open')
        floating = mode_view('floating')
        fhwnd = U.GetAncestor(floating['panelHwnd'], 2)
        check('floating position size opacity survive close/open',
              rect(fhwnd) == persisted_floating and abs(state(snap(), 'floating')['opacity'] - .72) < .001,
              {'expected': persisted_floating, 'actual': rect(fhwnd), 'state': state(snap(), 'floating')})
        # Leave both overlays visible and desktop locked for a genuine app restart.
        before_exit = snap()
        report['beforeRestart'] = {'desktop': state(before_exit, 'desktop'), 'floating': state(before_exit, 'floating')}
        old_windows = [v['panelHwnd'] for v in before_exit['views']] + [dhwnd, fhwnd]
        commands('/exit')
        check('portable exits cleanly with overlay controllers and browser destroyed',
              await_exit(pid) and await_exit(before_exit['browserProcessId']) and all(not U.IsWindow(h) for h in old_windows),
              {'pid': pid, 'browserPid': before_exit['browserProcessId'], 'handles': old_windows})
        player_process = subprocess.Popen([str(PLAYER / 'foobar2000.exe')], cwd=PLAYER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        physical.panel_id = None
        deadline = time.monotonic() + 25
        restored = None
        while time.monotonic() < deadline:
            try:
                restored = snap()
                if any(v['viewMode'] == 'panel' and v['ready'] for v in restored['views']):
                    break
            except (TimeoutError, ValueError):
                time.sleep(.2)
        if restored is None:
            raise AssertionError('portable did not restore its panel after restart')
        embedded_id = next(v['panelId'] for v in restored['views'] if v['viewMode'] == 'panel' and v['ready'])
        physical.panel_id = embedded_id
        restored = wait(lambda x: state(x, 'desktop')['open'] and state(x, 'floating')['open'], 'restored overlays')
        rd, rf = mode_view('desktop'), mode_view('floating')
        check('portable restart restores desktop bounds and locked state',
              rect(U.GetAncestor(rd['panelHwnd'], 2)) == persisted_desktop and state(restored, 'desktop')['locked'], state(restored, 'desktop'))
        check('portable restart restores floating bounds and opacity',
              rect(U.GetAncestor(rf['panelHwnd'], 2)) == persisted_floating and abs(state(restored, 'floating')['opacity'] - .72) < .001, state(restored, 'floating'))
        check('restored overlays reuse one environment and browser PID',
              rd['environmentIdentity'] == rf['environmentIdentity'] == restored['environmentIdentity']
              and rd['browserProcessId'] == rf['browserProcessId'] == restored['browserProcessId'])
        overlay('desktop', 'unlock')
        wait(lambda x: not state(x, 'desktop')['locked'], 'restored locked desktop can still unlock')
        overlay('desktop', 'close')
        overlay('floating', 'close')
        send('previous')
        survivor = wait(lambda x: x['result']['title'] == fixture['title'] and x['result']['diagnostic']['workerReady'], 'DUI after both overlays destroyed')
        check('closing all overlays preserves DUI playback and lyric broadcasts',
              all(v['viewMode'] in ('panel', 'fullscreen') for v in survivor['views'])
              and not survivor['fullscreen']['isOpen']
              and not state(survivor, 'desktop')['open'] and not state(survivor, 'floating')['open']
              and survivor['result']['diagnostic']['lineCount'] == 5,
              {'views': [v['viewMode'] for v in survivor['views']], 'fullscreen': survivor['fullscreen'],
               'desktop': state(survivor, 'desktop'), 'floating': state(survivor, 'floating'),
               'lineCount': survivor['result']['diagnostic']['lineCount']})
        report['afterRestart'] = survivor
        final_pid = player_pid(survivor['panelHwnd'])
        final_handles = [v['panelHwnd'] for v in survivor['views']]
        commands('/exit')
        check('final portable shutdown leaves no lyric windows or residual browser',
              await_exit(final_pid) and await_exit(survivor['browserProcessId']) and all(not U.IsWindow(h) for h in final_handles),
              {'pid': final_pid, 'browserPid': survivor['browserProcessId']})
        report['passed'] = True
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        if backdrop:
            backdrop.close()
        physical.panel_id = embedded_id
        report['checksPassed'] = sum(item['passed'] for item in checks)
        report['checksTotal'] = len(checks)
        EVIDENCE.mkdir(exist_ok=True)
        (EVIDENCE / 'stage2b-portable.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checks': len(checks), 'evidence': 'evidence/stage2b-portable.json'}, ensure_ascii=False))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    run()
