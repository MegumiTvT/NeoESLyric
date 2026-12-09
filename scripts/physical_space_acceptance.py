"""Trusted Windows input test, restricted to this project's portable player.

Run after installing the current build and playing a synthetic fixture:
    python -B scripts/physical_space_acceptance.py
This script does not start/stop players or install components. It writes its own
test string to the clipboard when checking Ctrl+C/V; it never reads clipboard data.
"""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import os
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
OUTPUT = ROOT / 'evidence/portable-physical-space.json'
U = C.windll.user32
K = C.windll.kernel32
ULONG_PTR = C.c_size_t


class MOUSEINPUT(C.Structure):
    _fields_ = [('dx', W.LONG), ('dy', W.LONG), ('mouseData', W.DWORD),
                ('dwFlags', W.DWORD), ('time', W.DWORD), ('dwExtraInfo', ULONG_PTR)]


class KEYBDINPUT(C.Structure):
    _fields_ = [('wVk', W.WORD), ('wScan', W.WORD), ('dwFlags', W.DWORD),
                ('time', W.DWORD), ('dwExtraInfo', ULONG_PTR)]


class INPUTUNION(C.Union):
    _fields_ = [('mi', MOUSEINPUT), ('ki', KEYBDINPUT)]


class INPUT(C.Structure):
    _anonymous_ = ('payload',)
    _fields_ = [('type', W.DWORD), ('payload', INPUTUNION)]


U.SendInput.argtypes = [W.UINT, C.POINTER(INPUT), C.c_int]
U.SendInput.restype = W.UINT
U.GetAncestor.argtypes = [W.HWND, W.UINT]
U.GetAncestor.restype = W.HWND
U.GetForegroundWindow.restype = W.HWND
U.GetWindowThreadProcessId.argtypes = [W.HWND, C.POINTER(W.DWORD)]
U.GetWindowThreadProcessId.restype = W.DWORD
U.GetClientRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.ClientToScreen.argtypes = [W.HWND, C.POINTER(W.POINT)]
U.SetForegroundWindow.argtypes = [W.HWND]
U.SetForegroundWindow.restype = W.BOOL
U.BringWindowToTop.argtypes = [W.HWND]
U.BringWindowToTop.restype = W.BOOL
U.SetFocus.argtypes = [W.HWND]
U.SetFocus.restype = W.HWND
U.AttachThreadInput.argtypes = [W.DWORD, W.DWORD, W.BOOL]
U.AttachThreadInput.restype = W.BOOL
U.ShowWindow.argtypes = [W.HWND, C.c_int]
K.GetCurrentThreadId.restype = W.DWORD
K.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]
K.OpenProcess.restype = W.HANDLE
K.QueryFullProcessImageNameW.argtypes = [W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD)]
K.CloseHandle.argtypes = [W.HANDLE]

panel_id = None
target_root = None


def write_probe(request):
    """Publish a complete request; the native timer must never see a truncation."""
    target = PLAYER / 'neo-probe.json'
    for path in (PLAYER, target):
        if path.is_symlink() or getattr(path, 'is_junction', lambda: False)():
            raise RuntimeError('Portable probe paths must be ordinary project-owned paths')
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Expected project-owned portable player marker')
    temporary = PLAYER / ('.neo-probe-' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as stream:
            stream.write(json.dumps(request, ensure_ascii=False))
        deadline = time.monotonic() + 2
        while True:
            try:
                os.replace(temporary, target)
                return
            except PermissionError:
                # A native reader may briefly hold the old request on Windows.
                if time.monotonic() >= deadline:
                    raise
                time.sleep(.005)
    finally:
        if temporary.exists():
            subprocess.run([sys.executable, '-B', str(ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'),
                str(temporary), '--reason', '清理未发布的便携验收临时探针'],
                cwd=ROOT.parents[1], check=True, capture_output=True, timeout=30)


def probe(script, timeout=8, host_message=None, menu_command_index=None, native_message=None, menu_query_index=None):
    request_id = uuid.uuid4().hex
    request = {'id': request_id, 'script': script}
    if host_message is not None:
        request['hostMessage'] = host_message
    if menu_command_index is not None:
        request['menuCommandIndex'] = menu_command_index
    if native_message is not None:
        request['message'] = native_message
    if menu_query_index is not None:
        request['menuQueryIndex'] = menu_query_index
    if panel_id:
        request['panelId'] = panel_id
    write_probe(request)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            response = json.loads((PLAYER / 'neo-probe-result.json').read_text(encoding='utf-8'))
            if response.get('id') == request_id:
                if response.get('hr') != 0:
                    raise RuntimeError(f'ExecuteScript failed: {response["hr"]}')
                return response
        except (ValueError, OSError):
            pass
        time.sleep(.08)
    raise TimeoutError('Portable WebView2 probe timed out')


def validate_panel(hwnd):
    pid = W.DWORD()
    U.GetWindowThreadProcessId(hwnd, C.byref(pid))
    process = K.OpenProcess(0x1000, False, pid.value)
    if not process:
        raise RuntimeError('Cannot verify the target process path')
    try:
        name = C.create_unicode_buffer(32768)
        size = W.DWORD(len(name))
        if not K.QueryFullProcessImageNameW(process, 0, name, C.byref(size)):
            raise RuntimeError('Cannot identify the target process')
        if Path(name.value).resolve() != (PLAYER / 'foobar2000.exe').resolve():
            raise RuntimeError('Refusing input outside the project portable player')
    finally:
        K.CloseHandle(process)


def require_foreground():
    if U.GetAncestor(U.GetForegroundWindow(), 2) != target_root:
        raise RuntimeError('Portable test window lost foreground; no more input sent')


def activate_target(hwnd):
    """Activate only a verified portable window, with temporary input attachment.

    No input is sent here. Attachments exist only around the documented Win32
    activation calls, and are detached even when activation raises an error.
    """
    global target_root
    validate_panel(hwnd)
    root = U.GetAncestor(hwnd, 2)
    if not root:
        raise RuntimeError('Portable target has no root window')
    validate_panel(root)
    current_thread = K.GetCurrentThreadId()
    foreground = U.GetForegroundWindow()
    foreground_thread = U.GetWindowThreadProcessId(foreground, None) if foreground else 0
    target_thread = U.GetWindowThreadProcessId(root, None)
    attached = []
    try:
        # AttachThreadInput creates no global settings and does not activate the
        # previous foreground window. All window operations below target root/hwnd.
        for thread_id in dict.fromkeys((foreground_thread, target_thread)):
            if thread_id and thread_id != current_thread:
                if not U.AttachThreadInput(current_thread, thread_id, True):
                    raise RuntimeError(f'Cannot temporarily attach input thread {thread_id}')
                attached.append(thread_id)
        U.ShowWindow(root, 9)
        U.BringWindowToTop(root)
        U.SetForegroundWindow(root)
        U.SetFocus(hwnd)
    finally:
        for thread_id in reversed(attached):
            U.AttachThreadInput(current_thread, thread_id, False)
    target_root = root
    time.sleep(.2)
    require_foreground()
    return root


def emit(events):
    require_foreground()
    values = (INPUT * len(events))(*events)
    if U.SendInput(len(values), values, C.sizeof(INPUT)) != len(values):
        raise RuntimeError('Windows SendInput did not accept every input event')


def key(vk, up=False):
    return INPUT(type=1, ki=KEYBDINPUT(wVk=vk, dwFlags=2 if up else 0))


def press(vk):
    emit([key(vk), key(vk, True)])
    time.sleep(.15)


def control(vk):
    emit([key(0x11), key(vk), key(vk, True), key(0x11, True)])
    time.sleep(.15)


def host_state():
    return probe('({keys:window.__neoPhysicalKeys || [], diagnostic:window.neoDiagnostics()})')


def wait_playing(expected):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        response = host_state()
        if response['host']['isPlaying'] == expected:
            return response
        time.sleep(.1)
    return response


def main():
    global panel_id, target_root
    for marker in ('portable_mode_enabled', 'neo-test-mode'):
        if not (PLAYER / marker).exists():
            raise RuntimeError(f'Isolated portable test marker is missing: {marker}')
    first = host_state()
    panel_id = first['panelId']
    hwnd = first['panelHwnd']
    validate_panel(hwnd)
    if not first['result']['diagnostic']['trackId']:
        raise RuntimeError('Play a synthetic fixture before running this test')
    activate_target(hwnd)
    geometry = probe("""(() => {
      if(window.__neoPhysicalHandler) document.removeEventListener('keydown',window.__neoPhysicalHandler,true);
      window.__neoPhysicalKeys=[];
      window.__neoPhysicalHandler=e=>window.__neoPhysicalKeys.push({key:e.key,repeat:e.repeat,ctrl:e.ctrlKey,trusted:e.isTrusted,target:e.target.tagName});
      document.addEventListener('keydown',window.__neoPhysicalHandler,true);
      const rect=document.querySelector('#viewport').getBoundingClientRect();
      return {x:rect.x+Math.min(20,rect.width/2),y:rect.y+Math.min(40,rect.height/2),width:innerWidth,height:innerHeight};
    })()""")['result']
    rect = W.RECT()
    U.GetClientRect(hwnd, C.byref(rect))
    point = W.POINT(round(geometry['x'] * (rect.right - rect.left) / geometry['width']),
                    round(geometry['y'] * (rect.bottom - rect.top) / geometry['height']))
    if not U.ClientToScreen(hwnd, C.byref(point)):
        raise RuntimeError('Cannot locate portable panel click point')
    U.SetCursorPos(point.x, point.y)
    emit([INPUT(type=0, mi=MOUSEINPUT(dwFlags=2)), INPUT(type=0, mi=MOUSEINPUT(dwFlags=4))])
    time.sleep(.2)
    before = host_state()
    initial = before['host']['isPlaying']
    press(0x20)
    first_space = wait_playing(not initial)
    press(0x20)
    second_space = wait_playing(initial)
    # Consecutive key-downs without a key-up must not toggle play/pause repeatedly.
    emit([key(0x20)])
    held_first = wait_playing(not initial)
    repeat_samples = []
    for _ in range(2):
        emit([key(0x20)])
        time.sleep(.2)
        repeat_samples.append(host_state())
    emit([key(0x20, True)])
    repeated = wait_playing(not initial)
    press(0x20)
    restored = wait_playing(initial)

    probe("""(() => {const d=document.querySelector('#search-dialog');if(!d.open)d.showModal();
      const i=document.querySelector('#search-query');i.value='AB';i.focus();i.setSelectionRange(1,1);return true;})()""")
    press(0x20)
    input_space = probe("({value:document.querySelector('#search-query').value,keys:window.__neoPhysicalKeys})")
    control(ord('A'))
    selected = probe("({start:document.querySelector('#search-query').selectionStart,end:document.querySelector('#search-query').selectionEnd})")
    control(ord('C'))
    probe("(() => {const i=document.querySelector('#search-query');i.value='';i.focus();return true;})()")
    control(ord('V'))
    pasted = probe("({value:document.querySelector('#search-query').value,keys:window.__neoPhysicalKeys})")
    probe("(() => {document.querySelector('#search-dialog').close();document.activeElement?.blur();return true;})()")
    after = host_state()
    trusted = [event for event in after['result']['keys'] if event['key'] == ' ' and event['trusted']]
    checks = {
        'firstSpaceToggled': first_space['host']['isPlaying'] != initial,
        'secondSpaceToggledBack': second_space['host']['isPlaying'] == initial,
        'heldSpaceToggledOnce': held_first['host']['isPlaying'] != initial and all(sample['host']['isPlaying'] == held_first['host']['isPlaying'] for sample in repeat_samples) and repeated['host']['isPlaying'] == held_first['host']['isPlaying'],
        'playbackRestored': restored['host']['isPlaying'] == initial,
        'trustedWindowsSpace': len(trusted) >= 5,
        'spaceTypedInInput': input_space['result']['value'] == 'A B',
        'ctrlASelectsAll': selected['result'] == {'start': 0, 'end': 3},
        'ctrlCVRoundTrip': pasted['result']['value'] == 'A B',
        'editingPreservedPlayback': input_space['host']['isPlaying'] == initial and pasted['host']['isPlaying'] == initial and after['host']['isPlaying'] == initial,
    }
    report = {
        'inputMethod': 'Windows SendInput → focused portable WebView2 (trusted DOM events)',
        'portablePath': str(PLAYER), 'physicalForwarded': all(checks.values()),
        'checks': checks, 'before': before, 'firstSpace': first_space,
        'secondSpace': second_space, 'heldSpaceFirstDown': held_first,
        'heldSpaceRepeatSamples': repeat_samples, 'heldSpace': repeated, 'restored': restored,
        'inputSpace': input_space, 'selected': selected, 'pasted': pasted, 'after': after,
    }
    OUTPUT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'physicalForwarded': report['physicalForwarded'], 'checks': checks, 'evidence': str(OUTPUT)}, ensure_ascii=False))
    if not report['physicalForwarded']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
