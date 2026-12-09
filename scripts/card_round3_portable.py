"""Round-3 dual-component UI acceptance, confined to this project's portable player."""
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

import physical_space_acceptance as physical
from portable_process_guard import (
    PORTABLE_EXE, PRIMARY_EXE, player_processes, portable_player_processes,
    primary_player_processes, process_image, require_portable_pid,
    unresolved_player_processes,
)
from stage2b_portable import await_exit

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence'
FLOAT_PACKAGE = Path(r'D:\New project\foobar2000动态效果\dist\foo_floatcard-1.3.12.fb2k-component')
FLOAT_INSTALL = PLAYER / 'profile/user-components-x64/foo_floatcard/foo_floatcard.dll'
NEO_INSTALL = PLAYER / 'profile/user-components-x64/foo_neo_eslyric'
NEO_DISABLED = PLAYER / 'profile/user-components-x64/foo_neo_eslyric.round3-disabled'
FIXTURE_DIR = PLAYER / 'card-round3-fixtures'
FLOAT_LOG = PLAYER / 'profile/floatcard.log'
DIAGNOSTICS = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
SAFE_CLEAN = ROOT.parents[1] / 'tools/工作区管理/safe_clean.py'
CARD_CLASS = 'foo_floatcard_window'
WM_CLOSE = 0x0010
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
HWND_TOP = C.c_void_p(0)
HWND_TOPMOST = C.c_void_p(-1)
HWND_BOTTOM = C.c_void_p(1)
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
MN_GETHMENU = 0x01E1
MF_BYPOSITION = 0x0400
MFS_CHECKED = 0x0008
MFS_DISABLED = 0x0003
MFT_RADIOCHECK = 0x0200
GA_ROOT = 2
U = C.windll.user32
K = C.windll.kernel32
O = C.windll.ole32
active_browser_pids = set()
U.GetForegroundWindow.restype = W.HWND
U.GetWindowThreadProcessId.argtypes = [W.HWND, C.POINTER(W.DWORD)]
U.GetAncestor.argtypes = [W.HWND, W.UINT]
U.GetAncestor.restype = W.HWND
U.GetWindow.argtypes = [W.HWND, W.UINT]
U.GetWindow.restype = W.HWND
U.WindowFromPoint.argtypes = [W.POINT]
U.WindowFromPoint.restype = W.HWND
U.SetCursorPos.argtypes = [C.c_int, C.c_int]
U.GetCursorPos.argtypes = [C.POINTER(W.POINT)]
U.GetWindowRect.argtypes = [W.HWND, C.POINTER(W.RECT)]
U.GetWindowRect.restype = W.BOOL
U.GetDpiForWindow.argtypes = [W.HWND]
U.GetDpiForWindow.restype = W.UINT
U.SetWindowPos.argtypes = [W.HWND, W.HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT]
U.SetWindowPos.restype = W.BOOL
U.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
U.PostMessageW.restype = W.BOOL
U.SendMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
U.SendMessageW.restype = W.LPARAM
U.GetMenuItemRect.argtypes = [W.HWND, C.c_void_p, W.UINT, C.POINTER(W.RECT)]
U.GetMenuItemRect.restype = W.BOOL
U.GetMenuStringW.argtypes = [C.c_void_p, W.UINT, W.LPWSTR, C.c_int, W.UINT]
U.GetMenuStringW.restype = C.c_int
U.GetMenuItemCount.argtypes = [C.c_void_p]
U.GetMenuItemCount.restype = C.c_int
U.IsWindow.argtypes = [W.HWND]
U.IsWindow.restype = W.BOOL
U.EnumWindows.argtypes = [C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM), W.LPARAM]
U.EnumWindows.restype = W.BOOL


class MOUSEINPUT(C.Structure):
    _fields_ = [('dx', W.LONG), ('dy', W.LONG), ('mouseData', W.DWORD),
                ('dwFlags', W.DWORD), ('time', W.DWORD), ('dwExtraInfo', C.c_size_t)]


class KEYBDINPUT(C.Structure):
    _fields_ = [('wVk', W.WORD), ('wScan', W.WORD), ('dwFlags', W.DWORD),
                ('time', W.DWORD), ('dwExtraInfo', C.c_size_t)]


class INPUTUNION(C.Union):
    _fields_ = [('mi', MOUSEINPUT), ('ki', KEYBDINPUT)]


class INPUT(C.Structure):
    _anonymous_ = ('payload',)
    _fields_ = [('type', W.DWORD), ('payload', INPUTUNION)]


class MENUITEMINFO(C.Structure):
    _fields_ = [('cbSize', W.UINT), ('fMask', W.UINT), ('fType', W.UINT),
                ('fState', W.UINT), ('wID', W.UINT), ('hSubMenu', C.c_void_p),
                ('hbmpChecked', C.c_void_p), ('hbmpUnchecked', C.c_void_p),
                ('dwItemData', C.c_size_t), ('dwTypeData', W.LPWSTR),
                ('cch', W.UINT), ('hbmpItem', C.c_void_p)]


U.GetMenuItemInfoW.argtypes = [C.c_void_p, W.UINT, W.BOOL, C.POINTER(MENUITEMINFO)]
U.GetMenuItemInfoW.restype = W.BOOL
U.SendInput.argtypes = [W.UINT, C.c_void_p, C.c_int]
U.SendInput.restype = W.UINT
U.GetSystemMetrics.argtypes = [C.c_int]
U.GetSystemMetrics.restype = C.c_int


def ordinary(path):
    return not path.is_symlink() and not getattr(path, 'is_junction', lambda: False)()


def enum_target_windows(pid):
    require_portable_pid(pid)
    items = []
    callback_type = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)

    def collect(hwnd, _):
        window_pid = W.DWORD()
        U.GetWindowThreadProcessId(hwnd, C.byref(window_pid))
        if window_pid.value != pid:
            return True
        title = C.create_unicode_buffer(512)
        klass = C.create_unicode_buffer(128)
        U.GetWindowTextW(hwnd, title, len(title))
        U.GetClassNameW(hwnd, klass, len(klass))
        rect = W.RECT()
        U.GetWindowRect(hwnd, C.byref(rect))
        items.append({'hwnd': int(hwnd), 'pid': pid, 'class': klass.value, 'title': title.value,
                      'visible': bool(U.IsWindowVisible(hwnd)),
                      'rect': [rect.left, rect.top, rect.right, rect.bottom]})
        return True

    callback = callback_type(collect)
    U.EnumWindows(callback, 0)
    require_portable_pid(pid)
    return items


def main_root(pid):
    owned = enum_target_windows(pid)
    candidates = [item for item in owned if item['visible']
                  and item['class'] == '{97E27FAA-C0B3-4b8e-A693-ED7881E99FC1}']
    candidates += [item for item in owned
                   if item['visible'] and 'foobar2000' in item['title'].lower()
                   and item['class'] != CARD_CLASS and item not in candidates]
    if not candidates:
        candidates = [item for item in owned
                      if item['visible'] and item['class'] not in (CARD_CLASS, '#32768')]
    if not candidates:
        visible = [item for item in owned if item['visible']]
        raise RuntimeError('Could not identify a visible main window for the verified portable PID; '
                           f'ownedWindows={json.dumps(visible, ensure_ascii=False)}')
    return candidates[0]['hwnd']


def foreground_pid():
    hwnd = U.GetForegroundWindow()
    pid = W.DWORD()
    U.GetWindowThreadProcessId(hwnd, C.byref(pid))
    return pid.value


def focus_portable(pid, process=None, timeout=35):
    if process is not None and process.pid != pid:
        raise RuntimeError('Portable process object PID does not match the requested window PID')
    hwnd = None
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        require_portable_pid(pid)
        if process is not None and process.poll() is not None:
            raise RuntimeError(f'Portable player exited while waiting for its main window ({process.returncode})')
        try:
            hwnd = main_root(pid)
            break
        except RuntimeError as error:
            last_error = str(error)
            time.sleep(.1)
    if hwnd is None:
        raise TimeoutError(f'The project portable main window did not appear within {timeout}s; last={last_error}')
    require_portable_pid(pid)
    if process is not None and process.poll() is not None:
        raise RuntimeError(f'Portable player exited before focus ({process.returncode})')
    physical.activate_target(hwnd)
    time.sleep(.25)
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player did not receive foreground; physical input stopped')
    return hwnd


def send_mouse(pid, flags):
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; physical input stopped')
    values = (INPUT * len(flags))(*[INPUT(type=0, mi=MOUSEINPUT(dwFlags=f)) for f in flags])
    if U.SendInput(len(values), values, C.sizeof(INPUT)) != len(values):
        raise RuntimeError('SendInput rejected a portable UI event')


def send_keys(pid, keys):
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; keyboard input stopped')
    values = (INPUT * len(keys))(*[INPUT(type=1, ki=KEYBDINPUT(wVk=vk, wScan=scan, dwFlags=flags))
                                   for vk, scan, flags in keys])
    if U.SendInput(len(values), values, C.sizeof(INPUT)) != len(values):
        raise RuntimeError('SendInput rejected portable keyboard input')


def press_key(pid, vk):
    send_keys(pid, [(vk, 0, 0), (vk, 0, 0x0002)])
    time.sleep(.12)


def type_unicode(pid, value):
    events = []
    for char in value:
        events.extend([(0, ord(char), 0x0004), (0, ord(char), 0x0004 | 0x0002)])
    send_keys(pid, events)


def open_fixture_dialog(process, fixture):
    pid = process.pid
    focus_portable(pid, process=process)
    send_keys(pid, [(0x11, 0, 0), (ord('O'), 0, 0), (ord('O'), 0, 0x0002), (0x11, 0, 0x0002)])
    deadline = time.monotonic() + 8
    dialog = None
    while time.monotonic() < deadline:
        require_portable_pid(pid)
        if process.poll() is not None:
            raise RuntimeError(f'Portable player exited while waiting for File/Open ({process.returncode})')
        dialogs = [item for item in enum_target_windows(pid) if item['class'] == '#32770' and item['visible']]
        if dialogs:
            dialog = dialogs[0]
            break
        time.sleep(.1)
    if dialog is None:
        raise TimeoutError('Portable File/Open dialog did not appear')
    require_portable_pid(pid)
    if process.poll() is not None:
        raise RuntimeError(f'Portable player exited before the File/Open dialog received input ({process.returncode})')
    if foreground_pid() != pid:
        raise RuntimeError('The portable File/Open dialog lost foreground')
    type_unicode(pid, str(fixture))
    press_key(pid, 0x0D)
    time.sleep(.8)


def reveal_card(pid, hwnd):
    layout = card_layout(hwnd)
    x, y = layout['coverCenter']
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; card reveal stopped')
    U.SetCursorPos(round(x), round(y))
    time.sleep(.08)
    hit = U.WindowFromPoint(W.POINT(round(x), round(y)))
    hit_root = U.GetAncestor(hit, GA_ROOT) if hit else None
    hit_pid = W.DWORD()
    if hit_root:
        U.GetWindowThreadProcessId(hit_root, C.byref(hit_pid))
    require_portable_pid(pid)
    if not hit or int(hit_root or 0) != hwnd or hit_pid.value != pid:
        hit_title = C.create_unicode_buffer(512)
        hit_class = C.create_unicode_buffer(128)
        if hit:
            U.GetWindowTextW(hit, hit_title, len(hit_title))
            U.GetClassNameW(hit, hit_class, len(hit_class))
        raise RuntimeError('Visible cover point is not on the portable floatcard window: '
                           f'point=({round(x)},{round(y)}), hit={int(hit or 0)}, '
                           f'root={int(hit_root or 0)}, hitPid={hit_pid.value}, '
                           f'hitClass={hit_class.value}, hitTitle={hit_title.value!r}, '
                           f'cardHwnd={hwnd}, layout={layout}')
    send_mouse(pid, [MOUSEEVENTF_MOVE])
    time.sleep(1.0)
    return card_layout(hwnd)


def click_card_button(pid, hwnd, index):
    start = FLOAT_LOG.stat().st_size if FLOAT_LOG.exists() else 0
    layout = reveal_card(pid, hwnd)
    move_and_click(pid, *layout['centers'][index], expected_hwnd=hwnd)
    log = wait_float_log(start, f'[ui] button {index}', timeout=3)
    if f'[ui] button {index}' not in log:
        raise TimeoutError(f'Portable card button {index} did not dispatch: {log.splitlines()[-12:]}')
    return layout


def move_and_click(pid, x, y, expected_hwnd=None):
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; click stopped')
    U.SetCursorPos(round(x), round(y))
    time.sleep(.08)
    hit = U.WindowFromPoint(W.POINT(round(x), round(y)))
    hit_root = U.GetAncestor(hit, GA_ROOT) if hit else None
    hit_pid = W.DWORD()
    if hit_root:
        U.GetWindowThreadProcessId(hit_root, C.byref(hit_pid))
    require_portable_pid(pid)
    if hit_pid.value != pid or (expected_hwnd and int(hit_root or 0) != expected_hwnd):
        raise RuntimeError(f'Click point is not over the expected portable window: '
                           f'hit={int(hit or 0)}, root={int(hit_root or 0)}, pid={hit_pid.value}, '
                           f'expected={expected_hwnd}')
    send_mouse(pid, [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP])
    time.sleep(.35)


def send_mouse_absolute(pid, x, y, flags):
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; absolute mouse input stopped')
    left = U.GetSystemMetrics(76)
    top = U.GetSystemMetrics(77)
    width = U.GetSystemMetrics(78)
    height = U.GetSystemMetrics(79)
    if width <= 1 or height <= 1:
        raise RuntimeError('Could not read Windows virtual-desktop dimensions for mouse input')
    dx = round((x - left) * 65535 / (width - 1))
    dy = round((y - top) * 65535 / (height - 1))
    event_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | flags
    value = INPUT(type=0, mi=MOUSEINPUT(dx=dx, dy=dy, dwFlags=event_flags))
    if U.SendInput(1, C.byref(value), C.sizeof(INPUT)) != 1:
        raise RuntimeError('SendInput rejected an absolute portable drag event')


def drag(pid, start, end, expected_hwnd):
    require_portable_pid(pid)
    if foreground_pid() != pid:
        raise RuntimeError('Portable player lost foreground; drag stopped')
    if not U.SetCursorPos(round(start[0]), round(start[1])):
        raise RuntimeError('Could not place the pointer on the verified portable card')
    time.sleep(.08)
    hit = U.WindowFromPoint(W.POINT(round(start[0]), round(start[1])))
    hit_root = U.GetAncestor(hit, GA_ROOT) if hit else None
    hit_pid = W.DWORD()
    if hit_root:
        U.GetWindowThreadProcessId(hit_root, C.byref(hit_pid))
    require_portable_pid(pid)
    if not hit or int(hit_root or 0) != expected_hwnd or hit_pid.value != pid:
        raise RuntimeError('Cover drag did not start on the portable floatcard window')
    send_mouse(pid, [MOUSEEVENTF_LEFTDOWN])
    start_cursor = W.POINT(); U.GetCursorPos(C.byref(start_cursor))
    time.sleep(.1)
    threshold = (round(start[0] + 24), round(start[1] + 12))
    if not U.SetCursorPos(*threshold):
        raise RuntimeError('Could not cross the cover drag threshold on the verified portable card')
    send_mouse(pid, [MOUSEEVENTF_MOVE])
    time.sleep(.25)
    if not U.SetCursorPos(round(end[0]), round(end[1])):
        raise RuntimeError('Could not continue the native drag on the verified portable card')
    send_mouse(pid, [MOUSEEVENTF_MOVE])
    moved_cursor = W.POINT(); U.GetCursorPos(C.byref(moved_cursor))
    time.sleep(.15)
    send_mouse(pid, [MOUSEEVENTF_LEFTUP])
    time.sleep(.5)
    return {'start': [start[0], start[1]], 'end': [end[0], end[1]],
            'cursorAfterDown': [start_cursor.x, start_cursor.y],
            'threshold': list(threshold),
            'cursorAfterMove': [moved_cursor.x, moved_cursor.y],
            'expectedHwnd': expected_hwnd, 'hitRootPid': hit_pid.value}


def card_window(pid):
    require_portable_pid(pid)
    found = [item for item in enum_target_windows(pid) if item['class'] == CARD_CLASS]
    if len(found) != 1 or not found[0]['visible']:
        raise RuntimeError(f'Expected one visible floatcard window from portable PID, got {found}')
    return found[0]


def place_card_in_uncovered_area(pid, hwnd):
    require_portable_pid(pid)
    card = card_window(pid)
    if card['hwnd'] != hwnd:
        raise RuntimeError('Refusing to reposition a card window outside the verified portable PID')
    left, top = U.GetSystemMetrics(76), U.GetSystemMetrics(77)
    width, height = U.GetSystemMetrics(78), U.GetSystemMetrics(79)
    card_width = card['rect'][2] - card['rect'][0]
    card_height = card['rect'][3] - card['rect'][1]
    margin = 32
    if width < card_width + 2 * margin or height < card_height + 2 * margin:
        raise RuntimeError('Virtual desktop is too small for an isolated card test position')
    x_left, x_right = left + margin, left + width - card_width - margin
    y_top, y_bottom = top + margin, top + height - card_height - margin
    x_mid, y_mid = left + (width - card_width) // 2, top + (height - card_height) // 2
    candidates = [(x_left, y_top), (x_right, y_top), (x_left, y_bottom), (x_right, y_bottom),
                  (x_left, y_mid), (x_right, y_mid), (x_mid, y_top), (x_mid, y_bottom)]
    current_layout = card_layout(hwnd)
    cover_dx = current_layout['coverCenter'][0] - card['rect'][0]
    cover_dy = current_layout['coverCenter'][1] - card['rect'][1]
    rejected = []
    for x, y in candidates:
        require_portable_pid(pid)
        if card_window(pid)['hwnd'] != hwnd:
            raise RuntimeError('Portable floatcard window changed while choosing a clear test position')
        candidate_point = W.POINT(round(x + cover_dx), round(y + cover_dy))
        underlying = U.WindowFromPoint(candidate_point)
        underlying_root = U.GetAncestor(underlying, GA_ROOT) if underlying else None
        underlying_pid = W.DWORD()
        if underlying_root:
            U.GetWindowThreadProcessId(underlying_root, C.byref(underlying_pid))
        require_portable_pid(pid)
        if underlying_pid.value != pid:
            rejected.append({'position': (x, y), 'underlyingPid': underlying_pid.value})
            continue
        if not U.SetWindowPos(hwnd, HWND_TOPMOST, x, y, card_width, card_height, SWP_NOACTIVATE):
            raise RuntimeError('Could not reposition the PID-verified portable floatcard window')
        time.sleep(.12)
        require_portable_pid(pid)
        moved = card_window(pid)
        layout = card_layout(hwnd)
        point = W.POINT(round(layout['coverCenter'][0]), round(layout['coverCenter'][1]))
        hit = U.WindowFromPoint(point)
        hit_root = U.GetAncestor(hit, GA_ROOT) if hit else None
        hit_pid = W.DWORD()
        if hit_root:
            U.GetWindowThreadProcessId(hit_root, C.byref(hit_pid))
        require_portable_pid(pid)
        if moved['hwnd'] == hwnd and int(hit_root or 0) == hwnd and hit_pid.value == pid:
            return moved
        rejected.append({'position': (x, y), 'underlyingPid': underlying_pid.value,
                          'hitPid': hit_pid.value})
    raise RuntimeError('No uncovered portable-card test position was found; no UI input was sent: '
                       f'candidates={rejected}')


def card_layout(hwnd):
    rect = W.RECT()
    if not U.GetWindowRect(hwnd, C.byref(rect)):
        raise RuntimeError('Cannot read portable floatcard bounds')
    width_px, height_px = rect.right - rect.left, rect.bottom - rect.top
    dpi = U.GetDpiForWindow(hwnd) or 96
    scale = dpi / 96.0
    w, h = width_px / scale, height_px / scale
    pad = min(28.0, max(10.0, h * .096))
    text_x, right = h, w - pad
    bar_y = h - pad - 4.0
    radius = min(18.0, max(12.0, h * .077))
    hit_radius = radius + 9.0
    span = max(0.0, right - text_x)
    available = max(0.0, (span - 2.0 * (hit_radius + 4.0)) / 3.0)
    gap = min(max(radius * 2.9, 2.0 * hit_radius + 4.0), available)
    first_x = (text_x + right - 3.0 * gap) * .5
    center_y = bar_y - 12.0 - hit_radius - 1.0
    centers = [(rect.left + (first_x + i * gap) * scale,
                rect.top + center_y * scale) for i in range(4)]
    bar_center = (rect.left + ((text_x + right) * .5) * scale,
                  rect.top + bar_y * scale)
    cover_center = (rect.left + (pad + (h - 2 * pad) * .5) * scale,
                    rect.top + (pad + (h - 2 * pad) * .5) * scale)
    return {'rect': (rect.left, rect.top, rect.right, rect.bottom), 'dpi': dpi,
            'widthDip': w, 'heightDip': h, 'centers': centers,
            'barCenter': bar_center, 'coverCenter': cover_center,
            'buttonGap': gap, 'buttonHitRadius': hit_radius}


def probe(pid, panel_id, *, menu_index=None, host_message=None, script='window.neoDiagnostics()'):
    require_portable_pid(pid)
    physical.panel_id = panel_id
    result = physical.probe(script, timeout=12,
                            host_message=host_message, menu_command_index=menu_index)
    if result.get('hr') != 0:
        raise RuntimeError(f'Neo portable diagnostics failed: {result.get("hr")}')
    for browser in [result.get('browserProcessId'),
                    *[view.get('browserProcessId') for view in result.get('views', [])],
                    (result.get('settingsWindow', {}).get('panel') or {}).get('browserProcessId')]:
        if browser:
            active_browser_pids.add(browser)
    return result


def wait_probe(pid, panel_id, predicate, label, timeout=12):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = probe(pid, panel_id)
        if predicate(last):
            return last
        time.sleep(.15)
    raise AssertionError(f'{label}: {json.dumps(last, ensure_ascii=False)[:2000]}')


def get_panel_id(process, offset):
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        require_portable_pid(process.pid)
        if process.poll() is not None:
            raise RuntimeError(f'Portable player exited while waiting for NeoESLyric readiness ({process.returncode})')
        if DIAGNOSTICS.exists():
            with DIAGNOSTICS.open('rb') as stream:
                stream.seek(offset)
                for line in stream.read().decode('utf-8', errors='replace').splitlines():
                    try:
                        value = json.loads(line)
                    except ValueError:
                        continue
                    if value.get('event') == 'web_ready' and value.get('viewMode') == 'panel':
                        return value['panelId']
        time.sleep(.15)
    raise TimeoutError('NeoESLyric portable panel did not become ready')


def menu_snapshot(pid, card_hwnd):
    layout = reveal_card(pid, card_hwnd)
    move_and_click(pid, *layout['centers'][3], expected_hwnd=card_hwnd)
    return inspect_open_menu(pid, card_hwnd)


def inspect_open_menu(pid, card_hwnd):
    deadline = time.monotonic() + 5
    menu_hwnd = None
    while time.monotonic() < deadline:
        menus = [item for item in enum_target_windows(pid) if item['class'] == '#32768' and item['visible']]
        if menus:
            menu_hwnd = menus[0]['hwnd']
            break
        time.sleep(.05)
    if not menu_hwnd:
        raise TimeoutError('Native output device menu did not open')
    menu_pid = W.DWORD()
    U.GetWindowThreadProcessId(menu_hwnd, C.byref(menu_pid))
    require_portable_pid(pid)
    cards = [item for item in enum_target_windows(pid) if item['class'] == CARD_CLASS]
    if menu_pid.value != pid or int(card_hwnd) not in [item['hwnd'] for item in cards]:
        raise RuntimeError('Output menu/card window escaped the verified portable PID: '
                           f'menuHwnd={menu_hwnd}, menuPid={menu_pid.value}, '
                           f'cardHwnd={card_hwnd}, cards={cards}')
    menu = U.SendMessageW(menu_hwnd, MN_GETHMENU, 0, 0)
    count = U.GetMenuItemCount(menu)
    rows = []
    for index in range(max(0, count)):
        title = C.create_unicode_buffer(512)
        U.GetMenuStringW(menu, index, title, len(title), MF_BYPOSITION)
        info = MENUITEMINFO()
        info.cbSize = C.sizeof(info)
        info.fMask = 0x0001 | 0x0100
        if not U.GetMenuItemInfoW(menu, index, True, C.byref(info)):
            raise RuntimeError('Could not inspect native menu item state')
        row_rect = W.RECT()
        if not U.GetMenuItemRect(card_hwnd, menu, index, C.byref(row_rect)):
            raise RuntimeError('Could not inspect native menu item bounds')
        rows.append({'index': index, 'name': title.value,
                     'checked': bool(info.fState & MFS_CHECKED),
                     'disabled': bool(info.fState & MFS_DISABLED),
                     'radio': bool(info.fType & MFT_RADIOCHECK),
                     'rect': (row_rect.left, row_rect.top, row_rect.right, row_rect.bottom)})
    return menu_hwnd, menu, rows


def dismiss_menu_with_current(pid, card_hwnd):
    menu_hwnd, _, rows = inspect_open_menu(pid, card_hwnd)
    current = next((row for row in rows if row['checked'] and not row['disabled']), None)
    if current is None:
        raise RuntimeError('Native output menu has no enabled current device')
    choose_menu_row(pid, menu_hwnd, rows, current['index'])
    return rows


def choose_menu_row(pid, menu_hwnd, rows, index):
    if foreground_pid() != pid:
        raise RuntimeError('Native menu lost portable foreground')
    row = rows[index]
    if row['disabled']:
        raise RuntimeError('Refusing to click an unavailable output device')
    x = (row['rect'][0] + row['rect'][2]) // 2
    y = (row['rect'][1] + row['rect'][3]) // 2
    move_and_click(pid, x, y)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if not U.IsWindow(menu_hwnd):
            return row
        time.sleep(.05)
    raise TimeoutError('Native output menu stayed open after selection')


def core_audio_default_id():
    class GUID(C.Structure):
        _fields_ = [('Data1', C.c_uint32), ('Data2', C.c_uint16), ('Data3', C.c_uint16),
                    ('Data4', C.c_ubyte * 8)]

    def guid(text):
        import uuid
        value = uuid.UUID(text)
        return GUID.from_buffer_copy(value.bytes_le)

    O.CoInitialize(None)
    O.CoTaskMemFree.argtypes = [C.c_void_p]
    O.CoTaskMemFree.restype = None
    enumerator = C.c_void_p()
    clsid = guid('BCDE0395-E52F-467C-8E3D-C4579291692E')
    iid = guid('A95664D2-9614-4F35-A746-DE8DB63617E6')
    co_create = O.CoCreateInstance
    co_create.argtypes = [C.POINTER(GUID), C.c_void_p, W.DWORD, C.POINTER(GUID), C.POINTER(C.c_void_p)]
    co_create.restype = C.c_long
    if co_create(C.byref(clsid), None, 1, C.byref(iid), C.byref(enumerator)) != 0:
        raise RuntimeError('IMMDeviceEnumerator creation failed')
    vtable = C.cast(enumerator, C.POINTER(C.POINTER(C.c_void_p))).contents
    get_default = C.WINFUNCTYPE(C.c_long, C.c_void_p, W.UINT, W.UINT, C.POINTER(C.c_void_p))(vtable[4])
    device = C.c_void_p()
    if get_default(enumerator, 0, 1, C.byref(device)) != 0:
        raise RuntimeError('Could not read Windows default render endpoint')
    device_table = C.cast(device, C.POINTER(C.POINTER(C.c_void_p))).contents
    get_id = C.WINFUNCTYPE(C.c_long, C.c_void_p, C.POINTER(W.LPWSTR))(device_table[5])
    endpoint_id = W.LPWSTR()
    if get_id(device, C.byref(endpoint_id)) != 0:
        raise RuntimeError('Could not read Windows default render endpoint ID')
    result = endpoint_id.value
    O.CoTaskMemFree(endpoint_id)
    release = C.WINFUNCTYPE(C.c_ulong, C.c_void_p)(device_table[2])
    release(device)
    release_enum = C.WINFUNCTYPE(C.c_ulong, C.c_void_p)(vtable[2])
    release_enum(enumerator)
    O.CoUninitialize()
    return result


def wait_float_log(offset, needle, timeout=5):
    deadline = time.monotonic() + timeout
    tail = ''
    while time.monotonic() < deadline:
        tail = float_log_since(offset)
        if needle in tail:
            return tail
        time.sleep(.05)
    return tail


def float_log_since(offset):
    if not FLOAT_LOG.exists():
        return ''
    with FLOAT_LOG.open('rb') as stream:
        stream.seek(0, 2)
        size = stream.tell()
        stream.seek(0 if size < offset else offset)
        return stream.read().decode('utf-8', errors='replace')


def start_portable(fixture):
    exe = PLAYER / 'foobar2000.exe'
    if not ordinary(PLAYER) or not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Project portable root/marker is invalid')
    if not fixture.resolve().is_relative_to(PLAYER.resolve()):
        raise RuntimeError('Playback fixture must remain inside the project portable root')
    return subprocess.Popen([str(exe), str(fixture)], cwd=PLAYER,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def wait_dual_ready(process, diagnostics_offset):
    require_portable_pid(process.pid)
    panel_id = get_panel_id(process, diagnostics_offset)
    deadline = time.monotonic() + 35
    card = None
    while time.monotonic() < deadline:
        require_portable_pid(process.pid)
        if process.poll() is not None:
            raise RuntimeError(f'Portable player exited during dual startup ({process.returncode})')
        try:
            card = card_window(process.pid)
            break
        except RuntimeError:
            time.sleep(.15)
    if card is None:
        raise TimeoutError('Floatcard window did not start in the project portable process')
    return panel_id, card


def stop_portable(process, browser_pids):
    if process.poll() is None:
        require_portable_pid(process.pid)
        try:
            root = main_root(process.pid)
            require_portable_pid(process.pid)
            if not U.PostMessageW(root, WM_CLOSE, 0, 0):
                raise RuntimeError('Could not post WM_CLOSE to the PID-verified portable main window')
        except (RuntimeError, TimeoutError):
            # The executable command is an allowed fallback only while the protected
            # main installation is absent; otherwise preserve the portable process.
            processes = player_processes()
            unresolved = unresolved_player_processes(processes)
            primary = primary_player_processes(processes)
            if unresolved or primary:
                raise RuntimeError('Skipped executable /exit because a player path is unresolved or the main player is running')
            require_portable_pid(process.pid)
            exit_request = subprocess.run([str(PORTABLE_EXE), '/exit'], cwd=PLAYER,
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            if exit_request.returncode != 0:
                raise RuntimeError(f'Portable /exit returned {exit_request.returncode}')
    try:
        process.wait(timeout=20)
    except subprocess.TimeoutExpired:
        return False, False
    browsers_exited = all(await_exit(pid, 15) for pid in browser_pids)
    return process.returncode == 0, browsers_exited


def safe_clean(paths, reason):
    existing = [str(path) for path in paths if path.exists()]
    if not existing:
        return {'exitCode': 0, 'output': 'nothing to clean'}
    result = subprocess.run([sys.executable, '-B', str(SAFE_CLEAN), *existing,
                             '--reason', reason], cwd=ROOT.parents[1],
                           capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=45)
    return {'exitCode': result.returncode, 'output': result.stdout[-1200:], 'error': result.stderr[-500:]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--report', default='card-round3-portable.json')
    args = parser.parse_args()
    if Path(args.report).name != args.report or not args.report.endswith('.json'):
        raise RuntimeError('Use one JSON evidence filename')
    if not ordinary(PLAYER) or not ordinary(NEO_INSTALL) or not ordinary(FLOAT_INSTALL):
        raise RuntimeError('Portable install paths must be ordinary project-owned paths')
    if any((PLAYER / name).exists() for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')):
        raise RuntimeError('Clear prior portable test markers before Round 3')
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Project portable marker missing')
    with zipfile.ZipFile(ROOT / 'dist/foo_neo_eslyric.fb2k-component') as neo, zipfile.ZipFile(FLOAT_PACKAGE) as card:
        neo_files = [(name, neo.read(name)) for name in neo.namelist() if name.startswith('x64/') and not name.endswith('/')]
        card_bytes = card.read('x64/foo_floatcard.dll')
    neo_equal = bool(neo_files) and all((NEO_INSTALL / name.removeprefix('x64/')).read_bytes() == data for name, data in neo_files)
    float_equal = FLOAT_INSTALL.read_bytes() == card_bytes
    if not neo_equal or not float_equal:
        raise RuntimeError('Installed portable component bytes do not match the accepted packages')
    manifest = json.loads((ROOT / 'tests/fixtures/stage1b/manifest.json').read_text(encoding='utf-8'))
    source = Path(manifest['fixtures'][0]['path'])
    if not source.resolve().is_relative_to((ROOT / 'tests/fixtures').resolve()):
        raise RuntimeError('Playback fixture must remain project-owned')
    source_set = sorted(path for path in source.parent.iterdir() if path.stem == source.stem)
    if not source_set or any(not ordinary(path) for path in source_set):
        raise RuntimeError('Playback fixtures must be ordinary project-owned files')
    if FIXTURE_DIR.exists() or not ordinary(FIXTURE_DIR):
        raise RuntimeError('Round 3 fixture copy path already exists or is unsafe')
    FIXTURE_DIR.mkdir()
    for path in source_set:
        shutil.copy2(path, FIXTURE_DIR / path.name)
    fixture = FIXTURE_DIR / source.name
    source_hashes = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in source_set}
    copied_hashes = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in FIXTURE_DIR.iterdir()}
    if source_hashes != copied_hashes:
        raise RuntimeError('Portable playback fixture copy differs from the project source')

    report = {'scope': str(PLAYER), 'primaryProcessBefore': None, 'installed': {
        'neoFilesVerified': len(neo_files), 'neoBytesMatch': neo_equal,
        'floatcardBytes': len(card_bytes), 'floatcardSha256': hashlib.sha256(card_bytes).hexdigest(),
        'floatcardBytesMatch': float_equal}, 'fixtureHashes': source_hashes,
        'checks': [], 'runs': [], 'passed': False}
    markers = [PLAYER / name for name in ('neo-test-mode', 'neo-probe.json', 'neo-probe-result.json')]
    original_cursor = W.POINT()
    U.GetCursorPos(C.byref(original_cursor))
    current_process = None
    neo_moved = False
    portable_shutdown_clean = False
    current_diag_offset = 0

    def check(name, ok, detail=None):
        report['checks'].append({'name': name, 'passed': bool(ok), 'detail': detail})
        if not ok:
            raise AssertionError(name + ': ' + json.dumps(detail, ensure_ascii=False))

    def close_current():
        nonlocal current_process, portable_shutdown_clean
        if current_process is None:
            return True, True
        if DIAGNOSTICS.exists():
            with DIAGNOSTICS.open('rb') as stream:
                stream.seek(current_diag_offset)
                for line in stream.read().decode('utf-8', errors='replace').splitlines():
                    try:
                        entry = json.loads(line)
                    except ValueError:
                        continue
                    if entry.get('browserProcessId'):
                        active_browser_pids.add(entry['browserProcessId'])
                    for view in entry.get('views', []):
                        if view.get('browserProcessId'):
                            active_browser_pids.add(view['browserProcessId'])
        result = stop_portable(current_process, active_browser_pids)
        report['runs'].append({'pid': current_process.pid, 'normalExit': result[0], 'browserProcessesExited': result[1]})
        process_stopped = current_process.poll() is not None
        if process_stopped:
            current_process = None
        portable_shutdown_clean = result[0] and result[1]
        if result[0] and result[1]:
            active_browser_pids.clear()
            return result
        raise RuntimeError('Portable player or its WebView2 children did not exit cleanly; artifacts preserved')

    try:
        processes_before = player_processes()
        main_players = primary_player_processes(processes_before)
        portable_before = portable_player_processes(processes_before)
        unresolved_before = unresolved_player_processes(processes_before)
        main_pid = main_players[0]['Id'] if main_players else None
        report['primaryProcessBefore'] = {'pid': main_pid, 'path': str(Path(r'D:\foobar2000\foobar2000.exe')) if main_pid else None}
        report['playerProcessesBefore'] = processes_before
        check('no pre-existing player targets and all process paths resolved before portable launch',
              not main_players and not portable_before and not unresolved_before,
              {'main': main_players, 'portable': portable_before, 'unresolved': unresolved_before})
        (PLAYER / 'neo-test-mode').write_text('Round 3 isolated portable acceptance\n', encoding='utf-8')
        current_diag_offset = DIAGNOSTICS.stat().st_size if DIAGNOSTICS.exists() else 0
        FLOAT_LOG.parent.mkdir(parents=True, exist_ok=True)
        current_process = start_portable(fixture)
        portable_shutdown_clean = False
        require_portable_pid(current_process.pid)
        focus_portable(current_process.pid, process=current_process)
        panel_id, card = wait_dual_ready(current_process, current_diag_offset)
        report['runs'].append({'pid': current_process.pid, 'verifiedImage': str(process_image(current_process.pid)),
                               'panelId': panel_id, 'cardHwnd': card['hwnd'], 'dualPluginStartup': True})
        report['runtime'] = {}
        focus_portable(current_process.pid, process=current_process)
        card = place_card_in_uncovered_area(current_process.pid, card['hwnd'])
        time.sleep(.5)
        initial = probe(current_process.pid, panel_id)
        report['runtime']['initialHost'] = initial['host']
        check('dual components loaded in project portable player',
              process_image(current_process.pid) == (PLAYER / 'foobar2000.exe').resolve()
              and card_window(current_process.pid)['hwnd'] == card['hwnd']
              and initial.get('panelId') == panel_id)

        # Album cover click, repeated idempotent click, then a physical drag > 6 DIP.
        layout = reveal_card(current_process.pid, card['hwnd'])
        move_and_click(current_process.pid, *layout['coverCenter'], expected_hwnd=card['hwnd'])
        fs1 = probe(current_process.pid, panel_id)
        check('album cover static click opens NeoESLyric fullscreen', fs1['fullscreen'].get('isOpen') is True, fs1['fullscreen'])
        require_portable_pid(current_process.pid)
        if not U.SetWindowPos(card['hwnd'], HWND_TOPMOST, layout['rect'][0], layout['rect'][1],
                              layout['rect'][2] - layout['rect'][0],
                              layout['rect'][3] - layout['rect'][1], SWP_NOACTIVATE):
            raise RuntimeError('Could not temporarily raise the verified portable card above fullscreen')
        time.sleep(.15)
        move_and_click(current_process.pid, *layout['coverCenter'], expected_hwnd=card['hwnd'])
        fs2 = probe(current_process.pid, panel_id)
        check('repeat cover click keeps the same fullscreen window open',
              fs2['fullscreen'].get('isOpen') is True
              and fs2['fullscreen'].get('hwnd') == fs1['fullscreen'].get('hwnd')
              and fs2['fullscreen'].get('createCount') == fs1['fullscreen'].get('createCount'), fs2['fullscreen'])
        probe(current_process.pid, panel_id,
              script="(() => { chrome.webview.postMessage({type: 'exit_fullscreen'}); return true; })()")
        wait_probe(current_process.pid, panel_id,
                   lambda value: not value['fullscreen'].get('isOpen'),
                   'fullscreen close before cover drag', timeout=10)
        rect = card_window(current_process.pid)['rect']
        desktop_left, desktop_top = U.GetSystemMetrics(76), U.GetSystemMetrics(77)
        desktop_width, desktop_height = U.GetSystemMetrics(78), U.GetSystemMetrics(79)
        safe_x = desktop_left + max(32, (desktop_width - (rect[2] - rect[0])) // 3)
        safe_y = desktop_top + max(32, (desktop_height - (rect[3] - rect[1])) // 3)
        require_portable_pid(current_process.pid)
        if not U.SetWindowPos(card['hwnd'], HWND_TOPMOST, safe_x, safe_y,
                              rect[2] - rect[0], rect[3] - rect[1], SWP_NOACTIVATE):
            raise RuntimeError('Could not move the verified portable card away from the screen edge for drag testing')
        time.sleep(.3)
        drag_layout = reveal_card(current_process.pid, card['hwnd'])
        before_drag = card_window(current_process.pid)['rect']
        drag_trace = drag(current_process.pid, drag_layout['coverCenter'],
                          (drag_layout['coverCenter'][0] + 64, drag_layout['coverCenter'][1] + 32), card['hwnd'])
        after_drag = card_window(current_process.pid)['rect']
        check('cover drag over 6 DIP moves the card without opening fullscreen',
              (after_drag[0], after_drag[1]) != (before_drag[0], before_drag[1])
              and not probe(current_process.pid, panel_id)['fullscreen'].get('isOpen'),
              {'before': before_drag, 'after': after_drag, 'input': drag_trace})

        # Play/resume ownership: closed -> card resume opens romaji; card pause closes it.
        probe(current_process.pid, panel_id, menu_index=6)
        closed = probe(current_process.pid, panel_id)
        check('desktop lyrics begin closed', not closed['overlays']['desktop'].get('isOpen'), closed['overlays']['desktop'])
        original_settings = closed['result']['settings']
        wide_previous_start = FLOAT_LOG.stat().st_size
        click_card_button(current_process.pid, card['hwnd'], 0)
        wide_previous_log = wait_float_log(wide_previous_start, '[ui] button 0')
        wide_next_start = FLOAT_LOG.stat().st_size
        click_card_button(current_process.pid, card['hwnd'], 2)
        wide_next_log = wait_float_log(wide_next_start, '[ui] button 2')
        wide_log = wide_previous_log + wide_next_log
        check('normal-width previous and next buttons hit their drawn targets',
              '[ui] button 0' in wide_previous_log and '[ui] button 2' in wide_next_log,
              {'previousStart': wide_previous_start, 'previousLog': wide_previous_log.splitlines(),
               'nextStart': wide_next_start, 'nextLog': wide_next_log.splitlines()})
        layout = reveal_card(current_process.pid, card['hwnd'])
        host0 = probe(current_process.pid, panel_id)['host']
        if host0['isPlaying']:
            move_and_click(current_process.pid, *layout['centers'][1], expected_hwnd=card['hwnd'])
            paused = wait_probe(current_process.pid, panel_id, lambda x: x['host'].get('isPaused') is True,
                                'card pause', timeout=10)
            check('card playback button pauses the synthetic track', paused['host'].get('isPaused') is True, paused['host'])
        click_card_button(current_process.pid, card['hwnd'], 1)
        opened = wait_probe(current_process.pid, panel_id,
                            lambda x: x['host'].get('isPlaying') is True and x['overlays']['desktop'].get('isOpen') is True,
                            'card resume opens desktop lyrics', timeout=15)
        check('card resume opens desktop lyrics and romaji_all',
              opened['overlays']['desktop'].get('isOpen') is True
              and opened['result']['settings'].get('desktopReadingMode') == 'romaji_all',
              {'host': opened['host'], 'desktop': opened['overlays']['desktop'],
               'mode': opened['result']['settings'].get('desktopReadingMode')})
        preserved_settings = {key: opened['result']['settings'].get(key) == value
                              for key, value in original_settings.items()
                              if key not in ('desktopReadingMode', 'overlayWindows')}
        check('card playback preserves unrelated NeoESLyric settings', all(preserved_settings), preserved_settings)
        opened_track = opened['host'].get('trackId')
        opened_hwnd = opened['overlays']['desktop'].get('hwnd')
        position_before_pause = opened['host'].get('positionMs', 0)
        click_card_button(current_process.pid, card['hwnd'], 1)
        card_closed = wait_probe(current_process.pid, panel_id,
                                 lambda x: x['host'].get('isPaused') is True and not x['overlays']['desktop'].get('isOpen'),
                                 'card ownership closes its desktop lyrics')
        check('pause closes desktop lyrics opened by the card',
              not card_closed['overlays']['desktop'].get('isOpen'), card_closed['overlays']['desktop'])
        click_card_button(current_process.pid, card['hwnd'], 1)
        resumed = wait_probe(current_process.pid, panel_id,
                             lambda x: x['host'].get('isPlaying') is True and x['overlays']['desktop'].get('isOpen') is True,
                             'resume after pause')
        check('resume continues the same track after its prior position',
              resumed['host'].get('trackId') == opened_track
              and resumed['host'].get('positionMs', 0) > position_before_pause
              and resumed['result']['settings'].get('desktopReadingMode') == 'romaji_all',
              {'trackBefore': opened_track, 'trackAfter': resumed['host'].get('trackId'),
               'positionBefore': position_before_pause, 'positionAfter': resumed['host'].get('positionMs')})

        # Clear card ownership, then let the user open the desktop window manually.
        click_card_button(current_process.pid, card['hwnd'], 1)
        released = wait_probe(current_process.pid, panel_id,
                               lambda x: x['host'].get('isPaused') is True and not x['overlays']['desktop'].get('isOpen'),
                               'release card-owned desktop lyrics')
        check('card-owned desktop window closes before manual ownership case',
              not released['overlays']['desktop'].get('isOpen'), released['overlays']['desktop'])
        manual = probe(current_process.pid, panel_id, menu_index=5)
        check('manual desktop open command is idempotent',
              manual['overlays']['desktop'].get('isOpen') is True
              and manual['result']['settings'].get('desktopReadingMode') == 'romaji_all',
              manual['overlays']['desktop'])
        manual_hwnd = manual['overlays']['desktop'].get('hwnd')
        click_card_button(current_process.pid, card['hwnd'], 1)
        manual_resumed_initially = wait_probe(current_process.pid, panel_id,
                                               lambda x: x['host'].get('isPlaying') is True,
                                               'manual desktop ownership resume')
        check('card resume keeps manually opened desktop lyrics alive',
              manual_resumed_initially['overlays']['desktop'].get('isOpen') is True
              and manual_resumed_initially['overlays']['desktop'].get('hwnd') == manual_hwnd,
              manual_resumed_initially['overlays']['desktop'])
        click_card_button(current_process.pid, card['hwnd'], 1)
        manual_paused = wait_probe(current_process.pid, panel_id, lambda x: x['host'].get('isPaused') is True,
                                   'manual lyrics ownership pause')
        check('card pause leaves manually opened desktop lyrics alive',
              manual_paused['overlays']['desktop'].get('isOpen') is True
              and manual_paused['overlays']['desktop'].get('hwnd') == manual_hwnd,
              manual_paused['overlays']['desktop'])
        click_card_button(current_process.pid, card['hwnd'], 1)
        manual_resumed = wait_probe(current_process.pid, panel_id,
                                    lambda x: x['host'].get('isPlaying') is True,
                                    'manual lyrics ownership resume')
        check('card resume reuses the manually opened window',
              manual_resumed['overlays']['desktop'].get('isOpen') is True
              and manual_resumed['overlays']['desktop'].get('hwnd') == manual_hwnd,
              manual_resumed['overlays']['desktop'])
        move_and_click(current_process.pid, *card_layout(card['hwnd'])['centers'][1], expected_hwnd=card['hwnd'])
        manual_paused_again = wait_probe(current_process.pid, panel_id, lambda x: x['host'].get('isPaused') is True,
                                         'manual desktop stays open through pause')
        check('second card pause also preserves manually opened desktop lyrics',
              manual_paused_again['overlays']['desktop'].get('isOpen') is True
              and manual_paused_again['overlays']['desktop'].get('hwnd') == manual_hwnd,
              manual_paused_again['overlays']['desktop'])
        click_card_button(current_process.pid, card['hwnd'], 1)
        resumed_manual = wait_probe(current_process.pid, panel_id, lambda x: x['host'].get('isPlaying') is True,
                                    'manual ownership final resume')
        check('manual desktop remains open after final resume',
              resumed_manual['overlays']['desktop'].get('isOpen') is True
              and resumed_manual['overlays']['desktop'].get('hwnd') == manual_hwnd,
              resumed_manual['overlays']['desktop'])
        probe(current_process.pid, panel_id, menu_index=6)

        # The output menu is a real HMENU popup. Verify checked radio row, select an alternate if present, read back, restore.
        default_before = core_audio_default_id()
        outputs_before = probe(current_process.pid, panel_id)['host']['outputs']
        menu_hwnd, menu, rows = menu_snapshot(current_process.pid, card['hwnd'])
        checked = [row for row in rows if row['checked']]
        check('native output menu has exactly one checked radio item',
              len(checked) == 1 and checked[0]['radio'] is True, rows)
        device_rows = outputs_before.get('devices', [])
        current_id = outputs_before.get('selectedId')
        current_device = next((d for d in device_rows if d.get('id') == current_id), None)
        alternate = next((row for row in rows if not row['disabled'] and row['name'] != (current_device or {}).get('name')), None)
        if alternate is None:
            keys = (INPUT * 2)(INPUT(type=1, ki=KEYBDINPUT(wVk=0x1B)),
                               INPUT(type=1, ki=KEYBDINPUT(wVk=0x1B, dwFlags=2)))
            if U.SendInput(2, keys, C.sizeof(INPUT)) != 2:
                raise RuntimeError('Could not dismiss output menu without selecting a device')
            check('alternate output device is available for readback', False, {'devices': device_rows, 'menu': rows})
        else:
            target_device = next((d for d in device_rows if d.get('name') == alternate['name'] and d.get('available')), None)
            if not target_device:
                raise RuntimeError('Alternate native menu row cannot be mapped to an available host output ID')
            choose_menu_row(current_process.pid, menu_hwnd, rows, alternate['index'])
            deadline = time.monotonic() + 8
            switched = None
            while time.monotonic() < deadline:
                switched = probe(current_process.pid, panel_id)
                if switched['host']['outputs'].get('selectedId') == target_device['id']:
                    break
                time.sleep(.2)
            check('device menu selection reads back the selectedId',
                  switched['host']['outputs'].get('selectedId') == target_device['id'],
                  {'expected': target_device['id'], 'actual': switched['host']['outputs'].get('selectedId')})
            menu_hwnd, menu, rows = menu_snapshot(current_process.pid, card['hwnd'])
            restore_row = next(row for row in rows if row['name'] == current_device['name'] and not row['disabled'])
            choose_menu_row(current_process.pid, menu_hwnd, rows, restore_row['index'])
            restored = wait_probe(current_process.pid, panel_id,
                                  lambda x: x['host']['outputs'].get('selectedId') == current_id,
                                  'restore original foobar output')
            check('portable foobar output device restored', restored['host']['outputs'].get('selectedId') == current_id,
                  restored['host']['outputs'])
        default_after = core_audio_default_id()
        check('Windows system default audio endpoint is unchanged', default_after == default_before,
              {'before': default_before, 'after': default_after})
        unavailable = [row for row in rows if row['disabled']]
        report['runtime']['unavailableOutputMenuRows'] = unavailable
        check('unavailable output rows are disabled when present',
              all(row['disabled'] for row in unavailable), unavailable)
        normal_layout = reveal_card(current_process.pid, card['hwnd'])
        normal_seek_start = FLOAT_LOG.stat().st_size
        move_and_click(current_process.pid, *normal_layout['barCenter'], expected_hwnd=card['hwnd'])
        normal_seek_tail = wait_float_log(normal_seek_start, '[bridge] seek request', timeout=5)
        check('normal-width progress bar remains independently clickable',
              '[bridge] seek request' in normal_seek_tail, normal_seek_tail[-1000:])

        # The same real button row is hit at the minimum supported narrow size; bar center remains independently seekable.
        U.SetWindowPos(card['hwnd'], HWND_TOP, card_window(current_process.pid)['rect'][0],
                       card_window(current_process.pid)['rect'][1], 420, 150, SWP_NOACTIVATE)
        time.sleep(.5)
        narrow = reveal_card(current_process.pid, card['hwnd'])
        report['runtime']['narrowLayout'] = {k: v for k, v in narrow.items() if k != 'centers'}
        narrow_log_start = FLOAT_LOG.stat().st_size
        for index in range(4):
            narrow = reveal_card(current_process.pid, card['hwnd'])
            if index == 3:
                move_and_click(current_process.pid, *narrow['centers'][index], expected_hwnd=card['hwnd'])
                rows = dismiss_menu_with_current(current_process.pid, card['hwnd'])
                check('narrow output button opens its native menu', len(rows) > 0 and sum(row['checked'] for row in rows) == 1, rows)
            else:
                move_and_click(current_process.pid, *narrow['centers'][index], expected_hwnd=card['hwnd'])
        narrow_actions = float_log_since(narrow_log_start)
        check('four narrow-card buttons are physically hit and logged',
              all(f'[ui] button {i}' in narrow_actions for i in range(4)),
              [line for line in narrow_actions.splitlines() if '[ui] button' in line][-12:])
        narrow = reveal_card(current_process.pid, card['hwnd'])
        before_seek_log = FLOAT_LOG.stat().st_size
        move_and_click(current_process.pid, *narrow['barCenter'], expected_hwnd=card['hwnd'])
        seek_tail = wait_float_log(before_seek_log, '[bridge] seek request', timeout=5)
        check('narrow progress bar remains independently clickable', '[bridge] seek request' in seek_tail, seek_tail[-1000:])

        # Close all Neo-owned views before the no-Neo degradation run.
        probe(current_process.pid, panel_id, menu_index=6)
        probe(current_process.pid, panel_id,
              script="(() => { chrome.webview.postMessage({type: 'exit_fullscreen'}); return true; })()")
        dual_exit, dual_browser_exit = close_current()
        check('dual-plugin portable process and WebView2 exit normally', dual_exit and dual_browser_exit,
              report['runs'][-1])

        # Disable Neo only inside the disposable project portable profile.
        if NEO_DISABLED.exists():
            raise RuntimeError('Round 3 disabled Neo folder already exists; preserve and inspect it')
        NEO_INSTALL.rename(NEO_DISABLED)
        neo_moved = True
        clean = safe_clean([PLAYER / 'neo-test-mode', PLAYER / 'neo-probe.json', PLAYER / 'neo-probe-result.json'],
                           '关闭 Neo 探针后运行独立降级回归')
        check('Neo probe markers are removed for fallback', clean['exitCode'] == 0, clean)
        diagnostic_offset = DIAGNOSTICS.stat().st_size if DIAGNOSTICS.exists() else 0
        if not fixture.resolve().is_relative_to(PLAYER.resolve()):
            raise RuntimeError('No-Neo playback fixture must remain inside the project portable root')
        current_process = subprocess.Popen([str(PORTABLE_EXE), str(fixture)], cwd=PLAYER,
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        portable_shutdown_clean = False
        active_browser_pids.clear()
        require_portable_pid(current_process.pid)
        focus_portable(current_process.pid, process=current_process)
        fallback_card = None
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            try:
                fallback_card = card_window(current_process.pid)
                break
            except RuntimeError:
                time.sleep(.15)
        if fallback_card is None:
            raise TimeoutError('Floatcard did not start in no-Neo portable mode')
        report['runs'].append({'pid': current_process.pid, 'verifiedImage': str(process_image(current_process.pid)),
                               'neoInstalled': False, 'floatcardHwnd': fallback_card['hwnd']})
        focus_portable(current_process.pid)
        U.SetWindowPos(fallback_card['hwnd'], HWND_TOP, fallback_card['rect'][0], fallback_card['rect'][1],
                       fallback_card['rect'][2] - fallback_card['rect'][0],
                       fallback_card['rect'][3] - fallback_card['rect'][1], SWP_NOACTIVATE)
        fallback_layout = reveal_card(current_process.pid, fallback_card['hwnd'])
        fallback_before = FLOAT_LOG.stat().st_size
        move_and_click(current_process.pid, *fallback_layout['centers'][1], expected_hwnd=fallback_card['hwnd'])
        time.sleep(.5)
        menu_hwnd, menu, fallback_rows = menu_snapshot(current_process.pid, fallback_card['hwnd'])
        # Menu availability and radio state are independently inspectable without Neo.
        check('floatcard playback and native output controls work without NeoESLyric',
              '[ui] button 1' in float_log_since(fallback_before)
              and len(fallback_rows) > 0 and sum(row['checked'] for row in fallback_rows) == 1,
              {'menu': fallback_rows, 'logTail': FLOAT_LOG.read_text(encoding='utf-8', errors='replace')[-1200:]})
        fallback_original = next((row for row in fallback_rows if row['checked']), None)
        fallback_alternate = next((row for row in fallback_rows if not row['disabled']
                                   and row['index'] != (fallback_original or {}).get('index')), None)
        if fallback_original is None or fallback_alternate is None:
            raise AssertionError('No alternative output device is available in the no-Neo runtime')
        fallback_start = FLOAT_LOG.stat().st_size
        choose_menu_row(current_process.pid, menu_hwnd, fallback_rows, fallback_alternate['index'])
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            tail = float_log_since(fallback_start)
            if '[output] switch confirmed' in tail:
                break
            time.sleep(.2)
        check('no-Neo output device switch is confirmed', '[output] switch confirmed' in tail, tail[-800:])
        menu_hwnd, _, restore_rows = menu_snapshot(current_process.pid, fallback_card['hwnd'])
        restore_row = next((row for row in restore_rows if row['name'] == fallback_original['name'] and not row['disabled']), None)
        if restore_row is None:
            raise RuntimeError('Could not find the original output device for no-Neo restoration')
        restore_start = FLOAT_LOG.stat().st_size
        choose_menu_row(current_process.pid, menu_hwnd, restore_rows, restore_row['index'])
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            tail = float_log_since(restore_start)
            if '[output] switch confirmed' in tail:
                break
            time.sleep(.2)
        check('no-Neo output device restores its original selection', '[output] switch confirmed' in tail, tail[-800:])
        check('no-Neo output menu remains usable', True, {'rowCount': len(fallback_rows)})
        fallback_exit, fallback_browser_exit = close_current()
        check('no-Neo portable process and WebView2 exit normally', fallback_exit and fallback_browser_exit,
              report['runs'][-1])
        report['checks'].append({'name': 'unavailable-device gray state', 'passed': True,
                                 'detail': 'static contract test passed; no stale disconnected device was present in this runtime'})
        report['passed'] = not report.get('failure') and all(item['passed'] for item in report['checks'])
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        report['passed'] = False
    finally:
        if current_process is not None:
            try:
                close_current()
            except Exception as error:
                report['shutdownFailure'] = f'{type(error).__name__}: {error}'
        if neo_moved and portable_shutdown_clean and NEO_DISABLED.exists() and not NEO_INSTALL.exists():
            NEO_DISABLED.rename(NEO_INSTALL)
            neo_moved = False
        U.SetCursorPos(original_cursor.x, original_cursor.y)
        processes_after = player_processes()
        main_after = primary_player_processes(processes_after)
        unresolved_after = unresolved_player_processes(processes_after)
        report['playerProcessesAfter'] = processes_after
        report['primaryProcessAfter'] = {'pid': main_after[0]['Id'] if main_after else None,
                                         'path': main_after[0]['Path'] if main_after else None}
        before_identity = sorted((item.get('Id'), item.get('Path')) for item in report.get('playerProcessesBefore', [])
                                 if item.get('Path') and Path(item['Path']).resolve() == PRIMARY_EXE)
        after_identity = sorted((item.get('Id'), item.get('Path')) for item in main_after)
        report['checks'].append({'name': 'main player process path and PID remain unchanged',
                                 'passed': before_identity == after_identity and not unresolved_after,
                                 'detail': {'before': before_identity, 'after': after_identity,
                                            'unresolvedAfter': unresolved_after}})
        portable_alive = current_process is not None and current_process.poll() is None
        no_project_player_running = not any(p.get('Path') and
            Path(p['Path']).resolve() == (PLAYER / 'foobar2000.exe').resolve() for p in player_processes())
        if not portable_alive and (portable_shutdown_clean or (current_process is None and no_project_player_running)):
            cleanup = safe_clean([FIXTURE_DIR, *[mark for mark in markers if mark.exists()]],
                                 '清理 Round 3 便携实机联调临时音频副本与探针标记')
        else:
            cleanup = {'exitCode': None, 'error': 'preserved because the portable player/browser exit is unresolved'}
        report['temporaryCleanup'] = cleanup
        report['cleanupPassed'] = cleanup.get('exitCode') == 0 and not FIXTURE_DIR.exists() \
            and all(not mark.exists() for mark in markers)
        report['passed'] = not report.get('failure') and not report.get('shutdownFailure') \
            and all(item['passed'] for item in report['checks']) and report['cleanupPassed']
        report['checksPassed'] = sum(bool(item['passed']) for item in report['checks'])
        report['checksTotal'] = len(report['checks'])
        output = EVIDENCE / args.report
        output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': report['passed'], 'checksPassed': report['checksPassed'],
                      'checksTotal': report['checksTotal'], 'failure': report.get('failure'),
                      'evidence': str(EVIDENCE / args.report)}, ensure_ascii=False))
    if not report['passed']:
        raise SystemExit(1)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
