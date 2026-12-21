#!/usr/bin/env node
// Самодостаточный smoke-тест LikeMIG: без внешних библиотек и без Docker.
// Запускает server.mjs в demo-режиме на свободном порту с временной папкой данных.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'server.mjs');

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.error(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function request(base, method, urlPath, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${base}${urlPath}`, opts);
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

async function waitHealth(base, child, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился с кодом ${child.exitCode}`);
    try {
      const r = await request(base, 'GET', '/api/health');
      if (r.status === 200 && r.data?.ok) return r.data;
      lastErr = new Error(`неожиданный ответ ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Сервер не ответил на /api/health за ${timeoutMs} мс: ${lastErr?.message}`);
}

async function main() {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cloudpc-smoke-'));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const dataFile = path.join(tmpDir, 'instances.json');

  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      CLOUDPC_MODE: 'demo',
      CLOUDPC_HOST: '127.0.0.1',
      CLOUDPC_PORT: String(port),
      CLOUDPC_DATA_DIR: tmpDir,
      CLOUDPC_ADMIN_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    console.log(`\n[1] Запуск сервера (порт ${port}, data=${tmpDir})`);
    const health = await waitHealth(base, child);
    check('health.ok === true', health.ok === true);
    check('health.mode === "demo"', health.mode === 'demo', `получено: ${health.mode}`);
    check('health.docker === false', health.docker === false, `получено: ${health.docker}`);
    check('health.version === "1.0.0"', health.version === '1.0.0', `получено: ${health.version}`);

    console.log('\n[2] Список изначально пуст');
    const list0 = await request(base, 'GET', '/api/instances');
    check('GET /api/instances → 200', list0.status === 200);
    check('mode === "demo"', list0.data?.mode === 'demo');
    check('gpuAvailable === true (demo)', list0.data?.gpuAvailable === true);
    check('instances пуст', Array.isArray(list0.data?.instances) && list0.data.instances.length === 0, JSON.stringify(list0.data));

    console.log('\n[3] Создание CPU-ПК');
    const created = await request(base, 'POST', '/api/instances', { user: 'ivan', pcName: 'Мой ПК', plan: 'cpu', cpu: 2, ramGb: 4 });
    check('POST → 201', created.status === 201, `статус ${created.status}: ${JSON.stringify(created.data)}`);
    const inst = created.data?.instance;
    check('instance присутствует', Boolean(inst));
    check('user === "ivan"', inst?.user === 'ivan');
    check('pcName === "Мой ПК"', inst?.pcName === 'Мой ПК');
    check('plan === "cpu"', inst?.plan === 'cpu');
    check('cpu === 2', inst?.cpu === 2);
    check('ramGb === 4', inst?.ramGb === 4);
    check('os === "Ubuntu XFCE"', inst?.os === 'Ubuntu XFCE');
    check('status === "running"', inst?.status === 'running', `получено: ${inst?.status}`);
    check('port === 3001 (первый свободный)', inst?.port === 3001, `получено: ${inst?.port}`);
    check('url === "http://localhost:3001"', inst?.url === 'http://localhost:3001', `получено: ${inst?.url}`);
    check('containerId === null', inst?.containerId === null, `получено: ${inst?.containerId}`);
    check('demo === true', inst?.demo === true);
    check('createdAt — ISO-строка', typeof inst?.createdAt === 'string' && !Number.isNaN(Date.parse(inst.createdAt)));
    check('id — строка', typeof inst?.id === 'string' && inst.id.length > 0);
    check('password === null или строка', inst?.password === null || typeof inst?.password === 'string');
    const ivanId = inst?.id;

    console.log('\n[4] Валидация и дубликаты');
    const dup = await request(base, 'POST', '/api/instances', { user: 'IVAN', pcName: 'Другой ПК', plan: 'cpu' });
    check('дубликат user (IVAN после нормализации) → 409', dup.status === 409, `статус ${dup.status}`);
    check('дубликат: есть error на русском', typeof dup.data?.error === 'string' && dup.data.error.length > 0);

    for (const bad of ['Иван Петров', 'a', '', 'ab cd', '-ivan', 'иван', 'x'.repeat(25), null, 123]) {
      const r = await request(base, 'POST', '/api/instances', { user: bad, plan: 'cpu' });
      check(`невалидный user ${JSON.stringify(bad)} → 400`, r.status === 400, `статус ${r.status}: ${JSON.stringify(r.data)}`);
    }
    const badPlan = await request(base, 'POST', '/api/instances', { user: 'petr', plan: 'ultra' });
    check('невалидный plan → 400', badPlan.status === 400, `статус ${badPlan.status}`);
    const badCpu = await request(base, 'POST', '/api/instances', { user: 'petr', cpu: 16 });
    check('cpu вне 1..8 → 400', badCpu.status === 400, `статус ${badCpu.status}`);
    const badRam = await request(base, 'POST', '/api/instances', { user: 'petr', ramGb: 0 });
    check('ramGb вне 1..32 → 400', badRam.status === 400, `статус ${badRam.status}`);
    const badJson = await request(base, 'POST', '/api/instances', '{битый json');
    check('битый JSON → 400', badJson.status === 400, `статус ${badJson.status}`);

    console.log('\n[5] Создание GPU-ПК (симуляция в demo)');
    const gpu = await request(base, 'POST', '/api/instances', { user: 'maria', pcName: 'Графика', plan: 'gpu', cpu: 4, ramGb: 8 });
    check('POST gpu → 201', gpu.status === 201, `статус ${gpu.status}: ${JSON.stringify(gpu.data)}`);
    check('plan === "gpu"', gpu.data?.instance?.plan === 'gpu');
    check('port === 3002', gpu.data?.instance?.port === 3002, `получено: ${gpu.data?.instance?.port}`);
    check('url === "http://localhost:3002"', gpu.data?.instance?.url === 'http://localhost:3002');
    const gpuId = gpu.data?.instance?.id;

    console.log('\n[6] Остановка и запуск');
    const stopped = await request(base, 'POST', `/api/instances/${ivanId}/stop`);
    check('POST stop → 200', stopped.status === 200);
    check('status === "stopped"', stopped.data?.instance?.status === 'stopped', `получено: ${stopped.data?.instance?.status}`);
    const started = await request(base, 'POST', `/api/instances/${ivanId}/start`);
    check('POST start → 200', started.status === 200);
    check('status === "running"', started.data?.instance?.status === 'running', `получено: ${started.data?.instance?.status}`);

    console.log('\n[7] Список содержит 2 экземпляра');
    const list2 = await request(base, 'GET', '/api/instances');
    check('GET /api/instances → 200', list2.status === 200);
    check('instances.length === 2', list2.data?.instances?.length === 2, `получено: ${list2.data?.instances?.length}`);
    check('оба пользователя в списке', ['ivan', 'maria'].every((u) => list2.data?.instances?.some((i) => i.user === u)));

    console.log('\n[8] Удаление и 404');
    const del = await request(base, 'DELETE', `/api/instances/${gpuId}`);
    check('DELETE → 200', del.status === 200);
    check('ok === true', del.data?.ok === true);
    const list3 = await request(base, 'GET', '/api/instances');
    check('после удаления остался 1', list3.data?.instances?.length === 1);
    check('удалённая запись исчезла', !list3.data?.instances?.some((i) => i.id === gpuId));
    for (const [method, p] of [
      ['POST', '/api/instances/nonexistent-id/start'],
      ['POST', '/api/instances/nonexistent-id/stop'],
      ['DELETE', '/api/instances/nonexistent-id'],
    ]) {
      const r = await request(base, method, p);
      check(`${method} ${p} → 404`, r.status === 404, `статус ${r.status}`);
      check('404: error на русском', typeof r.data?.error === 'string' && r.data.error.length > 0);
    }

    console.log('\n[9] Персистентность в instances.json');
    const raw = await fsp.readFile(dataFile, 'utf8');
    const disk = JSON.parse(raw);
    check('файл instances.json существует и валиден', Array.isArray(disk?.instances));
    check('в файле 1 запись', disk.instances.length === 1, `получено: ${disk.instances.length}`);
    check('сохранён ivan со статусом running', disk.instances[0]?.user === 'ivan' && disk.instances[0]?.status === 'running');
    check('сохранён demo:true', disk.instances[0]?.demo === true);

    console.log('\n[10] Статика (заголовки, если есть web/)');
    const rootRes = await fetch(`${base}/`);
    check('GET / → 200 или 404 (если web/ ещё не создан)', [200, 404].includes(rootRes.status), `статус ${rootRes.status}`);
    check('X-Content-Type-Options: nosniff', rootRes.headers.get('x-content-type-options') === 'nosniff');
    check('Referrer-Policy: same-origin', rootRes.headers.get('referrer-policy') === 'same-origin');
    const trav = await fetch(`${base}/..%2f..%2fserver.mjs`);
    check('path traversal → 403/404', [403, 404, 400].includes(trav.status), `статус ${trav.status}`);
  } finally {
    console.log('\n[11] Корректное завершение сервера');
    if (child.exitCode === null) {
      child.kill('SIGTERM');
    }
    const exited = await new Promise((resolve) => {
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve({ code: null, signal: 'TIMEOUT' }); }, 8000);
      child.on('exit', (c, s) => { clearTimeout(t); resolve({ code: c, signal: s }); });
    });
    if (process.platform === 'win32') {
      // В Windows доставка POSIX-сигналов в дочерний процесс невозможна: Node форсированно завершает его.
      // Корректность обработчика SIGTERM проверяется отдельно в шаге [12].
      check('сервер остановлен по SIGTERM', exited.code === 0 || exited.signal === 'SIGTERM', `код: ${exited.code}, сигнал: ${exited.signal}`);
    } else {
      check('сервер завершился без ошибки (код 0)', exited.code === 0, `код выхода: ${exited.code}; stderr: ${stderr.slice(0, 500)}`);
    }

    console.log('\n[12] Обработчик SIGTERM: аккуратный выход с кодом 0');
    try {
      const port2 = await getFreePort();
      const tmpDir2 = await fsp.mkdtemp(path.join(os.tmpdir(), 'cloudpc-smoke-term-'));
      const wrapper = path.join(tmpDir2, 'graceful.mjs');
      const trigger = process.platform === 'win32'
        ? "process.emit('SIGTERM')"
        : "process.kill(process.pid, 'SIGTERM')";
      const code = [
        "import { pathToFileURL } from 'node:url';",
        `await import(pathToFileURL(${JSON.stringify(SERVER)}).href);`,
        `const base = 'http://127.0.0.1:${port2}';`,
        "let up = false;",
        "for (let i = 0; i < 100; i++) {",
        "  try { const r = await fetch(base + '/api/health'); if (r.ok) { up = true; break; } } catch {}",
        "  await new Promise((r) => setTimeout(r, 100));",
        "}",
        "if (!up) { console.error('сервер не поднялся'); process.exit(3); }",
        `${trigger};`,
        "setTimeout(() => process.exit(4), 5000).unref?.();",
      ].join('\n');
      await fsp.writeFile(wrapper, code, 'utf8');
      const w = spawn(process.execPath, [wrapper], {
        cwd: ROOT,
        env: {
          ...process.env,
          CLOUDPC_MODE: 'demo',
          CLOUDPC_HOST: '127.0.0.1',
          CLOUDPC_PORT: String(port2),
          CLOUDPC_DATA_DIR: tmpDir2,
          CLOUDPC_ADMIN_TOKEN: '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let wErr = '';
      w.stderr.on('data', (d) => { wErr += d.toString(); });
      const wCode = await new Promise((resolve) => {
        const t = setTimeout(() => { try { w.kill('SIGKILL'); } catch {} resolve(null); }, 10000);
        w.on('exit', (c) => { clearTimeout(t); resolve(c); });
      });
      check('после SIGTERM сервер завершился с кодом 0', wCode === 0, `код: ${wCode}; stderr: ${wErr.slice(0, 400)}`);
      try { await fsp.rm(tmpDir2, { recursive: true, force: true }); } catch {}
    } catch (e) {
      check('после SIGTERM сервер завершился с кодом 0', false, e?.message || String(e));
    }

    try { await fsp.rm(tmpDir, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nИтог: ${passed} пройдено, ${failed} провалено`);
  if (failed > 0) {
    console.error('Проваленные проверки:\n - ' + failures.join('\n - '));
    if (stderr) console.error('stderr сервера:\n' + stderr.slice(0, 2000));
    process.exit(1);
  }
  console.log('SMOKE TEST PASSED');
  process.exit(0);
}

main().catch((e) => {
  console.error('SMOKE TEST FAILED:', e?.stack || e);
  process.exit(1);
});
