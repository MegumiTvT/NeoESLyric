"""Install only the locally built component into this project's isolated player."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import json
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
TARGET = PLAYER / 'profile/user-components-x64/foo_neo_eslyric'


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--start-test', action='store_true')
    parser.add_argument('--report', default='stage2b-install.json')
    args = parser.parse_args()
    if Path(args.report).name != args.report or not args.report.endswith('.json'):
        raise RuntimeError('Installation report must be one JSON filename inside project evidence')
    if not (PLAYER / 'portable_mode_enabled').is_file():
        raise RuntimeError('Expected project-owned portable player marker')
    exe = PLAYER / 'foobar2000.exe'
    if not exe.is_file() or TARGET.resolve().is_relative_to(PLAYER.resolve()) is False:
        raise RuntimeError('Invalid isolated installation target')
    entries = []
    with zipfile.ZipFile(ROOT / 'dist/foo_neo_eslyric.fb2k-component') as archive:
        for item in archive.infolist():
            path = PurePosixPath(item.filename)
            if path.is_absolute() or '..' in path.parts or path.parts[0] != 'x64' or len(path.parts) < 2:
                raise RuntimeError('Unexpected component package entry')
            if item.is_dir():
                continue
            relative = Path(*path.parts[1:])
            target = TARGET / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            data = archive.read(item)
            target.write_bytes(data)
            if target.read_bytes() != data:
                raise RuntimeError('Installed bytes differ from component')
            entries.append({'path': relative.as_posix(), 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
    diagnostic = PLAYER / 'profile/neo_eslyric/diagnostics.jsonl'
    report = {'scope': str(PLAYER), 'installedRoot': str(TARGET), 'entryCount': len(entries),
              'allBytesEqual': True, 'entries': entries,
              'diagnosticsStartBytes': diagnostic.stat().st_size if diagnostic.exists() else 0}
    if args.start_test:
        (PLAYER / 'neo-test-mode').write_text('project-owned isolated acceptance only\n', encoding='utf-8')
        process = subprocess.Popen([str(exe)], cwd=PLAYER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        report['pid'] = process.pid
    (ROOT / 'evidence' / args.report).write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k != 'entries'}))


if __name__ == '__main__':
    main()
