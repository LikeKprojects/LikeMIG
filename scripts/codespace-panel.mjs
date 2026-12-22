#!/usr/bin/env node
// LikeMIG — панель нескольких ПК в одном GitHub Codespace.
// Управляет контейнерами webtop cloudpc-*: список, создание, стоп/запуск, удаление.
// Запуск: node scripts/codespace-panel.mjs  (порт 8080, переопределяется PANEL_PORT)
import http from 'http';
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PANEL_PORT || 8080);
const HOST = process.env.PANEL_HOST || '0.0.0.0';
const CODESPACE = process.env.CODESPACE_NAME || '';
const IMAGE = process.env.LIKEMIG_IMAGE || process.env.CLOUDPC_IMAGE || 'lscr.io/linuxserver/webtop:ubuntu-xfce';
const MAX = Number(process.env.PCS_MAX || 5);
const PORT_START = Number(process.env.PCS_PORT_START || 3000);
const PORT_STEP = Number(process.env.PCS_PORT_STEP || 2);
const PREFIX = 'cloudpc-';
const AGENT_TOKEN = process.env.LK_AGENT_TOKEN || '';
const DATA_ROOT = path.join(process.cwd(), '.codespace-data', 'pcs');
const PORTS = Array.from({ length: MAX }, (_, i) => PORT_START + i * PORT_STEP);

const PAGE = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LikeMIG — мои ПК</title>
<meta name="theme-color" content="#05080f">
<style>
:root{--bg:#05080f;--text:#eef2ff;--muted:#98a5c8;--dim:#6d7a9e;--line:rgba(140,165,255,.15);--line2:rgba(140,165,255,.3);--accent:#7c9cff;--accent2:#4fe0d0;--ok:#3ddc97;--danger:#ff6b81;--font:"Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;--mono:"Cascadia Mono",Consolas,ui-monospace,monospace}
*{box-sizing:border-box}
html{color-scheme:dark}
body{margin:0;min-height:100vh;font-family:var(--font);color:var(--text);line-height:1.5;background:radial-gradient(1000px 560px at 85% -10%,rgba(124,156,255,.24),transparent 60%),radial-gradient(800px 480px at -10% 20%,rgba(79,224,208,.12),transparent 55%),var(--bg);overflow-x:hidden}
body::before{content:"";position:fixed;inset:0;pointer-events:none;background-image:linear-gradient(rgba(140,165,255,.05) 1px,transparent 1px),linear-gradient(90deg,rgba(140,165,255,.05) 1px,transparent 1px);background-size:52px 52px;-webkit-mask-image:radial-gradient(ellipse 85% 55% at 50% 0%,#000 15%,transparent 78%);mask-image:radial-gradient(ellipse 85% 55% at 50% 0%,#000 15%,transparent 78%)}
.wrap{position:relative;z-index:1;width:min(1080px,100% - 28px);margin-inline:auto}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:18px 0 6px}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:750;font-size:20px;letter-spacing:-.01em;text-decoration:none;color:var(--text)}
.logo{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(135deg,#7c9cff,#4fe0d0);color:#061021;font-weight:800}
.brand b{color:#9db4ff}
.badge{padding:6px 11px;border-radius:999px;font-size:12.5px;font-weight:600;color:var(--muted);border:1px solid var(--line);background:rgba(16,24,44,.6)}
h1{margin:22px 0 6px;font-size:clamp(26px,4vw,38px);letter-spacing:-.02em;line-height:1.08}
.grad{background:linear-gradient(100deg,#b7c6ff,#7c9cff 40%,#4fe0d0);-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{margin:0 0 16px;color:var(--muted);max-width:70ch;font-size:15px}
.create{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 8px}
.create input{flex:1 1 220px;min-width:0;max-width:320px;padding:11px 13px;border-radius:11px;border:1px solid var(--line);background:rgba(5,9,20,.82);color:var(--text);font:inherit;font-size:14px}
.create input:focus{outline:none;border-color:var(--accent2);box-shadow:0 0 0 3px rgba(79,224,208,.14)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:10px 14px;border-radius:11px;border:1px solid transparent;font:inherit;font-size:13.5px;font-weight:650;cursor:pointer;text-decoration:none;white-space:nowrap;transition:filter .15s,border-color .15s,background .15s}
.btn:active{transform:translateY(1px)}
.btn[disabled]{opacity:.5;cursor:not-allowed}
.primary{color:#041022;background:linear-gradient(135deg,#a8bcff,#6f92ff 46%,#4fe0d0 128%);box-shadow:0 8px 24px -12px rgba(124,156,255,.8)}
.primary:hover{filter:brightness(1.08)}
.ghost{color:var(--text);background:rgba(124,156,255,.06);border-color:var(--line)}
.ghost:hover{border-color:var(--line2);background:rgba(124,156,255,.13)}
.danger{color:#ffb9c3;background:rgba(255,107,129,.1);border-color:rgba(255,107,129,.35)}
.hint{margin:0 0 18px;color:var(--dim);font-size:12.5px;line-height:1.55;max-width:80ch}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr));gap:14px;padding-bottom:30px}
.card{min-width:0;padding:16px;border-radius:16px;border:1px solid var(--line);background:linear-gradient(180deg,rgba(21,31,60,.74),rgba(9,14,28,.9))}
.card.main{border-color:rgba(79,224,208,.35)}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.name{font-weight:700;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;white-space:nowrap}
.dot{width:8px;height:8px;border-radius:50%;background:#5c6a8e}
.dot.run{background:var(--ok);box-shadow:0 0 0 4px rgba(61,220,151,.14)}
.port{margin:8px 0;font:12.5px var(--mono);color:var(--dim)}
.url{display:block;padding:8px 10px;border-radius:9px;background:rgba(4,8,18,.72);border:1px solid rgba(140,165,255,.09);font:12px var(--mono);color:#aab8de;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-decoration:none;margin-bottom:10px}
.acts{display:flex;gap:7px;flex-wrap:wrap}
.acts .btn{padding:8px 11px;font-size:12.5px}
.acts .grow{flex:1}
.empty{padding:34px 18px;border:1px dashed var(--line2);border-radius:16px;text-align:center;color:var(--muted);font-size:14px}
.toast{position:fixed;right:14px;bottom:14px;z-index:20;max-width:min(360px,calc(100vw - 28px));padding:11px 14px;border-radius:12px;background:rgba(14,22,44,.97);border:1px solid var(--line2);font-size:13px;color:#e7edff;box-shadow:0 18px 40px -18px rgba(0,0,0,.9);display:none}
.toast.err{border-color:rgba(255,107,129,.5);color:#ffc3cc}
.foot{padding:8px 0 34px;color:var(--dim);font-size:12.5px;line-height:1.6}
.foot a{color:var(--accent2);text-decoration:none}
@media (max-width:520px){.top{padding-top:14px}.create input{max-width:none}}
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <a class="brand" href="/"><span class="logo">L</span><span>Like<b>MIG</b></span></a>
    <span class="badge" id="cs">Codespace: …</span>
  </div>
  <h1>Мои <span class="grad">облачные ПК</span></h1>
  <p class="sub">Создавайте несколько ПК, запускайте, останавливайте и удаляйте их. Каждый ПК — отдельный контейнер Ubuntu XFCE со своим браузером, терминалом и файлами.</p>
  <form class="create" id="form" autocomplete="off">
    <input id="name" type="text" maxlength="16" placeholder="имя ПК, например work" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Имя нового ПК">
    <button class="btn primary" type="submit" id="add">+ Создать ПК</button>
  </form>
  <p class="hint" id="hint">Имя: 2–16 символов, латиница, цифры и дефис. Все ПК делят ядра и память вашего Codespace (бесплатная квота GitHub). Порты держите приватными — в каждом ПК есть терминал с root.</p>
  <div class="grid" id="grid"></div>
  <div class="foot">LikeMIG · <a href="https://github.com/LikeKprojects/LikeMIG" target="_blank" rel="noopener">репозиторий</a> · панель работает внутри вашего Codespace</div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
(function(){
  'use strict';
  var state = { pcs: [], max: 5 };
  var grid = document.getElementById('grid');
  var cs = document.getElementById('cs');
  var toastEl = document.getElementById('toast');
  var toastTimer = null;
  function toast(text, isErr) {
    toastEl.textContent = text;
    toastEl.className = 'toast' + (isErr ? ' err' : '');
    toastEl.style.display = 'block';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ toastEl.style.display = 'none'; }, 4200);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: opts.method || 'GET', headers: headers, body: opts.body, cache: 'no-store' }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(d){
        if (!r.ok) { throw new Error(d && d.error ? d.error : ('Ошибка ' + r.status)); }
        return d;
      });
    });
  }
  function render() {
    if (!state.pcs.length) {
      grid.innerHTML = '<div class="empty">Пока нет ни одного ПК. Введите имя выше и нажмите «Создать ПК».</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.pcs.length; i++) {
      var p = state.pcs[i];
      var run = p.running;
      html += '<div class="card' + (p.name === 'webtop' ? ' main' : '') + '" data-name="' + esc(p.name) + '">';
      html += '<div class="row"><span class="name">' + esc(p.name === 'webtop' ? 'Основной ПК' : p.name) + '</span>';
      html += '<span class="st"><i class="dot' + (run ? ' run' : '') + '"></i>' + (run ? 'Работает' : 'Остановлен') + '</span></div>';
      html += '<div class="port">порт ' + esc(p.port || '—') + '</div>';
      if (p.url) html += '<a class="url" href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">' + esc(p.url) + '</a>';
      html += '<div class="acts">';
      if (p.url && run) html += '<a class="btn primary grow" href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">Открыть</a>';
      else if (p.url) html += '<a class="btn ghost grow" href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">Открыть</a>';
      html += '<button class="btn ghost" data-act="' + (run ? 'stop' : 'start') + '" data-name="' + esc(p.name) + '">' + (run ? 'Стоп' : 'Запуск') + '</button>';
      html += '<button class="btn danger" data-act="delete" data-name="' + esc(p.name) + '">Удалить</button>';
      html += '</div></div>';
    }
    grid.innerHTML = html;
  }
  function load() {
    return api('/api/pcs').then(function(d){
      state.pcs = d.pcs || [];
      state.max = d.max || 5;
      cs.textContent = d.codespace ? ('Codespace: ' + d.codespace) : 'Локальный режим';
      render();
    }).catch(function(e){ toast(e.message, true); });
  }
  grid.addEventListener('click', function(ev){
    var b = ev.target.closest ? ev.target.closest('button[data-act]') : null;
    if (!b) return;
    var name = b.getAttribute('data-name');
    var act = b.getAttribute('data-act');
    if (act === 'delete') {
      if (!window.confirm('Удалить ПК «' + name + '»? Контейнер и его файлы будут удалены.')) return;
      b.disabled = true;
      api('/api/pcs/' + encodeURIComponent(name), { method: 'DELETE' }).then(function(d){ state.pcs = d.pcs || []; render(); toast('ПК «' + name + '» удалён'); }).catch(function(e){ b.disabled = false; toast(e.message, true); });
      return;
    }
    b.disabled = true;
    api('/api/pcs/' + encodeURIComponent(name) + '/' + act, { method: 'POST' }).then(function(d){ state.pcs = d.pcs || []; render(); toast(act === 'stop' ? ('ПК «' + name + '» остановлен') : ('ПК «' + name + '» запущен')); }).catch(function(e){ b.disabled = false; toast(e.message, true); });
  });
  document.getElementById('form').addEventListener('submit', function(ev){
    ev.preventDefault();
    var inp = document.getElementById('name');
    var btn = document.getElementById('add');
    var name = (inp.value || '').trim().toLowerCase();
    if (!name) { toast('Введите имя ПК', true); inp.focus(); return; }
    btn.disabled = true;
    api('/api/pcs', { method: 'POST', body: JSON.stringify({ name: name }) }).then(function(d){
      state.pcs = d.pcs || [];
      inp.value = '';
      render();
      toast('ПК «' + name + '» создаётся… откройте его через минуту');
      load();
    }).catch(function(e){ toast(e.message, true); }).then(function(){ btn.disabled = false; });
  });
  load();
  setInterval(function(){ if (!document.hidden) load(); }, 15000);
})();
</script>
</body>
</html>`;

async function docker(args) {
  const { stdout } = await execFileAsync('docker', args, { timeout: 240000, maxBuffer: 4 * 1024 * 1024 });
  return String(stdout || '').trim();
}

function publicUrl(port) {
  return CODESPACE ? 'https://' + CODESPACE + '-' + port + '.app.github.dev/' : 'http://localhost:' + port + '/';
}

function parsePort(portsText) {
  const m = /:(\d+)->3000\/tcp/.exec(portsText || '');
  return m ? Number(m[1]) : null;
}

async function listPcs() {
  const out = await docker(['ps', '-a', '--filter', 'name=^/' + PREFIX, '--format', '{{.Names}}|{{.State}}|{{.Status}}|{{.Ports}}']);
  const pcs = [];
  if (!out) return pcs;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('|');
    const container = parts[0] || '';
    const state = parts[1] || '';
    const status = parts[2] || state;
    const ports = parts[3] || '';
    if (!container.startsWith(PREFIX)) continue;
    const name = container.slice(PREFIX.length);
    const port = parsePort(ports);
    pcs.push({ name, container, port, running: state === 'running', status, url: port ? publicUrl(port) : null });
  }
  pcs.sort((a, b) => (a.port || 0) - (b.port || 0));
  return pcs;
}

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function validName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9-]{1,15}$/.test(name);
}

async function createPc(rawName) {
  const name = String(rawName || '').trim().toLowerCase();
  if (!validName(name)) throw fail(400, 'Имя: 2–16 символов, латиница, цифры и дефис; начинается с буквы или цифры.');
  const pcs = await listPcs();
  if (pcs.some((p) => p.name === name)) throw fail(409, 'ПК «' + name + '» уже есть.');
  if (pcs.length >= MAX) throw fail(409, 'Лимит — ' + MAX + ' ПК в одном Codespace. Удалите лишний.');
  const used = new Set(pcs.map((p) => p.port).filter(Boolean));
  const port = PORTS.find((p) => !used.has(p));
  if (!port) throw fail(409, 'Свободные порты закончились.');
  const dir = path.join(DATA_ROOT, name);
  fs.mkdirSync(dir, { recursive: true });
  try {
    await docker(['run', '-d', '--name', PREFIX + name, '--shm-size=2g', '-p', port + ':3000',
      '-e', 'PUID=1000', '-e', 'PGID=1000', '-e', 'TZ=Europe/Moscow', '-e', 'LC_ALL=ru_RU.UTF-8',
      '-e', 'SELKIES_ENCODER=h264enc', '-e', 'SELKIES_FRAMERATE=30,15-45', '-e', 'SELKIES_VIDEO_CRF=28,20-40',
      '-e', 'SELKIES_CPU_ENCODE_THREADING=true|locked', '-e', 'SELKIES_AUDIO_ON_START=false',
      '-e', 'NO_WEBCAM=true', '-e', 'NO_GAMEPAD=true',
      '-e', 'SELKIES_UI_SIDEBAR_SHOW_WEBCAM=false', '-e', 'SELKIES_UI_SIDEBAR_SHOW_GAMEPADS=false',
      '-v', dir + ':/config', '--restart', 'unless-stopped', IMAGE]);
  } catch (e) {
    throw fail(500, 'Docker не смог запустить ПК: ' + String(e && e.message ? e.message : e).split('\n')[0]);
  }
  return listPcs();
}

function requirePc(pcs, name) {
  const pc = pcs.find((p) => p.name === name);
  if (!pc) throw fail(404, 'ПК «' + name + '» не найден.');
  return pc;
}

async function stopPc(name) {
  requirePc(await listPcs(), name);
  await docker(['stop', PREFIX + name]);
  return listPcs();
}

async function startPc(name) {
  requirePc(await listPcs(), name);
  await docker(['start', PREFIX + name]);
  return listPcs();
}

async function deletePc(name) {
  requirePc(await listPcs(), name);
  await docker(['rm', '-f', PREFIX + name]);
  if (name !== 'webtop') {
    try { fs.rmSync(path.join(DATA_ROOT, name), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  return listPcs();
}

function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 524288) { reject(fail(413, 'Слишком большой запрос.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(fail(400, 'Некорректный JSON.')); }
    });
    req.on('error', () => reject(fail(400, 'Ошибка чтения запроса.')));
  });
}

async function pcContainer() {
  try {
    const out = await docker(['ps', '--format', '{{.Names}}']);
    const names = out.split(/\r?\n/).filter(function (n) { return n && n.indexOf(PREFIX) === 0; });
    if (!names.length) return '';
    return names.indexOf('cloudpc-webtop') !== -1 ? 'cloudpc-webtop' : names[0];
  } catch (e) { return ''; }
}

async function dockerRaw(args, timeout) {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, { timeout: timeout || 120000, maxBuffer: 4 * 1024 * 1024 });
    return { code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (e) {
    return { code: typeof e.code === 'number' ? e.code : 1, stdout: String((e && e.stdout) || ''), stderr: String((e && e.stderr) || (e && e.message) || '') };
  }
}

function pcPath(p) {
  let s = String(p || '').replace(/\\/g, '/').trim().replace(/^\.?\//, '');
  if (!s) return '/config/Documents/LK-Agent';
  if (s.indexOf('..') !== -1) throw new Error('Путь с .. запрещён');
  if (/^Desktop(\/|$)/i.test(s)) return '/config/Desktop' + s.slice(7);
  if (/^Documents(\/|$)/i.test(s)) return '/config/Documents' + s.slice(9);
  if (/^Downloads(\/|$)/i.test(s)) return '/config/Downloads' + s.slice(9);
  if (/^config(\/|$)/.test(s)) return '/' + s;
  return '/config/Documents/LK-Agent/' + s;
}

async function runCloudAgent(tool, a) {
  const container = await pcContainer();
  if (!container) return { ok: false, error: 'Облачный ПК не запущен. Откройте панель LikeMIG и создайте/запустите ПК.' };
  async function execScript(script, env, timeout) {
    const args = ['exec'];
    Object.keys(env || {}).forEach(function (k) { args.push('-e', k + '=' + env[k]); });
    args.push(container, 'bash', '-c', script);
    return dockerRaw(args, timeout);
  }
  try {
    if (tool === 'sys') {
      const r = await dockerRaw(['exec', container, 'bash', '-c', 'echo "$HOSTNAME"; uname -sr; id -un'], 20000);
      return { ok: true, cloud: true, host: 'LikeMIG Cloud PC', platform: 'linux', cwd: '/config/Documents/LK-Agent', info: r.stdout.trim().slice(0, 500) };
    }
    if (tool === 'shell') {
      const cmd = String(a.command || '').trim();
      if (!cmd) return { ok: false, error: 'Не указан command' };
      const r = await execScript('cd /config 2>/dev/null || cd /; bash -c "$CMD"', { CMD: cmd }, 120000);
      return { ok: r.code === 0, status: r.code, stdout: r.stdout.slice(0, 8000), stderr: r.stderr.slice(0, 2000) };
    }
    if (tool === 'fs.list') {
      const dir = pcPath(a.path);
      const r = await execScript('cd "$P" 2>/dev/null || { echo __NODIR__; exit 0; }; for f in * .[!.]*; do [ -e "$f" ] || continue; if [ -d "$f" ]; then t=d; else t=f; fi; sz=$(stat -c %s "$f" 2>/dev/null || echo 0); printf "%s\\t%s\\t%s\\n" "$t" "$f" "$sz"; done', { P: dir }, 20000);
      if (r.stdout.indexOf('__NODIR__') !== -1) return { ok: false, error: 'Папка не найдена: ' + dir };
      const items = r.stdout.split('\n').filter(Boolean).map(function (l) { const q = l.split('\t'); return { name: q[1], dir: q[0] === 'd', size: Number(q[2]) || 0 }; });
      return { ok: true, path: dir, items: items };
    }
    if (tool === 'fs.read') {
      const file = pcPath(a.path);
      const r = await execScript('cat -- "$P" 2>/dev/null | head -c 20000', { P: file }, 20000);
      return { ok: true, path: file, content: r.stdout.slice(0, 20000) };
    }
    if (tool === 'fs.write') {
      const file = pcPath(a.path);
      const content = String(a.content == null ? '' : a.content);
      const r = await execScript('mkdir -p "$(dirname "$P")" && printf "%s" "$C" | base64 -d > "$P" && stat -c %s "$P"', { P: file, C: Buffer.from(content, 'utf8').toString('base64') }, 30000);
      if (r.code !== 0) return { ok: false, error: r.stderr.slice(0, 500) || 'Не удалось записать файл' };
      return { ok: true, path: file, size: Number(r.stdout.trim()) || content.length };
    }
    if (tool === 'fs.mkdir') {
      const dir = pcPath(a.path);
      const r = await execScript('mkdir -p -- "$P"', { P: dir }, 20000);
      return r.code === 0 ? { ok: true, path: dir } : { ok: false, error: r.stderr.slice(0, 500) };
    }
    if (tool === 'fs.delete') {
      const target = pcPath(a.path);
      const r = await execScript('rm -rf -- "$P"', { P: target }, 20000);
      return r.code === 0 ? { ok: true, deleted: target } : { ok: false, error: r.stderr.slice(0, 500) };
    }
    if (tool === 'http') {
      const url = String(a.url || '');
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'Некорректный URL' };
      const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = (await resp.text()).slice(0, 12000);
      return { ok: true, status: resp.status, contentType: resp.headers.get('content-type') || '', bytes: text.length, text: text };
    }
    if (tool === 'search') {
      const q = String(a.query || '').trim();
      if (!q) return { ok: false, error: 'Пустой запрос' };
      const resp = await fetch('https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(q) + '&format=json&srlimit=5', { headers: { 'User-Agent': 'LikeEF-Cloud/1.0' }, signal: AbortSignal.timeout(10000) });
      const d = await resp.json();
      const results = ((d.query && d.query.search) || []).map(function (it) { return { title: it.title, url: 'https://ru.wikipedia.org/wiki/' + encodeURIComponent(String(it.title).replace(/ /g, '_')), snippet: String(it.snippet || '').replace(/<[^>]+>/g, '').slice(0, 300) }; });
      return { ok: true, query: q, results: results };
    }
    return { ok: false, error: 'Неизвестный инструмент: ' + tool };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const p = u.pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '86400' });
      res.end();
      return;
    }
    if (req.method === 'GET' && p === '/health') {
      send(res, 200, { ok: true, version: 'cloud-agent-1', os: 'linux', dotnet: null, python: 'python3', pyinstaller: null, java: null, cloud: true });
      return;
    }
    if (req.method === 'POST' && p.indexOf('/agent/') === 0) {
      if (!AGENT_TOKEN) { send(res, 503, { ok: false, error: 'Облачный агент выключен: задайте LK_AGENT_TOKEN в Codespace.' }); return; }
      if (String(req.headers['authorization'] || '') !== 'Bearer ' + AGENT_TOKEN) { send(res, 401, { ok: false, error: 'Неверный токен облачного агента.' }); return; }
      const ab = await readBody(req);
      send(res, 200, await runCloudAgent(p.slice('/agent/'.length), ab));
      return;
    }
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE);
      return;
    }
    if (req.method === 'GET' && p === '/api/pcs') {
      const pcs = await listPcs();
      send(res, 200, { codespace: CODESPACE, panelUrl: publicUrl(PORT), max: MAX, ports: PORTS, pcs });
      return;
    }
    if (req.method === 'POST' && p === '/api/pcs') {
      const body = await readBody(req);
      const pcs = await createPc(body.name);
      send(res, 201, { pcs });
      return;
    }
    const m = /^\/api\/pcs\/([a-z0-9][a-z0-9-]{1,15})\/(start|stop)$/.exec(p);
    if (req.method === 'POST' && m) {
      const pcs = m[2] === 'start' ? await startPc(m[1]) : await stopPc(m[1]);
      send(res, 200, { pcs });
      return;
    }
    const dm = /^\/api\/pcs\/([a-z0-9][a-z0-9-]{1,15})$/.exec(p);
    if (req.method === 'DELETE' && dm) {
      const pcs = await deletePc(dm[1]);
      send(res, 200, { pcs });
      return;
    }
    send(res, 404, { error: 'Не найдено' });
  } catch (e) {
    send(res, e && Number.isInteger(e.code) ? e.code : 500, { error: e && e.message ? e.message : 'Ошибка сервера' });
  }
});

server.listen(PORT, HOST, () => {
  console.log('LikeMIG panel: http://' + HOST + ':' + PORT + ' (codespace=' + (CODESPACE || 'local') + ', ports=' + PORTS.join(',') + ')');
});
