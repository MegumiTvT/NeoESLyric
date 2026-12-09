"""Bounded acceptance helpers for the project-owned original portable player only."""
from pathlib import Path
import ctypes as C,ctypes.wintypes as W,json,subprocess,time,sys,wave,struct,uuid
ROOT=Path(__file__).resolve().parents[1];PLAYER=ROOT/'.portable-fb2k-test';EVIDENCE=ROOT/'evidence'
U=C.windll.user32
U.GetWindowLongPtrW.restype=C.c_ssize_t
U.SendMessageW.argtypes=[W.HWND,W.UINT,W.WPARAM,W.LPARAM];U.SendMessageW.restype=W.LPARAM
U.PostMessageW.argtypes=[W.HWND,W.UINT,W.WPARAM,W.LPARAM]
def probe(script=None,message=None,timeout=12):
    id=uuid.uuid4().hex;q={'id':id}
    if script is not None:q['script']=script
    if message is not None:q['message']=message
    (PLAYER/'neo-probe.json').write_text(json.dumps(q,ensure_ascii=False),encoding='utf-8')
    if script is None:time.sleep(.5);return None
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        try:
            r=json.loads((PLAYER/'neo-probe-result.json').read_text(encoding='utf-8'))
            if r.get('id')==id:return r
        except (ValueError,OSError):pass
        time.sleep(.15)
    raise TimeoutError('portable WebView2 probe timed out')
def commands(*args):
    return subprocess.run([str(PLAYER/'foobar2000.exe'),*args],cwd=PLAYER,timeout=15,capture_output=True).returncode
def windows():
    items=[];cb=C.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM)
    def collect(hwnd,l):
        pid=W.DWORD();U.GetWindowThreadProcessId(hwnd,C.byref(pid))
        text=C.create_unicode_buffer(512);U.GetWindowTextW(hwnd,text,512)
        klass=C.create_unicode_buffer(128);U.GetClassNameW(hwnd,klass,128)
        rect=W.RECT();U.GetWindowRect(hwnd,C.byref(rect))
        items.append({'hwnd':int(hwnd),'pid':pid.value,'class':klass.value,'title':text.value,'visible':bool(U.IsWindowVisible(hwnd)),'rect':[rect.left,rect.top,rect.right,rect.bottom]});return True
    U.EnumWindows(cb(collect),0);return items
def fixture(name,embedded=False,artist='NeoESLyric Test',seconds=90):
    path=ROOT/'tests/fixtures'/f'{name}.wav';path.parent.mkdir(parents=True,exist_ok=True)
    with wave.open(str(path),'wb') as f:f.setnchannels(1);f.setsampwidth(2);f.setframerate(16000);f.writeframes(b'\0\0'*int(16000*seconds))
    def chunk(k,t):
        b=t.encode('utf-8')+b'\0';return k+struct.pack('<I',len(b))+b+(b'\0' if len(b)%2 else b'')
    data=b'INFO'+chunk(b'INAM',name)+chunk(b'IART',artist)+chunk(b'IPRD','Synthetic fixtures')
    if embedded:data+=chunk(b'ILYR','[00:00.00]今日は君へ想いを\n[00:08.00]願い叶え')
    b=path.read_bytes()+b'LIST'+struct.pack('<I',len(data))+data
    if embedded:
        from PIL import Image
        import io
        picture=Image.new('RGB',(240,240));picture.putdata([(int(x*.7)+30,int(y*.7)+30,140) for y in range(240) for x in range(240)])
        img=io.BytesIO();picture.save(img,format='PNG')
        lyrics='[00:00.00]今日は君へ想いを\n[00:08.00]願い叶え'
        def frame(key,payload):return key+struct.pack('>I',len(payload))+b'\0\0'+payload
        body=frame(b'TIT2',b'\x01'+name.encode('utf-16'))+frame(b'TPE1',b'\x01'+'NeoESLyric Test'.encode('utf-16'))
        body+=frame(b'USLT',b'\x01jpn\xff\xfe\0\0'+lyrics.encode('utf-16'))
        body+=frame(b'APIC',b'\0image/png\0\x03\0'+img.getvalue())
        size=len(body);sync=bytes([(size>>21)&127,(size>>14)&127,(size>>7)&127,size&127])
        tag=b'ID3\x03\0\0'+sync+body;b+=b'id3 '+struct.pack('<I',len(tag))+tag+(b'\0' if len(tag)%2 else b'')
    b=b[:4]+struct.pack('<I',len(b)-8)+b[8:];path.write_bytes(b)
    return path
def screenshot(hwnd,name):
    from PIL import ImageGrab
    r=W.RECT();U.GetWindowRect(hwnd,C.byref(r));U.ShowWindow(hwnd,5);U.SetForegroundWindow(hwnd);time.sleep(.35)
    output=EVIDENCE/name;ImageGrab.grab(bbox=(r.left,r.top,r.right,r.bottom)).save(output);return str(output)
if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8',errors='replace')
    if sys.argv[1]=='windows':print(json.dumps([w for w in windows() if 'foobar' in w['title'].lower() or 'scratch' in w['title'].lower()],ensure_ascii=False))
    elif sys.argv[1]=='probe':print(json.dumps(probe(sys.argv[2]),ensure_ascii=False))
    elif sys.argv[1]=='fixtures':
        p=fixture('NeoESLyric Local YRC')
        p.with_suffix('.yrc').write_text('[0,4000](0,700,0)一(700,600,0)輪(1300,400,0)の(1700,1000,0)徒(2700,1300,0)花\n[4000,4000](4000,700,0)願(4700,700,0)い(5400,1000,0)叶(6400,1600,0)え\n[8000,5000](8000,1000,0)駆(9000,500,0)け(9500,1000,0)抜(10500,2500,0)けてく\n[13000,6000](13000,1400,0)今日(14400,600,0)は(15000,1000,0)君(16000,600,0)へ(16600,1400,0)想い(18000,1000,0)を',encoding='utf-8')
        print(str(p));print(str(fixture('NeoESLyric Embedded',True)))
    elif sys.argv[1]=='play':print(commands(sys.argv[2]));print(json.dumps(probe('window.neoDiagnostics()'),ensure_ascii=False))
