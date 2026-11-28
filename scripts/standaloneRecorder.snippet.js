/* ============================================================================
   `Gravar IA jogando` na cópia leve (public/standalone.html).

   As REGRAS abaixo são a cópia literal de src/lib/screenRecorder.ts
   (negotiateRecordingMime / formatRecordingClock / formatRecordingSize /
   buildRecordingFileName / decideCaptureToggle) — `scripts/recorderCheck.ts`
   §H roda as duas implementações lado a lado e quebra se elas divergirem.
   Está aqui porque é esta página que o fallback servia no GitHub Pages: sem
   este bloco, o botão existia só no app React e quem caía na cópia leve não
   via gravação nenhuma.

   Contrato do botão:
     • 1º clique: começa a gravar a tela do jogo E a IA começa a jogar, sem tela cheia;
     • 2º clique: para a gravação (a IA continua) e PERGUNTA se quer salvar;
     • canvas.captureStream() — nunca getDisplayMedia, que abre seletor de tela;
     • teto de 15 min (e 256 MB de cinto de segurança) porque os chunks ficam na RAM da aba.
   ============================================================================ */
(function () {
  var RECORD_MIME_CANDIDATES = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  var RECORD_FPS = 30;
  var MAX_MS = 15 * 60 * 1000;
  var MAX_BYTES = 256 * 1024 * 1024;
  var TIMESLICE_MS = 1000;

  /* escolhe o primeiro mime aceito; navegador que lança em vez de responder false é ignorado */
  function pickMime(isSupported) {
    for (var i = 0; i < RECORD_MIME_CANDIDATES.length; i++) {
      try {
        if (isSupported(RECORD_MIME_CANDIDATES[i])) return RECORD_MIME_CANDIDATES[i];
      } catch (e) {
        /* tenta o próximo */
      }
    }
    return null;
  }
  function extOf(mime) {
    return mime && mime.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
  }
  function clock(ms) {
    var total = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }
  function human(bytes) {
    var n = Math.max(0, bytes);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
  }
  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }
  /* o título vem do catálogo: espaços, acento e ponto precisam virar hífen (senão `..`/`/` viram presente) */
  function slug(v) {
    return (
      String(v)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'jogo'
    );
  }
  function fileName(gameTitle, engineLabel, at, mime) {
    var d = at || new Date();
    var stamp =
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    var engine = engineLabel ? '-' + slug(engineLabel) : '';
    return 'ia-' + slug(gameTitle || 'jogo') + engine + '-' + stamp + '.' + extOf(mime);
  }
  /* A regra do botão único — mesma tabela do decideCaptureToggle do app React. */
  function decide(s) {
    if (s.recording) {
      return { action: 'stop', startAi: false, reason: 'Gravação parada; a IA continua jogando.' };
    }
    if (!s.ready) {
      return { action: 'blocked', startAi: false, reason: 'Aguarde o jogo iniciar antes de gravar.' };
    }
    return {
      action: 'start',
      startAi: !s.aiActive,
      reason: s.aiActive ? 'A IA já estava jogando — começou só a tomada.' : 'Gravando e jogando, na janela (sem tela cheia).',
    };
  }

  var rules = {
    RECORD_MIME_CANDIDATES: RECORD_MIME_CANDIDATES,
    RECORD_FPS: RECORD_FPS,
    MAX_RECORDING_MS: MAX_MS,
    TIMESLICE_MS: TIMESLICE_MS,
    pickMime: pickMime,
    extensionForMime: extOf,
    formatRecordingClock: clock,
    formatRecordingSize: human,
    buildRecordingFileName: fileName,
    decideCaptureToggle: decide,
  };
  try {
    globalThis.__rpRecRules = rules;
  } catch (e) {}
  /* fora do navegador (o teste) para aqui — as regras puras já foram exportadas */
  if (typeof document === 'undefined') return;

  var rec = null,
    stream = null,
    chunks = [],
    bytes = 0,
    startedAt = 0,
    mime = '',
    tick = null,
    pending = null,
    pendingUrl = '';
  var btn = document.querySelector('#recAiBtn');
  var chip = document.querySelector('#recChip');
  if (!btn) return;

  function gameCanvas() {
    return document.querySelector('#screenWrap canvas') || document.querySelector('canvas');
  }
  /* O núcleo desenha em WebGL: sem `preserveDrawingBuffer` o `captureStream` pode entregar
     quadros pretos (é o mesmo motivo de `ensureWebGLPreserveBuffer()` no app React). A cópia
     leve só monta o emulator quando alguém escolhe um ROM, então dar o patch aqui ainda é a tempo. */
  function ensurePreserveBuffer() {
    if (typeof HTMLCanvasElement === 'undefined' || window.__retroplayGlPatched) return;
    window.__retroplayGlPatched = true;
    var orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        var merged = {};
        var k;
        for (k in attrs || {}) merged[k] = attrs[k];
        merged.preserveDrawingBuffer = true;
        return orig.call(this, type, merged);
      }
      return orig.call(this, type, attrs);
    };
  }
  ensurePreserveBuffer();

  /* o mesmo canvas que a IA olha é o que vai para o vídeo: sem um, não há jogo */
  function ready() {
    return !!(window.EJS_emulator && window.EJS_emulator.gameManager && gameCanvas());
  }
  function note(t) {
    if (typeof toast === 'function') toast(t);
  }
  function label() {
    btn.textContent = rec ? '■ Parar gravação' : 'Gravar IA jogando';
  }
  function say(t) {
    if (chip) {
      chip.textContent = t;
      chip.style.display = t ? 'inline-block' : 'none';
    }
  }
  function gameTitle() {
    var g = typeof selectedGame !== 'undefined' && selectedGame ? selectedGame.name : '';
    var k = typeof currentGameKey !== 'undefined' && currentGameKey ? currentGameKey : '';
    return g || k || 'jogo';
  }

  function startRecording() {
    if (typeof MediaRecorder === 'undefined') {
      note('Este navegador não tem MediaRecorder — não dá para gravar aqui.');
      return false;
    }
    var cv = gameCanvas();
    if (!cv || typeof cv.captureStream !== 'function') {
      note('O canvas do jogo ainda não está pronto para gravação.');
      return false;
    }
    try {
      stream = cv.captureStream(RECORD_FPS);
    } catch (e) {
      note('captureStream falhou: ' + ((e && e.message) || e));
      return false;
    }
    mime =
      pickMime(function (m) {
        return typeof MediaRecorder.isTypeSupported === 'function' ? MediaRecorder.isTypeSupported(m) : true;
      }) || '';
    var opts = { videoBitsPerSecond: 6000000 };
    if (mime) opts.mimeType = mime;
    try {
      rec = new MediaRecorder(stream, opts);
    } catch (e) {
      try {
        rec = new MediaRecorder(stream);
        mime = rec.mimeType || '';
      } catch (e2) {
        note('Não foi possível criar o gravador de vídeo.');
        stopStream();
        return false;
      }
    }
    chunks = [];
    bytes = 0;
    startedAt = Date.now();
    rec.ondataavailable = function (ev) {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
        bytes += ev.data.size;
      }
    };
    rec.onerror = function () {
      note('A gravação falhou no meio do caminho (veja o console).');
      reset();
    };
    try {
      rec.start(TIMESLICE_MS);
    } catch (e) {
      try {
        rec.start();
      } catch (e2) {
        note('A gravação não conseguiu começar: ' + ((e2 && e2.message) || e2));
        reset();
        return false;
      }
    }
    label();
    tick = setInterval(function () {
      var el = Date.now() - startedAt;
      say('● REC ' + clock(el) + ' · ' + human(bytes));
      if (el >= MAX_MS || bytes >= MAX_BYTES) stopRecording(el >= MAX_MS ? 'tempo' : 'memoria');
    }, 250);
    return true;
  }

  function stopStream() {
    if (!stream) return;
    try {
      stream.getTracks().forEach(function (t) {
        t.stop();
      });
    } catch (e) {}
    stream = null;
  }
  function reset() {
    if (tick) {
      clearInterval(tick);
      tick = null;
    }
    rec = null;
    chunks = [];
    bytes = 0;
    stopStream();
    say('');
    label();
  }

  function stopRecording(motivo) {
    var r = rec;
    if (!r) return;
    var ms = Date.now() - startedAt;
    var type = mime || 'video/webm';
    var done = false;
    var finish = function () {
      if (done) return;
      done = true;
      var blob = null;
      try {
        blob = new Blob(chunks, { type: type });
      } catch (e) {}
      reset();
      if (!blob || blob.size === 0) {
        note('A gravação terminou vazia (0 B) — o canvas pode estar protegido.');
        return;
      }
      if (motivo === 'tempo') note('Teto de 15 min atingido — a gravação parou sozinha.');
      if (motivo === 'memoria') note('Teto de memória atingido — a gravação parou sozinha.');
      ask(blob, ms, motivo);
    };
    rec = null;
    if (tick) {
      clearInterval(tick);
      tick = null;
    }
    label();
    try {
      if (r.state !== 'inactive') r.requestData();
    } catch (e) {}
    if (r.state === 'inactive') finish();
    else {
      r.onstop = finish;
      try {
        r.stop();
      } catch (e) {
        finish();
      }
    }
  }

  /* nada de download automático: mostra o vídeo e pergunta */
  function ask(blob, ms, motivo) {
    clearAsk();
    pendingUrl = URL.createObjectURL(blob);
    pending = { blob: blob, name: fileName(gameTitle(), '', new Date(), mime || blob.type), url: pendingUrl };
    var bar = document.createElement('div');
    bar.id = 'recAsk';
    bar.setAttribute(
      'style',
      'position:fixed;right:16px;bottom:16px;left:auto;width:min(420px,calc(100vw - 32px));z-index:95;display:flex;gap:10px;align-items:center;padding:10px 12px;background:#111827;border:1px solid #2b3a55;border-radius:12px;box-shadow:0 12px 30px rgba(0,0,0,.5);color:#eef3fb;font-size:13px'
    );
    var v = document.createElement('video');
    v.src = pendingUrl;
    v.muted = true;
    v.controls = true;
    v.setAttribute('style', 'width:120px;flex:0 0 auto;border-radius:8px;background:#000');
    var txt = document.createElement('div');
    txt.style.flex = '1 1 auto';
    txt.innerHTML =
      '<b>' +
      (motivo && motivo !== 'manual' ? 'Gravação automática encerrada' : 'Gravação parada') +
      '</b><div style="opacity:.7;margin-top:2px">Deseja salvar o vídeo? · ' +
      clock(ms) +
      ' · ' +
      human(blob.size) +
      ' · ' +
      extOf(mime || blob.type) +
      (motivo === 'tempo' ? ' · teto de 15 min' : '') +
      '</div>';
    var ok = document.createElement('button');
    ok.className = 'button primary';
    ok.id = 'recSave';
    ok.textContent = 'Salvar vídeo';
    ok.setAttribute('style', 'flex:0 0 auto;min-height:34px;padding:6px 12px');
    var no = document.createElement('button');
    no.className = 'button secondary';
    no.id = 'recDiscard';
    no.textContent = 'Descartar';
    no.setAttribute('style', 'flex:0 0 auto;min-height:34px;padding:6px 12px');
    ok.onclick = function () {
      if (!pending) return;
      var name = pending.name,
        url = pending.url;
      var a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      pending = null;
      pendingUrl = '';
      clearAsk();
      note('Salvando ' + name + ' · fica só neste navegador.');
      /* o <video> ainda pode estar terminando de ler: segurar a URL um pouco e soltar depois */
      setTimeout(function () {
        try {
          URL.revokeObjectURL(url);
        } catch (e) {}
      }, 60000);
    };
    no.onclick = function () {
      clearAsk();
      note('Vídeo descartado.');
    };
    bar.appendChild(v);
    bar.appendChild(txt);
    bar.appendChild(ok);
    bar.appendChild(no);
    document.body.appendChild(bar);
  }
  function clearAsk() {
    if (pendingUrl) {
      try {
        URL.revokeObjectURL(pendingUrl);
      } catch (e) {}
      pendingUrl = '';
    }
    pending = null;
    var old = document.querySelector('#recAsk');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  function toggle() {
    var d = decide({ ready: ready(), recording: !!rec, aiActive: typeof aiOn !== 'undefined' && !!aiOn });
    if (d.action === 'blocked') {
      note(d.reason);
      return;
    }
    if (d.action === 'stop') {
      stopRecording('manual');
      note(d.reason);
      return;
    }
    if (!startRecording()) return;
    note(d.reason);
    if (d.startAi) {
      /* o botão de gravação não empurra ninguém para a tela cheia */
      window.__rpNoFs = true;
      if (typeof runAI === 'function') runAI();
    }
  }

  btn.onclick = toggle;
  btn.title = 'Sem tela cheia. 1º clique: grava a tela do jogo e a IA começa a jogar. 2º clique: para a gravação e pergunta se deseja salvar o vídeo.';
  label();
  window.addEventListener('beforeunload', function () {
    if (rec) {
      try {
        rec.stop();
      } catch (e) {}
    }
  });
})();
