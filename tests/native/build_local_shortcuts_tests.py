"""Compile and run the pure local-shortcut classification tests."""
from pathlib import Path
import json
import os
import re
import shutil
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'build/native-local-shortcut-tests'
EVIDENCE=ROOT/'evidence/polish3b2-native-shortcuts.json'

def main():
    OUT.mkdir(parents=True,exist_ok=True)
    setup=subprocess.run(['cmd','/d','/c',str(Path(__file__).with_name('msvc_environment.cmd'))],
        env={key.upper():value for key,value in os.environ.items()},capture_output=True,text=True,timeout=45)
    if setup.returncode:raise RuntimeError('MSVC environment initialization failed')
    env={key.upper():value for key,value in os.environ.items()}
    for line in setup.stdout.splitlines():
        if '=' in line:
            key,value=line.split('=',1)
            if key:env[key.upper()]=value
    env['VSLANG']='1033'
    compiler=shutil.which('cl.exe',path=env.get('PATH'))
    if not compiler:raise RuntimeError('Installed x64 MSVC compiler is unavailable')
    source=ROOT/'tests/native/local_shortcuts_tests.cpp'
    executable=OUT/'local_shortcuts_tests.exe'
    command=[compiler,'/nologo','/utf-8','/MD','/O2','/std:c++20','/EHsc','/W4','/DNOMINMAX',
        f'/I{ROOT/"native/src"}',str(source),f'/Fo{OUT/"local_shortcuts_tests.obj"}',f'/Fe{executable}']
    report={'passed':False,'scope':'pure physical VK, modifier, repeat, foreground, and native-edit-focus classification',
        'checksPassed':0}
    try:
        build=subprocess.run(command,cwd=OUT,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=90)
        report['buildOutput']=build.stdout+build.stderr
        if build.returncode:raise RuntimeError('Local shortcut test build failed')
        run=subprocess.run([str(executable)],cwd=OUT,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=20)
        output=run.stdout+run.stderr;match=re.search(r': (\d+) checks',output)
        report.update(passed=run.returncode==0 and bool(match) and int(match.group(1))==22,
            checksPassed=int(match.group(1)) if match else 0,exitCode=run.returncode,output=output)
        if not report['passed']:raise RuntimeError('Expected 22 local shortcut checks')
        print(output,end='')
    except Exception as error:
        report['failure']=f'{type(error).__name__}: {error}';raise
    finally:
        EVIDENCE.parent.mkdir(parents=True,exist_ok=True)
        EVIDENCE.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8',errors='replace')
    main()
