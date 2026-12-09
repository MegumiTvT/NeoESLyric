"""Process identity checks for isolated portable-player acceptance scripts."""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
PORTABLE_EXE = (PLAYER / 'foobar2000.exe').resolve()
PRIMARY_EXE = Path(r'D:\foobar2000\foobar2000.exe').resolve()

K = C.windll.kernel32
K.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]
K.OpenProcess.restype = W.HANDLE
K.QueryFullProcessImageNameW.argtypes = [W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD)]
K.QueryFullProcessImageNameW.restype = W.BOOL
K.CloseHandle.argtypes = [W.HANDLE]
K.CloseHandle.restype = W.BOOL


def process_image(pid):
    handle = K.OpenProcess(0x1000, False, pid)
    if not handle:
        return None
    try:
        name = C.create_unicode_buffer(32768)
        size = W.DWORD(len(name))
        if not K.QueryFullProcessImageNameW(handle, 0, name, C.byref(size)):
            return None
        return Path(name.value).resolve()
    finally:
        K.CloseHandle(handle)


def require_portable_pid(pid):
    image = process_image(pid)
    if image != PORTABLE_EXE:
        raise RuntimeError(f'Refusing to operate an unverified player process: pid={pid}, image={image}')
    return image


def player_processes():
    command = (
        "$ErrorActionPreference='Stop'; "
        "$items=@(Get-CimInstance Win32_Process -Filter \"Name='foobar2000.exe'\"); "
        "if($items.Count -eq 0){'[]'}else{$items | "
        "Select-Object @{n='Id';e={$_.ProcessId}},@{n='Path';e={$_.ExecutablePath}} | ConvertTo-Json -Compress}"
    )
    result = subprocess.run(['powershell.exe', '-NoProfile', '-Command', command],
                            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=15)
    if result.returncode != 0:
        raise RuntimeError('Could not read foobar2000 process paths: ' + result.stderr[-500:])
    value = json.loads(result.stdout or '[]')
    return value if isinstance(value, list) else [value]


def primary_player_processes(processes=None):
    processes = player_processes() if processes is None else processes
    return [item for item in processes if item.get('Path') and Path(item['Path']).resolve() == PRIMARY_EXE]


def portable_player_processes(processes=None):
    processes = player_processes() if processes is None else processes
    return [item for item in processes if item.get('Path') and Path(item['Path']).resolve() == PORTABLE_EXE]


def unresolved_player_processes(processes=None):
    processes = player_processes() if processes is None else processes
    return [item for item in processes if not item.get('Path')]


def verified_windows(pid, enumerate_windows):
    """Return only top-level windows owned by PID, bracketed by image-path checks."""
    require_portable_pid(pid)
    result = [item for item in enumerate_windows() if item.get('pid') == pid]
    require_portable_pid(pid)
    return result
