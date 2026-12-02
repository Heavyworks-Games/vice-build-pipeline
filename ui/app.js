'use strict';
/* Build Pipeline tab. Talks to backend.js through window.vice.invoke('api', method, ...args). */

(() => {
  // ---------------------------------------------------------------- helpers
  const $ = (sel) => document.querySelector(sel);

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'value') el.value = v;
        else if (k === 'checked') el.checked = !!v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const ICONS = {
    plus: '<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/>',
    gear: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
    play: '<path d="M5 3.2v9.6L12.6 8z" fill="currentColor"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor"/>',
    up: '<path d="M4 10l4-4 4 4" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    down: '<path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    copy: '<rect x="5" y="5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5" stroke="currentColor" stroke-width="1.4" fill="none"/>',
    folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.3 1.4H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.4"/>',
    more: '<circle cx="3.5" cy="8" r="1.2" fill="currentColor"/><circle cx="8" cy="8" r="1.2" fill="currentColor"/><circle cx="12.5" cy="8" r="1.2" fill="currentColor"/>',
    version: '<path d="M2.5 8.6V3.2a.7.7 0 0 1 .7-.7h5.4l5 5-6.1 6.1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="5.6" cy="5.6" r="1.1" fill="currentColor"/>',
    'unity-build': '<path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z M2.6 4.9L8 8l5.4-3.1M8 8v6.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
    'unity-test': '<path d="M6 2h4M6.6 2v4.2L3 12.6a1 1 0 0 0 .9 1.4h8.2a1 1 0 0 0 .9-1.4L9.4 6.2V2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M4.6 10h6.8" stroke="currentColor" stroke-width="1.4"/>',
    command: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 6.5L6.5 8l-2 1.5M8 10h3" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    'patch-notes': '<path d="M4 2.2h6l2.5 2.5v9.1H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 7h4.5M6 9.4h4.5M6 11.8h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
    'steam-upload': '<path d="M4.5 12.5h-.3a2.7 2.7 0 0 1-.4-5.4 4.2 4.2 0 0 1 8.2-.9 2.9 2.9 0 0 1 .3 6.3H11.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M8 13.8V8.2M5.9 10.2L8 8.1l2.1 2.1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
    discord: '<path d="M3 4.2a10 10 0 0 1 3.2-1.2l.4.8a9 9 0 0 1 2.8 0l.4-.8A10 10 0 0 1 13 4.2c1.3 2 1.8 4 1.6 6.2a10 10 0 0 1-3.1 1.6l-.7-1.1a6 6 0 0 1-5.6 0l-.7 1.1a10 10 0 0 1-3.1-1.6C1.2 8.2 1.7 6.2 3 4.2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="6" cy="8.3" r="1" fill="currentColor"/><circle cx="10" cy="8.3" r="1" fill="currentColor"/>',
    notify: '<path d="M4 11V7.3a4 4 0 0 1 8 0V11l1.2 1.3H2.8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.6 13.8a1.5 1.5 0 0 0 2.8 0" stroke="currentColor" stroke-width="1.4" fill="none"/>',
    check: '<path d="M3.5 8.3l3 3 6-6.3" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    cross: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  };
  const icon = (name) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.innerHTML = ICONS[name] || '';
    return s;
  };

  let toastTimer = null;
  function toast(msg, isError) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isError ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), isError ? 6000 : 2500);
  }

  async function api(method, ...args) {
    try {
      return await window.vice.invoke('api', method, ...args);
    } catch (err) {
      const msg = String((err && err.message) || err).replace(/^Error invoking remote method 'api': (Error: )?/, '');
      toast(msg, true);
      throw err;
    }
  }

  const fmtDur = (ms) => {
    if (ms == null) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  };
  const ago = (t) => {
    if (!t) return '';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString();
  };

  // ---------------------------------------------------------------- state
  const S = {
    data: null,
    selectedId: null,
    tab: 'steps',
    viewRun: null, // a full run (with logs) picked in History
    liveLogs: null, // full snapshot of the current run (with logs), refreshed while it runs
    selectedStep: null,
    stepPinned: false, // the user clicked a step in the track: stop following the active one
    expanded: new Set(),
    unity: { list: [], error: '' },
    steam: { list: [], error: '' },
    reviewDraft: {},
  };
  const pipeline = () => (S.data ? S.data.pipelines.find((p) => p.id === S.selectedId) || null : null);
  const features = () => (S.data ? S.data.features : {});
  const stepTypes = () => (S.data ? S.data.stepTypes : {});

  async function load() {
    S.data = await api('state');
    if (!S.selectedId || !pipeline()) S.selectedId = S.data.pipelines[0] ? S.data.pipelines[0].id : null;
    if (S.data.focusRun) await focusRun(S.data.focusRun, false);
    render();
    loadPartners();
  }

  async function loadPartners() {
    const f = features();
    const [u, st] = await Promise.all([f.unity ? api('unityProjects').catch(() => null) : null, f.steam ? api('steamGames').catch(() => null) : null]);
    S.unity = u || { list: [], error: f.unity ? '' : 'Unity module not installed' };
    S.steam = st || { list: [], error: f.steam ? '' : 'SteamPipe Uploader not installed' };
    if (S.tab === 'steps') renderContent();
  }

  // ---------------------------------------------------------------- saving (debounced)
  let saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 450);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    const p = pipeline();
    if (!p) return;
    let saved;
    try {
      saved = await api('savePipeline', p);
    } catch {
      return;
    }
    // keep the local objects (inputs are bound to them); take labels / cleaned ids from the server
    const idx = S.data.pipelines.indexOf(p);
    if (idx < 0) return;
    p.updatedAt = saved.updatedAt;
    saved.steps.forEach((s, i) => {
      if (p.steps[i]) {
        p.steps[i].label = s.label;
        p.steps[i].id = s.id;
      }
    });
    for (const el of document.querySelectorAll('[data-step-title]')) {
      const s = p.steps.find((x) => x.id === el.dataset.stepTitle);
      if (s) el.textContent = s.label;
    }
    renderSidebar();
  }

  // ---------------------------------------------------------------- render
  function render() {
    renderSidebar();
    renderMain();
  }

  function trackClassFor(p, i, s) {
    const cur = S.data.current;
    if (s.enabled === false) return 'off';
    const run = cur && cur.pipelineId === p.id && cur.status === 'running' ? cur : S.data.runs.find((r) => r.pipelineId === p.id);
    const st = run && run.steps.find((x) => x.id === s.id);
    if (st) return st.status === 'running' || st.status === 'waiting' ? 'running' : st.status === 'done' ? 'done' : st.status === 'failed' ? 'failed' : '';
    return '';
  }

  function renderSidebar() {
    const list = $('#pipeline-list');
    list.textContent = '';
    if (!S.data) return;
    for (const p of S.data.pipelines) {
      const last = S.data.runs.find((r) => r.pipelineId === p.id);
      const cur = S.data.current && S.data.current.pipelineId === p.id && S.data.current.status === 'running' ? S.data.current : null;
      const st = cur ? 'running' : last ? last.status : '';
      list.append(
        h(
          'li',
          { class: 'pl-item' + (p.id === S.selectedId ? ' active' : ''), onclick: () => select(p.id) },
          h('div', { class: 'pl-row' }, h('span', { class: 'dot ' + st, title: st || 'never run' }), h('span', { class: 'pl-name' }, p.name)),
          h('div', { class: 'pl-meta' }, h('span', { class: 'mini-track' }, p.steps.map((s, i) => h('i', { class: trackClassFor(p, i, s), title: s.label }))), h('span', null, cur ? 'running…' : last ? `${last.ctx && last.ctx.version ? 'v' + last.ctx.version + ' · ' : ''}${ago(last.startedAt)}` : p.steps.length + ' steps'))
        )
      );
    }
    const f = features();
    $('#partners').textContent = '';
    $('#partners').append(
      h('span', { class: 'chip ' + (f.unity ? 'ok' : 'missing'), title: f.unity ? `Unity ${f.versions.unity || ''}` : 'Unity module not installed: Unity steps are off' }, 'Unity'),
      h('span', { class: 'chip ' + (f.steam ? 'ok' : 'missing'), title: f.steam ? `SteamPipe Uploader ${f.versions.steam || ''}` : 'SteamPipe Uploader not installed: Steam steps are off' }, 'SteamPipe')
    );
  }

  function select(id) {
    if (S.selectedId === id) return;
    saveNow();
    S.selectedId = id;
    S.viewRun = null;
    S.selectedStep = null;
    S.stepPinned = false;
    S.expanded.clear();
    render();
  }

  const TEMPLATES = [
    { id: 'steam-release', name: 'Steam release', text: 'Version from SteamPipe, Unity build into the depot folder, patch notes from git (you review them), Steam upload, Discord post, notification.', types: ['version', 'unity-build', 'patch-notes', 'steam-upload', 'discord', 'notify'] },
    { id: 'build-test', name: 'Build & test', text: "Unity tests, then a build with the project's version, then a notification.", types: ['version', 'unity-test', 'unity-build', 'notify'] },
    { id: 'release-notes', name: 'Release notes only', text: 'Write patch notes from git and post them to Discord.', types: ['version', 'patch-notes', 'discord'] },
    { id: 'empty', name: 'Empty', text: 'Start from nothing and add the steps you need.', types: [] },
  ];

  async function createFrom(template) {
    const p = await api('createPipeline', template);
    S.data.pipelines.push(p);
    S.selectedId = p.id;
    S.tab = 'steps';
    S.expanded = new Set(p.steps.map((s) => s.id));
    render();
  }

  function newPipelineModal() {
    openModal((close) =>
      h(
        'div',
        null,
        h('h3', null, 'New pipeline'),
        h(
          'div',
          { class: 'templates' },
          TEMPLATES.map((t) =>
            h(
              'div',
              {
                class: 'template',
                onclick: () => {
                  close();
                  createFrom(t.id);
                },
              },
              h('b', null, t.name),
              h('span', { class: 'muted' }, t.text),
              h('div', { class: 'mini-track' }, t.types.map(() => h('i')))
            )
          )
        ),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: close }, 'Cancel'))
      )
    );
  }

  function renderMain() {
    const main = $('#main');
    main.textContent = '';
    const p = pipeline();
    if (!p) {
      main.append(
        h(
          'div',
          { class: 'empty' },
          h('h2', null, 'From code to players in one click'),
          h('p', { class: 'muted' }, 'A pipeline runs your release steps in order: version, Unity build, tests, patch notes from git, Steam upload, Discord post. You watch it on one card and can stop it any time.'),
          h(
            'div',
            { class: 'templates' },
            TEMPLATES.map((t) => h('div', { class: 'template', onclick: () => createFrom(t.id) }, h('b', null, t.name), h('span', { class: 'muted' }, t.text), h('div', { class: 'mini-track' }, t.types.map(() => h('i')))))
          )
        )
      );
      return;
    }
    const cur = S.data.current;
    const busy = cur && cur.status === 'running';
    const mine = busy && cur.pipelineId === p.id;
    main.append(
      h(
        'header',
        { class: 'head' },
        h('input', {
          class: 'name-input',
          type: 'text',
          value: p.name,
          maxlength: 80,
          oninput: (e) => {
            p.name = e.target.value;
            if (p.name.trim()) scheduleSave();
          },
        }),
        h('input', {
          class: 'game-input',
          type: 'text',
          placeholder: 'Game name (for messages)',
          title: '{game} in messages; Steam steps use their own game when set',
          value: p.game || '',
          oninput: (e) => {
            p.game = e.target.value;
            scheduleSave();
          },
        }),
        mine
          ? h('button', { class: 'btn danger solid', onclick: () => api('cancel') }, icon('stop'), 'Stop')
          : h('button', { class: 'btn primary', disabled: busy, title: busy ? `"${cur.pipelineName}" is running` : 'Run the pipeline', onclick: () => runPipeline(p) }, icon('play'), 'Run'),
        h('button', { class: 'btn', disabled: busy, title: 'Run with a version or notes of your own', onclick: () => runWithOptions(p) }, 'Run with…'),
        h('button', { class: 'icon-btn', title: 'Duplicate', onclick: () => duplicate(p) }, icon('copy')),
        h('button', { class: 'icon-btn danger', title: 'Delete pipeline', disabled: mine, onclick: () => remove(p) }, icon('trash'))
      ),
      h('div', { id: 'runbox-slot' }),
      h(
        'nav',
        { class: 'tabs' },
        ['steps', 'history'].map((t) =>
          h(
            'button',
            {
              class: 'tab' + (S.tab === t ? ' active' : ''),
              onclick: () => {
                S.tab = t;
                renderMain();
              },
            },
            t === 'steps' ? `Steps (${p.steps.length})` : `History (${S.data.runs.filter((r) => r.pipelineId === p.id).length})`
          )
        )
      ),
      h('div', { class: 'content', id: 'content' })
    );
    renderRunbox();
    renderContent();
  }

  // ---------------------------------------------------------------- run box (live or picked from history)
  function shownRun() {
    const p = pipeline();
    const cur = S.data.current;
    if (S.viewRun && (!cur || cur.id !== S.viewRun.id || cur.status !== 'running')) return S.viewRun;
    if (cur && p && cur.pipelineId === p.id) {
      if (cur.status === 'running') return cur;
      // a run of this pipeline that just finished stays visible until another is picked
      if (S.liveLogs && S.liveLogs.id === cur.id) return cur;
    }
    return null;
  }

  function renderRunbox() {
    const slot = $('#runbox-slot');
    if (!slot) return;
    const run = shownRun();
    slot.textContent = '';
    if (!run) return;
    const full = S.viewRun && S.viewRun.id === run.id ? S.viewRun : S.liveLogs && S.liveLogs.id === run.id ? S.liveLogs : null;
    const steps = run.steps;
    const live = run.status === 'running';
    if (!S.stepPinned || !S.selectedStep || !steps.some((s) => s.id === S.selectedStep)) {
      const pick = steps.find((s) => s.status === 'running' || s.status === 'waiting') || steps.find((s) => s.status === 'failed') || [...steps].reverse().find((s) => s.status === 'done') || steps[0];
      S.selectedStep = pick ? pick.id : null;
    }
    const nodes = [];
    steps.forEach((s, i) => {
      if (i > 0) {
        const prev = steps[i - 1];
        const cls = prev.status === 'done' && (s.status === 'running' || s.status === 'waiting') ? 'flow' : prev.status === 'done' && ['done', 'failed', 'running', 'waiting'].includes(s.status) ? 'done' : '';
        nodes.push(h('div', { class: 'link ' + cls }));
      }
      const sub = s.status === 'running' || s.status === 'waiting' ? (s.startedAt ? fmtDur(Date.now() - s.startedAt) : '') : s.status === 'done' ? s.detail || fmtDur(s.durationMs) : s.status === 'failed' ? 'failed' : s.status === 'skipped' ? 'off' : s.status === 'not-run' ? 'not run' : s.status === 'cancelled' ? 'stopped' : '';
      nodes.push(
        h(
          'div',
          {
            class: `node ${s.status}${S.selectedStep === s.id ? ' selected' : ''}`,
            title: s.error || s.detail || s.label,
            onclick: () => {
              S.selectedStep = s.id;
              S.stepPinned = true;
              renderRunbox();
            },
          },
          h('div', { class: 'ring' }, s.status === 'done' ? icon('check') : s.status === 'failed' ? icon('cross') : icon(s.type)),
          h('div', { class: 'label' }, s.label),
          h('div', { class: 'sub', dataset: s.status === 'running' || s.status === 'waiting' ? { since: String(s.startedAt || '') } : {} }, sub)
        )
      );
    });
    const by = run.origin === 'agent' ? ` · by ${run.by || 'an agent'}` : '';
    const sel = steps.find((s) => s.id === S.selectedStep);
    const logStep = full ? full.steps.find((s) => s.id === S.selectedStep) : null;
    const box = h(
      'section',
      { class: `runbox ${run.status}` },
      h(
        'div',
        { class: 'runbox-head' },
        h('span', { class: 'status-pill ' + (run.waiting && live ? 'waiting' : run.status) }, run.status === 'running' ? (run.waiting ? 'waiting for you' : 'running') : run.status),
        h('span', { class: 'runbox-title' }, `${run.ctx && run.ctx.version ? 'v' + run.ctx.version : 'Run'}`),
        h('span', { class: 'muted', dataset: live ? { since: String(run.startedAt) } : {} }, live ? fmtDur(Date.now() - run.startedAt) : `${new Date(run.startedAt).toLocaleString()} · ${fmtDur(run.durationMs)}${by}`),
        run.ctx && run.ctx.buildId ? h('span', { class: 'chip' }, `BuildID ${run.ctx.buildId}`) : null,
        h('span', { class: 'grow' }),
        run.ctx && run.ctx.outputDir ? h('button', { class: 'btn small', onclick: () => api('openPath', run.ctx.outputDir).catch(() => {}) }, icon('folder'), 'Build folder') : null,
        live ? h('button', { class: 'btn small danger', onclick: () => api('cancel') }, icon('stop'), 'Stop') : h('button', { class: 'btn small', title: 'Hide', onclick: closeRunbox }, 'Close')
      ),
      h('div', { class: 'track' }, nodes),
      run.status === 'failed' && run.error ? h('div', { class: 'run-error' }, run.error) : null,
      run.warnings && run.warnings.length ? h('div', { class: 'run-warn' }, 'Finished with warnings: ', run.warnings.join(' · ')) : null,
      run.waiting && run.waiting.kind === 'review' && live ? reviewBox(run) : null,
      sel
        ? h(
            'div',
            { class: 'console-head' },
            h('span', null, sel.label),
            sel.error ? h('span', { style: 'color:var(--danger)' }, '— ' + sel.error) : null,
            h('span', { class: 'grow' }),
            logStep && logStep.logDropped ? h('span', null, `${logStep.logDropped} earlier lines dropped`) : null,
            logStep && logStep.log && logStep.log.length ? h('button', { class: 'btn small', onclick: () => api('copy', logStep.log.join('\n')).then(() => toast('Log copied')) }, icon('copy'), 'Copy') : null
          )
        : null,
      sel ? h('pre', { class: 'console', id: 'console' }, logStep && logStep.log && logStep.log.length ? logStep.log.join('\n') : full ? (sel.status === 'pending' ? 'Not started yet.' : 'No output.') : 'Loading…') : null
    );
    slot.append(box);
    const con = $('#console');
    if (con) con.scrollTop = con.scrollHeight;
    if (!full || (live && Date.now() - lastLogFetch > 800)) fetchLogs(run.id);
    else if (live) {
      // throttled: make sure the newest lines still arrive when no further update comes (e.g. a review)
      clearTimeout(logTimer);
      logTimer = setTimeout(() => {
        const r = shownRun();
        if (r && r.id === run.id) fetchLogs(run.id);
      }, 850 - (Date.now() - lastLogFetch));
    }
  }
  let logTimer = null;

  function closeRunbox() {
    S.viewRun = null;
    S.liveLogs = null;
    renderRunbox();
    if (S.tab === 'history') renderContent();
  }

  function reviewBox(run) {
    const draft = S.reviewDraft[run.id] != null ? S.reviewDraft[run.id] : run.waiting.notes || '';
    const ta = h('textarea', {
      value: draft,
      oninput: (e) => (S.reviewDraft[run.id] = e.target.value),
    });
    return h(
      'div',
      { class: 'review' },
      h('b', null, `Patch notes for v${(run.ctx && run.ctx.version) || '?'}`),
      h('span', { class: 'muted' }, ' — edit them if you like, then continue. They go to Steam and Discord as written.'),
      ta,
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => {
              await api('review', run.id, { approve: true, notes: ta.value });
              delete S.reviewDraft[run.id];
            },
          },
          icon('check'),
          'Approve and continue'
        ),
        h('button', { class: 'btn danger', onclick: () => api('review', run.id, { approve: false }) }, 'Stop run'),
        h('span', { class: 'grow' }),
        h('span', { class: 'hint' }, 'You can also approve on the activity card.')
      )
    );
  }

  let logFetch = null;
  let logAgain = false;
  let lastLogFetch = 0;
  async function fetchLogs(runId) {
    if (logFetch) {
      logAgain = true;
      return;
    }
    lastLogFetch = Date.now();
    logFetch = api('getRun', runId).catch(() => null);
    const full = await logFetch;
    logFetch = null;
    if (full) {
      if (S.viewRun && S.viewRun.id === runId) S.viewRun = full;
      else S.liveLogs = full;
      const keepReview = document.activeElement && document.activeElement.tagName === 'TEXTAREA' && document.activeElement.closest('.review');
      if (!keepReview) renderRunbox();
    }
    if (logAgain) {
      logAgain = false;
      setTimeout(() => {
        const r = shownRun();
        if (r && r.status === 'running') fetchLogs(r.id);
      }, 600);
    }
  }

  // ---------------------------------------------------------------- content: steps / history
  function renderContent() {
    const c = $('#content');
    if (!c) return;
    c.textContent = '';
    const p = pipeline();
    if (!p) return;
    if (S.tab === 'history') return renderHistory(c, p);
    const list = h('div', { class: 'steps' });
    p.steps.forEach((s, i) => {
      if (i > 0) list.append(h('div', { class: 'connector' }));
      list.append(stepCard(p, s, i));
    });
    if (!p.steps.length) list.append(h('p', { class: 'muted' }, 'No steps yet. Add the first one:'));
    c.append(list);
    const f = features();
    c.append(
      h(
        'div',
        { class: 'add-step' },
        h('span', { class: 'muted' }, 'Add step:'),
        Object.entries(stepTypes()).map(([type, t]) => {
          const missing = (t.module === 'unity' && !f.unity) || (t.module === 'steampipe-uploader' && !f.steam);
          return h('button', { class: 'btn small', title: missing ? `Needs the ${t.module === 'unity' ? 'Unity' : 'SteamPipe Uploader'} module (Module Library)` : '', onclick: () => addStep(p, type) }, icon(type), t.title, missing ? ' *' : '');
        })
      )
    );
  }

  function addStep(p, type) {
    const t = stepTypes()[type];
    const s = { id: 's-' + Math.random().toString(36).slice(2, 10), type, enabled: true, optional: false, ...JSON.parse(JSON.stringify(t.defaults)), label: t.title };
    if (type === 'discord' && !s.template) s.template = S.data.defaultDiscord;
    p.steps.push(s);
    S.expanded.add(s.id);
    renderContent();
    saveNow();
  }

  function moveStep(p, i, d) {
    const j = i + d;
    if (j < 0 || j >= p.steps.length) return;
    [p.steps[i], p.steps[j]] = [p.steps[j], p.steps[i]];
    renderContent();
    saveNow();
  }

  function stepCard(p, s, i) {
    const t = stepTypes()[s.type] || { title: s.type };
    const f = features();
    const missing = (t.module === 'unity' && !f.unity) || (t.module === 'steampipe-uploader' && !f.steam);
    const open = S.expanded.has(s.id);
    const set = (k, v, rerender) => {
      s[k] = v;
      scheduleSave();
      if (rerender) renderContent();
    };
    const card = h(
      'div',
      { class: `step${s.enabled === false ? ' off' : ''}${missing ? ' unavailable' : ''}` },
      h(
        'div',
        {
          class: 'step-head',
          onclick: (e) => {
            if (e.target.closest('button, input, label')) return;
            if (open) S.expanded.delete(s.id);
            else S.expanded.add(s.id);
            renderContent();
          },
        },
        h('div', { class: 'step-icon t-' + s.type }, icon(s.type)),
        h(
          'div',
          { class: 'grow' },
          h('div', { class: 'step-title', dataset: { stepTitle: s.id } }, s.label || t.title),
          h('div', { class: 'step-sub' }, missing ? `Needs the ${t.module === 'unity' ? 'Unity' : 'SteamPipe Uploader'} module — install it from Vice's Module Library.` : summary(s))
        ),
        s.optional ? h('span', { class: 'chip', title: 'The run continues if this step fails' }, 'optional') : null,
        h('button', { class: 'icon-btn', title: 'Move up', disabled: i === 0, onclick: () => moveStep(p, i, -1) }, icon('up')),
        h('button', { class: 'icon-btn', title: 'Move down', disabled: i === p.steps.length - 1, onclick: () => moveStep(p, i, 1) }, icon('down')),
        h('input', { type: 'checkbox', class: 'toggle', title: s.enabled === false ? 'Off (skipped)' : 'On', checked: s.enabled !== false, onchange: (e) => set('enabled', e.target.checked, true) }),
        h(
          'button',
          {
            class: 'icon-btn danger',
            title: 'Remove step',
            onclick: () => {
              p.steps.splice(i, 1);
              renderContent();
              saveNow();
            },
          },
          icon('trash')
        )
      )
    );
    if (open) {
      const body = h('div', { class: 'step-body' });
      fieldsFor(s, set).forEach((row) => body.append(...row));
      body.append(
        h('span'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.optional, onchange: (e) => set('optional', e.target.checked, true) }), 'Continue the run if this step fails')
      );
      card.append(body);
    }
    return card;
  }

  function summary(s) {
    switch (s.type) {
      case 'version':
        return { bump: `Last version + ${s.bump}`, steam: 'Next version suggested by SteamPipe Uploader', unity: "The Unity project's version", manual: s.value ? `Always ${s.value}` : 'Entered when you run' }[s.mode] || '';
      case 'unity-build':
        return s.project ? `${s.project} · ${s.target || 'default target'}${s.development ? ' · development' : ''} → ${s.output === 'depot' ? 'Steam depot folder' : s.output === 'custom' ? s.outputDir || 'custom folder' : 'Builds/{target}/{version}'}` : 'Pick a project';
      case 'unity-test':
        return s.project ? `${s.project} · ${s.platform}` : 'Pick a project';
      case 'command':
        return s.command ? `${s.shell === 'powershell' ? 'PowerShell' : 'cmd'}: ${s.command.split('\n')[0]}` : 'Enter a command';
      case 'patch-notes':
        return `${{ 'last-run': 'Since the last run', tag: 'Since the latest tag', count: `Last ${s.count} commits` }[s.since] || ''}${s.review ? ' · you review them' : ''}`;
      case 'steam-upload':
        return s.game ? `${s.game}${s.preview ? ' · preview only' : ''} · never sets a branch live` : 'Pick a game';
      case 'discord':
        return s.webhook ? (S.data.webhooks[s.webhook] || 'Webhook set') : 'No webhook yet';
      case 'notify':
        return s.phone ? 'Desktop + phone' : 'Desktop';
      default:
        return '';
    }
  }

  // --- field builders
  const row = (label, ...control) => [h('label', { class: 'k' }, label), h('div', { class: 'field' }, ...control)];
  const full = (...control) => [h('div', { class: 'full' }, ...control)];
  const text = (s, k, set, attrs = {}) => h('input', { type: 'text', value: s[k] || '', oninput: (e) => set(k, e.target.value), ...attrs });
  const num = (s, k, set, attrs = {}) => h('input', { type: 'number', value: s[k], style: 'width:90px', oninput: (e) => set(k, Number(e.target.value)), ...attrs });
  const sel = (s, k, set, options, rerender = true) =>
    h(
      'select',
      { onchange: (e) => set(k, e.target.value, rerender) },
      options.map(([v, l]) => {
        const o = h('option', { value: v }, l);
        if (String(s[k]) === String(v)) o.selected = true;
        return o;
      })
    );
  const check = (s, k, set, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s[k], onchange: (e) => set(k, e.target.checked, true) }), label);
  const browse = (s, k, set, title) =>
    h(
      'button',
      {
        class: 'icon-btn',
        title: 'Browse…',
        onclick: async () => {
          const dir = await api('pickFolder', title, s[k] || undefined);
          if (dir) set(k, dir, true);
        },
      },
      icon('folder')
    );

  function projectSelect(s, set) {
    const list = S.unity.list || [];
    const opts = [['', list.length ? 'Pick a Unity project…' : S.unity.error || 'No Unity projects found']].concat(list.map((p) => [p.title, `${p.title}${p.exists === false ? ' (missing)' : ''}`]));
    if (s.project && !list.some((p) => p.title === s.project)) opts.push([s.project, s.project]);
    return sel(s, 'project', set, opts);
  }
  function gameSelect(s, set, key = 'game') {
    const list = S.steam.list || [];
    const opts = [['', list.length ? 'Pick a Steam game…' : S.steam.error || 'No games set up in SteamPipe Uploader']].concat(list.map((g) => [g.name, `${g.name} (${g.appId})`]));
    if (s[key] && !list.some((g) => g.name === s[key])) opts.push([s[key], s[key]]);
    return sel(s, key, set, opts);
  }
  const varsHint = (target, names) =>
    h(
      'div',
      { class: 'vars' },
      names.map((n) =>
        h(
          'code',
          {
            title: 'Insert',
            onclick: () => {
              const el = target();
              if (!el) return;
              const at = el.selectionStart != null ? el.selectionStart : el.value.length;
              el.value = el.value.slice(0, at) + `{${n}}` + el.value.slice(el.selectionEnd != null ? el.selectionEnd : at);
              el.dispatchEvent(new Event('input'));
              el.focus();
            },
          },
          `{${n}}`
        )
      )
    );

  function fieldsFor(s, set) {
    switch (s.type) {
      case 'version': {
        const rows = [row('Version comes from', sel(s, 'mode', set, [['bump', 'The last run’s version, bumped'], ['steam', 'SteamPipe Uploader’s suggestion'], ['unity', 'The Unity project’s Player Settings'], ['manual', 'A fixed version']]))];
        if (s.mode === 'bump') rows.push(row('Bump', sel(s, 'bump', set, [['patch', 'Patch (1.2.3 → 1.2.4)'], ['minor', 'Minor (1.2.3 → 1.3.0)'], ['major', 'Major (1.2.3 → 2.0.0)']], false)), row('First run starts from', text(s, 'value', set, { placeholder: 'e.g. 1.0.0 (default 0.1.0)' })));
        if (s.mode === 'steam') rows.push(row('Steam game', gameSelect(s, set)));
        if (s.mode === 'unity') rows.push(row('Unity project', projectSelect(s, set)));
        if (s.mode === 'manual') rows.push(row('Version', text(s, 'value', set, { placeholder: '1.2.3' })));
        rows.push(full(h('div', { class: 'hint' }, '“Run with…” lets you type a version for one run; it wins over this step.')));
        return rows;
      }
      case 'unity-build': {
        const proj = (S.unity.list || []).find((p) => p.title === s.project);
        const targets = [['', proj ? `Project default (${proj.defaults.target})` : 'Project default']].concat((proj ? proj.platforms : []).map((t) => [t, t]));
        if (s.target && !targets.some(([v]) => v === s.target)) targets.push([s.target, s.target]);
        const rows = [row('Unity project', projectSelect(s, set)), row('Target', sel(s, 'target', set, targets, false)), row('', check(s, 'development', set, 'Development build'))];
        rows.push(row('Output folder', sel(s, 'output', set, [['default', 'Project default (Builds/{target}/{version})'], ['depot', 'The SteamPipe depot folder of a game'], ['custom', 'A folder of my own']])));
        if (s.output === 'depot') rows.push(row('Steam game', gameSelect(s, set)), full(h('div', { class: 'hint warn' }, 'The build replaces what is in the depot folder — that is the folder SteamPipe Uploader uploads.')));
        if (s.output === 'custom') rows.push(row('Folder', text(s, 'outputDir', set, { placeholder: 'D:\\Builds\\MyGame\\{version}' }), browse(s, 'outputDir', set, 'Build output folder')));
        if (proj && !proj.helperInstalled) rows.push(full(h('div', { class: 'hint' }, 'This project doesn’t have Vice’s build helper yet: the first run asks you on the Unity card before adding it.')));
        return rows;
      }
      case 'unity-test':
        return [row('Unity project', projectSelect(s, set)), row('Tests', sel(s, 'platform', set, [['EditMode', 'Edit Mode'], ['PlayMode', 'Play Mode']], false))];
      case 'command': {
        let ta;
        return [
          row('Name', text(s, 'name', set, { placeholder: 'e.g. Zip the build' })),
          row('Shell', sel(s, 'shell', set, [['cmd', 'Command Prompt (cmd)'], ['powershell', 'PowerShell']], false)),
          full((ta = h('textarea', { rows: 3, value: s.command, placeholder: 'e.g. 7z a "D:\\Releases\\game-{version}.zip" "{outputDir}\\*"', oninput: (e) => set('command', e.target.value) }))),
          full(varsHint(() => ta, ['version', 'outputDir', 'game', 'buildId', 'project'])),
          row('Working folder', text(s, 'cwd', set, { placeholder: 'Empty = the Unity project folder' }), browse(s, 'cwd', set, 'Working folder')),
          row('Time limit (min)', num(s, 'timeoutMin', set, { min: 1, max: 1440 })),
          full(h('div', { class: 'hint' }, 'Environment: PIPELINE_VERSION, PIPELINE_OUTPUT_DIR, PIPELINE_GAME, PIPELINE_BUILD_ID, PIPELINE_PROJECT_DIR, PIPELINE_NOTES_FILE (the notes as a text file). Exit code 0 = success.')),
        ];
      }
      case 'patch-notes': {
        const rows = [
          row('Git repository', text(s, 'repo', set, { placeholder: 'Empty = the Unity project folder' }), browse(s, 'repo', set, 'Git repository folder')),
          row('Commits', sel(s, 'since', set, [['last-run', 'Since the last successful run (else the latest tag)'], ['tag', 'Since the latest git tag'], ['count', 'The last N commits']])),
        ];
        if (s.since === 'count') rows.push(row('N', num(s, 'count', set, { min: 1, max: 200 })));
        rows.push(row('', check(s, 'review', set, 'Let me review and edit them before the run goes on')));
        rows.push(row('When there are none', text(s, 'empty', set)));
        rows.push(full(h('div', { class: 'hint' }, 'feat: / fix: / perf: prefixes become “New”, “Fixes”, “Improvements”; chore/ci/refactor commits and “[skip notes]” are left out.')));
        return rows;
      }
      case 'steam-upload':
        return [row('Steam game', gameSelect(s, set)), row('', check(s, 'preview', set, 'Preview only: check the build, upload nothing')), full(h('div', { class: 'hint' }, 'Uploads the depot folders set up in SteamPipe Uploader with the version and patch notes of this run. It never sets a branch live — do that in Steamworks.'))];
      case 'discord': {
        let ta;
        const label = s.webhook ? S.data.webhooks[s.webhook] || 'Webhook set' : 'Not set';
        return [
          row(
            'Webhook',
            h('span', { class: s.webhook ? '' : 'muted' }, label),
            h('span', { class: 'grow' }),
            h('button', { class: 'btn small', onclick: () => webhookModal(s, set) }, s.webhook ? 'Change…' : 'Set URL…'),
            s.webhook ? h('button', { class: 'btn small', onclick: () => api('testWebhook', s.webhook, s.username).then(() => toast('Test message sent')) }, 'Send test') : null
          ),
          full((ta = h('textarea', { rows: 4, value: s.template, oninput: (e) => set('template', e.target.value) }))),
          full(varsHint(() => ta, ['game', 'version', 'notes', 'buildId', 'pipeline', 'date'])),
          row('Post as', text(s, 'username', set, { placeholder: "Webhook's own name" })),
          row('', check(s, 'allowMentions', set, 'Allow @mentions of users and roles (never @everyone)')),
        ];
      }
      case 'notify':
        return [row('Title', text(s, 'title', set)), row('Text', text(s, 'body', set)), row('', check(s, 'phone', set, 'Also send it to my phone (Vice webhook)'))];
      default:
        return [];
    }
  }

  function webhookModal(s, set) {
    openModal((close) => {
      const inp = h('input', { type: 'text', placeholder: 'https://discord.com/api/webhooks/…' });
      const save = async () => {
        const r = await api('setWebhook', inp.value).catch(() => null);
        if (!r) return;
        S.data.webhooks[r.ref] = r.label;
        close();
        set('webhook', r.ref, true);
        saveNow();
      };
      setTimeout(() => inp.focus(), 0);
      inp.addEventListener('keydown', (e) => e.key === 'Enter' && save());
      return h(
        'div',
        null,
        h('h3', null, 'Discord webhook'),
        h('p', { class: 'muted' }, 'In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL. It is stored encrypted (Windows DPAPI) and never shown again.'),
        inp,
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', onclick: save, disabled: !features().encryption }, 'Save'))
      );
    });
  }

  function renderHistory(c, p) {
    const runs = S.data.runs.filter((r) => r.pipelineId === p.id);
    if (!runs.length) {
      c.append(h('p', { class: 'muted' }, 'No runs yet.'));
      return;
    }
    c.append(
      h(
        'table',
        { class: 'runs' },
        h('thead', null, h('tr', null, ['', 'Version', 'Started', 'Took', 'By', 'Result'].map((x) => h('th', null, x)))),
        h(
          'tbody',
          null,
          runs.map((r) =>
            h(
              'tr',
              { class: 'clickable' + (S.viewRun && S.viewRun.id === r.id ? ' selected' : ''), onclick: () => focusRun(r.id) },
              h('td', null, h('span', { class: 'dot ' + r.status })),
              h('td', null, r.ctx && r.ctx.version ? 'v' + r.ctx.version : '—'),
              h('td', { title: new Date(r.startedAt).toLocaleString() }, ago(r.startedAt)),
              h('td', null, fmtDur(r.durationMs)),
              h('td', null, r.origin === 'agent' ? r.by || 'Agent' : 'You'),
              h('td', { class: r.status === 'failed' ? '' : 'muted' }, r.status === 'succeeded' ? (r.ctx && r.ctx.buildId ? `BuildID ${r.ctx.buildId}` : 'Done') + (r.warnings && r.warnings.length ? ' · warnings' : '') : r.error || r.status)
            )
          )
        )
      ),
      h(
        'div',
        { style: 'margin-top:12px' },
        h(
          'button',
          {
            class: 'btn small',
            onclick: async () => {
              await api('clearRuns', p.id);
              S.data.runs = S.data.runs.filter((r) => r.pipelineId !== p.id);
              S.viewRun = null;
              renderMain();
              renderSidebar();
            },
          },
          'Clear history'
        )
      )
    );
  }

  async function focusRun(id, rerender = true) {
    const full = await api('getRun', id).catch(() => null);
    if (!full) return;
    S.selectedId = full.pipelineId;
    const cur = S.data.current;
    if (cur && cur.id === id) {
      S.viewRun = null;
      S.liveLogs = full;
    } else S.viewRun = full;
    S.selectedStep = null;
    S.stepPinned = false;
    if (rerender) render();
  }

  // ---------------------------------------------------------------- actions
  async function runPipeline(p, overrides) {
    await saveNow();
    S.viewRun = null;
    S.selectedStep = null;
    S.stepPinned = false;
    const snap = await api('run', p.id, overrides || {}).catch(() => null);
    if (!snap) return;
    S.data.current = snap;
    S.liveLogs = null;
    render();
  }

  function runWithOptions(p) {
    const verStep = p.steps.find((s) => s.type === 'version' && s.enabled !== false);
    const hasNotes = p.steps.some((s) => s.type === 'patch-notes' && s.enabled !== false);
    openModal((close) => {
      const v = h('input', { type: 'text', placeholder: verStep ? 'Empty = from the Version step' : 'e.g. 1.2.3' });
      const n = h('textarea', { rows: 6, placeholder: hasNotes ? 'Empty = from git (Patch notes step)' : 'Notes for Steam / Discord' });
      return h(
        'div',
        null,
        h('h3', null, `Run “${p.name}”`),
        h('div', { class: 'grid' }, h('label', null, 'Version'), v, h('label', null, 'Patch notes'), n),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn', onclick: close }, 'Cancel'),
          h(
            'button',
            {
              class: 'btn primary',
              onclick: () => {
                close();
                runPipeline(p, { version: v.value.trim() || undefined, notes: n.value.trim() || undefined });
              },
            },
            icon('play'),
            'Run'
          )
        )
      );
    });
  }

  async function duplicate(p) {
    await saveNow();
    const d = await api('duplicatePipeline', p.id);
    S.data.pipelines.push(d);
    select(d.id);
  }

  function remove(p) {
    openModal((close) =>
      h(
        'div',
        null,
        h('h3', null, `Delete “${p.name}”?`),
        h('p', { class: 'muted' }, 'Its run history stays until you clear it. This can’t be undone.'),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn', onclick: close }, 'Cancel'),
          h(
            'button',
            {
              class: 'btn danger solid',
              onclick: async () => {
                close();
                await api('deletePipeline', p.id);
                S.data.pipelines = S.data.pipelines.filter((x) => x.id !== p.id);
                S.selectedId = S.data.pipelines[0] ? S.data.pipelines[0].id : null;
                S.viewRun = null;
                render();
              },
            },
            'Delete'
          )
        )
      )
    );
  }

  function settingsModal() {
    const s = S.data.settings;
    const sw = (k, label, hint) =>
      h(
        'label',
        { class: 'check', style: 'display:flex;margin:8px 0' },
        h('input', {
          type: 'checkbox',
          class: 'toggle',
          checked: s[k],
          onchange: async (e) => {
            S.data.settings = await api('setSettings', { [k]: e.target.checked });
          },
        }),
        h('span', null, label, hint ? h('div', { class: 'hint' }, hint) : null)
      );
    openModal((close) =>
      h(
        'div',
        null,
        h('h3', null, 'Settings'),
        sw('notifyOnFinish', 'Notify me when a run finishes or fails', 'Also when patch notes are waiting for your review.'),
        sw('notifyPhone', 'Also send it to my phone', "Uses the webhook from Vice's settings."),
        sw('showActivity', 'Show the run on an activity card'),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: close }, 'Done'))
      )
    );
  }

  function openModal(build) {
    const root = $('#modal-root');
    let back;
    const close = () => {
      back.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => e.key === 'Escape' && close();
    back = h('div', { class: 'modal-back', onmousedown: (e) => e.target === back && close() }, h('div', { class: 'modal' }, build(close)));
    root.append(back);
    document.addEventListener('keydown', onKey);
  }

  // ---------------------------------------------------------------- events from the backend
  window.vice.on('run', (snap) => {
    if (!S.data) return;
    const prev = S.data.current;
    S.data.current = snap;
    if (!prev || prev.id !== snap.id) S.liveLogs = null;
    const p = pipeline();
    if (snap.status !== 'running' && prev && prev.status === 'running') {
      // finished: refresh history + lastVersion, keep the run box on screen
      api('state').then((st) => {
        S.data.runs = st.runs;
        for (const np of st.pipelines) {
          const lp = S.data.pipelines.find((x) => x.id === np.id);
          if (lp) {
            lp.lastVersion = np.lastVersion;
            lp.lastCommit = np.lastCommit;
          }
        }
        renderSidebar();
        const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
        if (!typing) renderMain();
        else if (S.tab === 'history') renderContent();
        fetchLogs(snap.id);
      });
    }
    renderSidebar();
    if (p && snap.pipelineId === p.id) {
      if (document.activeElement && document.activeElement.closest && document.activeElement.closest('.review')) return;
      renderRunbox();
    }
    const head = document.querySelector('.head');
    if (head && p) {
      const busy = snap.status === 'running';
      const wasBusy = prev && prev.status === 'running';
      if (busy !== wasBusy) renderMain();
    }
  });
  window.vice.on('changed', () => {
    api('state').then((st) => {
      S.data.runs = st.runs;
      S.data.features = st.features;
      renderSidebar();
      if (S.tab === 'history') renderContent();
    });
  });
  window.vice.on('features', (f) => {
    if (!S.data) return;
    S.data.features = f;
    renderSidebar();
    loadPartners();
  });
  window.vice.on('focus-run', ({ id }) => focusRun(id));

  // live timers on running nodes
  setInterval(() => {
    for (const el of document.querySelectorAll('[data-since]')) {
      const t = Number(el.dataset.since);
      if (t) el.textContent = fmtDur(Date.now() - t);
    }
  }, 1000);

  // ---------------------------------------------------------------- boot
  $('#btn-new').append(icon('plus'));
  $('#btn-new').addEventListener('click', newPipelineModal);
  $('#btn-settings').append(icon('gear'));
  $('#btn-settings').addEventListener('click', () => S.data && settingsModal());
  window.addEventListener('beforeunload', () => saveNow());
  load();
})();
