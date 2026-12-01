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
cd /content

# 0) Node.js moderno (romdev-core-host exige >=24; o Colab pode não ter Node
#    ou ter uma versão antiga). Instala Node 22 se estiver ausente/antigo.
if ! command -v node >/dev/null 2>&1 || [ "$(node -v 2>/dev/null | cut -d. -f1 | tr -d 'v')" -lt 22 ]; then
  echo "Instalando Node.js 22..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
echo "Node: $(node -v 2>/dev/null) / npm: $(npm -v 2>/dev/null)"

mkdir -p playtest public/games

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
# ROM X-Fusion v1.2 vem com 4MB (4194304, com padding). 512KB (524288) também
# é válido para ROMs limpas. Outros tamanhos podem indicar download corrompido.
if [ "$SFC_SIZE" = "4194304" ] || [ "$SFC_SIZE" = "524288" ]; then
  echo "ROM tamanho válido ($SFC_SIZE bytes) ✅"
else
  echo "Aviso: ROM com $SFC_SIZE bytes (esperado 4194304 = 4MB ou 524288 = 512KB). Pode estar corrompido — verifique o download."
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

parts.push(`## Célula 5 — Baixa e analisa o vídeo de gameplay (opcional)

Baixa o video do YouTube, extrai frames e calcula movimentação/brilho/cenas.
As métricas orientam o ajuste da IA para o jogo **rodar liso** e geram o
guia de estratégia (bosses + SA-X).

Esta célula é **opcional e não-bloqueante**: o YouTube pode bloquear IPs do
Colab ("confirm you're not a bot"). Se falhar, o treino/servidor continuam.

\`\`\`python
%%python
import runpy, traceback
try:
    runpy.run_path("/content/analyze_video.py")
except Exception as e:
    print("Análise do vídeo ignorada (não-bloqueante):", repr(e))
    print("O treino e o servidor seguem normalmente. Estratégia de boss/SA-X")
    print("fica disponível no STRATEGY.md se a análise tiver rodado.")
\`\`\``);

parts.push(`## Célula 6 — Treino, servidor + tunel (link único)

\`\`\`bash
%%bash
cd /content

# Treina a IA no X-Fusion. Sempre retreina: remove o policy.json antigo
# (pode ser de uma execução que treinou na tela de título / menu não configurou)
# para usar a sequencia de menu e recompensas mais recentes.
rm -f playtest/policy.json
echo "Treinando IA no X-Fusion (EPISODES=20)..."
EPISODES=20 FRAMES_PER_EP=1800 node playtest/train-ai.mjs

# Servidor da IA (com CORS) — reinicia limpo
pkill -f "server.mjs" 2>/dev/null; pkill -f cloudflared 2>/dev/null; fuser -k 8000/tcp 2>/dev/null
sleep 2
XFUSION_ROM="/content/public/games/Metroid.sfc" \\
  SKIP=15 TICK_MS=33 FRAMES_PER_TICK=2 STREAM_INTERVAL_FRAMES=2 \\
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
echo "--- log do servidor (configuração do menu) ---"; tail -25 /tmp/ai-server.log

# Espera o loop da IA iniciar (running=true = menu configurado + loop rodando).
# O configureMenu é assíncrono (yield), então /health responde antes; o loop
# só começa depois do menu. Aguarda com timeout para confirmar.
echo "Aguardando o loop da IA iniciar (running=true)..."
RUNNING=0
for i in $(seq 1 90); do
  if curl -s -m 2 http://localhost:8000/state | grep -q '"running":true'; then RUNNING=1; break; fi
  sleep 2
done
if [ "$RUNNING" = "1" ]; then
  echo "Loop da IA iniciado (menu configurado). /state:"
  curl -s http://localhost:8000/state; echo
else
  echo "AVISO: loop da IA não iniciou em 180s. O menu pode não ter configurado."
  echo "Último log do servidor:"
  tail -40 /tmp/ai-server.log
fi

# Tunel publico
nohup cloudflared tunnel --url http://localhost:8000 > /tmp/cf.log 2>&1 &

# Espera a URL publica aparecer no log (em loop, sem sleep fixo).
echo "Aguardando o tunel cloudflared ficar pronto..."
NOVA_URL=""
for i in $(seq 1 45); do
  NOVA_URL=$(grep -aoE "https://[a-z0-9-]+\\.trycloudflare\\.com" /tmp/cf.log | head -1 || true)
  if [ -n "$NOVA_URL" ]; then break; fi
  sleep 2
done
echo "$NOVA_URL" > /tmp/colab_url.txt
if [ -z "$NOVA_URL" ]; then
  echo "ERRO: URL do tunel não apareceu em 90s. Último log do cloudflared:"
  tail -30 /tmp/cf.log
else
  echo "URL_PUBLICA=$NOVA_URL"
  echo "--- /health via tunel ---"; curl -s -i "$NOVA_URL/health" | head -12
fi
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
