"""Análise programática de um vídeo de gameplay do Super Metroid: X-Fusion.

Baixa o vídeo do YouTube, extrai frames e calcula métricas objetivas:
- duração e taxa de quadros
- brilho médio (para distinguir menu / gameplay / cenas escuras)
- movimento (diferença entre frames consecutivos) -> indicador de velocidade do jogo
- cortes de cena (saltos bruscos de frame)

As métricas orientam o ajuste da IA (SKIP / TICK_MS / FRAMES_PER_TICK) para o
jogo rodar liso. Roda no Colab (tem internet + ffmpeg).
"""

import subprocess, sys, os, glob, json

VIDEO_URL = os.environ.get("XFUSION_VIDEO_URL", "https://www.youtube.com/watch?v=E-08WSg_WZg")
WORK = "/content/video_analysis"
FRAMES_DIR = os.path.join(WORK, "frames")
os.makedirs(FRAMES_DIR, exist_ok=True)


def run(cmd, **kw):
    print("$", " ".join(cmd))
    return subprocess.run(cmd, check=False, **kw)


def ensure_tools():
    # ffmpeg já vem no Colab; yt-dlp installa se faltar.
    r = subprocess.run(["which", "ffmpeg"], capture_output=True)
    if r.returncode != 0:
        run([sys.executable, "-m", "pip", "-q", "install", "ffmpeg-python"])
    r = subprocess.run(["which", "yt-dlp"], capture_output=True)
    if r.returncode != 0:
        run([sys.executable, "-m", "pip", "-q", "install", "yt-dlp"])


def download_video():
    mp4 = os.path.join(WORK, "gameplay.mp4")
    r = run(
        ["yt-dlp", "-f", "best[ext=mp4]/best", "-o", mp4, "--no-playlist", VIDEO_URL],
        capture_output=True, text=True,
    )
    if r.returncode != 0 or not os.path.exists(mp4):
        print("yt-dlp falhou. Tentando fallback com youtube-dl...")
        run([sys.executable, "-m", "pip", "-q", "install", "youtube-dl"])
        run(["youtube-dl", "-f", "best[ext=mp4]/best", "-o", mp4, "--no-playlist", VIDEO_URL])
    if not os.path.exists(mp4):
        # último fallback: pega qualquer arquivo de video baixado
        files = glob.glob(os.path.join(WORK, "*.mp4")) + glob.glob(os.path.join(WORK, "*.webm"))
        if files:
            mp4 = files[0]
    return mp4


def extract_frames(mp4):
    # 1 frame por segundo, jpeg pequeno.
    run(["ffmpeg", "-y", "-i", mp4, "-vf", "fps=1,scale=320:-1", "-q:v", "3",
         os.path.join(FRAMES_DIR, "frame_%05d.jpg")], capture_output=True)
    return sorted(glob.glob(os.path.join(FRAMES_DIR, "frame_*.jpg")))


def analyze(frames):
    import numpy as np
    from PIL import Image

    if not frames:
        return {"error": "sem frames extraídos"}

    images = []
    for f in frames:
        arr = np.asarray(Image.open(f).convert("L"), dtype=np.float32)
        images.append(arr)

    n = len(images)
    brightness = [float(a.mean()) for a in images]
    # movimento: soma da diferença absoluta entre frames consecutivos
    motion = []
    for i in range(1, n):
        motion.append(float(np.abs(images[i] - images[i - 1]).mean()))

    avg_brightness = sum(brightness) / n
    avg_motion = sum(motion) / len(motion) if motion else 0.0
    # cortes de cena: movimento muito acima da média
    scene_cuts = sum(1 for m in motion if m > max(3.0, avg_motion * 4))

    return {
        "frames": n,
        "avg_brightness": round(avg_brightness, 1),
        "avg_motion": round(avg_motion, 2),
        "scene_cuts": scene_cuts,
        "max_motion": round(max(motion) if motion else 0.0, 2),
    }


def main():
    ensure_tools()
    mp4 = download_video()
    if not mp4 or not os.path.exists(mp4):
        print("Vídeo não baixado. Verifique o URL / yt-dlp.")
        return
    size_mb = os.path.getsize(mp4) / (1024 * 1024)
    print(f"Vídeo baixado: {mp4} ({size_mb:.1f} MB)")

    # duração
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "json", mp4], capture_output=True, text=True,
    )
    duration = None
    try:
        duration = float(json.loads(r.stdout)["format"]["duration"])
    except Exception:
        pass

    frames = extract_frames(mp4)
    print(f"Frames extraídos: {len(frames)}")
    metrics = analyze(frames)
    metrics["duration_s"] = round(duration, 1) if duration else None
    metrics["video_mb"] = round(size_mb, 1)

    print("\n=== ANÁLISE DO VIDEO (gameplay X-Fusion) ===")
    print(json.dumps(metrics, indent=2, ensure_ascii=False))

    # Orientação para a IA (ajuste do loop para rodar liso):
    print("\n=== INDICAÇÃO PARA A IA ===")
    if metrics.get("avg_motion", 0) > 5:
        print("Jogo com movimento alto -> manter TICK_MS=33, FRAMES_PER_TICK=2 (60fps).")
    elif metrics.get("avg_motion", 0) < 1.5:
        print("Jogo mais lento -> SKIP pode ser aumentado para decisões menos frequentes.")
    else:
        print("Ritmo moderado -> configuração atual (SKIP=15, TICK_MS=33) adequada.")


if __name__ == "__main__":
    main()
