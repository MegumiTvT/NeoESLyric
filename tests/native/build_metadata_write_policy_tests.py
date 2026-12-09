"""Compile and run the SDK-independent 2D-2 metadata write policy tests."""
from pathlib import Path
import os, shutil, subprocess, sys
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "build/native-metadata-write-policy-tests"
def main():
    OUT.mkdir(parents=True, exist_ok=True)
    shim = Path(__file__).with_name("msvc_environment.cmd")
    init = subprocess.run(["cmd", "/d", "/c", str(shim)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=45)
    if init.returncode: raise RuntimeError("MSVC environment initialization failed")
    env = {k.upper(): v for k, v in os.environ.items()}
    for line in init.stdout.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            if k: env[k.upper()] = v
    env["VSLANG"] = "1033"
    compiler = shutil.which("cl.exe", path=env.get("PATH"))
    if not compiler: raise RuntimeError("Installed x64 MSVC compiler is unavailable")
    exe = OUT / "metadata_write_policy_tests.exe"
    command = [compiler, "/nologo", "/utf-8", "/MD", "/O2", "/std:c++20", "/EHsc", "/W4", "/DNOMINMAX",
               f"/I{ROOT / 'native/src'}", str(ROOT / "tests/native/metadata_write_policy_tests.cpp"),
               f"/Fo{OUT / 'metadata_write_policy_tests.obj'}", f"/Fe{exe}"]
    built = subprocess.run(command, cwd=OUT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    (OUT / "build.log").write_text(built.stdout + built.stderr, encoding="utf-8")
    print(built.stdout + built.stderr, end="")
    if built.returncode: raise RuntimeError("Metadata write policy compilation failed")
    ran = subprocess.run([str(exe)], cwd=OUT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    (OUT / "results.txt").write_text(ran.stdout + ran.stderr, encoding="utf-8")
    print(ran.stdout + ran.stderr, end="")
    if ran.returncode: raise RuntimeError("Metadata write policy tests failed")
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
