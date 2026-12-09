"""Build and execute SDK-independent production playback validation tests."""
from pathlib import Path
import json
import os
import subprocess

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'build/native-playback-tests'
DEPS = ROOT.parents[1] / 'tools/neoeslyric-deps'
VCVARS = Path(r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat')
COMPILER = Path(r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\bin\Hostx64\x64\cl.exe')


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    environment_cmd = OUT / 'environment.cmd'
    environment_cmd.write_text(f'@call "{VCVARS}" >nul\n@set\n')
    environment = subprocess.run(['cmd', '/d', '/c', str(environment_cmd)], env={key.upper(): value for key, value in os.environ.items()}, capture_output=True, text=True, timeout=45)
    if environment.returncode:
        raise RuntimeError('MSVC environment initialization failed')
    env = {key.upper(): value for key, value in os.environ.items()}
    for line in environment.stdout.splitlines():
        if '=' in line:
            key, value = line.split('=', 1)
            env[key.upper()] = value
    env['VSLANG'] = '1033'
    executable = OUT / 'playback_controls_tests.exe'
    command = [str(COMPILER), '/nologo', '/utf-8', '/MD', '/O2', '/std:c++20', '/EHsc', '/W4', '/DNOMINMAX',
               f'/I{DEPS / "json/include"}', f'/I{ROOT / "native/src"}',
               str(ROOT / 'tests/native/playback_controls_tests.cpp'), f'/Fe:{executable}']
    build = subprocess.run(command, cwd=OUT, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=90)
    (OUT / 'build.log').write_text(build.stdout + build.stderr, encoding='utf-8')
    print(build.stdout, build.stderr)
    if build.returncode:
        raise SystemExit(build.returncode)
    run = subprocess.run([str(executable)], cwd=OUT, env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=20)
    (OUT / 'results.txt').write_text(run.stdout + run.stderr, encoding='utf-8')
    evidence = ROOT / 'evidence/stage2b-native-controls.json'
    evidence.write_text(json.dumps({'passed': run.returncode == 0, 'exitCode': run.returncode, 'checksPassed': 33 if run.returncode == 0 and ': 33 checks' in run.stdout else 0,
                                    'scope': 'production SDK-independent playback request validation and math; host integration requires portable acceptance',
                                    'command': [str(executable)], 'output': run.stdout + run.stderr}, ensure_ascii=False, indent=2), encoding='utf-8')
    print(run.stdout, run.stderr)
    raise SystemExit(run.returncode)


if __name__ == '__main__':
    main()
