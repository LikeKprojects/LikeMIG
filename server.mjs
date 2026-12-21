#!/usr/bin/env node
// CloudPC — панель управления персональными облачными ПК (веб-десктоп в браузере).
// Единый сервер без внешних зависимостей: статика из web/ + API /api/* + Docker CLI.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VERSION = '1.0.0';

const env = process.env;
const HOST = env.CLOUDPC_HOST || '127.0.0.1';
const PORT = parsePort(env.CLOUDPC_PORT, 8080);
const DATA_DIR = path.resolve(env.CLOUDPC_DATA_DIR || path.join(__dirname, 'data'));
const WEB_DIR = path.resolve(__dirname, 'web');
const DATA_FILE = path.join(DATA_DIR, 'instances.json');
const VOLUMES_DIR = path.join(DATA_DIR, 'volumes');

const MAX_INSTANCES = intEnv(env.CLOUDPC_MAX_INSTANCES, 10, 0, 1000);
const REQUESTED_MODE = (env.CLOUDPC_MODE || '').trim().toLowerCase();
const PORT_START = intEnv(env.CLOUDPC_PORT_START, 3001, 1, 65535);
const PORT_END = intEnv(env.CLOUDPC_PORT_END, 3099, 1, 65535);
const BIND = env.CLOUDPC_BIND || '127.0.0.1';
const PUBLIC_SCHEME = (env.CLOUDPC_PUBLIC_SCHEME || '').trim().toLowerCase() === 'http' ? 'http' : 'https';
const PUBLIC_HOST = env.CLOUDPC_PUBLIC_HOST || 'localhost';
const ADMIN_TOKEN = env.CLOUDPC_ADMIN_TOKEN || '';
const WEBTOP_IMAGE = env.CLOUDPC_IMAGE || 'lscr.io/linuxserver/webtop:ubuntu-xfce';
const TZ = env.TZ || 'Europe/Moscow';
const WEBTOP_PORT = 3001;
const DOCKER_TIMEOUT = 60000;
const MAX_BODY = 64 * 1024;

const USER_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;
const ID_RE = /^[a-z0-9_-]{1,64}$/;

let mode = 'demo';
let dockerAvailable = false;
let gpuAvailable = false;
let shuttingDown = false;

/** @type {Map<string, Instance>} */
const instances = new Map();

/** @typedef {{id:string,user:string,pcName:string,plan:'cpu'|'gpu',cpu:number,ramGb:number,os:string,status:'running'|'stopped'|'creating'|'error',port:number,url:string,containerId:string|null,createdAt:string,demo:boolean,password:string|null}} Instance */

// ---------- утилиты ----------

function intEnv(raw, def, min, max) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return def;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return def;
  return n;
}

function parsePort(raw, def) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return def;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 0 || n > 65535) return def;
  return n;
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function logErr(...args) {
  console.error(new Date().toISOString(), ...args);
}

function execFileP(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, ...opts }, (error, stdout, stderr) => {
      resolve({ error: error || null, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

// ---------- хранилище ----------

async function loadStore() {
  let raw;
  try {
    raw = await fsp.readFile(DATA_FILE, 'utf8');
  } catch {
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.instances) ? parsed.instances : null;
    if (!list) throw new Error('неверный формат файла');
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.id !== 'string' || !ID_RE.test(item.id)) continue;
      if (typeof item.user !== 'string' || !USER_RE.test(item.user)) continue;
      const plan = item.plan === 'gpu' ? 'gpu' : 'cpu';
      const status = ['running', 'stopped', 'creating', 'error'].includes(item.status) ? item.status : 'stopped';
      const inst = {
        id: item.id,
        user: item.user,
        pcName: typeof item.pcName === 'string' && item.pcName.trim() ? item.pcName.trim().slice(0, 60) : `ПК ${item.user}`,
        plan,
        cpu: intEnv(item.cpu, 2, 1, 8),
        ramGb: intEnv(item.ramGb, 4, 1, 32),
        os: 'Ubuntu XFCE',
        status,
        port: intEnv(item.port, 0, 1, 65535),
        url: typeof item.url === 'string' ? item.url : '',
        containerId: typeof item.containerId === 'string' && item.containerId ? item.containerId : null,
        createdAt: typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt)) ? item.createdAt : new Date().toISOString(),
        demo: Boolean(item.demo),
        password: typeof item.password === 'string' && item.password ? item.password : null,
      };
      instances.set(inst.id, inst);
    }
  } catch (e) {
    logErr(`Файл ${DATA_FILE} повреждён (${e.message}) — начинаю с пустого списка.`);
    instances.clear();
  }
}

let saveChain = Promise.resolve();

function saveStore() {
  const snapshot = JSON.stringify({ instances: [...instances.values()] }, null, 2);
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      try {
        await fsp.writeFile(tmp, snapshot, 'utf8');
        await fsp.rename(tmp, DATA_FILE);
      } catch (e) {
        try { await fsp.unlink(tmp); } catch {}
        throw e;
      }
    });
  return saveChain;
}

// ---------- Docker ----------

async function detectDocker() {
  if (REQUESTED_MODE === 'demo') return { docker: false, gpu: false };
  const r = await execFileP('docker', ['info', '--format', '{{json .}}'], { timeout: 8000 });
  if (r.error) return { docker: false, gpu: false };
  let gpu = false;
  try {
    const info = JSON.parse(r.stdout);
    const runtimes = info.Runtimes || {};
    if (runtimes.nvidia) gpu = true;
  } catch {}
  if (!gpu) {
    const nv = await execFileP('docker', ['info', '--format', '{{json .Runtimes}}'], { timeout: 8000 });
    if (!nv.error && /nvidia/i.test(nv.stdout)) gpu = true;
  }
  if (!gpu) {
    try {
      const dri = await fsp.access('/dev/dri');
      if (dri === undefined) gpu = true;
    } catch {}
  }
  return { docker: true, gpu };
}

function containerName(user) {
  return `cloudpc-${user}`;
}

function buildRunArgs(inst, port) {
  const args = [
    'run', '-d',
    '--name', containerName(inst.user),
    '--restart', 'unless-stopped',
    '--shm-size=1g',
    '-e', 'PUID=1000',
    '-e', 'PGID=1000',
    '-e', `TZ=${TZ}`,
    '-e', `CUSTOM_USER=${inst.user}`,
    '-e', `PASSWORD=${inst.password}`,
    '-e', 'LC_ALL=ru_RU.UTF-8',
    '-v', `${path.join(VOLUMES_DIR, inst.user)}:/config`,
    '-p', `${BIND}:${port}:${WEBTOP_PORT}`,
  ];
  if (inst.plan === 'gpu') {
    if (gpuAvailable) {
      args.push('--runtime', 'nvidia', '--gpus', 'all', '--device', '/dev/nvidia-modeset');
    } else {
      args.push('--device', '/dev/dri');
    }
  }
  args.push(WEBTOP_IMAGE);
  return args;
}

async function dockerStartContainer(inst, port) {
  const args = buildRunArgs(inst, port);
  const r = await execFileP('docker', args, { timeout: DOCKER_TIMEOUT });
  if (r.error) return { ok: false, error: r.stderr || r.error.message };
  inst.containerId = r.stdout.trim() || null;
  return { ok: true };
}

async function dockerRemoveContainer(user) {
  const name = containerName(user);
  await execFileP('docker', ['rm', '-f', name], { timeout: DOCKER_TIMEOUT });
}

async function dockerState(user) {
  const r = await execFileP('docker', ['inspect', '-f', '{{.State.Running}}', containerName(user)], { timeout: 15000 });
  if (r.error) return null;
  const v = r.stdout.trim().toLowerCase();
  if (v === 'true') return 'running';
  if (v === 'false') return 'stopped';
  return null;
}

async function syncDockerStates() {
  for (const inst of instances.values()) {
    if (inst.demo) continue;
    try {
      const st = await dockerState(inst.user);
      if (st) inst.status = st;
    } catch {}
  }
  await saveStore().catch(() => {});
}

// ---------- валидация и контракт ----------

function publicInstance(inst) {
  return {
    id: inst.id,
    user: inst.user,
    pcName: inst.pcName,
    plan: inst.plan,
    cpu: inst.cpu,
    ramGb: inst.ramGb,
    os: inst.os,
    status: inst.status,
    port: inst.port,
    url: inst.url,
    containerId: inst.containerId ?? null,
    createdAt: inst.createdAt,
    demo: Boolean(inst.demo),
    password: inst.password ?? null,
  };
}

function usedPorts() {
  const set = new Set();
  for (const inst of instances.values()) {
    if (Number.isInteger(inst.port) && inst.port > 0) set.add(inst.port);
  }
  return set;
}

function findFreePort() {
  const used = usedPorts();
  for (let p = PORT_START; p <= PORT_END; p++) {
    if (!used.has(p)) return p;
  }
  return null;
}

function makeUrl(port) {
  if (mode === 'demo') return `http://${PUBLIC_HOST}:${port}`;
  return `${PUBLIC_SCHEME}://${PUBLIC_HOST}:${port}`;
}

function genPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

function parseCreateBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Тело запроса должно быть JSON-объектом' };
  }
  const rawUser = body.user;
  if (typeof rawUser !== 'string') return { error: 'Укажите имя пользователя (латиница, 2–24 символа)' };
  const user = rawUser.trim().toLowerCase();
  if (!USER_RE.test(user)) {
    return { error: 'Имя пользователя должно содержать 2–24 символа: латиница, цифры, дефис или подчёркивание, начинаться с буквы или цифры' };
  }

  let pcName = `ПК ${user}`;
  if (body.pcName !== undefined && body.pcName !== null) {
    if (typeof body.pcName !== 'string') return { error: 'Название ПК должно быть строкой' };
    const t = body.pcName.trim();
    if (t.length > 60) return { error: 'Название ПК не должно превышать 60 символов' };
    if (t) pcName = t;
  }

  let plan = 'cpu';
  if (body.plan !== undefined && body.plan !== null) {
    if (body.plan !== 'cpu' && body.plan !== 'gpu') return { error: 'План может быть только cpu или gpu' };
    plan = body.plan;
  }

  let cpu = 2;
  if (body.cpu !== undefined && body.cpu !== null) {
    const n = typeof body.cpu === 'string' && body.cpu.trim() !== '' ? Number(body.cpu) : body.cpu;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 8) {
      return { error: 'CPU должно быть целым числом от 1 до 8' };
    }
    cpu = n;
  }

  let ramGb = 4;
  if (body.ramGb !== undefined && body.ramGb !== null) {
    const n = typeof body.ramGb === 'string' && body.ramGb.trim() !== '' ? Number(body.ramGb) : body.ramGb;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 32) {
      return { error: 'Оперативная память (ramGb) должна быть целым числом от 1 до 32' };
    }
    ramGb = n;
  }

  return { value: { user, pcName, plan, cpu, ramGb } };
}

// ---------- handlers ----------

async function createInstance(req, res) {
  let body;
  try {
    body = JSON.parse((req.rawBody || '{}').trim() || '{}');
  } catch {
    return sendJson(res, 400, { error: 'Некорректный JSON в теле запроса' });
  }
  const parsed = parseCreateBody(body);
  if (parsed.error) return sendJson(res, 400, { error: parsed.error });
  const { user, pcName, plan, cpu, ramGb } = parsed.value;

  for (const inst of instances.values()) {
    if (inst.user === user) {
      return sendJson(res, 409, { error: `Пользователь «${user}» уже имеет облачный ПК` });
    }
  }
  if (instances.size >= MAX_INSTANCES) {
    return sendJson(res, 409, { error: `Достигнут лимит экземпляров (${MAX_INSTANCES})` });
  }
  if (plan === 'gpu' && mode === 'docker' && !gpuAvailable) {
    return sendJson(res, 409, { error: 'GPU недоступен на этом сервере: нужны драйверы NVIDIA или /dev/dri (Intel/AMD). Выберите план CPU.' });
  }

  const port = findFreePort();
  if (port === null) {
    return sendJson(res, 409, { error: `Нет свободных портов в диапазоне ${PORT_START}–${PORT_END}` });
  }

  const now = new Date().toISOString();
  const inst = {
    id: crypto.randomUUID(),
    user,
    pcName,
    plan,
    cpu,
    ramGb,
    os: 'Ubuntu XFCE',
    status: 'creating',
    port,
    url: makeUrl(port),
    containerId: null,
    createdAt: now,
    demo: mode === 'demo',
    password: mode === 'demo' ? null : genPassword(),
  };
  instances.set(inst.id, inst);
  await saveStore();

  if (mode === 'demo') {
    inst.status = 'running';
    await saveStore();
    return sendJson(res, 201, { instance: publicInstance(inst) });
  }

  // docker mode
  try {
    if (await dockerState(inst.user)) {
      await dockerRemoveContainer(inst.user);
    }
    const run = await dockerStartContainer(inst, port);
    if (!run.ok) {
      inst.status = 'error';
      await saveStore();
      return sendJson(res, 500, { error: `Не удалось запустить контейнер: ${run.error || 'ошибка Docker'}` });
    }
    inst.status = 'running';
    await saveStore();
    return sendJson(res, 201, { instance: publicInstance(inst) });
  } catch (e) {
    inst.status = 'error';
    await saveStore().catch(() => {});
    return sendJson(res, 500, { error: `Не удалось запустить контейнер: ${e.message}` });
  }
}

async function startInstance(res, id) {
  const inst = instances.get(id);
  if (!inst) return sendJson(res, 404, { error: 'Экземпляр не найден' });
  if (inst.status === 'running') return sendJson(res, 200, { instance: publicInstance(inst) });

  if (inst.demo || mode === 'demo') {
    inst.status = 'running';
    await saveStore();
    return sendJson(res, 200, { instance: publicInstance(inst) });
  }

  const r = await execFileP('docker', ['start', containerName(inst.user)], { timeout: DOCKER_TIMEOUT });
  if (r.error) {
    // Контейнера может не быть — пересоздаём
    if (inst.password === null) inst.password = genPassword();
    const run = await dockerStartContainer(inst, inst.port);
    if (!run.ok) {
      inst.status = 'error';
      await saveStore().catch(() => {});
      return sendJson(res, 500, { error: `Не удалось запустить контейнер: ${run.error || r.error.message}` });
    }
  }
  inst.status = 'running';
  await saveStore();
  return sendJson(res, 200, { instance: publicInstance(inst) });
}

async function stopInstance(res, id) {
  const inst = instances.get(id);
  if (!inst) return sendJson(res, 404, { error: 'Экземпляр не найден' });

  if (inst.demo || mode === 'demo') {
    inst.status = 'stopped';
    await saveStore();
    return sendJson(res, 200, { instance: publicInstance(inst) });
  }

  const r = await execFileP('docker', ['stop', containerName(inst.user)], { timeout: DOCKER_TIMEOUT });
  if (r.error && !/No such container/i.test(r.stderr || '')) {
    return sendJson(res, 500, { error: `Не удалось остановить контейнер: ${r.stderr || r.error.message}` });
  }
  inst.status = 'stopped';
  await saveStore();
  return sendJson(res, 200, { instance: publicInstance(inst) });
}

async function deleteInstance(res, id) {
  const inst = instances.get(id);
  if (!inst) return sendJson(res, 404, { error: 'Экземпляр не найден' });

  if (!inst.demo && mode === 'docker') {
    await dockerRemoveContainer(inst.user);
  }
  instances.delete(id);
  await saveStore();
  return sendJson(res, 200, { ok: true });
}

// ---------- HTTP ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json; charset=utf-8',
};

function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    ...extra,
  };
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length }));
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      total += c.length;
      if (total > MAX_BODY) {
        done = true;
        reject(Object.assign(new Error('Слишком большое тело запроса'), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

function checkAuth(req) {
  if (!ADMIN_TOKEN) return true;
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return false;
  const a = Buffer.from(m[1].trim());
  const b = Buffer.from(ADMIN_TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';

  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, mode, docker: dockerAvailable, version: VERSION });
  }

  if (!checkAuth(req)) {
    return sendJson(res, 401, { error: 'Неверный токен администратора' });
  }

  if (pathname === '/api/instances') {
    if (method === 'GET') {
      return sendJson(res, 200, {
        mode,
        gpuAvailable: mode === 'demo' ? true : gpuAvailable,
        instances: [...instances.values()].map(publicInstance),
      });
    }
    if (method === 'POST') {
      let raw;
      try {
        raw = await readBody(req);
      } catch (e) {
        return sendJson(res, e.status || 400, { error: e.status === 413 ? 'Слишком большое тело запроса (максимум 64 КБ)' : 'Не удалось прочитать тело запроса' });
      }
      req.rawBody = raw;
      return createInstance(req, res);
    }
    return sendJson(res, 405, { error: 'Метод не поддерживается' });
  }

  const m = /^\/api\/instances\/([^/]+)(?:\/(start|stop))?$/.exec(pathname);
  if (m) {
    let id;
    try { id = decodeURIComponent(m[1]); } catch { return sendJson(res, 400, { error: 'Некорректный идентификатор' }); }
    const action = m[2];
    if (!action && method === 'DELETE') return deleteInstance(res, id);
    if (action === 'start' && method === 'POST') return startInstance(res, id);
    if (action === 'stop' && method === 'POST') return stopInstance(res, id);
    return sendJson(res, 405, { error: 'Метод не поддерживается' });
  }

  return sendJson(res, 404, { error: 'Неизвестный метод API' });
}

async function handleStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Метод не поддерживается' });
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Некорректный путь');
  }
  if (rel.includes('\0')) {
    res.writeHead(400, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Некорректный путь');
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.resolve(WEB_DIR, '.' + rel);
  const webRoot = WEB_DIR.endsWith(path.sep) ? WEB_DIR : WEB_DIR + path.sep;
  if (target !== WEB_DIR && !target.startsWith(webRoot)) {
    res.writeHead(403, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Доступ запрещён');
  }
  let stat;
  try {
    stat = await fsp.stat(target);
  } catch {
    res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Не найдено');
  }
  if (!stat.isFile()) {
    res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Не найдено');
  }
  const ext = path.extname(target).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  res.writeHead(200, baseHeaders({ 'Content-Type': type, 'Content-Length': stat.size }));
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(target);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = u.pathname;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname);
    }
    return await handleStatic(req, res, pathname);
  } catch (e) {
    logErr('Ошибка обработки запроса:', e?.message || e);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
    } else {
      try { res.end(); } catch {}
    }
  }
});

// ---------- запуск и остановка ----------

let stopping = false;

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  shuttingDown = true;
  log(`Получен ${signal}, завершаю работу…`);
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref?.();
  server.close(() => {
    saveStore().catch(() => {}).finally(() => process.exit(0));
  });
  // Закрываем keep-alive соединения
  try { server.closeAllConnections?.(); } catch {}
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    logErr(`Порт ${PORT} на ${HOST} уже занят. Укажите другой порт через переменную CLOUDPC_PORT.`);
  } else {
    logErr('Ошибка сервера:', err?.message || err);
  }
  process.exit(1);
});

async function main() {
  await loadStore();
  const det = await detectDocker();
  dockerAvailable = det.docker;
  gpuAvailable = det.gpu;
  if (REQUESTED_MODE === 'demo') {
    mode = 'demo';
  } else {
    mode = det.docker ? 'docker' : 'demo';
  }
  if (mode === 'demo' && REQUESTED_MODE !== 'demo' && !dockerAvailable) {
    log('Docker недоступен — запускаюсь в demo-режиме (контейнеры не создаются).');
  }
  if (mode === 'docker') {
    await syncDockerStates();
  }
  server.listen(PORT, HOST, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
    log(`CloudPC v${VERSION} запущен: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${actualPort} (режим: ${mode})`);
  });
}

main().catch((e) => {
  logErr('Не удалось запустить сервер:', e?.message || e);
  process.exit(1);
});
