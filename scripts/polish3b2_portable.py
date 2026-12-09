"""Isolated real-player acceptance for the modeless settings window and local physical hotkeys."""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import subprocess
import sys
import time
import zipfile

import physical_space_acceptance as physical
import stage2_polish_portable as player_test
from portable_acceptance import windows
from stage1b_portable import save_screenshot
from stage2b_portable import await_exit

ROOT=Path(__file__).resolve().parents[1]
PLAYER=ROOT/'.portable-fb2k-test'
SETTINGS=PLAYER/'profile/neo_eslyric/settings.json'
LOG=PLAYER/'profile/neo_eslyric/diagnostics.jsonl'
EVIDENCE=ROOT/'evidence/polish3b2-portable.json'
FIXTURE=ROOT/'tests/fixtures/polish/akane-bilingual-silent.wav'
SAFE_CLEAN=ROOT.parents[1]/'tools/工作区管理/safe_clean.py'
VK_OEM_1=0xBA
VK_OEM_7=0xDE
VK_ESCAPE=0x1B
GWL_STYLE=-16
WS_THICKFRAME=0x00040000
WS_SYSMENU=0x00080000
SNAPSHOT=r"""(() => ({d:window.neoDiagnostics(), settingsWindow:true,
 settingRows:document.querySelectorAll('#settings-body [data-setting]').length,
 settingsHidden:document.querySelector('#settings').hidden,
 scrimHidden:document.querySelector('#drawer-scrim').hidden,
 lyricsDisplay:getComputedStyle(document.querySelector('#viewport')).display,
 fontInput:document.querySelector('#font-family-input')?.value||''}))()"""

U=physical.U
U.GetWindowRect.argtypes=[W.HWND,C.POINTER(W.RECT)];U.GetWindowRect.restype=W.BOOL
U.GetWindowLongPtrW.argtypes=[W.HWND,C.c_int];U.GetWindowLongPtrW.restype=C.c_ssize_t
U.IsWindowEnabled.argtypes=[W.HWND];U.IsWindowEnabled.restype=W.BOOL
U.IsWindowVisible.argtypes=[W.HWND];U.IsWindowVisible.restype=W.BOOL
U.GetForegroundWindow.restype=W.HWND
U.SetCursorPos.argtypes=[C.c_int,C.c_int];U.SetCursorPos.restype=W.BOOL
U.GetAncestor.argtypes=[W.HWND,W.UINT];U.GetAncestor.restype=W.HWND

def check(report,name,condition,detail=None):
    report['checks'].append({'name':name,'passed':bool(condition),'detail':detail})
    if not condition:raise AssertionError(name+': '+json.dumps(detail,ensure_ascii=False,default=str))

def rect(hwnd):
    value=W.RECT()
    if not U.GetWindowRect(hwnd,C.byref(value)):raise RuntimeError('Cannot read tested portable window bounds')
    return [value.left,value.top,value.right,value.bottom]

def overlap(a,b):
    return max(a[0],b[0])<min(a[2],b[2]) and max(a[1],b[1])<min(a[3],b[3])

def wait(predicate,label,timeout=12):
    until=time.monotonic()+timeout;value=None
    while time.monotonic()<until:
        value=physical.probe(SNAPSHOT,timeout=8)
        if predicate(value):return value
        time.sleep(.12)
    raise AssertionError(label+': '+json.dumps(value,ensure_ascii=False)[-3500:])

def panel_view(value,mode):
    return next(view for view in value['views'] if view.get('viewMode')==mode and view.get('ready'))

def open_settings_from_panel(panel_id):
    physical.panel_id=panel_id
    script=r"""(() => {
      document.querySelector('#lyrics').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:300,clientY:220}));
      const item=[...document.querySelectorAll('#menu [role="menuitem"]')].find(e=>e.textContent.includes('面板外观与设置'));
      if(!item)throw Error('settings menu item missing');item.click();return {clicked:true};
    })()"""
    return physical.probe(script,timeout=8)

def focus_font_input(settings_id):
    physical.panel_id=settings_id
    return physical.probe("(() => {const input=document.querySelector('#font-family-input');if(!input)throw Error('font input missing');input.focus();return document.activeElement===input})()")

def foreground_root():
    hwnd=U.GetForegroundWindow()
    return int(U.GetAncestor(hwnd,2)) if hwnd else 0

def click_panel(hwnd,point):
    physical.activate_target(hwnd)
    physical.require_foreground()
    if not U.SetCursorPos(point[0],point[1]):raise RuntimeError('Cannot move pointer to verified portable panel')
    hit=U.WindowFromPoint(W.POINT(*point))
    if U.GetAncestor(hit,2)!=physical.target_root:raise RuntimeError('The tested portable window is obscured')
    down=physical.INPUT(type=0,mi=physical.MOUSEINPUT(dwFlags=0x0002))
    up=physical.INPUT(type=0,mi=physical.MOUSEINPUT(dwFlags=0x0004))
    physical.emit([down,up]);time.sleep(.2)

def focus_panel(hwnd):
    bounds=rect(hwnd)
    click_panel(hwnd,[(bounds[0]+bounds[2])//2,(bounds[1]+bounds[3])//2])

def read_new_events(offset):
    if not LOG.exists():return []
    with LOG.open('rb') as f:f.seek(offset);data=f.read().decode('utf-8',errors='replace')
    result=[]
    for line in data.splitlines():
        try:
            item=json.loads(line)
            if isinstance(item,dict):result.append(item)
        except ValueError:pass
    return result

def main():
    sys.stdout.reconfigure(encoding='utf-8',errors='replace')
    if not (PLAYER/'portable_mode_enabled').is_file():raise RuntimeError('Project portable-player marker is missing')
    if not FIXTURE.is_file():raise RuntimeError('Reusable project-owned silent fixture is missing')
    markers=[PLAYER/name for name in ('neo-test-mode','neo-probe.json','neo-probe-result.json')]
    if any(path.exists() for path in markers):raise RuntimeError('Existing portable probe state is present; preserve it before testing')
    if any(item['title'].lower().startswith('foobar2000') for item in windows()):raise RuntimeError('An existing player window is already running')
    original_settings=SETTINGS.read_bytes()
    original_panel_id=physical.panel_id
    process=None
    offset=LOG.stat().st_size if LOG.exists() else 0
    report={'scope':str(PLAYER),'fixture':str(FIXTURE),'checks':[],'passed':False,
      'primaryPlayerTouched':False,'probesInitiallyAbsent':True}
    cleanup={'exitCode':None,'output':''}
    try:
        current=json.loads(original_settings.decode('utf-8'))
        current['sources']={'netease':False,'qqmusic':False,'kugou':False,'lrclib':False}
        for value in current.get('overlayWindows',{}).values():value['open']=False
        SETTINGS.write_text(json.dumps(current,ensure_ascii=False,indent=2),encoding='utf-8')
        (PLAYER/'neo-test-mode').write_text('NeoESLyric Polish 3B-2 isolated portable acceptance\n',encoding='utf-8')
        process=subprocess.Popen([str(PLAYER/'foobar2000.exe'),str(FIXTURE)],cwd=PLAYER,
          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        physical.U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
        initial=player_test.wait(lambda value:any(v.get('viewMode')=='panel' and v.get('ready') for v in value.get('views',[]))
          and any(v.get('viewMode')=='fullscreen' and v.get('ready') for v in value.get('views',[])),
          'portable panel and prewarmed fullscreen ready',timeout=35)
        main_panel=panel_view(initial,'panel');physical.panel_id=main_panel['panelId']
        physical.validate_panel(main_panel['panelHwnd'])
        check(report,'only the project-owned portable player owns the tested panel',True,
          {'exe':str(PLAYER/'foobar2000.exe'),'pid':process.pid,'panelId':main_panel['panelId']})
        open_settings_from_panel(main_panel['panelId'])
        opened=wait(lambda value:value.get('settingsWindow',{}).get('isOpen') and
          any(v.get('viewMode')=='settings' and v.get('ready') for v in value.get('views',[])),
          'independent settings window ready',timeout=25)
        settings_view=panel_view(opened,'settings');settings_id=settings_view['panelId'];physical.panel_id=settings_id
        settings_root=int(U.GetAncestor(settings_view['panelHwnd'],2))
        physical.validate_panel(settings_view['panelHwnd']);physical.validate_panel(settings_root)
        window_info=opened['settingsWindow'];settings_hwnd=int(window_info['window'])
        bounds=window_info['bounds'];panel_bounds=main_panel['bounds'];style=U.GetWindowLongPtrW(settings_hwnd,GWL_STYLE)
        check(report,'settings window is a visible, unique, resizable top-level window with a close system menu',
          window_info['isOpen'] and window_info['isResident'] and settings_hwnd==settings_root and
          (style&WS_THICKFRAME)!=0 and (style&WS_SYSMENU)!=0 and U.IsWindowVisible(settings_hwnd),
          {'window':settings_hwnd,'style':hex(style),'bounds':bounds})
        check(report,'settings view and panel share the single WebView2 environment and browser process',
          settings_view['environmentIdentity']==main_panel['environmentIdentity'] and
          settings_view['browserProcessId']==main_panel['browserProcessId'] and
          len({v.get('environmentIdentity') for v in opened['views'] if v.get('ready')})==1 and
          len({v.get('browserProcessId') for v in opened['views'] if v.get('ready')})==1,
          {'panel':{k:main_panel.get(k) for k in ('environmentIdentity','browserProcessId')},
           'settings':{k:settings_view.get(k) for k in ('environmentIdentity','browserProcessId')},
           'readyViews':[(v['viewMode'],v['environmentIdentity'],v['browserProcessId']) for v in opened['views'] if v.get('ready')]})
        physical.panel_id=main_panel['panelId']
        panel_state=physical.probe(SNAPSHOT)['result']
        check(report,'settings window leaves panel lyrics visible and the owner remains enabled',
          panel_state['d']['lineCount']>0 and panel_state['lyricsDisplay']!='none' and U.IsWindowEnabled(physical.U.GetAncestor(main_panel['panelHwnd'],2)),
          {'lineCount':panel_state['d']['lineCount'],'lyricsDisplay':panel_state['lyricsDisplay']})
        check(report,'settings window is placed outside the panel bounds on this display',not overlap(bounds,panel_bounds),
          {'settingsBounds':bounds,'panelBounds':panel_bounds})
        report['screenshot']=save_screenshot(settings_hwnd,'polish3b2-settings-window.png')

        point=[panel_bounds[0]+min(60,max(20,(panel_bounds[2]-panel_bounds[0])//3)),
               panel_bounds[1]+min(48,max(20,(panel_bounds[3]-panel_bounds[1])//3))]
        click_panel(main_panel['panelHwnd'],point)
        check(report,'panel remains mouse-interactive while the independent settings window stays visible',
          foreground_root()==int(U.GetAncestor(main_panel['panelHwnd'],2)) and U.IsWindowVisible(settings_hwnd) and U.IsWindowEnabled(settings_hwnd),
          {'foregroundRoot':foreground_root(),'panelRoot':int(U.GetAncestor(main_panel['panelHwnd'],2)),'settingsVisible':bool(U.IsWindowVisible(settings_hwnd))})

        # Reopening from the real panel menu must activate the same settings HWND.
        open_settings_from_panel(main_panel['panelId'])
        activated=wait(lambda value:value.get('settingsWindow',{}).get('isOpen'), 'settings window front activation',timeout=10)
        check(report,'repeated panel-menu activation reuses and fronts the same settings window',
          int(activated['settingsWindow']['window'])==settings_hwnd and foreground_root()==settings_hwnd,
          {'window':activated['settingsWindow']['window'],'foregroundRoot':foreground_root()})

        physical.panel_id=settings_id
        origin=W.POINT(0,0)
        U.ClientToScreen(settings_view['panelHwnd'],C.byref(origin))
        center=physical.probe("(() => {const r=document.querySelector('#font-family-input').getBoundingClientRect();return [(r.left+r.width/2)*devicePixelRatio,(r.top+r.height/2)*devicePixelRatio]})()")['result']
        click_panel(settings_view['panelHwnd'],[origin.x+round(center[0]),origin.y+round(center[1])])
        input_result=physical.probe("document.hasFocus() && document.activeElement===document.querySelector('#font-family-input')")
        check(report,'WebView text input receives focus in the modeless settings window',input_result['result'] is True,input_result.get('result'))
        time.sleep(.2)
        before=physical.probe(SNAPSHOT)
        physical.press(VK_OEM_1);physical.press(VK_OEM_7)
        time.sleep(.25)
        focused_state=physical.probe(SNAPSHOT)
        check(report,'physical local shortcut keys do not toggle windows while a WebView text field is focused',
          focused_state['fullscreen']['isOpen']==before['fullscreen']['isOpen'] and
          not focused_state['overlays']['desktop']['isOpen'] and
          len(focused_state['result']['fontInput'])==len(before['result']['fontInput'])+2,
          {'fullscreenOpen':focused_state['fullscreen']['isOpen'],'desktopOpen':focused_state['overlays']['desktop']['isOpen'],
           'charactersEntered':len(focused_state['result']['fontInput'])-len(before['result']['fontInput'])})
        physical.panel_id=main_panel['panelId']
        physical.press(VK_ESCAPE)
        closed=wait(lambda value:not value.get('settingsWindow',{}).get('isOpen'), 'Escape closes settings window',timeout=10)
        check(report,'Escape closes the independent settings window without modal dialog state',
          not closed['settingsWindow']['isOpen'] and U.IsWindowEnabled(int(U.GetAncestor(main_panel['panelHwnd'],2))),
          closed['settingsWindow'])

        physical.panel_id=main_panel['panelId']
        for mode in ('desktop','floating'):
            player_test.send('overlay_command',target=mode,action='open')
        synced=wait(lambda value:all(any(v['viewMode']==mode and v['ready'] for v in value['views'])
          for mode in ('desktop','floating')), 'both overlay receivers ready',timeout=18)
        open_settings_from_panel(main_panel['panelId'])
        physical.panel_id=settings_id
        physical.probe('''(() => {
          const setting=document.querySelector('[data-setting="panelFontSize"]');
          setting.value='27';setting.dispatchEvent(new Event('input',{bubbles:true}));return true;
        })()''')
        for mode in ('panel','fullscreen','desktop','floating','settings'):
            physical.panel_id=panel_view(synced,mode)['panelId']
            view_state=physical.probe(SNAPSHOT)['result']
            check(report,mode+' view receives the live edit from the settings window',
              view_state['d']['settings']['panelFontSize']==27,
              {'viewMode':mode,'panelFontSize':view_state['d']['settings']['panelFontSize']})
        U.PostMessageW(settings_hwnd,0x0010,0,0)

        physical.panel_id=main_panel['panelId']
        closed=wait(lambda value:not value['settingsWindow']['isOpen'],'title-bar close hides settings')
        check(report,'native close command hides the settings window',not closed['settingsWindow']['isOpen'])
        # Ensure the overlay starts closed, then hold VK_OEM_1 long enough for OS repeats.
        for mode in ('desktop','floating'):
            player_test.send('overlay_command',target=mode,action='close')
        wait(lambda value:not value['overlays']['desktop']['isOpen'],'desktop initially closed')
        physical.panel_id=main_panel['panelId']
        physical.probe("(() => {window.__neoShortcutKeys=[];document.addEventListener('keydown',e=>window.__neoShortcutKeys.push({key:e.key,code:e.code,keyCode:e.keyCode,repeat:e.repeat,activeId:document.activeElement?.id||''}),true);return true})()")
        focus_panel(main_panel['panelHwnd'])
        main_focus=physical.probe("({hasFocus:document.hasFocus(),activeId:document.activeElement?.id||''})")['result']
        check(report,'main-panel WebView owns keyboard focus before shortcut injection',main_focus['hasFocus'],main_focus)
        before_size=LOG.stat().st_size if LOG.exists() else 0
        physical.emit([physical.key(VK_OEM_1)])
        try:
            for _ in range(4):
                time.sleep(.08)
                physical.emit([physical.key(VK_OEM_1)])
        finally:
            physical.emit([physical.key(VK_OEM_1,True)])
        try:
            opened_desktop=wait(lambda value:value['overlays']['desktop']['isOpen'],'VK_OEM_1 opens desktop lyrics')
        except AssertionError:
            try:
                route_probe=physical.probe("({hasFocus:document.hasFocus(),activeId:document.activeElement?.id||'',keys:window.__neoShortcutKeys||[]})")
                report['shortcutRoutingDiagnostic']={'dom':route_probe.get('result'),
                  'nativeEvents':[e for e in read_new_events(before_size) if e.get('event','').startswith('local_shortcut_')]}
            except Exception as diagnostic_error:
                report['shortcutRoutingDiagnosticError']=f'{type(diagnostic_error).__name__}: {diagnostic_error}'
            raise
        repeat_events=[e for e in read_new_events(before_size) if e.get('event')=='local_shortcut_handled' and
          e.get('action')=='toggle_desktop' and e.get('route') in ('host_message_loop','webview_accelerator')]
        check(report,'VK_OEM_1 opens desktop lyrics once despite key-repeat input',
          len(repeat_events)==1,{'handledEvents':repeat_events,'desktop':opened_desktop['overlays']['desktop']})
        physical.press(VK_OEM_1)
        wait(lambda value:not value['overlays']['desktop']['isOpen'],'VK_OEM_1 closes desktop lyrics')

        physical.panel_id=main_panel['panelId'];focus_panel(main_panel['panelHwnd'])
        physical.press(VK_OEM_7)
        fullscreen=wait(lambda value:value['fullscreen']['isOpen'],'VK_OEM_7 opens fullscreen lyrics',timeout=12)
        fullscreen_view=panel_view(fullscreen,'fullscreen')
        check(report,'VK_OEM_7 opens the resident fullscreen lyric window from the main panel',
          fullscreen['fullscreen']['isOpen'] and fullscreen_view['ready'],
          {'fullscreen':fullscreen['fullscreen'],'view':{k:fullscreen_view.get(k) for k in ('panelId','environmentIdentity','browserProcessId')}})
        physical.panel_id=fullscreen_view['panelId'];focus_panel(fullscreen_view['panelHwnd'])
        fullscreen_focus=physical.probe("({hasFocus:document.hasFocus(),activeId:document.activeElement?.id||''})")['result']
        check(report,'fullscreen WebView owns keyboard focus before shortcut injection',fullscreen_focus['hasFocus'],fullscreen_focus)
        before_size=LOG.stat().st_size if LOG.exists() else 0
        physical.press(VK_OEM_1)
        desktop_from_fullscreen=wait(lambda value:value['overlays']['desktop']['isOpen'],
          'VK_OEM_1 opens desktop lyrics from fullscreen')
        fullscreen_semicolon=[e for e in read_new_events(before_size) if e.get('event')=='local_shortcut_handled' and
          e.get('action')=='toggle_desktop' and e.get('route') in ('host_message_loop','webview_accelerator')]
        check(report,'VK_OEM_1 routes from the fullscreen window through the native accelerator',
          len(fullscreen_semicolon)==1,{'handledEvents':fullscreen_semicolon,'desktop':desktop_from_fullscreen['overlays']['desktop']})
        physical.press(VK_OEM_1)
        wait(lambda value:not value['overlays']['desktop']['isOpen'],'VK_OEM_1 closes desktop lyrics from fullscreen')
        physical.press(VK_OEM_7)
        wait(lambda value:not value['fullscreen']['isOpen'],'VK_OEM_7 closes fullscreen lyrics from fullscreen',timeout=12)
        wait(lambda value:not value['fullscreen']['isOpen'] and not value['fullscreen'].get('closing',False),
          'fullscreen resident window finished its close fade',timeout=12)
        physical.panel_id=main_panel['panelId'];focus_panel(main_panel['panelHwnd'])
        physical.press(VK_OEM_7)
        wait(lambda value:value['fullscreen']['isOpen'],'VK_OEM_7 reopens fullscreen lyrics from the main panel',timeout=12)
        physical.panel_id=fullscreen_view['panelId'];focus_panel(fullscreen_view['panelHwnd'])
        physical.press(VK_OEM_7)
        wait(lambda value:not value['fullscreen']['isOpen'],'VK_OEM_7 closes fullscreen lyrics from the main panel',timeout=12)

        static_sources='\n'.join(path.read_text(encoding='utf-8',errors='replace') for path in (ROOT/'native/src').glob('*'))
        check(report,'local hotkeys use app message filtering without RegisterHotKey',
          'RegisterHotKey(' not in static_sources and 'message_filter_impl_base' in static_sources and
          'webview_accelerator' in static_sources,
          {'registerHotKeyCalls':static_sources.count('RegisterHotKey('),
           'messageFilterPresent':'message_filter_impl_base' in static_sources,
           'webviewAcceleratorRoute':'webview_accelerator' in static_sources})
        package=ROOT/'dist/foo_neo_eslyric.fb2k-component'
        install=PLAYER/'profile/user-components-x64/foo_neo_eslyric'
        with zipfile.ZipFile(package) as archive:
            entries=[name for name in archive.namelist() if name.startswith('x64/') and not name.endswith('/')]
            matching=all((install/name.removeprefix('x64/')).read_bytes()==archive.read(name) for name in entries)
        check(report,'isolated installed component exactly matches the built package',matching,{'entryCount':len(entries)})
        report['passed']=True
    except Exception as error:
        report['failure']=f'{type(error).__name__}: {error}'
        raise
    finally:
        if process is not None:
            try:
                subprocess.run([str(PLAYER/'foobar2000.exe'),'/exit'],cwd=PLAYER,timeout=15,
                  stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            except Exception as error:report['exitRequestError']=f'{type(error).__name__}: {error}'
            try:process.wait(timeout=20)
            except Exception as error:report['exitError']=f'{type(error).__name__}: {error}'
        if SETTINGS.read_bytes()!=original_settings:SETTINGS.write_bytes(original_settings)
        report['portableSettingsRestored']=SETTINGS.read_bytes()==original_settings
        physical.panel_id=original_panel_id
        browser_pids={e.get('browserProcessId') for e in read_new_events(offset) if e.get('browserProcessId')}
        browser_pids.discard(None)
        report['browserProcessesExited']=all(await_exit(int(pid),15) for pid in browser_pids)
        targets=[path for path in markers if path.exists()]
        if targets:
            cleaned=subprocess.run([sys.executable,'-B',str(SAFE_CLEAN),*[str(path) for path in targets],
              '--reason','清理 NeoESLyric 3B-2 隔离便携测试探针与开关'],cwd=ROOT.parents[1],capture_output=True,
              text=True,encoding='utf-8',errors='replace')
            cleanup={'exitCode':cleaned.returncode,'output':cleaned.stdout[-1500:],'error':cleaned.stderr[-1000:]}
        else:cleanup={'exitCode':0,'output':'No probe artifacts remained'}
        report['temporaryCleanup']=cleanup
        report['checks'].append({'name':'portable settings restored and test markers cleaned',
          'passed':report['portableSettingsRestored'] and cleanup['exitCode']==0,'detail':cleanup})
        report['browserPids']=sorted(browser_pids)
        report['checks'].append({'name':'portable WebView2 processes exited after normal player shutdown',
          'passed':report['browserProcessesExited'],'detail':sorted(browser_pids)})
        report['checksPassed']=sum(1 for item in report['checks'] if item['passed'])
        report['checksTotal']=len(report['checks'])
        report['passed']=report.get('passed',False) and all(item['passed'] for item in report['checks'])
        EVIDENCE.parent.mkdir(parents=True,exist_ok=True)
        EVIDENCE.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'passed':report['passed'],'checksPassed':report['checksPassed'],'checksTotal':report['checksTotal'],
      'evidence':str(EVIDENCE),'failure':report.get('failure')},ensure_ascii=False))
    if not report['passed']:raise SystemExit(1)

if __name__=='__main__':main()
