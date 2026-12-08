#!/usr/bin/env python3
"""Colab Studio ComfyUI + Auto Model Pack plugin worker."""

import json
import os
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request

E = os.environ.get
RUN_DIR = E("PLUGIN_RUN_DIR", "/root/.colab-studio/runs/manual")
STATUS_FILE = E("PLUGIN_STATUS_FILE", os.path.join(RUN_DIR, "status.json"))
HEARTBEAT = E("PLUGIN_HEARTBEAT", "")
COMFY_DIR = "/content/ComfyUI"
NVIDIA_LIB = "/usr/lib64-nvidia"

PRESET = E("PLUGIN_INPUT_PRESET", "flux2-klein-4b-uncensored").strip()
CUSTOM_UNET = E("PLUGIN_INPUT_UNET_URL", "").strip()
CUSTOM_TE = E("PLUGIN_INPUT_TEXT_ENCODER_URL", "").strip()
CUSTOM_VAE = E("PLUGIN_INPUT_VAE_URL", "").strip()
WORKFLOW_URL = E("PLUGIN_INPUT_WORKFLOW_URL", "").strip()
PORT = int(float(E("PLUGIN_INPUT_PORT", "8188") or 8188))
EXTRA = E("PLUGIN_INPUT_EXTRA_ARGS", "")
HF_TOKEN = (E("PLUGIN_HF_TOKEN", "") or E("HF_TOKEN", "")).strip()

PRESETS = {
    "flux2-klein-4b-uncensored": {
        "unet": "black-forest-labs/FLUX.2-klein-4B",
        "te": "ponpoke/flux2-klein-4b-uncensored-text-encoder",
        "vae": "black-forest-labs/FLUX.2-klein-4B::vae",
    },
    "flux2-klein-9b-uncensored": {
        "unet": "black-forest-labs/FLUX.2-klein-9B",
        "te": "ponpoke/flux2-klein-9b-uncensored-text-encoder",
        "vae": "black-forest-labs/FLUX.2-klein-9B::vae",
    },
    "z-image-turbo": {
        "unet": "Comfy-Org/Z-Image-Turbo",
        "te": "",
        "vae": "",
    },
    "qwen-image-2.1-turbo-uncensored": {
        "unet": "Zyszztggd/Qwen-Image-2.1-Turbo-Uncensored-GGUF",
        "te": "",
        "vae": "",
    },
    "flux1-dev-abliterated": {
        "unet": "aoxo/flux.1dev-abliteratedv2",
        "te": "",
        "vae": "",
    },
    "flux1-dev-abliterated-gguf": {
        "unet": "t8star/flux.1-dev-abliterated-V2-GGUF",
        "te": "",
        "vae": "",
    },
    "minimax-h3-sulphur3": {
        "unet": "SulphurAI/Sulphur-3",
        "te": "",
        "vae": "",
    },
    "minimax-h3-gguf": {
        "unet": "webmp3/Sakura-MiniMax-H3-Uncensored-GGUF",
        "te": "",
        "vae": "",
    },
    "custom": {
        "unet": "",
        "te": "",
        "vae": "",
    },
}

_current_stage = ["detect"]
_server = [None]


def status(state, stage=None, message="", progress=None, outputs=None):
    if stage:
        _current_stage[0] = stage
    doc = {"state": state, "stage": _current_stage[0], "message": message}
    if progress is not None:
        doc["progress"] = max(0.0, min(1.0, float(progress)))
    if outputs is not None:
        doc["outputs"] = outputs
    print("[%s] %s/%s: %s" % (time.strftime("%H:%M:%S"), state, doc["stage"], doc["message"]), flush=True)
    tmp = STATUS_FILE + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(doc, fh)
    os.replace(tmp, STATUS_FILE)


def fail(msg):
    status("failed", message=msg)
    sys.exit(1)


def touch_heartbeat():
    if not HEARTBEAT:
        return
    try:
        os.makedirs(os.path.dirname(HEARTBEAT), exist_ok=True)
        with open(HEARTBEAT, "a"):
            pass
        os.utime(HEARTBEAT, None)
    except OSError:
        pass


def heartbeat_while(ev):
    def loop():
        while not ev.wait(30):
            touch_heartbeat()
    touch_heartbeat()
    threading.Thread(target=loop, daemon=True).start()


def gpu_info():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, check=True,
        ).stdout.strip().splitlines()[0]
        name, mem = [x.strip() for x in out.split(",")[:2]]
        return name, int(float(mem))
    except Exception:
        return None, 0


def on_sigterm(*_):
    p = _server[0]
    if p is not None and p.poll() is None:
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except OSError:
            pass
    status("failed", message="stopped")
    os._exit(143)


def download_url(url, dest_dir, default_name):
    os.makedirs(dest_dir, exist_ok=True)
    name = os.path.basename(urllib.parse.urlparse(url).path) or default_name
    target = os.path.join(dest_dir, name)
    if os.path.exists(target) and os.path.getsize(target) > 0:
        return name
    cmd = ["curl", "-fsSL", "-L", "-o", target]
    if HF_TOKEN and "huggingface.co" in url:
        cmd += ["-H", "Authorization: Bearer " + HF_TOKEN]
    cmd.append(url)
    subprocess.run(cmd, check=True)
    return name


def download_hf_weight(spec, dest_dir, role):
    """Download a .safetensors/.gguf file from a Hugging Face repo ID or direct URL."""
    spec = (spec or "").strip()
    if not spec:
        return None
    if spec.startswith("http://") or spec.startswith("https://"):
        return download_url(spec, dest_dir, role + ".safetensors")

    from huggingface_hub import HfApi, hf_hub_download  # noqa: PLC0415

    repo_id = spec
    sub_hint = ""
    if "::" in spec:
        repo_id, sub_hint = spec.split("::", 1)

    api = HfApi(token=HF_TOKEN or None)
    files = api.list_repo_files(repo_id=repo_id)
    candidates = [f for f in files if f.endswith((".safetensors", ".gguf"))]
    if sub_hint:
        filtered = [f for f in candidates if sub_hint.lower() in f.lower()]
        if filtered:
            candidates = filtered
    elif role == "unet":
        # Prefer root-level single-file safetensors over vae/text_encoder subdirs
        non_aux = [f for f in candidates if "vae" not in f.lower() and "text_encoder" not in f.lower()]
        if non_aux:
            candidates = non_aux

    if not candidates:
        raise RuntimeError("No .safetensors/.gguf found in %s" % repo_id)

    chosen = sorted(candidates, key=lambda x: (x.count("/"), len(x)))[0]
    os.makedirs(dest_dir, exist_ok=True)
    local_name = os.path.basename(chosen)
    target = os.path.join(dest_dir, local_name)
    if os.path.exists(target) and os.path.getsize(target) > 0:
        return local_name

    cached = hf_hub_download(repo_id=repo_id, filename=chosen, token=HF_TOKEN or None)
    if os.path.lexists(target):
        os.remove(target)
    os.symlink(cached, target)
    return local_name


def main():
    os.makedirs(RUN_DIR, exist_ok=True)
    signal.signal(signal.SIGTERM, on_sigterm)
    busy = threading.Event()
    heartbeat_while(busy)

    if PORT == 8080:
        fail("VM port 8080 belongs to Colab; choose another port")

    status("running", "detect", "checking GPU")
    gpu, vram = gpu_info()
    status("running", "detect", "%s (%d MiB)" % (gpu, vram) if gpu else "CPU mode")

    status("running", "install", "cloning ComfyUI & ComfyUI-Manager", progress=0.15)
    if not os.path.exists(COMFY_DIR):
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/comfyanonymous/ComfyUI.git", COMFY_DIR], check=True)
    mgr_dir = os.path.join(COMFY_DIR, "custom_nodes", "ComfyUI-Manager")
    if not os.path.exists(mgr_dir):
        os.makedirs(os.path.dirname(mgr_dir), exist_ok=True)
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/ltdrdata/ComfyUI-Manager.git", mgr_dir], check=True)
    gguf_dir = os.path.join(COMFY_DIR, "custom_nodes", "ComfyUI-GGUF")
    if not os.path.exists(gguf_dir):
        os.makedirs(os.path.dirname(gguf_dir), exist_ok=True)
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/city96/ComfyUI-GGUF.git", gguf_dir], check=True)
    gguf_req = os.path.join(gguf_dir, "requirements.txt")
    os.environ["HF_XET_HIGH_PERFORMANCE"] = "1"
    pip_cmd = [sys.executable, "-m", "pip", "install", "-q", "-r", os.path.join(COMFY_DIR, "requirements.txt"), "huggingface_hub"]
    if os.path.exists(gguf_req):
        pip_cmd += ["-r", gguf_req]
    subprocess.run(pip_cmd, check=True)

    preset_cfg = PRESETS.get(PRESET, PRESETS["custom"])
    unet_spec = CUSTOM_UNET or preset_cfg["unet"]
    te_spec = CUSTOM_TE or preset_cfg["te"]
    vae_spec = CUSTOM_VAE or preset_cfg["vae"]

    downloaded = {}
    if unet_spec:
        status("running", "models", "downloading diffusion model: %s" % unet_spec, progress=0.35)
        downloaded["unet"] = download_hf_weight(unet_spec, os.path.join(COMFY_DIR, "models", "diffusion_models"), "unet")
    if te_spec:
        status("running", "models", "downloading text encoder: %s" % te_spec, progress=0.55)
        downloaded["text_encoder"] = download_hf_weight(te_spec, os.path.join(COMFY_DIR, "models", "text_encoders"), "text_encoder")
    if vae_spec:
        status("running", "models", "downloading VAE: %s" % vae_spec, progress=0.70)
        downloaded["vae"] = download_hf_weight(vae_spec, os.path.join(COMFY_DIR, "models", "vae"), "vae")
    if WORKFLOW_URL:
        status("running", "models", "downloading workflow JSON", progress=0.76)
        downloaded["workflow"] = download_url(WORKFLOW_URL, os.path.join(COMFY_DIR, "user", "default", "workflows"), "workflow.json")

    status("running", "serve", "starting ComfyUI on port %d" % PORT, progress=0.85)
    subprocess.run(["pkill", "-f", "ComfyUI/main.py.*--port %d" % PORT], check=False)
    time.sleep(1)
    env = {k: v for k, v in os.environ.items() if not k.startswith("PLUGIN_")}
    env["LD_LIBRARY_PATH"] = "%s:%s" % (NVIDIA_LIB, env.get("LD_LIBRARY_PATH", ""))

    cmd = [sys.executable, os.path.join(COMFY_DIR, "main.py"), "--listen", "127.0.0.1", "--port", str(PORT)]
    cmd += shlex.split(EXTRA)
    srv_log = open(os.path.join(RUN_DIR, "comfyui.log"), "w")
    p = subprocess.Popen(cmd, cwd=COMFY_DIR, env=env, stdout=srv_log, stderr=subprocess.STDOUT,
                         stdin=subprocess.DEVNULL, start_new_session=True)
    _server[0] = p

    deadline = time.time() + 180
    while time.time() < deadline:
        if p.poll() is not None:
            fail("ComfyUI exited unexpectedly")
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/system_stats" % PORT, timeout=5) as r:
                if r.status == 200:
                    break
        except Exception:
            pass
        time.sleep(2)
    else:
        fail("ComfyUI did not become healthy")

    outputs = {
        "gpu": gpu,
        "vram_total_mib": vram,
        "preset": PRESET,
        "downloaded": downloaded,
        "port": PORT,
    }
    busy.set()
    status("ready", "serve", "ComfyUI ready on port %d" % PORT, progress=1.0, outputs=outputs)

    while True:
        time.sleep(30)
        if p.poll() is not None:
            fail("ComfyUI exited")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        fail("ComfyUI worker error: %s: %s" % (type(exc).__name__, exc))
