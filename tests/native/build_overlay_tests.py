"""Build/run production overlay persistence and input-style policy regressions."""
from pathlib import Path
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'build/native-overlay-tests'
DEPS = ROOT.parents[1] / 'tools/neoeslyric-deps'


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    # Reuse the verified x64 MSVC entry without modifying it or exposing env values.
    environment_cmd = Path(__file__).with_name('msvc_environment.cmd')
    environment = subprocess.run(['cmd', '/d', '/c', str(environment_cmd)],
        env={key.upper(): value for key, value in os.environ.items()},
        capture_output=True, text=True, timeout=45)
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
    source = ROOT / 'tests/native/overlay_window_tests.cpp'
    policy = ROOT / 'native/src/overlay_state.h'
    executable = OUT / 'overlay_window_tests.exe'
    command = [compiler, '/nologo', '/utf-8', '/MD', '/O2', '/std:c++20', '/EHsc', '/W4', '/DNOMINMAX',
               f'/I{DEPS / "json/include"}', f'/I{ROOT / "native/src"}', str(source),
               f'/Fo{OUT / "overlay_window_tests.obj"}', f'/Fe{executable}']
    report = {'passed': False, 'checksPassed': 0,
              'scope': 'production SDK-independent overlay policy; actual DComp/input integration is covered by portable acceptance',
              'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
              'policySha256': hashlib.sha256(policy.read_bytes()).hexdigest()}
    try:
        build = subprocess.run(command, cwd=OUT, env=env, capture_output=True, text=True,
                               encoding='utf-8', errors='replace', timeout=90)
        (OUT / 'build.log').write_text(build.stdout + build.stderr, encoding='utf-8')
        print(build.stdout, build.stderr)
        report['buildExitCode'] = build.returncode
        if build.returncode:
            raise RuntimeError(f'Overlay policy compilation failed ({build.returncode})')
        run = subprocess.run([str(executable)], cwd=OUT, env=env, capture_output=True, text=True,
                             encoding='utf-8', errors='replace', timeout=20)
        output = run.stdout + run.stderr
        (OUT / 'results.txt').write_text(output, encoding='utf-8')
        match = re.search(r': (\d+) checks', output)
        passed = run.returncode == 0 and output.startswith('PASS ') and match and int(match.group(1)) == 24
        report.update(passed=bool(passed), exitCode=run.returncode, checksPassed=int(match.group(1)) if match else 0,
                      command=[str(executable)], output=output,
                      executableSha256=hashlib.sha256(executable.read_bytes()).hexdigest())
        print(output, end='')
        if not passed:
            raise RuntimeError('Expected exactly 24 passing overlay policy checks')
    except Exception as error:
        report['failure'] = f'{type(error).__name__}: {error}'
        raise
    finally:
        evidence = ROOT / 'evidence/stage2b-native-windows.json'
        evidence.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    main()
