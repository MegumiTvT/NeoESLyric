"""Build and run offline native service regressions; --online is opt-in only."""
from pathlib import Path
import os,subprocess,sys,json,time
root=Path(__file__).resolve().parents[2]
vs=Path(r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Auxiliary\Build\vcvars64.bat')
out=root/'build/native-tests';out.mkdir(parents=True,exist_ok=True)
environment=out/'msvc_environment.cmd'
environment_source='@call "'+str(vs)+'" >nul\n@set\n'
if not environment.exists(): environment.write_text(environment_source)
elif environment.read_text(encoding='utf-8') != environment_source: raise RuntimeError('Unexpected MSVC environment shim content')
r=subprocess.run(['cmd','/d','/c',str(environment)],env={key.upper():value for key,value in os.environ.items()},capture_output=True,text=True,timeout=60)
if r.returncode: print(r.stderr);raise SystemExit(r.returncode)
env={k.upper():v for k,v in os.environ.items()}
for line in r.stdout.splitlines():
 if '=' in line:
  k,v=line.split('=',1);env[k.upper()]=v
env['VSLANG']='1033'
base=Path(r'D:\AiWorkSpace\CodexWorkspace\tools\neoeslyric-deps')
common=['/nologo','/utf-8','/MD','/O2','/DNOMINMAX','/DWIN32_LEAN_AND_MEAN','/D_WIN32_WINNT=0x0A00','/DMINIZ_NO_STDIO','/DMINIZ_NO_TIME','/DMINIZ_NO_ARCHIVE_APIS','/DMINIZ_NO_ZLIB_APIS',f'/I{base}/json/include',f'/I{base}/miniz',f'/I{root}/native/src']
cs=[root/'native/src/providers_des.c',base/'miniz/miniz_tinfl.c']
cpps=[root/'native/src/settings_store.cpp',root/'native/src/lyric_service.cpp',root/'native/src/providers_crypto.cpp',root/'tests/native/service_tests.cpp']
cmd=[r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\bin\Hostx64\x64\cl.exe',*common,'/c',*[str(c) for c in cs]]
r=subprocess.run(cmd,cwd=out,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace');print(r.stdout,r.stderr)
if r.returncode:raise SystemExit(r.returncode)
cmd=[r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\bin\Hostx64\x64\cl.exe',*common,'/std:c++20','/EHsc','/W4',*[str(c) for c in cpps],str(out/'providers_des.obj'),str(out/'miniz_tinfl.obj'),'/Fe:service_tests.exe','/link','winhttp.lib','bcrypt.lib']
r=subprocess.run(cmd,cwd=out,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace');print(r.stdout,r.stderr)
(out/'build.log').write_text(r.stdout+r.stderr,encoding='utf-8')
if r.returncode:raise SystemExit(r.returncode)
spectral=out/'spectrum_tests.exe'
cmd=[r'C:\Program Files\Microsoft Visual Studio\18\Community\VC\Tools\MSVC\14.51.36231\bin\Hostx64\x64\cl.exe',*common,'/std:c++20','/EHsc','/W4',str(root/'tests/native/spectrum_tests.cpp'),'/Fe:'+str(spectral)]
r=subprocess.run(cmd,cwd=out,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace');print(r.stdout,r.stderr)
if r.returncode:raise SystemExit(r.returncode)
spectral_run=subprocess.run([str(spectral)],cwd=out,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace')
print(spectral_run.stdout,spectral_run.stderr)
(root/'evidence/stage2-spectrum-native.json').write_text(json.dumps({'passed':spectral_run.returncode==0,'exitCode':spectral_run.returncode,'command':[str(spectral)],'output':spectral_run.stdout+spectral_run.stderr},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
if spectral_run.returncode:raise SystemExit(spectral_run.returncode)
run=out/('run-'+str(time.time_ns()));cmd=[str(out/'service_tests.exe'),str(run)]
if '--online' in sys.argv:cmd+=['--online']
r=subprocess.run(cmd,cwd=out,env=env,capture_output=True,text=True,encoding='utf-8',errors='replace');print(r.stdout,r.stderr)
result_file=out/('online-results.txt' if '--online' in sys.argv else 'offline-results.txt')
result_file.write_text(r.stdout+r.stderr,encoding='utf-8')
(out/('online-result.json' if '--online' in sys.argv else 'offline-result.json')).write_text(json.dumps({'command':cmd,'exitCode':r.returncode,'online':'--online' in sys.argv,'evidence':str(result_file),'passed':r.returncode==0},indent=2)+'\n',encoding='utf-8')
groups=[line for line in r.stdout.splitlines() if line.startswith('PASS ')]
stage='stage2d2' if '--stage2d2' in sys.argv else 'stage2d1' if '--stage2d1' in sys.argv else 'stage2c' if '--stage2c' in sys.argv else 'stage2b'
evidence=root/'evidence'/f'{stage}-native-service.json'
expected_groups=(11 if '--online' in sys.argv else 10) if stage in ('stage2c','stage2d1','stage2d2') else (7 if '--online' in sys.argv else 6)
evidence.write_text(json.dumps({'passed':r.returncode==0 and len(groups)==expected_groups,'exitCode':r.returncode,'online':'--online' in sys.argv,'groupsPassed':len(groups),'groupsExpected':expected_groups,'groups':groups,'command':cmd,'output':r.stdout+r.stderr,'runDirectory':str(run)},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
raise SystemExit(r.returncode)
