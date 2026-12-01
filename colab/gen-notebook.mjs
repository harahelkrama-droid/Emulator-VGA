// Gera o notebook Colab (markdown) para o Super Metroid: X-Fusion.
import { readFileSync, writeFileSync } from "node:fs";

const dir = "/home/user/Emulator-VGA/colab/";
const read = (f) => readFileSync(dir + f, "utf8");

const wramSensor = read("wramSensor.mjs");
const ai = read("ai.mjs");
const server = read("server.mjs");
const trainAi = read("train-ai.mjs");
const analyzeVideo = read("analyze_video.py");

const safe = (content, delim) =>
  content.replace(new RegExp(`^${delim}\\s*$`, "m"), `${delim}X`);

const parts = [];
parts.push(`# 🤖 IA RetroPlay — Super Metroid: X-Fusion (PT-BR + Super NG+)

Roda tudo automaticamente: baixa o ROM X-Fusion (Metroid.sfc), analisa um
video de gameplay, configura o menu (Language=PT-BR, Mode=Super), treina a IA,
inicia o servidor e o tunel. O jogo roda em **paisagem, tela cheia, liso**.

Execute as celulas de cima para baixo.`);

parts.push(`## Célula 2 — Setup + ROM X-Fusion (Metroid.sfc)

\`\`\`bash
%%bash
mkdir -p playtest public/games
cd /content

# 1) Dependencias Node
npm init -y >/dev/null 2>&1
npm install --no-save romdev-core-host@0.14.1 romdev-platform-snes@0.12.2

# 2) cloudflared (tunel publico, sem cadastro)
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /usr/local/bin/cloudflared
chmod +x /usr/local/bin/cloudflared

# 3) ROM X-Fusion completo (Metroid.sfc) — Internet Archive (snesforever)
ROM_URL="https://archive.org/download/super-metroid-x-fusion-gba-control-snesforever.com.br/Super%20Metroid%20-%20X-Fusion%20-%20%5Bsnesforever.com.br%5D.zip"
curl -fL "$ROM_URL" -o /tmp/xfusion.zip
echo "ZIP baixado: $(stat -c%s /tmp/xfusion.zip 2>/dev/null) bytes"

# 4) Descompacta e pega o ROM .sfc (renomeia para Metroid.sfc)
cd /tmp && unzip -o /tmp/xfusion.zip >/dev/null 2>&1
SFC=$(ls /tmp/*.sfc 2>/dev/null | head -1)
if [ -z "$SFC" ]; then echo "ERRO: .sfc nao encontrado no ZIP"; ls -la /tmp; exit 1; fi
cp "$SFC" "/content/public/games/Metroid.sfc"
SFC_SIZE=$(stat -c%s "/content/public/games/Metroid.sfc")
echo "ROM X-Fusion -> public/games/Metroid.sfc ($SFC_SIZE bytes)"
if [ "$SFC_SIZE" = "524288" ]; then
  echo "ROM tamanho esperado (512KB) ✅"
else
  echo "Aviso: ROM com $SFC_SIZE bytes (esperado ~512KB = 524288). Pode estar com padding — o emulador usa os primeiros 512KB. Se o jogo nao carregar, procure um ROM JU limpo de 512KB."
fi
echo "setup OK"
\`\`\``);

parts.push(`## Célula 3 — Arquivos da IA (4 arquivos)

\`\`\`bash
%%bash
cd /content

cat > playtest/wramSensor.mjs << 'WRAMEOF'
${safe(wramSensor, "WRAMEOF")}
WRAMEOF

cat > playtest/ai.mjs << 'AIEOF'
${safe(ai, "AIEOF")}
AIEOF

cat > playtest/server.mjs << 'SERVEREOF'
${safe(server, "SERVEREOF")}
SERVEREOF

cat > playtest/train-ai.mjs << 'TRAINEOF'
${safe(trainAi, "TRAINEOF")}
TRAINEOF

echo "Arquivos da IA esquervidos:"
ls -l playtest/*.mjs
\`\`\``);

parts.push(`## Célula 4 — Script de análise de vídeo (gameplay)

\`\`\`bash
%%bash
cat > /content/analyze_video.py << 'PYEOF'
${safe(analyzeVideo, "PYEOF")}
PYEOF
echo "analyze_video.py criado."
\`\`\``);

parts.push(`## Célula 5 — Baixa e analisa o vídeo de gameplay

Baixa o video do YouTube, extrai frames e calcula movimentação/brilho/cenas.
As métricas orientam o ajuste da IA para o jogo **rodar liso**.

\`\`\`python
%%python
import runpy
runpy.run_path("/content/analyze_video.py")
\`\`\``);

parts.push(`## Célula 6 — Treino, servidor + tunel (link único)

\`\`\`bash
%%bash
cd /content

# Treina a IA no X-Fusion (só se nao tiver policy.json)
if [ -f playtest/policy.json ]; then
  echo "policy.json existe — pulando treino."
else
  echo "Treinando IA no X-Fusion (EPISODES=20)..."
  EPISODES=20 FRAMES_PER_EP=120 node playtest/train-ai.mjs
fi

# Servidor da IA (com CORS) — reinicia limpo
pkill -f "server.mjs" 2>/dev/null; pkill -f cloudflared 2>/dev/null; fuser -k 8000/tcp 2>/dev/null
sleep 2
XFUSION_ROM="/content/public/games/Metroid.sfc" \\
  SKIP=15 TICK_MS=33 FRAMES_PER_TICK=2 \\
  nohup node playtest/server.mjs > /tmp/ai-server.log 2>&1 &

# Espera o servidor responder /health (boot + configuração do menu yield o
# loop de eventos, então /health responde mesmo durante o menu).
echo "Aguardando o servidor ficar pronto (/health)..."
READY=0
for i in $(seq 1 60); do
  if curl -s -m 2 http://localhost:8000/health | grep -q '"ok"'; then READY=1; break; fi
  sleep 2
done
if [ "$READY" != "1" ]; then
  echo "Servidor não respondeu /health em 120s. Último log do servidor:"
  tail -30 /tmp/ai-server.log
else
  echo "Servidor pronto (/health respondeu em \${i}x2s)."
fi
echo "--- /health local ---"; curl -s http://localhost:8000/health; echo
echo "--- /state (menu/Super) ---"; curl -s http://localhost:8000/state; echo

# Tunel publico
nohup cloudflared tunnel --url http://localhost:8000 > /tmp/cf.log 2>&1 &
sleep 10
NOVA_URL=$(grep -aoE "https://[a-z0-9-]+\\.trycloudflare\\.com" /tmp/cf.log | head -1 || true)
echo "$NOVA_URL" > /tmp/colab_url.txt
echo "URL_PUBLICA=$NOVA_URL"
echo "--- /health via tunel ---"; curl -s -i "$NOVA_URL/health" | head -12
\`\`\``);

parts.push(`## Célula 7 — Botão "ABRIR E JOGAR" (abre o link sozinho)

\`\`\`python
import pathlib, webbrowser
from IPython.display import display, HTML

p = pathlib.Path('/tmp/colab_url.txt')
url = p.read_text().strip() if p.exists() else ''
play_url = f'https://harahelkrama-droid.github.io/Emulator-VGA/#colab={url}'

if url:
    display(HTML(
        f'<a href="{play_url}" target="_blank" '
        'style="display:inline-block;padding:16px 32px;background:#6ee7b7;color:#07151a;'
        'border-radius:14px;font-size:20px;font-weight:bold;text-decoration:none;">'
        '🎮 ABRIR E JOGAR COM A IA</a>'
    ))
    display(HTML(f'<p>URL do Colab: <code>{url}</code></p>'))
    print('\\nAbrindo o link de jogo no navegador automaticamente...')
    webbrowser.open(play_url)
else:
    print('URL nao encontrada. Verifique /tmp/cf.log e reinicie o cloudflared.')
\`\`\``);

const notebook = parts.join("\n\n");
writeFileSync("/home/user/Emulator-VGA/colab/NOTEBOOK.md", notebook);
console.log("Notebook gerado:", notebook.length, "chars");
