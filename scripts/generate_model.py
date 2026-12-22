"""
generate_model.py — Local Voice-to-3D CAD Generator (Ollama + Blender 5.2 LTS).
Calls local Ollama (default: qwen2.5-coder:3b, ~2.3 GB VRAM on RTX 3050 6GB,
keep_alive="2m" so VRAM frees automatically when idle), generates a multi-part
holo_cad_lib script, executes headless Blender 5.2 to produce a clean .glb,
and automatically performs 1 self-healing retry if Blender hits an error.
"""

import argparse
import ast
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
BLENDER_CANDIDATES = [
    r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe",
    r"C:\Program Files\Blender Foundation\Blender 5.1\blender.exe",
    r"C:\Program Files\Blender Foundation\Blender 5.0\blender.exe",
    r"C:\Program Files\Blender Foundation\Blender 4.3\blender.exe",
]

SYSTEM_PROMPT = """You are a precision 3D CAD code generator for Holo Workbench (Blender 5.2).
Output ONLY valid Python code (no markdown explanation, no prose) that builds a clean, rich, multi-part 3D model using `holo_cad_lib`.

Available functions (ALL sizes and positions in MILLIMETERS, Z is UP, rotations in DEGREES):
- reset_scene()
- add_box(name, size=(x, y, z), pos=(0, 0, 0), rot=(0, 0, 0), color="#64748B", metallic=0.8, roughness=0.28, bevel=0.6)
- add_cylinder(name, radius, height, pos=(0, 0, 0), rot=(0, 0, 0), color="#94A3B8", metallic=0.85, roughness=0.24, segs=40)
- add_tube(name, r_outer, r_inner, height, pos=(0, 0, 0), rot=(0, 0, 0), color="#64748B", metallic=0.82, roughness=0.26, chamfer=0.5, segs=48)
- add_cone(name, r_bottom, r_top, height, pos=(0, 0, 0), rot=(0, 0, 0), color="#94A3B8", metallic=0.82, roughness=0.25, segs=36)
- add_sphere(name, radius, pos=(0, 0, 0), color="#38BDF8", metallic=0.55, roughness=0.2)
- add_torus(name, major_r, minor_r, pos=(0, 0, 0), rot=(0, 0, 0), color="#D97706", metallic=0.88, roughness=0.22)
- add_gear(name, teeth, pitch_r, bore_r, thickness, pos=(0, 0, 0), rot=(0, 0, 0), color="#F59E0B", metallic=0.88, roughness=0.2, internal=False, outer_ring_r=0.0)
- add_bolt_ring(name, count, bolt_circle_r, bolt_r=2.2, length=6.0, z=0.0, color="#F1F5F9")
- add_fin_array(name, count, inner_r, outer_r, thickness, height, z=0.0, color="#475569")
- boolean_cut(target_name, cutter_name)  # subtracts cutter from target and deletes cutter

Rules:
1. Start with:
   from holo_cad_lib import *
   reset_scene()
2. Build 4 to 14 DISTINCT, descriptively named parts (e.g. Base_Plate, Side_Arm_Left, Lens_Barrel, Cooling_Fins) so each part can be exploded, recolored, or made transparent independently!
3. DO NOT call export_glb(...) — the runner appends export_glb automatically.
4. Use realistic proportions (~40mm to 160mm overall) and distinct PBR hex colors (e.g. #475569 slate, #94A3B8 aluminum, #D97706 copper, #F59E0B gold, #38BDF8 cyan, #10B981 emerald, #EF4444 crimson, #F1F5F9 stainless).
5. Use only standard Python `math` and `holo_cad_lib` helpers. No imports of bpy/bmesh/os/sys.

Example 1 (Robotic Camera Turret):
```python
from holo_cad_lib import *
reset_scene()
add_tube("Base_Flange", 38, 12, 8, pos=(0, 0, 4), color="#475569")
add_bolt_ring("Base_Bolts", 6, 30, bolt_r=2.2, length=5, z=9, color="#F1F5F9")
add_cylinder("Turret_Drum", 22, 16, pos=(0, 0, 16), color="#64748B")
add_box("Left_Arm", size=(8, 16, 40), pos=(-22, 0, 34), color="#94A3B8", bevel=1.0)
add_box("Right_Arm", size=(8, 16, 40), pos=(22, 0, 34), color="#94A3B8", bevel=1.0)
add_cylinder("Gimbal_Axle", 5, 58, pos=(0, 0, 48), rot=(0, 90, 0), color="#E2E8F0")
add_box("Camera_Body", size=(28, 30, 22), pos=(0, 0, 48), color="#334155", bevel=1.5)
add_tube("Lens_Barrel", 10, 7, 16, pos=(0, 22, 48), rot=(90, 0, 0), color="#1E293B")
add_cylinder("Optical_Glass", 6.8, 3, pos=(0, 28, 48), rot=(90, 0, 0), color="#38BDF8", metallic=0.2, roughness=0.08)
add_torus("Lens_Trim_Ring", 9.8, 1.2, pos=(0, 30, 48), rot=(90, 0, 0), color="#F59E0B")
```

Example 2 (Planetary Thruster Core):
```python
from holo_cad_lib import *
reset_scene()
add_tube("Outer_Shroud", 42, 34, 34, pos=(0, 0, 0), color="#475569")
add_fin_array("Cooling_Fins", 12, 41, 49, 2.0, 26.0, z=0, color="#64748B")
add_gear("Ring_Gear", 24, 31, 0, 12, pos=(0, 0, 8), color="#334155", internal=True, outer_ring_r=35)
add_gear("Sun_Gear", 10, 11, 4, 12, pos=(0, 0, 8), color="#F59E0B")
add_torus("Copper_Coil", 26, 4.5, pos=(0, 0, -9), color="#D97706")
add_cone("Exhaust_Nozzle", 28, 16, 22, pos=(0, 0, -26), color="#1E293B")
add_sphere("Core_Emitter", 7, pos=(0, 0, 8), color="#38BDF8", metallic=0.2, roughness=0.1)
```
"""


def find_blender():
    for path in BLENDER_CANDIDATES:
        if os.path.isfile(path):
            return path
    return "blender"


def call_ollama(model: str, messages: list, timeout_s: int = 120) -> str:
    body = {
        "model": model,
        "messages": messages,
        "stream": False,
        "keep_alive": "2m",
        "options": {
            "temperature": 0.1,
            "num_predict": 1100,
        },
    }
    if "qwen3" in model.lower():
        body["think"] = False
    payload = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        OLLAMA_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data.get("message", {}).get("content", "")


def extract_python_code(text: str) -> str:
    # Strip <think>...</think> blocks if a reasoning model emits them
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    m = re.search(r"```(?:python|py)?\s*(.*?)```", cleaned, flags=re.DOTALL | re.IGNORECASE)
    if m:
        code = m.group(1).strip()
    else:
        code = cleaned
    # Remove any accidental export_glb lines so our runner controls the output path
    lines = [ln for ln in code.splitlines() if not ln.strip().startswith("export_glb(")]
    code = "\n".join(lines).strip()
    if "from holo_cad_lib import" not in code:
        code = "from holo_cad_lib import *\nreset_scene()\n" + code
    return code


def run_blender(blender_bin: str, user_code: str, out_glb: str):
    # Fast AST syntax pre-check before launching Blender
    try:
        ast.parse(user_code)
    except SyntaxError as se:
        return False, 0, f"Python SyntaxError on line {se.lineno}: {se.msg}\n{se.text or ''}"

    fd, tmp_script = tempfile.mkstemp(prefix="holo_gen_", suffix=".py")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"import sys\nsys.path.insert(0, {repr(SCRIPT_DIR)})\n")
            f.write(user_code)
            f.write(f"\n\nexport_glb({repr(os.path.abspath(out_glb))})\n")

        proc = subprocess.run(
            [blender_bin, "-b", "--factory-startup", "--python-exit-code", "1", "--python", tmp_script],
            capture_output=True,
            text=True,
            timeout=90,
        )
        stdout = proc.stdout or ""
        stderr = proc.stderr or ""
        m = re.search(r"EXPORTED_COUNT=(\d+)", stdout)
        part_count = int(m.group(1)) if m else 0
        ok = proc.returncode == 0 and os.path.isfile(out_glb) and os.path.getsize(out_glb) > 100 and part_count > 0
        err_msg = ""
        if not ok:
            tail = (stderr + "\n" + stdout).strip().splitlines()[-12:]
            err_msg = "\n".join(tail)
        return ok, part_count, err_msg
    finally:
        try:
            os.remove(tmp_script)
        except OSError:
            pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--model", default="qwen3.5-4b-fast:latest")
    parser.add_argument("--prev-script", default="")
    parser.add_argument("--save-script", default="")
    args = parser.parse_args()

    blender_bin = find_blender()
    prev_code = ""
    if args.prev_script and os.path.isfile(args.prev_script):
        with open(args.prev_script, "r", encoding="utf-8") as f:
            prev_code = f.read()

    if prev_code:
        user_msg = (
            "Modify the existing Blender CAD script below to apply this change:\n"
            f"CHANGE: {args.prompt}\n\n"
            "EXISTING SCRIPT:\n"
            f"```python\n{prev_code}\n```\n"
            "Return ONLY the complete updated Python script."
        )
    else:
        user_msg = f"Build a detailed, multi-part 3D model for: {args.prompt}\nReturn ONLY the Python script."

    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_msg},
    ]

    try:
        raw_reply = call_ollama(args.model, messages)
    except urllib.error.URLError as e:
        print(json.dumps({"ok": False, "error": f"Local Ollama is not running on port 11434: {e}"}))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"Ollama request failed: {e}"}))
        sys.exit(1)

    code = extract_python_code(raw_reply)
    ok, part_count, err_msg = run_blender(blender_bin, code, args.out)
    retried = False

    if not ok:
        retried = True
        fix_messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": (
                f"Create a clean, simple Python script using holo_cad_lib for: {args.prompt}\n"
                f"Avoid the previous error:\n{err_msg}\n"
                "Use short positional/simple calls like add_tube(\"Base\", 30, 12, 8, pos=(0,0,4), color=\"#475569\"). "
                "Output ONLY valid Python code with 6-10 distinct named parts."
            )},
        ]
        try:
            raw_fix = call_ollama(args.model, fix_messages)
            code = extract_python_code(raw_fix)
            ok, part_count, err_msg = run_blender(blender_bin, code, args.out)
        except Exception as e:
            err_msg = f"Retry failed: {e}"

    if not ok:
        print(json.dumps({"ok": False, "error": err_msg or "Failed to generate 3D model.", "modelUsed": args.model, "retried": retried}))
        sys.exit(1)

    if args.save_script:
        os.makedirs(os.path.dirname(os.path.abspath(args.save_script)), exist_ok=True)
        with open(args.save_script, "w", encoding="utf-8") as f:
            f.write(code)

    print(
        json.dumps(
            {
                "ok": True,
                "glbPath": os.path.abspath(args.out),
                "scriptPath": os.path.abspath(args.save_script) if args.save_script else "",
                "partCount": part_count,
                "modelUsed": args.model,
                "retried": retried,
            }
        )
    )


if __name__ == "__main__":
    main()
