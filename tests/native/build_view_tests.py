"""Compile/run production presentation gates and Windows font enumeration."""
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'build/native-view-tests'

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    environment = subprocess.run(['cmd', '/d', '/c', str(Path(__file__).with_name('msvc_environment.cmd'))],
        env={key.upper(): value for key, value in os.environ.items()}, capture_output=True, text=True, timeout=45)
    if environment.returncode:
        raise RuntimeError('MSVC environment initialization failed')
    env = {key.upper(): value for key, value in os.environ.items()}
    for line in environment.stdout.splitlines():
        if '=' in line:
            key, value = line.split('=', 1)
            if key:
                env[key.upper()] = value
    env['VSLANG'] = '1033'
    compiler = shutil.which('cl.exe', path=env.get('PATH'))
    if not compiler:
        raise RuntimeError('Installed x64 MSVC compiler is unavailable')
    source = ROOT / 'tests/native/view_presentation_tests.cpp'
    executable = OUT / 'view_presentation_tests.exe'
    command = [compiler, '/nologo', '/utf-8', '/MD', '/O2', '/std:c++20', '/EHsc', '/W4', '/DNOMINMAX',
        f'/I{ROOT / "native/src"}', str(source), f'/Fo{OUT / "view_presentation_tests.obj"}',
        f'/Fe{executable}', '/link', 'gdi32.lib', 'user32.lib']
    report = {'passed': False, 'checksPassed': 0, 'scope': 'production readiness gates, native/CSS host theme color conversion and view isolation, actual Windows installed font enumeration; full WebView lifecycle uses portable acceptance',
              'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest()}
    try:
        build = subprocess.run(command, cwd=OUT, env=env, capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=90)
        (OUT / 'build.log').write_text(build.stdout + build.stderr, encoding='utf-8')
        print(build.stdout + build.stderr)
        if build.returncode:
            raise RuntimeError(f'View policy compilation failed ({build.returncode})')
        run = subprocess.run([str(executable)], cwd=OUT, env=env, capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=20)
        output = run.stdout + run.stderr
        (OUT / 'results.txt').write_text(output, encoding='utf-8')
        match = re.search(r': (\d+) checks; fontFamilies=(\d+)', output)
        report.update(passed=run.returncode == 0 and bool(match) and int(match.group(1)) == 37,
                      checksPassed=int(match.group(1)) if match else 0, fontFamilies=int(match.group(2)) if match else 0,
                      exitCode=run.returncode, output=output, executableSha256=hashlib.sha256(executable.read_bytes()).hexdigest())
        print(output, end='')
        if not report['passed']:
            raise RuntimeError('Expected 37 passing view policy/font/theme checks')
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        (ROOT / 'evidence/fix-panel-bg-native-view.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
