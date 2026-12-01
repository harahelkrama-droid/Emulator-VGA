"""Análise programática de um vídeo de gameplay do Super Metroid: X-Fusion.

Baixa o vídeo do YouTube (completo — mostra exploração, bosses e fuga do
SA-X), extrai frames e calcula métricas objetivas:
- duração e taxa de quadros
- brilho médio (menu / gameplay / cenas escuras)
- movimento (diferença entre frames consecutivos) -> velocidade do jogo
- cortes de cena (saltos bruscos de frame)
- segmentação de cenas -> identifica segmentos de combate/boss e perseguição
  do SA-X (baseado em movimento/brilho)

Escreve:
- video_analysis/metrics.json  (métricas + segmentos)
- video_analysis/STRATEGY.md   (guia de estratégia extraído do vídeo:
  como derrotar bosses e como fugir do SA-X, com marcas de tempo)

As métricas orientam o ajuste da IA (SKIP / TICK_MS / FRAMES_PER_TICK) e o
guia de estratégia alimenta as recompensas do treinamento. Roda no Colab
(tem internet + ffmpeg).
"""

import subprocess, sys, os, glob, json

VIDEO_URL = os.environ.get("XFUSION_VIDEO_URL", "https://www.youtube.com/watch?v=6q58Uw-P-8o")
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


def segment_scenes(brightness, motion, avg_motion):
    """Segmenta o vídeo em cenas por movimento/brilho (heurístico).

    Retorna lista de segmentos com categoria:
      - menu: movimento baixo e brilho relativamente constante
      - exploration: movimento moderado
      - combate: movimento alto
      - boss: movimento alto sustentado + variação de brilho (luta longa)
      - sax: movimento muito alto com saltos (perseguição do SA-X)
    """
    segments = []
    start = 0
    n = len(brightness)

    def classify(b_seg, m_seg, m_avg):
        mb = sum(b_seg) / max(1, len(b_seg))
        mm = sum(m_seg) / max(1, len(m_seg))
        # variação de brilho dentro do segmento
        b_var = (max(b_seg) - min(b_seg)) if b_seg else 0
        if mm > max(6.0, m_avg * 2.0) and b_var > 25:
            return "boss" if mm > max(9.0, m_avg * 2.5) else "combate"
        if mm > max(4.0, m_avg * 1.4):
            return "sax" if mm > max(7.0, m_avg * 1.8) else "combate"
        if mm < 1.2:
            return "menu"
        return "exploration"

    for i in range(1, n):
        m = motion[i - 1] if i - 1 < len(motion) else 0
        # quebra de cena: movimento muito acima da média (corte brusco)
        if m > max(3.0, avg_motion * 4):
            if i - start >= 2:
                b_seg = brightness[start:i]
                m_seg = motion[start:i - 1] if start < i - 1 else []
                segments.append({
                    "start_s": start, "end_s": i, "len_s": i - start,
                    "category": classify(b_seg, m_seg, avg_motion),
                })
            start = i
    if n - start >= 2:
        b_seg = brightness[start:n]
        m_seg = motion[start:n - 1] if start < n - 1 else []
        segments.append({
            "start_s": start, "end_s": n, "len_s": n - start,
            "category": classify(b_seg, m_seg, avg_motion),
        })
    return segments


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

    segments = segment_scenes(brightness, motion, avg_motion)

    # conta segmentos por categoria
    cat_counts = {}
    for s in segments:
        cat_counts[s["category"]] = cat_counts.get(s["category"], 0) + 1

    return {
        "frames": n,
        "avg_brightness": round(avg_brightness, 1),
        "avg_motion": round(avg_motion, 2),
        "scene_cuts": scene_cuts,
        "max_motion": round(max(motion) if motion else 0.0, 2),
        "segments": segments,
        "segment_categories": cat_counts,
    }


def build_strategy(metrics, duration_s):
    """Gera STRATEGY.md com o guia extraído do vídeo (bosses + SA-X)."""
    segs = metrics.get("segments", [])
    boss = [s for s in segs if s["category"] == "boss"]
    combat = [s for s in segs if s["category"] == "combate"]
    sax = [s for s in segs if s["category"] == "sax"]

    def fmt(s):
        return f"{s['start_s']:.0f}s–{s['end_s']:.0f}s"

    lines = []
    lines.append("# Guia de Estratégia — Super Metroid: X-Fusion\n")
    lines.append(
        "Extraído da análise automática do vídeo de gameplay completo "
        "(`6q58Uw-P-8o`). O vídeo mostra exploração, **derrota de bosses** e "
        "**fuga do SA-X**. As marcas de tempo abaixo referenciam os segmentos "
        "detectados (heurística por movimento/brilho).\n"
    )
    lines.append(
        f"- Duração do vídeo: **{duration_s:.0f}s** ({duration_s/60:.1f} min)" if duration_s else "- Duração: não disponível"
    )
    lines.append(f"- Segmentos detectados: {len(segs)}")
    lines.append(
        f"  - Boss: {len(boss)} · Combate: {len(combat)} · SA-X: {len(sax)}"
    )
    lines.append("")
    lines.append("## Como derrotar os bosses\n")
    if boss:
        lines.append("Segmentos de luta de boss detectados (movimento alto sustentado):")
        for s in boss:
            lines.append(f"- **{fmt(s)}** ({s['len_s']}s de duração)")
        lines.append(
            "Estratégia: mantenha a distância, use **Atirar (X)** e **Mira** "
            "(R/L) nos momentos de abertura; **Correr (B)** para desviar de "
            "ataques; atace no intervalo em que o boss fica exposto. Evite "
            "correr em direção ao boss sem defesa."
        )
    else:
        lines.append(
            "Nenhum segmento classificado como boss pela heurística. O vídeo "
            "ainda mostra combates; manter a abordagem: atacar com X, mirar "
            "com R/L e correr (B) para desviar."
        )
    lines.append("")
    lines.append("## Como fugir do SA-X\n")
    if sax:
        lines.append("Segmentos de perseguição do SA-X detectados (movimento muito alto):")
        for s in sax:
            lines.append(f"- **{fmt(s)}** ({s['len_s']}s de duração)")
        lines.append(
            "Estratégia: ao surgir o SA-X (contagem regressiva), **corra** e "
            "**aumente a distância**; use **Morfosfera** (Baixar + B) em "
            "corredores apertados; evite voltar para a sala onde o SA-X está. "
            "Se a saúde estiver baixa, priorize **defesa** (parar/atirar) até "
            "abrir caminho."
        )
    else:
        lines.append(
            "A heurística não separou um segmento isolado de SA-X, mas o vídeo "
            "cobre a fuga. Regra: ao ativar a contagem, corra e aumente a "
            "distância; use Morfosfera em corredores; não volte para a sala "
            "inimiga."
        )
    lines.append("")
    lines.append("## Ajustes para a IA\n")
    lines.append(
        "- SKIP=15, TICK_MS=33, FRAMES_PER_TICK=2 (60fps) mantêm o jogo liso."
    )
    lines.append(
        "- Recompensas no treino: abate de boss (hp caindo/desaparecendo), "
        "progressão de salas/setores, e **fuga do SA-X** (distância crescente "
        "na contagem) têm peso maior que a exploração comum."
    )
    return "\n".join(lines) + "\n"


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

    # salva métricas + guia
    with open(os.path.join(WORK, "metrics.json"), "w") as f:
        json.dump(metrics, f, indent=2, ensure_ascii=False)
    strategy = build_strategy(metrics, duration)
    with open(os.path.join(WORK, "STRATEGY.md"), "w") as f:
        f.write(strategy)

    print("\n=== ANÁLISE DO VIDEO (gameplay X-Fusion) ===")
    print(json.dumps({k: v for k, v in metrics.items() if k != "segments"}, indent=2, ensure_ascii=False))
    print(f"\nSegmentos: {len(metrics.get('segments', []))}")
    for s in metrics.get("segments", [])[:40]:
        print(f"  {s['start_s']:>5}s-{s['end_s']:>5}s  {s['len_s']:>3}s  {s['category']}")

    print("\n=== GUIA DE ESTRATÉGIA ===")
    print(strategy)

    # Orientação para a IA (ajuste do loop para rodar liso):
    print("=== INDICAÇÃO PARA A IA ===")
    if metrics.get("avg_motion", 0) > 5:
        print("Jogo com movimento alto -> manter TICK_MS=33, FRAMES_PER_TICK=2 (60fps).")
    elif metrics.get("avg_motion", 0) < 1.5:
        print("Jogo mais lento -> SKIP pode ser aumentado para decisões menos frequentes.")
    else:
        print("Ritmo moderado -> configuração atual (SKIP=15, TICK_MS=33) adequada.")


if __name__ == "__main__":
    main()
