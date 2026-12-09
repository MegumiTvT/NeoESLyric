"""Isolated real-audio spectrum acceptance for NeoESLyric."""
from pathlib import Path
import ctypes as C
import ctypes.wintypes as W
import json, math, subprocess, sys, time, wave

import physical_space_acceptance as physical
from portable_acceptance import commands, windows, screenshot

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / '.portable-fb2k-test'
EVIDENCE = ROOT / 'evidence'
TONE = ROOT / 'tests/fixtures/stage2-spectrum-tone.wav'
U = C.windll.user32

def make_tone():
    TONE.parent.mkdir(parents=True, exist_ok=True)
    rate, seconds = 48000, 90
    with wave.open(str(TONE), 'wb') as out:
        out.setnchannels(2); out.setsampwidth(2); out.setframerate(rate)
        frames = bytearray()
        for i in range(rate * seconds):
            t = i / rate
            sample = int(0.35 * (math.sin(2 * math.pi * 440 * t) + .55 * math.sin(2 * math.pi * 1760 * t) + .25 * math.sin(2 * math.pi * 6000 * t)) * 32767)
            frames += int(sample).to_bytes(2, 'little', signed=True) * 2
        out.writeframes(frames)
    return TONE

SNAPSHOT = """(() => { const d=window.neoDiagnostics(); const c=document.querySelector('#panel-spectrum'); return {diagnostic:d, canvas:{hidden:c?.hidden ?? true, width:c?.width ?? 0, height:c?.height ?? 0, clientHeight:c?.clientHeight ?? 0}}; })()"""

def snap():
    value = physical.probe(SNAPSHOT)
    return {**value.get('result', {}), **{k:value[k] for k in ('views','fullscreen','panelId','panelHwnd','viewMode') if k in value}}

def wait_for(predicate, label, timeout=30):
    deadline = time.monotonic() + timeout; last = None
    while time.monotonic() < deadline:
        last = snap()
        if predicate(last): return last
        time.sleep(.2)
    raise AssertionError(f'{label}: {json.dumps(last, ensure_ascii=False)[:4000]}')

def host_message(kind, **payload):
    message = json.dumps({'type': kind, **payload}, ensure_ascii=False)
    return physical.probe('(() => { window.chrome.webview.postMessage(' + message + '); return true; })()')

def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if not (PLAYER / 'portable_mode_enabled').is_file() or not (PLAYER / 'neo-test-mode').is_file():
        raise RuntimeError('Only project-owned portable player is allowed')
    for item in windows():
        try: physical.validate_panel(item['hwnd']); raise RuntimeError('isolated player already running')
        except RuntimeError as exc:
            if 'already running' in str(exc): raise
    tone = make_tone()
    process = None; checks = []; report = {'scope': str(PLAYER), 'tone': str(tone), 'checks': checks, 'passed': False}
    def check(name, value, detail=None): checks.append({'name':name,'passed':bool(value),'detail':detail})
    try:
        process = subprocess.Popen([str(PLAYER/'foobar2000.exe')], cwd=PLAYER, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline=time.monotonic()+35; initial=None
        while time.monotonic()<deadline:
            if process.poll() is not None: raise RuntimeError(f'player exited {process.returncode}')
            try:
                initial=snap(); panel=next((v for v in initial.get('views',[]) if v.get('viewMode')=='panel' and v.get('ready')),None)
                if panel and initial['diagnostic']['firstPaintReady']: break
            except Exception: pass
            time.sleep(.2)
        if not initial or not panel: raise RuntimeError('panel did not become ready')
        physical.panel_id=panel['panelId']; physical.validate_panel(panel['panelHwnd'])
        commands('/immediate', str(tone))
        playing=wait_for(lambda x: x['diagnostic']['playback'].get('isPlaying',False) or x['diagnostic'].get('positionMs',0)>0, 'tone playback')
        spectrum=wait_for(lambda x: x['diagnostic']['spectrum']['messages']>=2 and x['diagnostic']['spectrum']['drawFrames']>=2, 'spectrum messages', 35)
        diag=spectrum['diagnostic']; check('real audio produces native non-zero FFT frames', diag['spectrum']['messages']>0 and diag['spectrum']['drawFrames']>0 and diag['spectrum']['target'] and max(diag['spectrum']['target'])>0, diag['spectrum'])
        check('native diagnostics confirm active panel sampling', any(v.get('spectrumSampling') and v.get('spectrumNonZeroFrames',0)>0 for v in spectrum.get('views',[])), spectrum.get('views'))
        check('panel canvas visible and sized to compact bottom strip', spectrum['canvas']['hidden'] is False and spectrum['canvas']['height']>0, spectrum['canvas'])
        physical.probe("(() => { const n=document.querySelector('#notice'); if(n)n.hidden=true; return true; })()")
        time.sleep(.25)
        spectrum=snap(); report['panelSnapshot']=spectrum
        report['screenshot']=screenshot(U.GetAncestor(spectrum['panelHwnd'],2), 'spectrum-panel.png')

        host_message('play_pause')
        paused=wait_for(lambda x: x['diagnostic']['playback'].get('isPaused') is True and not any(v.get('spectrumSampling') for v in x.get('views',[])) and max(x['diagnostic']['spectrum']['target'], default=0)==0, 'pause stops spectrum and clears frame')
        check('pause stops native sampling and pushes a zero frame', not any(v.get('spectrumSampling') for v in paused.get('views',[])) and max(paused['diagnostic']['spectrum']['target'], default=0)==0, {'views':paused['views'],'target':paused['diagnostic']['spectrum']['target']})
        host_message('play_pause')
        resumed=wait_for(lambda x: x['diagnostic']['playback'].get('isPaused') is False and any(v.get('spectrumSampling') for v in x.get('views',[])), 'resume restarts spectrum')
        check('resume restarts native sampling', any(v.get('spectrumSampling') for v in resumed.get('views',[])), resumed['views'])

        off=json.loads(json.dumps(diag['settings'])); off['panelSpectrumEnabled']=False
        host_message('settings', value=off)
        disabled=wait_for(lambda x: x['diagnostic']['settings'].get('panelSpectrumEnabled') is False and x['canvas']['hidden'] is True, 'spectrum off')
        check('off switch hides canvas, removes its layout space, and releases sampling', disabled['canvas']['hidden'] and disabled['canvas']['clientHeight']==0 and not any(v.get('spectrumSampling') for v in disabled.get('views',[])), disabled)
        off['panelSpectrumEnabled']=True; host_message('settings', value=off)
        enabled=wait_for(lambda x: x['diagnostic']['settings'].get('panelSpectrumEnabled') is True and x['canvas']['hidden'] is False, 'spectrum on')
        check('on switch persists and restores canvas', enabled['canvas']['hidden'] is False, enabled['diagnostic']['settings'])

        host_message('enter_fullscreen')
        full=None; deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            allv=snap(); full=next((v for v in allv.get('views',[]) if v.get('viewMode')=='fullscreen' and v.get('ready')),None)
            if full: break
            time.sleep(.2)
        check('fullscreen opens without spectrum canvas', full is not None and full.get('viewMode')=='fullscreen', full)
        if full:
            physical.panel_id=full['panelId']; fs=snap(); check('fullscreen diagnostics reject spectrum visibility and layout', fs['diagnostic']['spectrum']['visible'] is False and fs['canvas']['clientHeight']==0 and not any(v.get('spectrumSampling') for v in fs.get('views',[]) if v.get('viewMode')=='panel'), {'spectrum':fs['diagnostic'].get('spectrum'),'canvas':fs['canvas'],'views':fs.get('views')})
            host_message('exit_fullscreen'); physical.panel_id=panel['panelId']; wait_for(lambda x:not x.get('fullscreen',{}).get('isOpen',False),'return panel')
        report['passed']=all(item['passed'] for item in checks)
    except Exception as exc:
        report['failure']=f'{type(exc).__name__}: {exc}'
        raise
    finally:
        if process is not None:
            try: subprocess.run([str(PLAYER/'foobar2000.exe'),'/exit'],cwd=PLAYER,timeout=15,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            except Exception: pass
            exit_code=None
            try: exit_code=process.wait(timeout=20)
            except Exception as exc: report['exitError']=f'{type(exc).__name__}: {exc}'
            checks.append({'name':'isolated player exits after acceptance','passed':exit_code is not None,'detail':{'exitCode':exit_code}})
        report['passed']=report.get('passed',False) and all(item['passed'] for item in checks)
        report['checksPassed']=sum(1 for x in checks if x['passed']); report['checksTotal']=len(checks)
        (EVIDENCE/'stage2-spectrum-portable.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'passed':report['passed'],'checksPassed':report['checksPassed'],'checksTotal':report['checksTotal'],'evidence':str(EVIDENCE/'stage2-spectrum-portable.json'),'failure':report.get('failure')},ensure_ascii=False))
    if not report['passed']: raise SystemExit(1)

if __name__=='__main__': main()
