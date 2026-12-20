/* dsh-memory-tracks 本地工作台前端：全部数据用 textContent 渲染，不拼 HTML。 */
(function () {
  'use strict';

  // ── 页面与小类定义（名称由用户定死，不改名） ─────────────
  const PAGES = {
    overview: {
      title: '总览', sub: '插件状态、记忆结构与最近整理结果',
      tabs: [{ id: 'home', label: '状态与轨道' }],
    },
    modules: {
      title: '功能开关', sub: '一张大卡管理所有自选模块的启停',
      tabs: [
        { id: 'advanced', label: '进阶整理', count: 7 },
        { id: 'personal', label: '个人记录', count: 10 },
        { id: 'experimental', label: '实验功能', count: 4 },
      ],
    },
    memory: {
      title: '记忆库', sub: '原话永不改写；事实只展示当前有效内容',
      tabs: [
        { id: 'raw', label: '原话时间线' },
        { id: 'facts', label: '事实' },
        { id: 'graph', label: '关系图' },
      ],
    },
    organize: {
      title: '自动整理', sub: '只读查看运行状态与整理日志，无需人工处理队列',
      tabs: [
        { id: 'status', label: '运行状态' },
        { id: 'logs', label: '整理日志' },
      ],
    },
    data: {
      title: '数据与备份', sub: '存储位置、备份恢复、导入导出与索引状态',
      tabs: [
        { id: 'storage', label: '存储位置' },
        { id: 'backup', label: '备份恢复' },
        { id: 'io', label: '导入导出' },
        { id: 'index', label: '索引状态' },
      ],
    },
  };

  const state = {
    page: 'overview',
    sub: {},
    seq: 0,
    meta: null,
  };
  for (const k of Object.keys(PAGES)) state.sub[k] = PAGES[k].tabs[0].id;

  const $ = (id) => document.getElementById(id);
  const content = $('content');
  const subtabs = $('subtabs');
  const navCards = $('navCards');

  // ── DOM 工具：只用 createElement / textContent ────────────
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = String(v);
        else if (k === 'text') node.textContent = String(v);
        else if (k === 'on') for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        else if (k === 'dataset') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
        else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
        else if (k === 'disabled' || k === 'checked' || k === 'selected' || k === 'hidden' || k === 'open') node[k] = !!v;
        else if (k === 'value') node.value = v;
        else node.setAttribute(k, String(v));
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === undefined || kid === null || kid === false) continue;
      node.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return node;
  }
  const svgEl = (tag, attrs, ...kids) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) { if (v !== undefined && v !== null) node.setAttribute(k, String(v)); }
    for (const kid of kids.flat(Infinity)) {
      if (kid === undefined || kid === null) continue;
      node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    }
    return node;
  };
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function fmtTime(ms) {
    if (!ms) return '—';
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return String(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
  function toast(msg, bad) {
    const t = $('toast');
    t.textContent = String(msg);
    t.className = 'toast' + (bad ? ' bad' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 3200);
  }
  function loadingBox(text) { return el('div', { class: 'loading' }, text || '加载中…'); }
  function emptyBox(title, desc) { return el('div', { class: 'empty' }, el('strong', null, title), desc || ''); }
  function errorBox(msg) { return el('div', { class: 'error-box', role: 'alert' }, `出错了：${msg}`); }

  // ── API ──────────────────────────────────────────────────
  async function apiGet(path) {
    const r = await fetch('/api/wb/' + path, { headers: { accept: 'application/json' }, cache: 'no-store' });
    let j = null;
    try { j = await r.json(); } catch { throw new Error(`服务返回异常（HTTP ${r.status}）`); }
    if (!j || j.ok !== true) throw new Error((j && j.error) || `请求失败（HTTP ${r.status}）`);
    return j;
  }
  async function apiPost(path, body) {
    const r = await fetch('/api/wb/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-wb-request': '1', accept: 'application/json' },
      body: JSON.stringify(body || {}),
    });
    let j = null;
    try { j = await r.json(); } catch { throw new Error(`服务返回异常（HTTP ${r.status}）`); }
    if (!j) throw new Error(`请求失败（HTTP ${r.status}）`);
    return j;
  }

  // ── 导航 ─────────────────────────────────────────────────
  function setPage(page, focus) {
    if (!PAGES[page]) return;
    state.page = page;
    for (const b of navCards.querySelectorAll('.nav-card')) {
      const on = b.dataset.page === page;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    const p = PAGES[page];
    $('pageTitle').textContent = p.title;
    $('pageSub').textContent = p.sub;
    renderSubtabs();
    renderPage();
  }
  function setSub(id) {
    const p = PAGES[state.page];
    if (!p.tabs.some((t) => t.id === id)) return;
    state.sub[state.page] = id;
    renderSubtabs();
    renderPage();
  }
  function renderSubtabs() {
    const p = PAGES[state.page];
    clear(subtabs);
    for (const t of p.tabs) {
      const on = state.sub[state.page] === t.id;
      const btn = el('button', {
        class: 'tab', role: 'tab', type: 'button',
        'aria-selected': on ? 'true' : 'false',
        tabindex: on ? '0' : '-1',
        dataset: { sub: t.id },
        on: { click: () => setSub(t.id) },
      }, t.label, t.count ? el('span', { class: 'count' }, `· ${t.count}`) : null);
      subtabs.appendChild(btn);
    }
  }
  // 键盘：左侧导航上下键；小类标签左右键 + Home/End
  navCards.addEventListener('keydown', (e) => {
    const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const ids = Object.keys(PAGES);
    let i = ids.indexOf(state.page);
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') i = (i - 1 + ids.length) % ids.length;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') i = (i + 1) % ids.length;
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = ids.length - 1;
    setPage(ids[i], true);
  });
  subtabs.addEventListener('keydown', (e) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const p = PAGES[state.page];
    const ids = p.tabs.map((t) => t.id);
    let i = ids.indexOf(state.sub[state.page]);
    if (e.key === 'ArrowLeft') i = (i - 1 + ids.length) % ids.length;
    else if (e.key === 'ArrowRight') i = (i + 1) % ids.length;
    else if (e.key === 'Home') i = 0;
    else i = ids.length - 1;
    setSub(ids[i]);
    const btn = subtabs.querySelector(`[data-sub="${ids[i]}"]`);
    if (btn) btn.focus();
  });
  $('btnRefresh').addEventListener('click', () => renderPage(true));
  // 左侧五张大卡：点击切换页面（真实浏览器验收发现此前只绑了键盘事件，点击无响应）。
  navCards.addEventListener('click', (e) => {
    const card = e.target && e.target.closest ? e.target.closest('.nav-card') : null;
    if (!card) return;
    const page = card.dataset.page;
    if (page && page !== state.page) setPage(page);
  });

  // ── 页面渲染入口 ─────────────────────────────────────────
  function renderPage(force) {
    const seq = ++state.seq;
    const page = state.page;
    const sub = state.sub[page];
    clear(content);
    content.appendChild(loadingBox());
    const guard = (fn) => {
      Promise.resolve().then(fn).catch((e) => {
        if (seq !== state.seq) return;
        clear(content);
        content.appendChild(errorBox(String((e && e.message) || e)));
      });
    };
    if (page === 'overview') guard(() => renderOverview(seq));
    else if (page === 'modules') guard(() => renderModules(seq, sub));
    else if (page === 'memory') guard(() => renderMemory(seq, sub));
    else if (page === 'organize') guard(() => renderOrganize(seq, sub));
    else if (page === 'data') guard(() => renderData(seq, sub));
  }
  const alive = (seq) => seq === state.seq;
  function swap(seq, ...nodes) {
    if (!alive(seq)) return;
    clear(content);
    for (const n of nodes.flat(Infinity)) if (n) content.appendChild(n);
  }

  // ══════════════════════════════════════════════════════════
  // 总览
  // ══════════════════════════════════════════════════════════
  async function renderOverview(seq) {
    const [ov, graph] = await Promise.all([
      apiGet('overview'),
      apiGet('graph?facts=28').catch(() => null),
    ]);
    if (!alive(seq)) return;
    const nodes = [];

    // 状态卡
    const st = ov.plugin || {};
    const statusCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '插件状态', el('span', { class: 'hint' }, '来自插件自身诊断')),
      el('dl', { class: 'kv' },
        el('dt', null, '插件'), el('dd', null, st.name || 'dsh-memory-tracks'),
        el('dt', null, '版本'), el('dd', null,
          `${st.version || '?'} `,
          el('span', { class: 'badge warn' }, st.releaseStatus || '未发布'),
        ),
        el('dt', null, '档位'), el('dd', null,
          `${ov.edition === 'core' ? 'core（大众核心预设）' : 'full（全功能兼容预设）'} · 可用工具 ${ov.toolCount} 个（核心 ${ov.coreCount} + 自选 ${ov.moduleEnabled}/${ov.moduleTotal}）`,
          el('div', { class: 'muted' }, '档位只是自选模块的默认预设；实际可用功能以「功能开关」页的用户选择为准。'),
        ),
        el('dt', null, '运行状态'), el('dd', null,
          ov.dirWritable
            ? el('span', { class: 'badge ok' }, '正常')
            : el('span', { class: 'badge bad' }, `数据目录不可写：${ov.dirError || '未知'}`),
        ),
        el('dt', null, '数据目录'), el('dd', { class: 'mono break' }, ov.dirWritable ? '可写' : '不可写'),
        el('dt', null, '语义模式'), el('dd', null,
          el('span', { class: `badge ${ov.semantic.state === 'on' ? 'ok' : ov.semantic.state === 'literal' ? 'warn' : 'muted'}` }, ov.semantic.label || ov.semantic.state),
          ' ', ov.semantic.text || '',
        ),
        el('dt', null, '本地网页'), el('dd', null, (ov.web && ov.web.text) || '—'),
        el('dt', null, '自动整理'), el('dd', null,
          ov.organizeLast
            ? `最近：${kindLabel(ov.organizeLast.kind)} · ${fmtTime(ov.organizeLast.at)} · ${ov.organizeLast.note || ''}`
            : '暂无真实整理记录',
        ),
      ),
    );
    nodes.push(statusCard);

    // 关键计数
    const s = ov.structure || {};
    const statCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '关键计数'),
      el('div', { class: 'grid cols-4' },
        statBox(ov.rawCount, '原话（条）'),
        statBox(ov.live, '有效事实（条）'),
        statBox(s.rules || 0, '规律'),
        statBox(s.exps || 0, '经验'),
        statBox(s.diaryDays || 0, '日记（天）'),
        statBox(s.letters || 0, '信（封）'),
        statBox(s.marks || 0, '里程碑'),
        statBox(ov.rawDays, '原文天数'),
      ),
    );
    nodes.push(statCard);

    // 记忆结构速览
    const layerText = Object.entries(s.byLayer || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || '暂无';
    const structCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '记忆结构速览', el('span', { class: 'hint' }, '原话 → 事实/决定/教训 → 规律/经验；另有日记/信/里程碑')),
      el('div', { class: 'track-chain' },
        el('div', { class: 'row' },
          chainChip('原话', s.raw || 0, '来自 raw/ 与 archive/，永不改写'),
          arrow(),
          chainChip('事实 · 决定 · 教训', s.facts || 0, layerText),
          arrow(),
          chainChip('规律 · 经验', (s.rules || 0) + (s.exps || 0), `规律 ${s.rules || 0} · 原则 ${s.principles || 0} · 方法卡 ${s.cards || 0} · 经验 ${s.exps || 0}`),
          arrow(),
          chainChip('日记 · 信 · 里程碑', (s.diaryDays || 0) + (s.letters || 0) + (s.marks || 0), `日记 ${s.diaryDays || 0} 天 · 信 ${s.letters || 0} 封 · 里程碑 ${s.marks || 0}`),
        ),
      ),
    );
    nodes.push(structCard);

    // 记忆轨道 / 关系可视化
    if (graph && graph.nodes && graph.nodes.length) {
      nodes.push(renderTrackCard(graph, ov));
    } else {
      nodes.push(el('div', { class: 'card' }, el('h2', { class: 'card-title' }, '记忆轨道'), emptyBox('暂无关系数据', '记下事实并带 ref 后，这里会画出 原话 → 事实 的关系图。')));
    }

    // 最近有效事实
    const recent = ov.recentFacts || [];
    nodes.push(el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '最近有效事实', el('span', { class: 'hint' }, '只展示当前有效、非私密内容')),
      recent.length
        ? el('div', { class: 'list' }, recent.map((f) => el('div', { class: 'mini', style: { padding: '8px 10px', borderRadius: '8px', background: 'var(--panel-2)', border: '1px solid var(--line)', marginBottom: '6px' } },
          el('span', { class: `layer-tag ${f.layer}` }, f.layer), ' ',
          el('span', { class: 'fact-text' }, f.text),
          el('div', { class: 'ref-line' }, `${fmtTime(f.at)}${f.ref ? ` · 出处 ${f.ref}` : ' · 无出处'}`),
        )))
        : emptyBox('还没有事实', '和模型说「记住：……」后，mem_note 会把事实记在这里。'),
    ));

    swap(seq, nodes);
  }
  function statBox(num, lbl) {
    return el('div', { class: 'stat' }, el('div', { class: 'num' }, String(num ?? 0)), el('div', { class: 'lbl' }, lbl));
  }
  function arrow() { return el('span', { class: 'muted', 'aria-hidden': 'true' }, '→'); }
  function chainChip(title, num, sub) {
    return el('div', { class: 'stat', style: { flex: '1 1 150px' } },
      el('div', { class: 'lbl' }, title),
      el('div', { class: 'num' }, String(num)),
      el('div', { class: 'lbl' }, sub || ''),
    );
  }
  function kindLabel(k) {
    return { merge: '合并去重', reflect: '反思报告', commit: '提交取代', distill: '自动归纳' }[k] || String(k || '整理');
  }

  // 关系轨道图：四列布局，点击节点高亮关联链
  function renderTrackCard(graph, ov) {
    const rawNodes = graph.nodes.filter((n) => n.type === 'raw');
    const factNodes = graph.nodes.filter((n) => n.type === 'fact');
    const struct = graph.counts || {};
    const colX = [24, 340, 656];
    const colW = 264;
    const nodeH = 34;
    const gapY = 10;
    const pos = new Map();
    const cols = [rawNodes, factNodes];
    let maxY = 0;
    cols.forEach((col, ci) => {
      col.forEach((n, i) => {
        const y = 58 + i * (nodeH + gapY);
        pos.set(n.id, { x: colX[ci], y, w: colW, h: nodeH });
        if (y + nodeH > maxY) maxY = y + nodeH;
      });
    });
    // 第三列：结构节点（汇总）
    const structItems = [
      { id: 'struct:rules', label: `规律 · ${struct.rules || 0}`, sub: `原则 ${struct.principles || 0}` },
      { id: 'struct:exp', label: `经验 · ${struct.exps || 0}`, sub: '经验库' },
      { id: 'struct:cards', label: `方法卡 · ${struct.cards || 0}`, sub: '方法卡' },
      { id: 'struct:diary', label: `日记 · ${struct.diaryDays || 0} 天`, sub: '日记' },
      { id: 'struct:letters', label: `信 · ${struct.letters || 0} 封`, sub: '信件抽屉' },
      { id: 'struct:marks', label: `里程碑 · ${struct.marks || 0}`, sub: '永不衰减' },
    ];
    structItems.forEach((it, i) => {
      const y = 58 + i * (nodeH + gapY);
      pos.set(it.id, { x: colX[2], y, w: colW, h: nodeH });
      if (y + nodeH > maxY) maxY = y + nodeH;
    });
    const W = 944;
    const H = Math.max(240, maxY + 24);
    const svg = svgEl('svg', { class: 'track-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '记忆轨道关系图' });

    // 列标题
    const heads = ['原话（被引用的）', '事实 / 决定 / 教训（有效）', '规律 / 经验 / 个人记录'];
    heads.forEach((h, i) => {
      svg.appendChild(svgEl('text', { x: colX[i] + 4, y: 26, 'font-size': 13, 'font-weight': 700, fill: '#4a5a50' }, h));
    });
    // 边
    const edgeEls = [];
    const edges = graph.edges || [];
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const ax = a.x, ay = a.y + a.h / 2;
      const bx = b.x + b.w, by = b.y + b.h / 2;
      const d = e.from.startsWith('fact:') && e.to.startsWith('fact:')
        ? `M ${ax + a.w} ${ay} C ${ax + a.w + 30} ${ay}, ${bx - 30} ${by}, ${bx} ${by}`
        : `M ${bx} ${by} C ${(bx + ax) / 2} ${by}, ${(bx + ax) / 2} ${ay}, ${ax} ${ay}`;
      const p = svgEl('path', { class: 'edge', d, 'data-from': e.from, 'data-to': e.to, 'data-kind': e.kind });
      edgeEls.push({ el: p, from: e.from, to: e.to, kind: e.kind });
      svg.appendChild(p);
    }
    // 节点
    const nodeEls = [];
    const fillOf = (type, n) => {
      if (type === 'raw') return '#e4eef7';
      if (type === 'fact') return n.layer === 'L1' ? '#fbf1dc' : n.layer === 'L3' ? '#e3f1e9' : '#eef1ee';
      return '#f3f0f9';
    };
    const strokeOf = (type, n) => {
      if (type === 'raw') return '#b9d2e8';
      if (type === 'fact') return n.layer === 'L1' ? '#e6c98a' : n.layer === 'L3' ? '#b5dcc5' : '#c6cfc6';
      return '#d6cbe8';
    };
    function addNodeEl(n, x, y, w, h, label, sub, type) {
      const g = svgEl('g', { class: 'node', 'data-id': n.id, tabindex: '0', role: 'button', 'aria-label': `${label} ${sub}` });
      g.appendChild(svgEl('rect', { x, y, width: w, height: h, rx: 8, fill: fillOf(type, n), stroke: strokeOf(type, n), 'stroke-width': 1.2 }));
      const t1 = svgEl('text', { x: x + 10, y: y + 15, 'font-size': 12, 'font-weight': 600, fill: '#1f2a24' }, label.length > 26 ? label.slice(0, 26) + '…' : label);
      const t2 = svgEl('text', { x: x + 10, y: y + 28, 'font-size': 10, fill: '#7b8a80' }, sub.length > 34 ? sub.slice(0, 34) + '…' : sub);
      g.appendChild(t1); g.appendChild(t2);
      svg.appendChild(g);
      nodeEls.push({ el: g, id: n.id });
      return g;
    }
    for (const n of rawNodes) { const p = pos.get(n.id); addNodeEl(n, p.x, p.y, p.w, p.h, n.label || '(空)', `${n.who || ''} · ${fmtTime(n.at)}`, 'raw'); }
    for (const n of factNodes) { const p = pos.get(n.id); addNodeEl(n, p.x, p.y, p.w, p.h, n.label || '(空)', `${n.layer || 'L2'} · ${fmtTime(n.at)}${n.hasRef ? ' · 有出处' : ''}`, 'fact'); }
    for (const it of structItems) { const p = pos.get(it.id); addNodeEl({ id: it.id }, p.x, p.y, p.w, p.h, it.label, it.sub, 'struct'); }

    const chainBox = el('div', { class: 'chain-box' }, '点击任意节点，高亮它的关联链。');
    let selected = null;
    function highlight(id) {
      if (selected === id) { id = null; }
      selected = id;
      if (!id) {
        svg.classList.remove('dimmed');
        for (const e of edgeEls) e.el.classList.remove('hl');
        for (const n of nodeEls) n.el.classList.remove('hl');
        chainBox.textContent = '点击任意节点，高亮它的关联链。';
        return;
      }
      const linked = new Set([id]);
      const lines = [];
      const relEdges = edgeEls.filter((e) => e.from === id || e.to === id);
      for (const e of relEdges) {
        linked.add(e.from); linked.add(e.to);
        const other = e.from === id ? e.to : e.from;
        const on = graph.nodes.find((n) => n.id === other);
        const me = graph.nodes.find((n) => n.id === id);
        const kindText = e.kind === 'ref' ? '出处引用' : e.kind === 'supersedes' ? '取代' : e.kind;
        const a = on ? (on.label || other) : other.replace(/^struct:/, '');
        const b = me ? (me.label || id) : id.replace(/^struct:/, '');
        lines.push(e.kind === 'ref' ? `原话「${a}」→ 被事实「${b}」引用` : `「${b}」${kindText}「${a}」`);
      }
      if (!lines.length) {
        const node = graph.nodes.find((n) => n.id === id);
        if (id.startsWith('struct:')) lines.push(`「${id.replace('struct:', '')}」是汇总层，节点本身不连具体原话。`);
        else lines.push(node ? `「${node.label || ''}」暂未关联到其它节点。` : '该节点暂无关联。');
      }
      svg.classList.add('dimmed');
      for (const e of edgeEls) e.el.classList.toggle('hl', e.from === id || e.to === id);
      for (const n of nodeEls) n.el.classList.toggle('hl', linked.has(n.id));
      clear(chainBox);
      chainBox.appendChild(el('div', { class: 'muted' }, '关联链：'));
      for (const l of lines.slice(0, 12)) chainBox.appendChild(el('div', { class: 'chain-item' }, l));
    }
    for (const n of nodeEls) {
      n.el.addEventListener('click', () => highlight(n.id));
      n.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); highlight(n.id); } });
    }

    const legend = el('div', { class: 'track-legend' },
      el('span', null, el('i', { style: { background: '#e4eef7', border: '1px solid #b9d2e8' } }), '原话'),
      el('span', null, el('i', { style: { background: '#eef1ee', border: '1px solid #c6cfc6' } }), '事实'),
      el('span', null, el('i', { style: { background: '#e3f1e9', border: '1px solid #b5dcc5' } }), '教训'),
      el('span', null, el('i', { style: { background: '#fbf1dc', border: '1px solid #e6c98a' } }), '决定'),
      el('span', null, el('i', { style: { background: '#f3f0f9', border: '1px solid #d6cbe8' } }), '结构汇总'),
      el('span', { class: 'muted' }, graph.note || ''),
    );

    return el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '记忆轨道图', el('span', { class: 'hint' }, '点击节点高亮关联链')),
      el('div', { class: 'track-wrap' }, svg),
      legend,
      chainBox,
    );
  }

  // ══════════════════════════════════════════════════════════
  // 功能开关
  // ══════════════════════════════════════════════════════════
  async function renderModules(seq, groupId) {
    const data = await apiGet('modules');
    if (!alive(seq)) return;
    const grp = (data.groups || []).find((g) => g.id === groupId) || (data.groups || [])[0];

    const bar = el('div', { class: 'narrow-bar' },
      el('strong', null, `大众核心 ${data.coreFixedCount} 项固定可用`), '（不在下方开关行，始终启用）：',
      el('span', { class: 'core-chips', style: { display: 'inline-flex', marginTop: '6px' } },
        (data.coreFixed || []).map((n) => el('span', { class: 'chip' }, n)),
      ),
    );
    const presetBar = el('div', { class: 'info-banner' }, data.presetHint || '');
    const reloadHint = el('div', { class: 'muted', style: { marginBottom: '12px' } }, data.reloadHint || '');

    const list = el('div');
    for (const m of (grp ? grp.modules : [])) {
      const row = el('div', { class: 'mod-row', dataset: { tool: m.tool } });
      const expandBtn = el('button', { class: 'mod-expand', type: 'button', 'aria-expanded': 'false', 'aria-label': `展开 ${m.name} 详情` },
        (() => { const s = svgEl('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': 'true' }); s.appendChild(svgEl('path', { d: 'M9 6l6 6-6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); return s; })(),
      );
      const stateBadge = el('span', { class: `badge ${m.state === 'on' ? 'ok' : m.state === 'off' ? 'muted' : 'warn'}` }, m.stateText);
      const overrideBadge = m.overridden
        ? el('span', { class: 'badge info' }, '已手动设置')
        : el('span', { class: 'badge muted' }, m.preset ? '预设：开' : '预设：关');
      const sw = el('label', { class: 'switch', title: m.stateText },
        el('input', {
          type: 'checkbox', role: 'switch', checked: m.enabled,
          'aria-label': `开启或关闭 ${m.name}`,
          on: { change: (e) => onToggle(m, e.target, row) },
        }),
        el('span', { class: 'slider' }),
      );
      const head = el('div', { class: 'mod-head' },
        expandBtn,
        el('div', null,
          el('div', { class: 'mod-name' }, m.name, el('span', { class: 'mod-tool' }, m.tool), stateBadge, overrideBadge),
          el('div', { class: 'mod-purpose' }, m.purpose),
        ),
        sw,
      );
      const body = el('div', { class: 'mod-body' },
        el('dl', null,
          el('dt', null, '依赖'), el('dd', null, m.deps || '—'),
          el('dt', null, '关掉影响'), el('dd', null, m.impact || '—'),
          el('dt', null, '当前状态'), el('dd', null, m.stateText),
          el('dt', null, '来源'), el('dd', null, m.overridden ? '你在工作台手动设置过（重启后保持）' : `跟随档位 ${data.edition} 预设（${m.preset ? '默认开启' : '默认关闭'}）`),
          el('dt', null, '重载'), el('dd', null, m.reloadNote || '工具注册即时生效，无需重载'),
        ),
        m.reloadNote ? el('div', { class: 'reload-note' }, m.reloadNote) : null,
      );
      const toggle = () => {
        const open = row.classList.toggle('open');
        expandBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      expandBtn.addEventListener('click', toggle);
      // 点箭头按钮自身已由 expandBtn 处理；这里排除它避免冒泡后二次 toggle（展开又立刻收起）。
      head.addEventListener('click', (e) => { if (e.target.closest('.switch') || e.target.closest('.mod-expand')) return; toggle(); });
      row.appendChild(head); row.appendChild(body);
      list.appendChild(row);
    }
    swap(seq, bar, presetBar, reloadHint, el('div', { class: 'card' }, list));

    async function onToggle(m, input, row) {
      const want = input.checked;
      input.disabled = true;
      try {
        const r = await apiPost('modules', { tool: m.tool, enabled: want });
        if (!r.ok) {
          input.checked = !want;
          toast(r.error || '操作失败', true);
          input.disabled = false;
          return;
        }
        const res = r.result || {};
        const msg = res.effect === 'disabled-now' ? `已关闭「${m.name}」，工具调用会被拦截（数据保留）`
          : res.effect === 'enabled-now' ? `已开启「${m.name}」，工具立即可用`
          : res.effect === 'already-enabled' ? `「${m.name}」已是开启状态`
          : res.effect === 'already-disabled' ? `「${m.name}」已是关闭状态`
          : `「${m.name}」${res.note || ''}`;
        toast(res.persisted === false ? `${msg}；但设置写入失败：${res.warning || ''}` : msg, res.persisted === false);
        renderPage();
      } catch (e) {
        input.checked = !want;
        input.disabled = false;
        toast(String((e && e.message) || e), true);
      }
    }
  }

  // ══════════════════════════════════════════════════════════
  // 记忆库
  // ══════════════════════════════════════════════════════════
  async function renderMemory(seq, sub) {
    if (sub === 'raw') return renderRaw(seq);
    if (sub === 'facts') return renderFacts(seq);
    if (sub === 'graph') return renderGraph(seq);
  }

  // 原话时间线
  async function renderRaw(seq) {
    const data = await apiGet('raw?limit=80');
    if (!alive(seq)) return;
    const roleSel = el('select', { class: 'select', style: { width: 'auto' }, 'aria-label': '按角色筛选' },
      el('option', { value: '' }, '全部角色'),
      el('option', { value: '用户' }, '用户'),
      el('option', { value: '助手' }, '助手'),
    );
    const search = el('input', { class: 'input', type: 'search', placeholder: '搜原话关键字…', style: { maxWidth: '280px' }, 'aria-label': '搜索原话' });
    const listWrap = el('div', { class: 'list' });
    let items = data.records || [];

    function draw() {
      clear(listWrap);
      const kw = search.value.trim().toLowerCase();
      const role = roleSel.value;
      const shown = items.filter((r) => (!role || r.who === role) && (!kw || String(r.text).toLowerCase().includes(kw)));
      if (!shown.length) { listWrap.appendChild(emptyBox('没有符合条件的原话', '原话由对话自动落盘；原文轨永不改写。')); return; }
      for (const r of shown) listWrap.appendChild(rawItem(r));
    }
    function rawItem(r) {
      const isUser = r.who === '用户';
      const item = el('div', { class: 'item' });
      const head = el('div', { class: 'item-head', tabindex: '0', role: 'button', 'aria-expanded': 'false' },
        el('span', { class: `who ${isUser ? 'user' : 'assistant'}` }, r.who || '未知'),
        el('span', { class: 'when' }, fmtTime(r.at)),
        el('span', { class: 'preview' }, r.text),
      );
      const body = el('div', { class: 'item-body' });
      let loaded = false;
      const open = async () => {
        const isOpen = item.classList.toggle('open');
        head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (!isOpen || loaded) return;
        loaded = true;
        body.appendChild(loadingBox('读取原文与关联事实…'));
        try {
          const ref = r.uid || r.rid;
          const d = await apiGet(`raw/detail?ref=${encodeURIComponent(ref)}`);
          clear(body);
          if (!d.found) { body.appendChild(emptyBox('未找到这条原话', '可能已被归档或不存在。')); return; }
          body.appendChild(el('div', { class: 'ref-line' }, `rid ${d.record.rid || '—'} · uid ${d.record.uid || '—'} · 会话 ${d.record.sid || '—'}`));
          body.appendChild(el('div', { class: 'raw-text' }, d.record.text));
          const linked = d.facts || [];
          body.appendChild(el('h4', { class: 'muted', style: { margin: '8px 0 4px' } }, `关联事实（${linked.length}）`));
          if (!linked.length) body.appendChild(el('div', { class: 'muted' }, '这条原话还没有关联事实。'));
          for (const f of linked) {
            body.appendChild(el('div', { class: 'mini' },
              el('span', { class: `layer-tag ${f.layer}` }, f.layer), ' ', f.text, ' ',
              f.active ? el('span', { class: 'badge ok' }, '有效') : el('span', { class: 'badge muted' }, '已被取代'),
            ));
          }
        } catch (e) {
          clear(body);
          body.appendChild(errorBox(String((e && e.message) || e)));
        }
      };
      head.addEventListener('click', open);
      head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      item.appendChild(head); item.appendChild(body);
      return item;
    }
    roleSel.addEventListener('change', draw);
    search.addEventListener('input', draw);
    const bar = el('div', { class: 'row', style: { marginBottom: '12px' } },
      roleSel, search,
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted' }, `已加载 ${items.length} 条${data.truncated ? '（仅显示最近的部分）' : ''} · 私密/隔离原话不展示`),
    );
    swap(seq, el('div', { class: 'card' }, bar, listWrap));
    draw();
  }

  // 事实（只展示当前有效）
  async function renderFacts(seq) {
    const data = await apiGet('facts?limit=300');
    if (!alive(seq)) return;
    const layerSel = el('select', { class: 'select', style: { width: 'auto' }, 'aria-label': '按层筛选' },
      el('option', { value: '' }, `全部层（${data.total}）`),
      ...Object.entries(data.layers || {}).sort().map(([k, v]) => el('option', { value: k }, `${k}（${v}）`)),
    );
    const search = el('input', { class: 'input', type: 'search', placeholder: '搜事实关键字…', style: { maxWidth: '280px' }, 'aria-label': '搜索事实' });
    const listWrap = el('div', { class: 'list' });
    const facts = data.facts || [];

    function draw() {
      clear(listWrap);
      const kw = search.value.trim().toLowerCase();
      const layer = layerSel.value;
      const shown = facts.filter((f) => (!layer || f.layer === layer) && (!kw || f.text.toLowerCase().includes(kw)));
      if (!shown.length) { listWrap.appendChild(emptyBox('没有符合条件的事实', '重复、被取代或缺出处的条目已交给后台整理，不在这里展示。')); return; }
      for (const f of shown) listWrap.appendChild(factItem(f));
    }
    function factItem(f) {
      const item = el('div', { class: 'item' });
      const head = el('div', { class: 'item-head', tabindex: '0', role: 'button', 'aria-expanded': 'false' },
        el('span', { class: `layer-tag ${f.layer}` }, f.layer),
        el('span', { class: 'preview' }, f.text),
        el('span', { class: 'when' }, fmtTime(f.at)),
      );
      const body = el('div', { class: 'item-body' });
      let loaded = false;
      const open = async () => {
        const isOpen = item.classList.toggle('open');
        head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        if (!isOpen || loaded) return;
        loaded = true;
        body.appendChild(loadingBox('读取出处与引用链…'));
        try {
          const d = await apiGet(`facts/detail?id=${encodeURIComponent(f.id)}`);
          clear(body);
          if (!d.found) { body.appendChild(emptyBox('未找到这条事实', '')); return; }
          body.appendChild(el('div', { class: 'fact-text' }, d.fact.text));
          body.appendChild(el('div', { class: 'ref-line' }, `id ${d.fact.id} · ${d.fact.layer} · ${fmtTime(d.fact.at)}${d.fact.hasRef ? ` · 出处 ${d.fact.ref}` : ' · 暂无出处'}`));
          if (d.raw) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '出处原话（永不改写）'));
            body.appendChild(el('div', { class: 'mini' }, el('div', { class: 'muted' }, `${d.raw.who || ''} · ${fmtTime(d.raw.at)}`), el('div', { class: 'raw-text' }, d.raw.text)));
          }
          if ((d.supersedesChain || []).length) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '取代链（旧 → 新）'));
            for (const old of d.supersedesChain) body.appendChild(el('div', { class: 'mini' }, el('span', { class: 'badge muted' }, '旧'), ' ', old.text));
          }
          if ((d.supersededBy || []).length) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '已被以下新事实取代'));
            for (const nw of d.supersededBy) body.appendChild(el('div', { class: 'mini' }, el('span', { class: 'badge ok' }, '新'), ' ', nw.text));
          }
          if ((d.cards || []).length) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '支撑的方法卡'));
            for (const c of d.cards) body.appendChild(el('div', { class: 'mini' }, `${c.name}${c.do ? ` — ${c.do}` : ''}`));
          }
        } catch (e) {
          clear(body);
          body.appendChild(errorBox(String((e && e.message) || e)));
        }
      };
      head.addEventListener('click', open);
      head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      item.appendChild(head); item.appendChild(body);
      return item;
    }
    layerSel.addEventListener('change', draw);
    search.addEventListener('input', draw);
    const bar = el('div', { class: 'row', style: { marginBottom: '12px' } },
      layerSel, search,
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted' }, `共 ${data.total} 条有效事实${data.truncated ? '（列表已截断）' : ''} · 被取代/缺出处/重复项不展示`),
    );
    swap(seq, el('div', { class: 'card' }, bar, listWrap));
    draw();
  }

  // 关系图
  async function renderGraph(seq) {
    const graph = await apiGet('graph?facts=80');
    if (!alive(seq)) return;
    const side = el('div', { class: 'graph-side' },
      el('h2', { class: 'card-title' }, '节点统计'),
    );
    const c = graph.counts || {};
    for (const [label, val] of [['原话（被引用）', c.raw], ['有效事实', c.facts], ['规律', c.rules], ['原则', c.principles], ['方法卡', c.cards], ['经验', c.exps], ['日记（天）', c.diaryDays], ['信（封）', c.letters], ['里程碑', c.marks]]) {
      side.appendChild(el('div', { class: 'mini' }, el('div', { class: 'row between' }, el('span', null, label), el('strong', null, String(val ?? 0)))));
    }
    const card = renderTrackCard(graph, null);
    // 移除卡片内重复标题
    swap(seq, el('div', { class: 'graph-wrap' }, card, el('div', { class: 'card' }, side)));
  }

  // ══════════════════════════════════════════════════════════
  // 自动整理（只读）
  // ══════════════════════════════════════════════════════════
  async function renderOrganize(seq, sub) {
    const data = await apiGet('organize');
    if (!alive(seq)) return;
    const mode = data.mode || {};
    const rs = data.reflectState || {};
    const log = data.log || [];
    const statusCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '运行状态', el('span', { class: 'hint' }, '只读 · 无需人工处理待办')),
      el('dl', { class: 'kv' },
        el('dt', null, '反思模式'), el('dd', null, mode.reflectText || '本地规则'),
        el('dt', null, '归纳模式'), el('dd', null,
          mode.distillText || '模型模式',
          ' ',
          mode.distillKeyAvailable ? el('span', { class: 'badge ok' }, '已配置模型 Key') : el('span', { class: 'badge warn' }, '未配置模型 Key（不可用）'),
          mode.distillModuleEnabled === false ? el('span', { class: 'badge muted', style: { marginLeft: '6px' } }, '自动归纳模块已关闭') : null,
        ),
        el('dt', null, '可用性'), el('dd', null, data.available ? '本地整理可用；模型归纳需配置 Key' : '不可用'),
        el('dt', null, '自动反思'), el('dd', null, mode.reflectAuto ? '已开启' : '已关闭'),
        el('dt', null, '今日次数/限额'), el('dd', null, `反思 ${rs.completedToday ?? 0} / ${rs.maxPerDay ?? '—'}`),
        el('dt', null, '最近结果'), el('dd', null,
          rs.lastRun ? `${fmtTime(rs.lastRun.at || rs.lastRun)} ${typeof rs.lastRun === 'object' ? `· 模式 ${rs.lastRun.mode || '—'} · 产出 ${rs.lastRun.count ?? 0} 条` : ''}` : '暂无记录',
        ),
        el('dt', null, '待合并对'), el('dd', null, data.pending ? `${data.pending.pairs} 组重复（仅供后台整理，不在界面处理）` : '—'),
        el('dt', null, '日志文件'), el('dd', { class: 'mono break' }, data.logFile || '—'),
      ),
    );
    const logs = [];
    for (const l of log) logs.push(logRow(l));
    const logsCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, `整理日志`, el('span', { class: 'hint' }, `共 ${log.length} 条真实记录（来自 organize-log.jsonl / runs.jsonl / distill-daily.jsonl）`)),
      logs.length ? el('div', { class: 'log-list' }, logs) : emptyBox('还没有整理日志', '自动整理真实写盘后才会留痕；dryRun 演练不记日志。'),
    );
    if (sub === 'status') {
      swap(seq, statusCard,
        el('div', { class: 'card' },
          el('h2', { class: 'card-title' }, '最近日志', el('span', { class: 'hint' }, '完整日志见「整理日志」小类')),
          logs.length ? el('div', { class: 'log-list' }, logs.slice(0, 5)) : el('div', { class: 'muted' }, '暂无'),
        ),
      );
    } else {
      const runs = data.runs || [];
      const dd = data.distillDaily || [];
      const extra = el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '反思运行记录（runs.jsonl）', el('span', { class: 'hint' }, `${runs.length} 条`)),
        runs.length ? el('div', { class: 'log-list' }, runs.map((r) => el('div', { class: 'log-row' },
          el('span', { class: 't' }, fmtTime(r.at)),
          el('span', { class: 'k' }, '反思'),
          el('div', { class: 'msg' },
            `模式 ${r.mode || '—'} · 产出 ${r.count ?? 0} 条 · 冲突 ${r.conflicts ?? 0} · 跳过私密 ${r.privateSkipped ?? 0}`,
            r.file ? el('div', { class: 'refs' }, r.file) : null,
          ),
        ))) : el('div', { class: 'muted' }, '暂无'),
      );
      const distill = el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '自动归纳记录（distill-daily.jsonl）', el('span', { class: 'hint' }, `${dd.length} 条`)),
        dd.length ? el('div', { class: 'log-list' }, dd.map((d) => el('div', { class: 'log-row' },
          el('span', { class: 't' }, fmtTime(d.at)),
          el('span', { class: 'k' }, '归纳'),
          el('div', { class: 'msg' },
            `主题 ${d.themes ?? 0} 个 · 写出 ${(d.written || []).length} 条${(d.written || []).length ? '：' + d.written.map((w) => w.slug || w.theme || '').join('、') : ''}`,
          ),
        ))) : el('div', { class: 'muted' }, '暂无'),
      );
      swap(seq, logsCard, extra, distill);
    }
  }
  function logRow(l) {
    const ok = l.ok !== false;
    const refs = Array.isArray(l.refs) && l.refs.length
      ? l.refs.slice(0, 8).map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('  ')
      : '';
    const parts = [];
    if (l.pairs !== undefined) parts.push(`合并 ${l.pairs} 组`);
    if (l.themes !== undefined) parts.push(`主题 ${l.themes}`);
    if (l.written !== undefined) parts.push(`写出 ${l.written}`);
    if (l.skipped) parts.push(`跳过 ${l.skipped}`);
    if (l.failed) parts.push(`失败 ${l.failed}`);
    if (l.applied !== undefined) parts.push(`应用 ${l.applied}`);
    if (l.ms !== undefined) parts.push(`耗时 ${l.ms}ms`);
    if (l.count !== undefined) parts.push(`产出 ${l.count}`);
    return el('div', { class: 'log-row' + (ok ? '' : ' fail') },
      el('span', { class: 't' }, fmtTime(l.at)),
      el('span', { class: 'k' }, `${kindLabel(l.kind)}${ok ? '' : ' · 失败'}`),
      el('div', { class: 'msg' },
        el('div', null, `${l.note || ''}${parts.length ? `（${parts.join(' · ')}）` : ''}`),
        l.by ? el('div', { class: 'refs' }, `来源 ${l.by}${l.mode ? ` · 模式 ${l.mode}` : ''}`) : null,
        refs ? el('div', { class: 'refs' }, `依据：${refs}`) : null,
      ),
    );
  }

  // ══════════════════════════════════════════════════════════
  // 数据与备份
  // ══════════════════════════════════════════════════════════
  async function renderData(seq, sub) {
    if (sub === 'storage') return renderStorage(seq);
    if (sub === 'backup') return renderBackup(seq);
    if (sub === 'io') return renderIO(seq);
    if (sub === 'index') return renderIndex(seq);
  }
  async function renderStorage(seq) {
    const d = await apiGet('storage');
    if (!alive(seq)) return;
    const total = d.totalBytes || 0;
    const rows = (d.entries || []).map((e) => el('tr', null,
      el('td', null, el('span', { class: 'mono' }, e.name), e.dir ? el('span', { class: 'muted' }, ' /') : ''),
      el('td', null, e.dir ? '目录' : '文件'),
      el('td', null, fmtBytes(e.bytes), el('div', { class: 'bar' }, el('i', { style: { width: `${total ? Math.max(1, Math.round(e.bytes / total * 100)) : 0}%` } }))),
      el('td', null, String(e.files ?? '—')),
      el('td', null, fmtTime(e.mtimeMs)),
    ));
    swap(seq,
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '存储位置', el('span', { class: 'hint' }, '真实路径与大小')),
        el('dl', { class: 'kv' },
          el('dt', null, '数据目录'), el('dd', { class: 'mono break' }, d.dir),
          el('dt', null, '可写状态'), el('dd', null, d.writable ? el('span', { class: 'badge ok' }, '可写') : el('span', { class: 'badge bad' }, `不可写：${d.writableError || '未知'}`)),
          el('dt', null, '总大小'), el('dd', null, fmtBytes(total)),
          el('dt', null, '开关配置文件'), el('dd', { class: 'mono break' }, d.configFile || '—'),
        ),
      ),
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '目录明细'),
        rows.length
          ? el('table', { class: 'tbl' }, el('thead', null, el('tr', null, el('th', null, '名称'), el('th', null, '类型'), el('th', null, '大小'), el('th', null, '文件数'), el('th', null, '修改时间'))), el('tbody', null, rows))
          : emptyBox('数据目录为空', '开始聊天后原话会自动写入。'),
      ),
    );
  }
  async function renderBackup(seq) {
    const [b, ex] = await Promise.all([apiGet('backups'), apiGet('exports').catch(() => ({ exports: [] }))]);
    if (!alive(seq)) return;
    const backups = b.backups || [];
    const labelInput = el('input', { class: 'input', placeholder: '备份标签（可选，如 before-clean）', style: { maxWidth: '260px' }, 'aria-label': '备份标签' });
    const createBtn = el('button', { class: 'btn primary', type: 'button' }, '立即备份');
    const resultBox = el('div', { class: 'plan-box', hidden: true });
    createBtn.addEventListener('click', async () => {
      createBtn.disabled = true;
      try {
        const r = await apiPost('backup', { label: labelInput.value.trim() });
        resultBox.hidden = false;
        clear(resultBox);
        if (!r.ok) resultBox.appendChild(el('div', { class: 'error-box' }, r.error || '备份失败'));
        else {
          resultBox.appendChild(el('div', null, `备份完成：${r.result.file || ''}（${r.result.files ?? '?'} 个文件，${fmtBytes(r.result.bytes || 0)}）`));
          toast('备份完成');
          renderPage();
        }
      } catch (e) { resultBox.hidden = false; clear(resultBox); resultBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
      createBtn.disabled = false;
    });
    const backupRows = backups.map((x) => el('tr', null,
      el('td', null, el('span', { class: 'mono break' }, x.name)),
      el('td', null, fmtBytes(x.bytes)),
      el('td', null, fmtTime(x.mtimeMs)),
    ));
    // 恢复：先计划，确认后写入
    const pathInput = el('input', { class: 'input', placeholder: '备份文件绝对路径（可在上方列表点「选此包」）', 'aria-label': '备份文件路径' });
    const planBtn = el('button', { class: 'btn', type: 'button' }, '预演恢复（只读）');
    const planBox = el('div', { class: 'plan-box', hidden: true });
    const confirmChk = el('input', { type: 'checkbox', id: 'restoreConfirm' });
    const doBtn = el('button', { class: 'btn danger', type: 'button', disabled: true }, '确认恢复（只补缺，不覆盖）');
    confirmChk.addEventListener('change', () => { doBtn.disabled = !confirmChk.checked || !pathInput.value.trim(); });
    pathInput.addEventListener('input', () => { doBtn.disabled = !confirmChk.checked || !pathInput.value.trim(); });
    planBtn.addEventListener('click', async () => {
      planBox.hidden = false; clear(planBox); planBox.appendChild(loadingBox('预演中…'));
      try {
        const r = await apiPost('restore/plan', { path: pathInput.value.trim() });
        clear(planBox);
        if (!r.ok) planBox.appendChild(el('div', { class: 'error-box' }, r.error || '预演失败'));
        else {
          const p = r.plan;
          planBox.appendChild(el('div', null, `将补入 ${p.wouldAdd ?? 0} 个文件，跳过已存在 ${p.skipped ?? 0} 个（只补缺，不覆盖）。`));
          if ((p.sample || []).length) planBox.appendChild(el('pre', null, p.sample.join('\n')));
        }
      } catch (e) { clear(planBox); planBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
    });
    doBtn.addEventListener('click', async () => {
      if (!confirmChk.checked) return;
      doBtn.disabled = true;
      try {
        const r = await apiPost('restore', { path: pathInput.value.trim(), confirm: true });
        planBox.hidden = false; clear(planBox);
        if (!r.ok) planBox.appendChild(el('div', { class: 'error-box' }, r.error || '恢复失败'));
        else {
          planBox.appendChild(el('div', null, `恢复完成：新增 ${r.result.added ?? 0} 个，补空 ${r.result.filled ?? 0} 个，跳过 ${r.result.skipped ?? 0} 个。`));
          toast('恢复完成');
        }
      } catch (e) { clear(planBox); planBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
      confirmChk.checked = false;
    });
    const pick = (p) => { pathInput.value = p; pathInput.dispatchEvent(new Event('input')); };
    const rowsWithPick = backups.map((x) => el('tr', null,
      el('td', null, el('span', { class: 'mono break' }, x.name)),
      el('td', null, fmtBytes(x.bytes)),
      el('td', null, fmtTime(x.mtimeMs)),
      el('td', null, el('button', { class: 'btn small', type: 'button', on: { click: () => pick(x.path) } }, '选此包')),
    ));
    swap(seq,
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '创建备份', el('span', { class: 'hint' }, '备份包落在数据目录的 backup/ 下，清空目录前请先拷出去')),
        el('div', { class: 'row' }, labelInput, createBtn),
        resultBox,
      ),
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '现有备份', el('span', { class: 'hint' }, `${backups.length} 个`)),
        backups.length
          ? el('table', { class: 'tbl' }, el('thead', null, el('tr', null, el('th', null, '文件'), el('th', null, '大小'), el('th', null, '时间'), el('th', null, ''))), el('tbody', null, rowsWithPick))
          : emptyBox('还没有备份', '点上方「立即备份」创建第一个备份。'),
      ),
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '恢复备份', el('span', { class: 'hint' }, '先预演，再确认写入')),
        el('div', { class: 'field' }, el('label', null, '备份文件绝对路径'), pathInput),
        el('div', { class: 'row' },
          planBtn,
          el('label', { class: 'row', style: { gap: '6px', fontSize: '13px' } }, confirmChk, '我已确认：只补缺、不覆盖本地已有文件'),
          doBtn,
        ),
        planBox,
      ),
    );
  }
  async function renderIO(seq) {
    const [imp, exp] = await Promise.all([apiGet('imports'), apiGet('exports')]);
    if (!alive(seq)) return;
    // 导出
    const daysInput = el('input', { class: 'input', type: 'number', min: '1', max: '365', value: '30', style: { width: '100px' }, 'aria-label': '导出天数' });
    const exportBtn = el('button', { class: 'btn primary', type: 'button' }, '导出记忆摘要');
    const exportBox = el('div', { class: 'plan-box', hidden: true });
    exportBtn.addEventListener('click', async () => {
      exportBtn.disabled = true;
      exportBox.hidden = false; clear(exportBox); exportBox.appendChild(loadingBox('导出中…'));
      try {
        const r = await apiPost('export', { days: Number(daysInput.value) || 30 });
        clear(exportBox);
        if (!r.ok) exportBox.appendChild(el('div', { class: 'error-box' }, r.error || '导出失败'));
        else { exportBox.appendChild(el('div', null, `已导出：${r.result.file || ''}（事实 ${r.result.facts ?? 0} · 对话 ${r.result.threads ?? 0} · 日记 ${r.result.diaryDays ?? 0} 天 · ${fmtBytes(r.result.bytes || 0)}）`)); toast('导出完成'); renderPage(); }
      } catch (e) { clear(exportBox); exportBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
      exportBtn.disabled = false;
    });
    const exports = exp.exports || [];
    const exportRows = exports.map((x) => el('tr', null, el('td', null, el('span', { class: 'mono break' }, x.name)), el('td', null, fmtBytes(x.bytes)), el('td', null, fmtTime(x.mtimeMs))));
    // 导入
    const pathInput = el('input', { class: 'input', placeholder: '要导入的文件绝对路径（.jsonl）', 'aria-label': '导入文件路径' });
    const sidInput = el('input', { class: 'input', placeholder: '目标会话 sid（可选）', style: { maxWidth: '220px' }, 'aria-label': '目标会话 sid' });
    const planBtn = el('button', { class: 'btn', type: 'button' }, '预演导入（只读）');
    const confirmChk = el('input', { type: 'checkbox', id: 'importConfirm' });
    const doBtn = el('button', { class: 'btn danger', type: 'button', disabled: true }, '确认导入（写入原文轨）');
    const importBox = el('div', { class: 'plan-box', hidden: true });
    const sync = () => { doBtn.disabled = !confirmChk.checked || !pathInput.value.trim(); };
    confirmChk.addEventListener('change', sync);
    pathInput.addEventListener('input', sync);
    planBtn.addEventListener('click', async () => {
      importBox.hidden = false; clear(importBox); importBox.appendChild(loadingBox('预演中…'));
      try {
        const r = await apiPost('import/plan', { path: pathInput.value.trim(), sid: sidInput.value.trim() });
        clear(importBox);
        if (!r.ok) importBox.appendChild(el('div', { class: 'error-box' }, r.error || '预演失败'));
        else { const p = r.plan; importBox.appendChild(el('div', null, `读到 ${p.read ?? 0} 条，将写入 ${p.written ?? 0} 条，跳过 ${p.skipped ?? 0} 条（重复/已有）。`)); }
      } catch (e) { clear(importBox); importBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
    });
    doBtn.addEventListener('click', async () => {
      if (!confirmChk.checked) return;
      doBtn.disabled = true;
      try {
        const r = await apiPost('import', { path: pathInput.value.trim(), sid: sidInput.value.trim(), confirm: true });
        importBox.hidden = false; clear(importBox);
        if (!r.ok) importBox.appendChild(el('div', { class: 'error-box' }, r.error || '导入失败'));
        else { importBox.appendChild(el('div', null, `导入完成：写入 ${r.result.written ?? 0} 条，跳过 ${r.result.skipped ?? 0} 条。`)); toast('导入完成'); }
      } catch (e) { clear(importBox); importBox.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
      confirmChk.checked = false; sync();
    });
    const impFiles = imp.files || [];
    const impRows = impFiles.map((x) => el('tr', null,
      el('td', null, el('span', { class: 'mono break' }, x.name)), el('td', null, fmtBytes(x.bytes)), el('td', null, fmtTime(x.mtimeMs)),
      el('td', null, el('button', { class: 'btn small', type: 'button', on: { click: () => { pathInput.value = x.path; sync(); } } }, '选此文件')),
    ));
    swap(seq,
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '导出', el('span', { class: 'hint' }, '导出为 Markdown 摘要，落在数据目录的 export/ 下')),
        el('div', { class: 'row' }, el('span', null, '最近'), daysInput, el('span', null, '天'), exportBtn),
        exportBox,
        exports.length
          ? el('table', { class: 'tbl', style: { marginTop: '12px' } }, el('thead', null, el('tr', null, el('th', null, '导出文件'), el('th', null, '大小'), el('th', null, '时间'))), el('tbody', null, exportRows))
          : el('div', { class: 'muted', style: { marginTop: '10px' } }, '还没有导出文件。'),
      ),
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '导入', el('span', { class: 'hint' }, '把 .jsonl 原话文件补进原文轨；先预演再确认')),
        impFiles.length
          ? el('table', { class: 'tbl', style: { marginBottom: '12px' } }, el('thead', null, el('tr', null, el('th', null, 'imports/ 下可导入文件'), el('th', null, '大小'), el('th', null, '时间'), el('th', null, ''))), el('tbody', null, impRows))
          : el('div', { class: 'muted', style: { marginBottom: '10px' } }, `把待导入文件放进 ${imp.dir || '数据目录/imports'} 后会自动列出，或直接填写绝对路径。`),
        el('div', { class: 'field' }, el('label', null, '文件绝对路径'), pathInput),
        el('div', { class: 'field' }, el('label', null, '目标会话（可选）'), sidInput),
        el('div', { class: 'row' },
          planBtn,
          el('label', { class: 'row', style: { gap: '6px', fontSize: '13px' } }, confirmChk, '我已确认：写入原文轨'),
          doBtn,
        ),
        importBox,
      ),
    );
  }
  async function renderIndex(seq) {
    const d = await apiGet('index');
    if (!alive(seq)) return;
    const confirmChk = el('input', { type: 'checkbox', id: 'idxConfirm' });
    const rebuildBtn = el('button', { class: 'btn danger', type: 'button', disabled: true }, '重建索引缓存');
    const box = el('div', { class: 'plan-box', hidden: true });
    confirmChk.addEventListener('change', () => { rebuildBtn.disabled = !confirmChk.checked; });
    rebuildBtn.addEventListener('click', async () => {
      rebuildBtn.disabled = true;
      box.hidden = false; clear(box); box.appendChild(loadingBox('重建中…'));
      try {
        const r = await apiPost('index/rebuild', { confirm: true });
        clear(box);
        if (!r.ok) box.appendChild(el('div', { class: 'error-box' }, r.error || '重建失败'));
        else { box.appendChild(el('div', null, r.rebuilt ? '索引缓存已重建（不改动 raw/ 与 facts.jsonl）。' : '重建未成功，请查看状态。')); toast('索引重建完成'); renderPage(); }
      } catch (e) { clear(box); box.appendChild(el('div', { class: 'error-box' }, String(e.message || e))); }
      confirmChk.checked = false;
    });
    const modeText = { ready: '就绪（使用缓存）', unbuilt: '尚未构建', inventory: '仅清点（未构建缓存）', fallback: '回退直扫（不落缓存）' }[d.mode] || d.mode || '未知';
    swap(seq,
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '索引状态', el('span', { class: 'hint' }, '可重建缓存，不改动原文')),
        el('dl', { class: 'kv' },
          el('dt', null, '状态'), el('dd', null, el('span', { class: `badge ${d.ready ? 'ok' : 'warn'}` }, modeText)),
          el('dt', null, '缓存来源'), el('dd', null, String(d.cache || '—')),
          el('dt', null, '原因/说明'), el('dd', null, String(d.reason || '—')),
          el('dt', null, '缓存路径'), el('dd', { class: 'mono break' }, String(d.cachePath || '—')),
          el('dt', null, '缓存大小'), el('dd', null, fmtBytes(d.cacheFileBytes || d.cacheBytes || 0)),
          el('dt', null, '原文文件/行/记录'), el('dd', null, `${d.files ?? '—'} / ${d.lines ?? '—'} / ${d.records ?? '—'}`),
          el('dt', null, '构建耗时'), el('dd', null, d.buildMs != null ? `${d.buildMs} ms` : '—'),
          el('dt', null, '持久化失败次数'), el('dd', null, String(d.persistFails ?? 0)),
        ),
      ),
      el('div', { class: 'card' },
        el('h2', { class: 'card-title' }, '重建索引'),
        el('p', { class: 'muted' }, '重建只丢弃并重写 index/ 下的缓存文件；raw/ 与 facts.jsonl 不会改动。'),
        el('div', { class: 'row' },
          el('label', { class: 'row', style: { gap: '6px', fontSize: '13px' } }, confirmChk, '我已确认：仅重建索引缓存'),
          rebuildBtn,
        ),
        box,
      ),
    );
  }

  // ── 启动 ─────────────────────────────────────────────────
  (async function boot() {
    try {
      const m = await apiGet('meta');
      state.meta = m;
      $('navFoot').textContent = `${m.plugin && m.plugin.version ? 'v' + m.plugin.version : ''} · 127.0.0.1:${m.port || ''}`;
      $('navDot').className = 'dot ok';
    } catch { $('navFoot').textContent = '连接失败'; $('navDot').className = 'dot bad'; }
    setPage('overview');
  })();
})();
