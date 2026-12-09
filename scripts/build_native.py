"""Build SDK libraries into this project; never write to the reused SDK or real player."""
from pathlib import Path
import argparse,subprocess,os,json,hashlib,zipfile,shutil,sys
ROOT=Path(__file__).resolve().parents[1]
WORKSPACE=ROOT.parents[1]
SDK=WORKSPACE/'prod/SmartTransition/sources/sdk-2026-10-01'
DEPS=WORKSPACE/'tools/neoeslyric-deps'
MSBUILD=Path(r'C:\Program Files\Microsoft Visual Studio\18\Community\MSBuild\Current\Bin\MSBuild.exe')
BUILD=ROOT/'build/Release-x64'
def run(args,log):
    r=subprocess.run([str(x) for x in args],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    log.write_bytes(r.stdout)
    text=r.stdout.decode('utf-8',errors='replace')
    print(text[-12000:],flush=True)
    if r.returncode: raise SystemExit(r.returncode)
def main():
    sys.stdout.reconfigure(encoding='utf-8',errors='replace')
    parser=argparse.ArgumentParser(description='Build the component and package a chosen Vite output directory.')
    parser.add_argument('--web-dist',type=Path,default=ROOT/'web/dist',help='Vite output directory to embed in the component package')
    args=parser.parse_args()
    BUILD.mkdir(parents=True,exist_ok=True);(ROOT/'evidence').mkdir(exist_ok=True)
    props=BUILD/'sdk.props'
    props.write_text('<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><ItemDefinitionGroup><ClCompile><TreatWarningAsError>false</TreatWarningAsError></ClCompile></ItemDefinitionGroup></Project>')
    libs=[('pfc',SDK/'pfc/pfc.vcxproj'),('foobar2000_SDK',SDK/'foobar2000/SDK/foobar2000_SDK.vcxproj'),('foobar2000_component_client',SDK/'foobar2000/foobar2000_component_client/foobar2000_component_client.vcxproj')]
    for name,project in libs:
        target=BUILD/name;target.mkdir(exist_ok=True)
        run([MSBUILD,project,'/t:Build','/nologo','/v:minimal','/m:2','/nr:false','/p:BuildProjectReferences=false','/p:Configuration=Release','/p:Platform=x64','/p:PlatformToolset=v145','/p:WindowsTargetPlatformVersion=10.0.26100.0','/p:WholeProgramOptimization=false',f'/p:ForceImportAfterCppTargets={props}',f'/p:OutDir={target}\\',f'/p:IntDir={target}/obj/',f'/p:UserRootDir={BUILD}/user/'],ROOT/'evidence'/f'build-{name}.log')
    native=ROOT/'native';sources=sorted((native/'src').glob('*.cpp'))+sorted((native/'src').glob('*.c'))
    extra=DEPS/'miniz/miniz_tinfl.c'
    if extra.exists():sources.append(extra)
    items=''.join(f'<ClCompile Include="{p}" />' for p in sources)
    libraries=';'.join([str(BUILD/n/(n+'.lib')) for n,_ in libs]+[str(SDK/'foobar2000/shared/shared-x64.lib'),str(DEPS/'webview2/build/native/x64/WebView2LoaderStatic.lib'),'dcomp.lib','dwmapi.lib','gdi32.lib','user32.lib','ole32.lib','oleaut32.lib','windowscodecs.lib','shell32.lib','normaliz.lib','winhttp.lib','bcrypt.lib','crypt32.lib','shlwapi.lib','version.lib','advapi32.lib'])
    includes=';'.join(str(x) for x in [SDK,SDK/'foobar2000',DEPS/'json/include',DEPS/'webview2/build/native/include',DEPS/'miniz',native/'src'])
    proj=BUILD/'foo_neo_eslyric.vcxproj'
    proj.write_text(f'''<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
 <ItemGroup Label="ProjectConfigurations"><ProjectConfiguration Include="Release|x64"><Configuration>Release</Configuration><Platform>x64</Platform></ProjectConfiguration></ItemGroup>
 <PropertyGroup Label="Globals"><ProjectGuid>{{4D63ACB7-40BE-414D-B0BC-ADE0984E423A}}</ProjectGuid><WindowsTargetPlatformVersion>10.0.26100.0</WindowsTargetPlatformVersion></PropertyGroup>
 <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.Default.props"/>
 <PropertyGroup Label="Configuration"><ConfigurationType>DynamicLibrary</ConfigurationType><PlatformToolset>v145</PlatformToolset><CharacterSet>Unicode</CharacterSet></PropertyGroup>
 <Import Project="$(VCTargetsPath)\\Microsoft.Cpp.props"/>
 <PropertyGroup><OutDir>{BUILD}/component/</OutDir><IntDir>{BUILD}/component/obj/</IntDir><TargetName>foo_neo_eslyric</TargetName></PropertyGroup>
 <ItemDefinitionGroup><ClCompile><LanguageStandard>stdcpp20</LanguageStandard><WarningLevel>Level4</WarningLevel><Optimization>MaxSpeed</Optimization><RuntimeLibrary>MultiThreadedDLL</RuntimeLibrary><ExceptionHandling>Sync</ExceptionHandling><PrecompiledHeader>NotUsing</PrecompiledHeader><AdditionalOptions>/MP4 /utf-8 %(AdditionalOptions)</AdditionalOptions><PreprocessorDefinitions>NDEBUG;NOMINMAX;UNICODE;_UNICODE;WIN32_LEAN_AND_MEAN;MINIZ_NO_STDIO;MINIZ_NO_TIME;MINIZ_NO_ARCHIVE_APIS;MINIZ_NO_ZLIB_APIS;%(PreprocessorDefinitions)</PreprocessorDefinitions><AdditionalIncludeDirectories>{includes};%(AdditionalIncludeDirectories)</AdditionalIncludeDirectories></ClCompile>
 <Link><SubSystem>Windows</SubSystem><TargetMachine>MachineX64</TargetMachine><AdditionalDependencies>{libraries};%(AdditionalDependencies)</AdditionalDependencies><ForceSymbolReferences>foobar2000_get_interface</ForceSymbolReferences></Link></ItemDefinitionGroup>
 <ItemGroup>{items}</ItemGroup><Import Project="$(VCTargetsPath)\\Microsoft.Cpp.targets"/>
</Project>''',encoding='utf-8')
    run([MSBUILD,proj,'/t:Build','/nologo','/v:minimal','/m:2','/nr:false','/p:Configuration=Release','/p:Platform=x64'],ROOT/'evidence/build-component.log')
    dll=BUILD/'component/foo_neo_eslyric.dll';dist=ROOT/'dist';dist.mkdir(exist_ok=True)
    shutil.copy2(dll,dist/dll.name)
    web=args.web_dist if args.web_dist.is_absolute() else ROOT/args.web_dist
    if not web.is_dir():raise RuntimeError('Build web first')
    with zipfile.ZipFile(dist/'foo_neo_eslyric.fb2k-component','w',zipfile.ZIP_DEFLATED) as z:
        z.write(dll,'x64/foo_neo_eslyric.dll')
        for p in web.rglob('*'):
            if p.is_file():z.write(p,'x64/web/'+p.relative_to(web).as_posix())
        z.write(ROOT/'THIRD_PARTY_NOTICES.txt','x64/THIRD_PARTY_NOTICES.txt')
        for p in (ROOT/'licenses').glob('*'):
            if p.is_file():z.write(p,'x64/licenses/'+p.name)
    report={'configuration':'Release','architecture':'x64','sdk':str(SDK),'webview2':'1.0.4370.26','files':{p.name:{'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in dist.iterdir() if p.is_file()}}
    (ROOT/'evidence/build.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print(json.dumps(report),flush=True)
if __name__=='__main__':main()

