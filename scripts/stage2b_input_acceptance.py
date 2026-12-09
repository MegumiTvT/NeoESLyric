"""Trusted drag/resize/unlock input regression on the isolated production component."""
import ctypes as C
import json
import subprocess
import time
import stage2b_portable as a


def move_gesture(hwnd, start, dx, dy):
    a.physical.activate_target(hwnd)
    a.U.SetCursorPos(*start)
    time.sleep(.3)
    a.physical.emit([a.physical.INPUT(type=0, mi=a.physical.MOUSEINPUT(dwFlags=2))])
    try:
        time.sleep(.3)
        for step in range(1, 9):
            a.physical.require_foreground()
            a.U.SetCursorPos(start[0]+round(dx*step/8), start[1]+round(dy*step/8))
            time.sleep(.04)
    finally:
        a.physical.emit([a.physical.INPUT(type=0, mi=a.physical.MOUSEINPUT(dwFlags=4))])
    time.sleep(.5)


def main():
    a.U.SetProcessDpiAwarenessContext(C.c_void_p(-4))
    if not (a.PLAYER/'neo-test-mode').is_file():
        raise RuntimeError('Explicit isolated test marker required')
    process=subprocess.Popen([str(a.PLAYER/'foobar2000.exe')],cwd=a.PLAYER,
                             stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    a.physical.panel_id=None
    first=a.snap()
    embedded=next(v['panelId'] for v in first['views'] if v['viewMode']=='panel' and v['ready'])
    checks=[]
    def check(name,ok,detail):
        checks.append({'name':name,'passed':bool(ok),'detail':detail})
        if not ok:raise AssertionError(name+': '+json.dumps(detail))
    report={'passed':False,'inputMethod':'trusted SendInput and guarded cursor movement; production composition controllers','checks':checks}
    try:
        for mode in ('desktop','floating'):
            a.physical.panel_id=embedded
            if mode=='desktop':a.overlay(mode,'unlock')
            a.overlay(mode,'open')
            view=a.mode_view(mode)
            a.physical.panel_id=view['panelId']
            hwnd=view['panelHwnd']
            a.physical.validate_panel(hwnd)
            a.physical.probe("(() => {window.__gestureDebug=[];if(!window.__gestureHooked){window.__gestureHooked=true;const original=chrome.webview.postMessage.bind(chrome.webview);chrome.webview.postMessage=(m)=>{if(m.type==='overlay_command')window.__gestureDebug.push(m);original(m)};for(const type of ['pointerdown','pointerup'])document.addEventListener(type,e=>window.__gestureDebug.push({event:type,target:e.target.className,x:e.clientX,y:e.clientY}),true);}return true;})()")
            a.physical.activate_target(hwnd)
            before=a.rect(hwnd)
            a.U.SetCursorPos(before[0]+14,before[1]+24)
            time.sleep(.35)
            point=a.physical.probe("(() => {const r=document.querySelector('.overlay-grip').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()")['result']
            start=(before[0]+round(point['x']),before[1]+round(point['y']))
            a.U.SetCursorPos(*start)
            deadline=time.monotonic()+4
            ready=None
            while time.monotonic()<deadline:
                ready=a.physical.probe("(() => {const b=document.querySelector('.overlay-grip'),r=b.getBoundingClientRect(),t=b.parentElement,s=getComputedStyle(t);return {inert:t.inert,opacity:Number(s.opacity),pointerEvents:s.pointerEvents,hit:!!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('[data-window-drag]')};})()")['result']
                if not ready['inert'] and ready['opacity']>.95 and ready['pointerEvents']=='auto' and ready['hit']:break
                time.sleep(.1)
            check(mode+' real grip is visible enabled and hit-testable before gesture',
                  ready is not None and not ready['inert'] and ready['opacity']>.95 and ready['pointerEvents']=='auto' and ready['hit'],ready)
            dx=32 if before[0]<1200 else -32
            dy=-24 if before[1]>50 else 24
            move_gesture(hwnd,start,dx,dy)
            after=a.rect(hwnd)
            debug=a.physical.probe("(() => {const b=document.querySelector('.overlay-grip'),r=b.getBoundingClientRect();return {messages:window.__gestureDebug,mode:document.querySelector('#app').className,toolbarOpacity:getComputedStyle(b.parentElement).opacity,inert:b.parentElement.inert,grip:{x:r.x,y:r.y,width:r.width,height:r.height},hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.className};})()")['result']
            check(mode+' trusted title/grip drag moves native window',
                  abs((after[0]-before[0])-dx)<=3 and abs((after[1]-before[1])-dy)<=3,
                  {'before':before,'after':after,'expectedDelta':[dx,dy],'debug':debug})
            before=after
            move_gesture(hwnd,(before[2]-2,(before[1]+before[3])//2),38,0)
            after=a.rect(hwnd)
            check(mode+' trusted native edge resize changes width',after[2]-after[0]>=before[2]-before[0]+30,
                  {'before':before,'after':after})
            if mode=='desktop':
                a.physical.panel_id=embedded
                a.overlay(mode,'lock')
                a.wait(lambda x:a.state(x,mode)['locked'],'desktop locked for unlock input check')
                a.overlay(mode,'unlock')
                q=a.wait(lambda x:not a.state(x,mode)['locked'],'desktop unlocked for input regain')
                check('unlock clears both mouse-through input compatibility flags',
                      not a.state(q,mode)['exStyle']&0x80020,a.state(q,mode)['exStyle'])
                a.physical.panel_id=view['panelId']
                count=a.record_input()['clicks']
                a.physical.activate_target(hwnd)
                bounds=a.rect(hwnd)
                a.U.SetCursorPos((bounds[0]+bounds[2])//2,(bounds[1]+bounds[3])//2)
                a.physical.emit([a.physical.INPUT(type=0,mi=a.physical.MOUSEINPUT(dwFlags=2)),a.physical.INPUT(type=0,mi=a.physical.MOUSEINPUT(dwFlags=4))])
                time.sleep(.2)
                now=a.record_input()['clicks']
                check('desktop receives trusted pointer again after unlock',now==count+1,{'before':count,'after':now})
            a.physical.panel_id=embedded
            a.overlay(mode,'close')
            a.wait(lambda x:not a.state(x,mode)['open'],mode+' closes after real input gestures')
        report['passed']=True
    finally:
        report['checksPassed']=sum(c['passed'] for c in checks)
        report['checksTotal']=len(checks)
        (a.EVIDENCE/'stage2b-input.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({'passed':True,'checks':len(checks),'playerPid':a.player_pid(first['panelHwnd'])}))


if __name__=='__main__':main()
