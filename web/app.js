(function () {
  'use strict';

  var LS_DEMO = 'cloudpc:demo:v1';
  var LS_SET = 'cloudpc:settings:v1';
  var DEMO_LIMIT = 10;
  var PORT_START = 3001;
  var PORT_END = 3099;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } },
    del: function (k) { try { window.localStorage.removeItem(k); } catch (e) {} }
  };

  var state = {
    mode: 'demo',
    serverMode: null,
    gpuAvailable: true,
    instances: [],
    filter: 'all',
    query: '',
    base: '',
    token: '',
    forceDemo: false,
    busy: {},
    pendingDelete: null,
    previewId: null,
    creating: false
  };
  var previewTimer = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function svgIcon(name) {
    var s = document.createElement('span');
    s.className = 'ic-wrap';
    s.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
    return s.firstChild;
  }

  function isBusy(id) { return !!state.busy[id]; }

  /* ---------- settings & storage ---------- */

  function loadSettings() {
    var s = null;
    try { s = JSON.parse(store.get(LS_SET) || 'null'); } catch (e) { s = null; }
    state.base = s && typeof s.base === 'string' ? s.base.replace(/\/+$/, '') : '';
    state.token = s && typeof s.token === 'string' ? s.token : '';
    state.forceDemo = !!(s && s.forceDemo);
  }

  function saveSettings() {
    store.set(LS_SET, JSON.stringify({ base: state.base, token: state.token, forceDemo: state.forceDemo }));
  }

  function seedDemo() {
    var now = Date.now();
    return [
      { id: 'demo-alice', user: 'alice', pcName: 'Дизайн-студия', plan: 'gpu', cpu: 4, ramGb: 8, os: 'Ubuntu XFCE', status: 'running', port: 3001, url: 'http://localhost:3001', containerId: null, createdAt: new Date(now - 172800000).toISOString(), demo: true, password: null },
      { id: 'demo-maks', user: 'maks', pcName: 'Учёба и код', plan: 'cpu', cpu: 2, ramGb: 4, os: 'Ubuntu XFCE', status: 'running', port: 3002, url: 'http://localhost:3002', containerId: null, createdAt: new Date(now - 86400000).toISOString(), demo: true, password: null },
      { id: 'demo-guest', user: 'guest', pcName: 'Песочница', plan: 'cpu', cpu: 1, ramGb: 2, os: 'Ubuntu XFCE', status: 'stopped', port: 3003, url: 'http://localhost:3003', containerId: null, createdAt: new Date(now - 18000000).toISOString(), demo: true, password: null }
    ];
  }

  function isInstance(i) {
    return !!(i && typeof i.id === 'string' && typeof i.user === 'string' && typeof i.port === 'number');
  }

  function loadDemo() {
    var raw = store.get(LS_DEMO);
    if (raw) {
      try {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length && arr.every(isInstance)) {
          state.instances = arr.map(normalizeInstance);
          return;
        }
      } catch (e) { /* ignore broken demo storage */ }
    }
    state.instances = seedDemo();
  }

  function normalizeInstance(i) {
    var copy = {};
    Object.keys(i).forEach(function (k) { copy[k] = i[k]; });
    if (copy.status === 'creating') copy.status = 'running';
    if (copy.status !== 'running' && copy.status !== 'stopped' && copy.status !== 'error') copy.status = 'stopped';
    if (!copy.plan) copy.plan = 'cpu';
    if (!copy.os) copy.os = 'Ubuntu XFCE';
    return copy;
  }

  function persistDemo() {
    var plain = state.instances.map(function (i) {
      var c = {};
      Object.keys(i).forEach(function (k) { c[k] = i[k]; });
      c.password = null;
      return c;
    });
    store.set(LS_DEMO, JSON.stringify(plain));
  }

  /* ---------- server API ---------- */

  function apiFetch(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, opts.timeout || 9000);
    return fetch(state.base + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body,
      signal: ctrl.signal,
      cache: 'no-store'
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        clearTimeout(timer);
        if (!res.ok) {
          var msg = data && data.error ? data.error : ('Сервер ответил ошибкой ' + res.status);
          var err = new Error(msg);
          err.status = res.status;
          throw err;
        }
        return data;
      });
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function tryConnect() {
    if (location.protocol === 'file:' && !state.base) return Promise.resolve(false);
    return apiFetch('/api/instances', { timeout: 3000 }).then(function (data) {
      if (!data || !Array.isArray(data.instances)) return false;
      state.mode = 'server';
      state.serverMode = data.mode === 'docker' ? 'docker' : 'demo';
      state.gpuAvailable = data.gpuAvailable !== false;
      state.instances = data.instances.filter(isInstance).map(normalizeInstance);
      return true;
    }).catch(function () { return false; });
  }

  function boot() {
    loadSettings();
    state.instances = [];
    state.mode = 'demo';
    state.serverMode = null;
    state.gpuAvailable = true;
    state.busy = {};
    var attempt = state.forceDemo ? Promise.resolve(false) : tryConnect();
    return attempt.then(function (connected) {
      if (!connected) {
        state.mode = 'demo';
        state.serverMode = null;
        state.gpuAvailable = true;
        loadDemo();
      }
      renderAll();
    });
  }

  /* ---------- mutation ---------- */

  function validateUser(raw) {
    var v = String(raw || '').trim().toLowerCase();
    if (!v) return { ok: false, msg: 'Укажите имя пользователя.' };
    if (!/^[a-z0-9][a-z0-9_-]{1,23}$/.test(v)) {
      return { ok: false, msg: 'Нужно 2–24 символа: латиница, цифры, дефис или подчёркивание. Первый символ — буква или цифра.' };
    }
    return { ok: true, value: v };
  }

  function createInstance(payload) {
    if (state.mode === 'server') {
      return apiFetch('/api/instances', { method: 'POST', body: JSON.stringify(payload) }).then(function (data) {
        if (!data || !data.instance) throw new Error('Сервер не вернул созданный ПК.');
        var inst = normalizeInstance(data.instance);
        state.instances.push(inst);
        return inst;
      });
    }
    if (state.instances.some(function (i) { return i.user === payload.user; })) {
      return Promise.reject(new Error('Пользователь @' + payload.user + ' уже есть. Выберите другое имя.'));
    }
    if (state.instances.length >= DEMO_LIMIT) {
      return Promise.reject(new Error('В демо-режиме можно создать не больше ' + DEMO_LIMIT + ' ПК. Удалите ненужный или запустите сервер.'));
    }
    var used = {};
    state.instances.forEach(function (i) { used[i.port] = true; });
    var port = PORT_START;
    while (used[port] && port <= PORT_END) port++;
    if (port > PORT_END) return Promise.reject(new Error('Свободные порты ' + PORT_START + '–' + PORT_END + ' закончились.'));
    var inst = {
      id: 'demo-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      user: payload.user,
      pcName: payload.pcName,
      plan: payload.plan,
      cpu: payload.cpu,
      ramGb: payload.ramGb,
      os: 'Ubuntu XFCE',
      status: 'running',
      port: port,
      url: 'http://localhost:' + port,
      containerId: null,
      createdAt: new Date().toISOString(),
      demo: true,
      password: null
    };
    state.instances.push(inst);
    persistDemo();
    return Promise.resolve(inst);
  }

  function toggleInstance(inst, action) {
    if (isBusy(inst.id)) return Promise.resolve();
    state.busy[inst.id] = true;
    renderGrid();
    var work;
    if (state.mode === 'server') {
      work = apiFetch('/api/instances/' + encodeURIComponent(inst.id) + '/' + action, { method: 'POST' }).then(function (data) {
        if (data && data.instance) replaceInstance(normalizeInstance(data.instance));
      });
    } else {
      inst.status = action === 'stop' ? 'stopped' : 'running';
      persistDemo();
      work = Promise.resolve();
    }
    return work.then(function () {
      toast(action === 'stop' ? 'ПК @' + inst.user + ' остановлен' : 'ПК @' + inst.user + ' запущен');
    }).catch(function (e) {
      toast(e && e.message ? e.message : 'Не удалось выполнить действие', 'error');
    }).then(function () {
      delete state.busy[inst.id];
      renderKpi();
      renderGrid();
    });
  }

  function replaceInstance(updated) {
    for (var i = 0; i < state.instances.length; i++) {
      if (state.instances[i].id === updated.id) { state.instances[i] = updated; return; }
    }
  }

  function deleteInstance(inst) {
    if (isBusy(inst.id)) return Promise.resolve();
    state.busy[inst.id] = true;
    var work;
    if (state.mode === 'server') {
      work = apiFetch('/api/instances/' + encodeURIComponent(inst.id), { method: 'DELETE' }).then(function () {
        state.instances = state.instances.filter(function (i) { return i.id !== inst.id; });
      });
    } else {
      state.instances = state.instances.filter(function (i) { return i.id !== inst.id; });
      persistDemo();
      work = Promise.resolve();
    }
    return work.then(function () {
      toast('ПК @' + inst.user + ' удалён');
    }).catch(function (e) {
      toast(e && e.message ? e.message : 'Не удалось удалить ПК', 'error');
    }).then(function () {
      delete state.busy[inst.id];
      renderAll();
    });
  }

  /* ---------- toasts & copy ---------- */

  function toast(text, kind) {
    var box = $('#toasts');
    if (!box) return;
    while (box.children.length >= 4) box.removeChild(box.firstChild);
    var t = el('div', 'toast' + (kind === 'error' ? ' error' : ''), text);
    box.appendChild(t);
    setTimeout(function () {
      t.classList.add('out');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 280);
    }, 3800);
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast(okMsg || 'Скопировано');
      }).catch(function () {
        toast('Не удалось скопировать автоматически. Адрес: ' + text, 'error');
      });
    } else {
      toast('Буфер обмена недоступен. Адрес: ' + text, 'error');
    }
  }

  /* ---------- rendering ---------- */

  function hueFor(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  function statusLabel(st) {
    if (st === 'running') return 'Работает';
    if (st === 'stopped') return 'Остановлен';
    if (st === 'creating') return 'Создаётся';
    return 'Ошибка';
  }

  function makeCard(inst) {
    var st = inst.status || 'stopped';
    var busy = isBusy(inst.id);
    var card = el('article', 'card' + (inst.plan === 'gpu' ? ' gpu' : ''));
    card.dataset.user = inst.user;
    card.dataset.id = inst.id;

    var top = el('div', 'card-top');
    var avatar = el('div', 'avatar', (inst.user || '?').charAt(0).toUpperCase());
    var hue = hueFor(inst.user || '');
    avatar.style.background = 'linear-gradient(135deg,hsl(' + hue + ' 80% 68%),hsl(' + ((hue + 48) % 360) + ' 74% 54%))';
    var who = el('div', 'who');
    who.appendChild(el('div', 'pc-name', inst.pcName || ('ПК ' + inst.user)));
    who.appendChild(el('div', 'user', '@' + inst.user));
    var badges = el('div', 'badges');
    badges.appendChild(el('span', 'plan' + (inst.plan === 'gpu' ? ' gpu' : ''), inst.plan === 'gpu' ? 'GPU' : 'CPU'));
    if (state.mode === 'server' && inst.demo) badges.appendChild(el('span', 'tag-demo', 'demo'));
    top.appendChild(avatar);
    top.appendChild(who);
    top.appendChild(badges);
    card.appendChild(top);

    var statusRow = el('div', 'status-row');
    var status = el('span', 'status');
    status.appendChild(el('i', 'dot ' + (st === 'running' ? 'running' : st === 'error' ? 'error' : 'stopped')));
    status.appendChild(el('span', 'status-text', statusLabel(st)));
    statusRow.appendChild(status);
    statusRow.appendChild(el('span', 'port', 'порт ' + inst.port));
    card.appendChild(statusRow);

    var specs = el('div', 'specs');
    specs.appendChild(el('span', 'tag', inst.os || 'Ubuntu XFCE'));
    specs.appendChild(el('span', 'tag', (inst.cpu || 2) + ' vCPU'));
    specs.appendChild(el('span', 'tag', (inst.ramGb || 4) + ' ГБ ОЗУ'));
    if (inst.plan === 'gpu') specs.appendChild(el('span', 'tag', 'видеокарта'));
    card.appendChild(specs);

    var addr = el('div', 'addr');
    addr.appendChild(svgIcon('globe'));
    addr.appendChild(el('span', '', inst.url || ('порт ' + inst.port)));
    card.appendChild(addr);

    var actions = el('div', 'card-actions');
    var openBtn = el('button', 'btn btn-primary btn-open');
    openBtn.type = 'button';
    openBtn.disabled = busy;
    openBtn.setAttribute('aria-label', 'Открыть рабочий стол @' + inst.user + ' — ' + (inst.pcName || ''));
    openBtn.appendChild(svgIcon('open'));
    openBtn.appendChild(document.createTextNode('Открыть'));
    openBtn.addEventListener('click', function () { openPreview(inst.id); });

    var toggleBtn = el('button', 'btn btn-ghost btn-toggle');
    toggleBtn.type = 'button';
    toggleBtn.disabled = busy;
    toggleBtn.setAttribute('aria-label', (st === 'running' ? 'Остановить' : 'Запустить') + ' ПК @' + inst.user);
    toggleBtn.appendChild(svgIcon(st === 'running' ? 'stop' : 'play'));
    toggleBtn.appendChild(document.createTextNode(st === 'running' ? 'Стоп' : 'Запуск'));
    toggleBtn.addEventListener('click', function () { toggleInstance(inst, st === 'running' ? 'stop' : 'start'); });

    var delBtn = el('button', 'icon-btn danger btn-del');
    delBtn.type = 'button';
    delBtn.disabled = busy;
    delBtn.title = 'Удалить ПК';
    delBtn.setAttribute('aria-label', 'Удалить ПК @' + inst.user);
    delBtn.appendChild(svgIcon('trash'));
    delBtn.addEventListener('click', function () { askDelete(inst); });

    actions.appendChild(openBtn);
    actions.appendChild(toggleBtn);
    actions.appendChild(delBtn);
    card.appendChild(actions);
    return card;
  }

  function visibleInstances() {
    var list = state.instances.slice();
    if (state.filter === 'running') list = list.filter(function (i) { return i.status === 'running'; });
    if (state.filter === 'stopped') list = list.filter(function (i) { return i.status !== 'running'; });
    if (state.filter === 'gpu') list = list.filter(function (i) { return i.plan === 'gpu'; });
    var q = state.query.trim().toLowerCase();
    if (q) {
      list = list.filter(function (i) {
        return (i.user + ' ' + (i.pcName || '') + ' ' + (i.url || '')).toLowerCase().indexOf(q) !== -1;
      });
    }
    list.sort(function (a, b) {
      var r = (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1);
      if (r !== 0) return r;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    return list;
  }

  function renderGrid() {
    var grid = $('#grid');
    if (!grid) return;
    var list = visibleInstances();
    grid.textContent = '';
    list.forEach(function (inst) { grid.appendChild(makeCard(inst)); });

    var empty = $('#empty');
    if (list.length === 0) {
      empty.hidden = false;
      if (state.instances.length === 0) {
        $('#empty-title').textContent = 'Пока нет ни одного облачного ПК';
        $('#empty-text').textContent = 'Создайте первый — он появится здесь и откроется в браузере. Это бесплатно: в демо-режиме данные хранятся только в этом браузере.';
        $('#empty-cta').hidden = false;
      } else {
        $('#empty-title').textContent = 'Ничего не найдено';
        $('#empty-text').textContent = 'Попробуйте изменить запрос или выбрать другой фильтр.';
        $('#empty-cta').hidden = true;
      }
    } else {
      empty.hidden = true;
    }
    var count = $('#count');
    if (count) count.textContent = list.length + ' из ' + state.instances.length;
  }

  function renderKpi() {
    var list = state.instances;
    var running = list.filter(function (i) { return i.status === 'running'; }).length;
    var gpu = list.filter(function (i) { return i.plan === 'gpu'; }).length;
    $('#kpi-total').textContent = String(list.length);
    $('#kpi-running').textContent = String(running);
    $('#kpi-gpu').textContent = String(gpu);
    $('#kpi-stopped').textContent = String(list.length - running);
  }

  function renderMode() {
    var badge = $('#mode-badge');
    var note = $('#mode-note');
    badge.classList.remove('demo', 'sdemo', 'docker');
    if (state.mode === 'demo') {
      badge.classList.add('demo');
      $('#mode-text').textContent = 'Демо-песочница';
      note.textContent = 'Демо-режим: ПК живут только в этом браузере, ничего не занимают на диске и никуда не отправляются. Чтобы управлять настоящими рабочими столами, запустите сервер: node server.mjs → http://localhost:8080.';
    } else if (state.serverMode === 'docker') {
      badge.classList.add('docker');
      $('#mode-text').textContent = 'Сервер · Docker';
      note.textContent = 'Сервер подключён к Docker: каждый ПК — отдельный контейнер webtop со своим портом, учётной записью и папкой файлов. Интернет доступен внутри контейнера.';
    } else {
      badge.classList.add('sdemo');
      $('#mode-text').textContent = 'Сервер · демо-режим';
      note.textContent = 'Сервер запущен без Docker: ПК создаются как симуляция. Бесплатно поднять настоящие рабочие столы можно, установив Docker на свой ПК или запустив проект в GitHub Codespaces.';
    }
  }

  function renderAll() {
    renderMode();
    renderKpi();
    syncPlanAvailability();
    renderGrid();
  }

  /* ---------- create dialog ---------- */

  function syncPlanAvailability() {
    var gpuInput = $('input[name="plan"][value="gpu"]');
    if (!gpuInput) return;
    var off = state.mode === 'server' && !state.gpuAvailable;
    gpuInput.disabled = off;
    var opt = gpuInput.closest('.plan-opt');
    if (opt) {
      opt.classList.toggle('disabled', off);
      var hint = opt.querySelector('.plan-hint');
      if (hint) hint.textContent = off ? 'Недоступно: на сервере нет GPU' : '4 vCPU · 8 ГБ · видеокарта';
    }
    if (off && gpuInput.checked) {
      var cpu = $('input[name="plan"][value="cpu-2"]');
      if (cpu) cpu.checked = true;
    }
    var note = $('#plan-note');
    if (note) {
      note.textContent = state.mode === 'server'
        ? (off ? 'На этом сервере видеокарта не обнаружена — доступны CPU-конфигурации.' : 'Сервер видит GPU: план «С видеокартой» подключит её к контейнеру.')
        : 'В демо-режиме GPU-план — симуляция. Настоящая видеокарта появляется только на сервере с GPU.';
    }
  }

  function showFieldError(input, errEl, msg) {
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    if (errEl) {
      errEl.textContent = msg || '';
      errEl.hidden = !msg;
    }
  }

  function openCreate() {
    var form = $('#create-form');
    if (!form) return;
    form.reset();
    showFieldError($('#field-user'), $('#err-user'), '');
    showFieldError($('#field-pcname'), $('#err-pcname'), '');
    var errForm = $('#err-form');
    errForm.hidden = true;
    errForm.textContent = '';
    syncPlanAvailability();
    var dlg = $('#create-dialog');
    if (!dlg.open) dlg.showModal();
    $('#field-user').focus();
  }

  /* ---------- preview dialog ---------- */

  function tickClock() {
    var node = $('#pv-clock');
    if (!node) return;
    try {
      node.textContent = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      node.textContent = '';
    }
  }

  function openPreview(id) {
    var inst = null;
    for (var i = 0; i < state.instances.length; i++) {
      if (state.instances[i].id === id) { inst = state.instances[i]; break; }
    }
    if (!inst) return;
    state.previewId = id;
    var demo = state.mode === 'demo' || !!inst.demo;
    $('#pv-title').textContent = 'Рабочий стол · ' + (inst.pcName || ('ПК ' + inst.user));
    $('#pv-sub').textContent = '@' + inst.user + ' · ' + (inst.os || 'Ubuntu XFCE') + ' · ' + (inst.plan === 'gpu' ? 'GPU' : 'CPU') + ' · ' + (inst.cpu || 2) + ' vCPU · ' + (inst.ramGb || 4) + ' ГБ ОЗУ';
    $('#pv-user').textContent = '@' + inst.user;
    $('#pv-specs').textContent = (inst.os || 'Ubuntu XFCE') + ' · ' + (inst.cpu || 2) + ' vCPU · ' + (inst.ramGb || 4) + ' ГБ ОЗУ · ' + (inst.plan === 'gpu' ? 'GPU' : 'CPU');
    $('#pv-url').textContent = inst.url || ('порт ' + inst.port);
    $('#pv-login').textContent = inst.user;
    var passRow = $('#pv-pass-row');
    if (inst.password) {
      $('#pv-pass').textContent = inst.password;
      passRow.hidden = false;
    } else {
      passRow.hidden = true;
    }
    var link = $('#pv-link');
    var off = $('#pv-link-off');
    if (demo) {
      link.hidden = true;
      link.setAttribute('href', '#');
      off.hidden = false;
      $('#pv-note').textContent = 'Это предпросмотр интерфейса. Настоящий рабочий стол появится после запуска сервера с Docker (бесплатно — на своём ПК или в GitHub Codespaces).';
    } else {
      link.href = inst.url || '#';
      link.hidden = false;
      off.hidden = true;
      $('#pv-note').textContent = inst.status === 'running'
        ? 'Рабочий стол откроется по ссылке в новой вкладке. Для входа используйте логин и пароль выше.'
        : 'ПК остановлен: сначала нажмите «Запуск» в карточке, затем открывайте рабочий стол.';
    }
    tickClock();
    if (previewTimer) clearInterval(previewTimer);
    previewTimer = setInterval(tickClock, 20000);
    var dlg = $('#preview-dialog');
    if (!dlg.open) dlg.showModal();
  }

  /* ---------- delete & settings dialogs ---------- */

  function askDelete(inst) {
    state.pendingDelete = inst.id;
    $('#del-name').textContent = (inst.pcName || ('ПК ' + inst.user)) + ' (@' + inst.user + ')';
    $('#del-sub').textContent = 'Освободятся порт ' + inst.port + ' и имя @' + inst.user + '.';
    var dlg = $('#delete-dialog');
    if (!dlg.open) dlg.showModal();
    $('#btn-cancel-delete').focus();
  }

  function openSettings() {
    $('#set-base').value = state.base;
    $('#set-token').value = state.token;
    $('#set-force-demo').checked = state.forceDemo;
    var err = $('#err-settings');
    err.hidden = true;
    err.textContent = '';
    var dlg = $('#settings-dialog');
    if (!dlg.open) dlg.showModal();
    $('#set-base').focus();
  }

  function closeDialog(dlg) {
    if (dlg && dlg.open) dlg.close();
  }

  /* ---------- events & init ---------- */

  function bindEvents() {
    var brand = $('.brand');
    if (brand) brand.addEventListener('click', function (ev) { ev.preventDefault(); window.scrollTo(0, 0); });

    $('#btn-new').addEventListener('click', openCreate);
    $('#empty-cta').addEventListener('click', openCreate);
    $('#btn-settings').addEventListener('click', openSettings);

    $('#search').addEventListener('input', function () {
      state.query = this.value || '';
      renderGrid();
    });

    $$('.chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.filter = chip.getAttribute('data-filter') || 'all';
        $$('.chip').forEach(function (c) { c.setAttribute('aria-pressed', c === chip ? 'true' : 'false'); });
        renderGrid();
      });
    });

    $('#field-user').addEventListener('input', function () {
      if (this.getAttribute('aria-invalid') === 'true') showFieldError(this, $('#err-user'), '');
      $('#err-form').hidden = true;
    });
    $('#field-pcname').addEventListener('input', function () {
      if ($('#err-pcname').hidden === false) showFieldError(this, $('#err-pcname'), '');
    });

    $('#create-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (state.creating) return;
      var userInput = $('#field-user');
      var pcInput = $('#field-pcname');
      var res = validateUser(userInput.value);
      showFieldError(userInput, $('#err-user'), res.ok ? '' : res.msg);
      if (!res.ok) {
        $('#err-form').hidden = true;
        userInput.focus();
        return;
      }
      var pcName = pcInput.value.trim();
      if (pcName.length > 60) {
        showFieldError(pcInput, $('#err-pcname'), 'Название ПК — не длиннее 60 символов.');
        pcInput.focus();
        return;
      }
      showFieldError(pcInput, $('#err-pcname'), '');
      var picked = $('input[name="plan"]:checked');
      var rawPlan = picked ? picked.value : 'cpu-2';
      var payload = {
        user: res.value,
        pcName: pcName || ('ПК ' + res.value),
        plan: rawPlan === 'gpu' ? 'gpu' : 'cpu',
        cpu: Number(picked && picked.dataset.cpu) || 2,
        ramGb: Number(picked && picked.dataset.ram) || 4
      };
      var errForm = $('#err-form');
      errForm.hidden = true;
      errForm.textContent = '';
      state.creating = true;
      var btn = $('#btn-create');
      var oldLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Создаём…';
      createInstance(payload).then(function (inst) {
        closeDialog($('#create-dialog'));
        toast('ПК @' + inst.user + ' создан');
        renderAll();
      }).catch(function (e) {
        var msg = e && e.message ? e.message : 'Не удалось создать ПК';
        errForm.textContent = msg;
        errForm.hidden = false;
        if (e && e.status === 409) showFieldError(userInput, $('#err-user'), msg);
      }).then(function () {
        state.creating = false;
        btn.disabled = false;
        btn.textContent = oldLabel;
      });
    });

    $('#btn-cancel-delete').addEventListener('click', function () { closeDialog($('#delete-dialog')); });
    $('#btn-confirm-delete').addEventListener('click', function () {
      var inst = null;
      for (var i = 0; i < state.instances.length; i++) {
        if (state.instances[i].id === state.pendingDelete) { inst = state.instances[i]; break; }
      }
      closeDialog($('#delete-dialog'));
      state.pendingDelete = null;
      if (inst) deleteInstance(inst);
    });

    $('#pv-copy-url').addEventListener('click', function () {
      copyText($('#pv-url').textContent, 'Адрес рабочего стола скопирован');
    });

    $('#btn-save-settings').addEventListener('click', function () {
      var base = $('#set-base').value.trim().replace(/\/+$/, '');
      var err = $('#err-settings');
      if (base && !/^https?:\/\//i.test(base)) {
        err.textContent = 'Адрес сервера должен начинаться с http:// или https://';
        err.hidden = false;
        return;
      }
      err.hidden = true;
      state.base = base;
      state.token = $('#set-token').value.trim();
      state.forceDemo = $('#set-force-demo').checked;
      saveSettings();
      closeDialog($('#settings-dialog'));
      toast('Подключаемся…');
      boot().then(function () {
        if (state.mode === 'demo') toast('Сервер не найден — открыт демо-режим', 'error');
        else toast('Сервер найден: ' + (state.serverMode === 'docker' ? 'Docker подключён' : 'демо-режим сервера'));
      });
    });

    $('#btn-reset-demo').addEventListener('click', function () {
      store.del(LS_DEMO);
      if (state.mode === 'server') {
        toast('Демо-данные браузера сброшены. Записи сервера не затронуты');
      } else {
        state.instances = seedDemo();
        persistDemo();
        renderAll();
        toast('Демо-данные сброшены');
      }
    });

    $$('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () {
        var dlg = b.closest('dialog');
        if (dlg) closeDialog(dlg);
      });
    });

    $$('dialog').forEach(function (dlg) {
      dlg.addEventListener('click', function (ev) {
        if (ev.target === dlg) closeDialog(dlg);
      });
      dlg.addEventListener('close', function () {
        if (dlg.id === 'preview-dialog') {
          if (previewTimer) { clearInterval(previewTimer); previewTimer = null; }
          state.previewId = null;
        }
        if (dlg.id === 'delete-dialog') state.pendingDelete = null;
      });
    });
  }

  bindEvents();
  boot();
})();
