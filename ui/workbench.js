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
      title: '自动整理', sub: '整理台：运行状态 · 待审候选 · 模型归纳设置（API Key / 服务 / 自动开关）· 整理日志',
      tabs: [
        { id: 'status', label: '运行状态' },
        { id: 'candidates', label: '待审候选', dyn: 'candCount' },
        { id: 'settings', label: '模型归纳设置' },
        { id: 'compression', label: '对话压缩' },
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
    candCount: null, // 待审候选数量（由 organize 接口真实返回后更新，显示在页内标签上）
    rawTarget: null, // 潮汐/别处交给原话时间线的一次性目标；{ day: 'YYYY-MM-DD' }，渲染时消费
  };
  let stopActiveRings = null; // 记忆年轮 canvas 的动画/监听清理钩子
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
        else if (k === 'style' && typeof v === 'object') {
          // CSS 自定义属性（--x）必须走 setProperty，直接赋到 style 对象上不生效。
          for (const [sk, sv] of Object.entries(v)) {
            if (sv === undefined || sv === null) continue;
            if (sk.startsWith('--')) node.style.setProperty(sk, String(sv));
            else node.style[sk] = sv;
          }
        }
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
  const dayKeyOf = (ms) => {
    const d = new Date(Number(ms));
    if (!Number.isFinite(Number(ms)) || isNaN(d.getTime())) return '';
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  // 记忆库的日签：用本地日历日分组，与右上角「今天」及服务端 dayOf 的本地日口径一致。
  function rawDayMeta(value) {
    let d = null;
    if (typeof value === 'string') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (m) d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
    } else if (value !== null && value !== undefined && value !== '') {
      d = new Date(Number(value));
    }
    if (!d || isNaN(d.getTime())) return { key: 'unknown', year: '—', month: '—', day: '—', full: '日期未知', weekday: '', relative: '', tone: 0 };
    const y = d.getFullYear(), mo = d.getMonth() + 1, da = d.getDate();
    const key = `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
    const relative = key === dayKeyOf(now.getTime()) ? '今天' : key === dayKeyOf(yesterday.getTime()) ? '昨天' : '';
    return {
      key, year: String(y), month: String(mo).padStart(2, '0'), day: String(da).padStart(2, '0'),
      full: `${y}年${mo}月${da}日`, weekday: `星期${['日', '一', '二', '三', '四', '五', '六'][d.getDay()]}`,
      relative, tone: d.getDay() % 4,
    };
  }
  // 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 HH:MM / MM-DD HH:MM；超过 7 天给绝对日期。
  function fmtAgo(ms) {
    const t = Number(ms) || 0;
    if (!t) return '—';
    const d = new Date(t);
    if (isNaN(d.getTime())) return '—';
    const diff = Date.now() - t;
    const p = (n) => String(n).padStart(2, '0');
    const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (diff < 0) return fmtTime(t);
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
    if (diff < 24 * 3600e3 && new Date().getDate() === d.getDate()) return `${Math.floor(diff / 3600e3)} 小时前`;
    const yest = new Date(); yest.setDate(yest.getDate() - 1);
    if (yest.getDate() === d.getDate() && yest.getMonth() === d.getMonth() && yest.getFullYear() === d.getFullYear()) return `昨天 ${hm}`;
    if (diff < 7 * 24 * 3600e3) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
    return fmtTime(t);
  }
  // 使用校准的一行文案：只显示计数与排序系数，不展示 usedNote 原文。
  function calibrationText(c) {
    const ok = Math.max(0, Number(c && c.usedOk) || 0);
    const miss = Math.max(0, Number(c && c.usedMiss) || 0);
    const f = Number(c && c.factor);
    const factor = Number.isFinite(f) ? f.toFixed(3) : '1.000';
    if (!ok && !miss) return `尚无使用反馈 · 排序系数 ×${factor}`;
    return `帮上忙 ${ok} · 没帮上 ${miss} · 排序系数 ×${factor}`;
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
    if (!bad) {
      try {
        const r = t.getBoundingClientRect();
        stardust(r.left + r.width / 2, r.top + 6);
        if (STAMP_RE.test(String(msg))) stampDrop(r.right - 16, r.top - 4);
      } catch { /* ignore */ }
    }
  }
  // 只有「真正落定」的成功动作才盖一枚小邮票：升格入册、备份/恢复、导入导出、索引重建、撤销候选。
  const STAMP_RE = /已升格|备份完成|恢复完成|导出完成|导入完成|索引重建完成|已撤销|反思完成/;
  function loadingBox(text) { return el('div', { class: 'loading' }, text || '加载中…'); }
  function emptyBox(title, desc) { return el('div', { class: 'empty' }, tuantuan(46, 'empty-art'), el('strong', null, title), desc || ''); }
  function errorBox(msg) { return el('div', { class: 'error-box', role: 'alert' }, `出错了：${msg}`); }

  // ── 纸上天文台：原创 SVG 图标（24 网格 / 1.8 圆头描边）、团团小星云、星屑 ──
  // 全部本地生成，无外链、无图片文件；沿用 svgEl（createElementNS），不写 innerHTML。
  const ICON_DEFS = {
    compass: [['circle', { cx: 12, cy: 12, r: 8.5 }], ['path', { d: 'M12 5.2l1.5 4.6 4.7 1.4-4.7 1.4L12 18.8l-1.5-4.6L5.8 12.8l4.7-1.4z' }], ['circle', { cx: 12, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' }]],
    bottle: [['path', { d: 'M10 3h4M10.5 3v4.2L7.4 13a3 3 0 0 0-.4 1.5V18a3 3 0 0 0 3 3h4a3 3 0 0 0 3-3v-3.5a3 3 0 0 0-.4-1.5L13.5 7.2V3' }], ['path', { d: 'M8 15.5h8' }], ['circle', { cx: 11, cy: 18, r: 1, fill: 'currentColor', stroke: 'none' }], ['circle', { cx: 13.6, cy: 17.2, r: 0.8, fill: 'currentColor', stroke: 'none' }]],
    beads: [['path', { d: 'M4 18c3-8 5-11 8-11s5 3 8 11' }], ['circle', { cx: 6.6, cy: 12.4, r: 2.2 }], ['circle', { cx: 12, cy: 7.6, r: 2.2 }], ['circle', { cx: 17.4, cy: 12.4, r: 2.2 }]],
    quill: [['path', { d: 'M20 4c-7 0-12 4-13.6 10.2L5 20l5.8-1.4C17 17 20 11 20 4z' }], ['path', { d: 'M5 20L14 11' }], ['path', { d: 'M11.5 13.5h5' }]],
    envelope: [['rect', { x: 3.5, y: 6, width: 17, height: 13, rx: 2.5 }], ['path', { d: 'M4.5 7.5L12 13l7.5-5.5' }], ['circle', { cx: 12, cy: 15.4, r: 1.9, fill: 'currentColor', stroke: 'none' }]],
    stamp: [['circle', { cx: 12, cy: 12, r: 8.5, 'stroke-dasharray': '2.4 2.4' }], ['circle', { cx: 12, cy: 12, r: 4.6 }], ['path', { d: 'M12 9.4v5.2M9.4 12h5.2' }]],
    book: [['path', { d: 'M5 5.5A2.5 2.5 0 0 1 7.5 3H19v16.5H7.5A2.5 2.5 0 0 0 5 22z' }], ['path', { d: 'M5 19.5V5.5' }], ['path', { d: 'M15.2 3v6l1.9-1.5L19 9V3' }], ['path', { d: 'M8.5 12h4.2M8.5 15.4h3' }]],
    chest: [['rect', { x: 3.5, y: 7, width: 17, height: 12.5, rx: 3 }], ['path', { d: 'M3.5 11.5h17' }], ['path', { d: 'M8 7V5.2A2.2 2.2 0 0 1 10.2 3h3.6A2.2 2.2 0 0 1 16 5.2V7' }], ['rect', { x: 10.2, y: 10, width: 3.6, height: 3.4, rx: 1, fill: 'currentColor', stroke: 'none' }]],
    sparkle: [['path', { d: 'M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z' }], ['path', { d: 'M18.5 16.5l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z' }]],
    flame: [['path', { d: 'M12 3.2c.6 3 3.6 4.6 4.7 7.6 1.2 3.2-.6 7.4-4.7 7.4s-5.9-4.2-4.7-7.4c.6-1.6 1.8-2.6 2.6-3.4.2 1.4.9 2.2 1.6 2.6.3-2.2-.2-4.4.5-6.8z' }], ['path', { d: 'M12 20.8v.6' }]],
    moon: [['path', { d: 'M19.5 14.5A7.6 7.6 0 0 1 9.5 4.5a7.6 7.6 0 1 0 10 10z' }], ['path', { d: 'M17 5.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5L15 7.5l1.5-.5z' }]],
    cloud: [['path', { d: 'M7 18.5h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7 9.6 4.5 4.5 0 0 0 7 18.5z' }], ['path', { d: 'M12 7.4V4.6' }]],
    save: [['path', { d: 'M5 4.5h11l3 3V19.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z' }], ['path', { d: 'M8 4.5v5h7v-5' }], ['rect', { x: 8.5, y: 13.5, width: 7, height: 5.2, rx: 1 }]],
    arrowR: [['path', { d: 'M5 12h13' }], ['path', { d: 'M13 6.5l5.5 5.5-5.5 5.5' }]],
    check: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
    x: [['path', { d: 'M6.5 6.5l11 11M17.5 6.5l-11 11' }]],
    clock: [['circle', { cx: 12, cy: 12, r: 8.5 }], ['path', { d: 'M12 7.4V12l3.2 2' }]],
    doc: [['path', { d: 'M6.5 3.5h7l4 4V20.5h-11z' }], ['path', { d: 'M13.5 3.5v4h4' }], ['path', { d: 'M9 12.5h6M9 16h4' }]],
    shield: [['path', { d: 'M12 3.2l7 2.6v5.4c0 4.2-2.8 7.6-7 9.6-4.2-2-7-5.4-7-9.6V5.8z' }], ['path', { d: 'M8.6 12.2l2.4 2.4 4.4-4.6' }]],
    lantern: [['path', { d: 'M9 3.5h6' }], ['path', { d: 'M12 3.5v2' }], ['path', { d: 'M7.5 9.5a4.5 4.5 0 0 1 9 0' }], ['path', { d: 'M8 9.5h8v8a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z' }], ['path', { d: 'M12 12.4c.9.9 1.3 1.7 1.3 2.4a1.3 1.3 0 0 1-2.6 0c0-.7.4-1.5 1.3-2.4z', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M10 21.5h4' }]],
    telescope: [['path', { d: 'M3.5 14.5l11-8 3 4.2-11 8z' }], ['path', { d: 'M14.5 6.5l3.2-2.2 2 2.8-2.6 2.2' }], ['path', { d: 'M9.5 13.5l-1 6.5' }], ['path', { d: 'M9.5 13.5l4.2 5.5' }], ['circle', { cx: 17.6, cy: 5.2, r: 0.9, fill: 'currentColor', stroke: 'none' }]],
    receipt: [['path', { d: 'M6 3.5h12v17l-3-1.8-3 1.8-3-1.8-3 1.8z' }], ['path', { d: 'M9 8.2h6M9 11.6h6M9 15h3.6' }]],
    broom: [['path', { d: 'M14.5 3.5l6 6' }], ['path', { d: 'M13.4 9.2l1.4-1.4 1.4 1.4-6.2 6.2H7l-.8 3.1-2.7.9.9-2.7 3.1-.8z' }]],
    gauge: [['path', { d: 'M4 16.5a8 8 0 1 1 16 0' }], ['path', { d: 'M12 16.5l4.2-5.2' }], ['circle', { cx: 12, cy: 16.5, r: 1.5, fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M4 16.5h2.4M17.6 16.5H20M12 6.5v2' }]],
  };
  function icon(name, size, cls) {
    const defs = ICON_DEFS[name] || ICON_DEFS.sparkle;
    const s = svgEl('svg', { viewBox: '0 0 24 24', width: size || 18, height: size || 18, class: cls || 'ico', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    for (const [tag, attrs] of defs) s.appendChild(svgEl(tag, attrs));
    return s;
  }
  // 团团：一小团深靛星云，外绕一道不闭合金轨道，两点眼偶尔眨眼；只做品牌章/空状态/提示的小主角。
  function tuantuan(size, cls) {
    const s = svgEl('svg', { viewBox: '0 0 64 64', width: size || 40, height: size || 40, class: cls || 'mascot', 'aria-hidden': 'true' });
    s.appendChild(svgEl('ellipse', { class: 'mascot-orbit', cx: 32, cy: 32, rx: 28, ry: 10, fill: 'none', stroke: '#C3923D', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-dasharray': '108 40' }));
    s.appendChild(svgEl('circle', { cx: 32, cy: 32, r: 15, fill: '#1E3A4F' }));
    s.appendChild(svgEl('circle', { cx: 27, cy: 27, r: 5, fill: '#2E5A6B', opacity: '.55' }));
    s.appendChild(svgEl('circle', { cx: 32, cy: 32, r: 15, fill: 'none', stroke: '#8DB8AA', 'stroke-width': 1.4, opacity: '.7' }));
    s.appendChild(svgEl('circle', { class: 'mascot-eye', cx: 26.5, cy: 32, r: 2.1, fill: '#FFF6DE' }));
    s.appendChild(svgEl('circle', { class: 'mascot-eye', cx: 37.5, cy: 32, r: 2.1, fill: '#FFF6DE' }));
    s.appendChild(svgEl('circle', { cx: 45.5, cy: 25, r: 1.6, fill: '#FFD479' }));
    return s;
  }
  const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // 星屑：成功保存后 2–4 枚小星点散开即收（约 500ms）；reduced-motion 下不出现。
  function stardust(x, y) {
    try {
      if (reducedMotion()) return;
      const layer = el('div', { class: 'sparkle-layer', 'aria-hidden': 'true' });
      document.body.appendChild(layer);
      for (let i = 0; i < 4; i++) {
        const a = -Math.PI / 2 + (i - 1.5) * 0.6;
        const d = 20 + Math.random() * 24;
        const sp = el('span', { class: 'sparkle', style: { left: `${x}px`, top: `${y}px`, animationDelay: `${i * 28}ms`, backgroundColor: i % 2 ? '#E6B85C' : '#C3923D' } });
        sp.style.setProperty('--dx', `${(Math.cos(a) * d).toFixed(1)}px`);
        sp.style.setProperty('--dy', `${(Math.sin(a) * d).toFixed(1)}px`);
        layer.appendChild(sp);
      }
      setTimeout(() => { try { layer.remove(); } catch { /* ignore */ } }, 700);
    } catch { /* ignore */ }
  }
  // 小邮票落章：成功落定后，在提示旁盖一枚小邮票（约 460ms，transform/opacity）；reduced-motion 下不生成动画。
  function stampDrop(x, y) {
    try {
      if (reducedMotion()) return;
      const layer = el('div', { class: 'sparkle-layer', 'aria-hidden': 'true' });
      const st = el('span', { class: 'stamp-drop', style: { left: `${x}px`, top: `${y}px` } }, icon('stamp', 20));
      layer.appendChild(st);
      document.body.appendChild(layer);
      setTimeout(() => { try { layer.remove(); } catch { /* ignore */ } }, 900);
    } catch { /* ignore */ }
  }
  // 轻量数字滚动：只在首次渲染时从 0 滚到真实值；reduced-motion 下直接显示。
  function countUp(node, target) {
    const n = Number(target) || 0;
    node.textContent = String(n);
    if (reducedMotion() || n <= 0 || n > 100000) return;
    const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / 420);
      const v = Math.round(n * (1 - Math.pow(1 - p, 3)));
      node.textContent = String(v);
      if (p < 1 && node.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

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
      const dynN = t.dyn && typeof state[t.dyn] === 'number' ? state[t.dyn] : null;
      const countText = dynN !== null ? `· ${dynN}` : (t.count ? `· ${t.count}` : null);
      const btn = el('button', {
        class: 'tab', role: 'tab', type: 'button',
        'aria-controls': 'content',
        'aria-selected': on ? 'true' : 'false',
        tabindex: on ? '0' : '-1',
        dataset: { sub: t.id },
        on: { click: () => setSub(t.id) },
      }, t.label, countText ? el('span', { class: 'count' }, countText) : null);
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
  // 左侧五张大卡：点击切换页面（同时绑定点击与键盘事件）。
  navCards.addEventListener('click', (e) => {
    const card = e.target && e.target.closest ? e.target.closest('.nav-card') : null;
    if (!card) return;
    const page = card.dataset.page;
    if (page && page !== state.page) setPage(page);
  });

  // ── 页面渲染入口 ─────────────────────────────────────────
  function renderPage(force) {
    if (stopActiveRings) { try { stopActiveRings(); } catch { /* ignore */ } stopActiveRings = null; }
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
  // 今日星报：日期、问候与真实状态印章（不写天气/占星，不用假数据）
  const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  function greetingText(d) {
    const h = d.getHours();
    if (h < 5) return '夜深了，纸上还亮着一盏小灯';
    if (h < 9) return '清晨好，把昨夜的星点收进手帐';
    if (h < 12) return '上午好，慢慢记，慢慢看';
    if (h < 14) return '午间好，翻翻今天摘下的星';
    if (h < 18) return '午后好，手帐在等你写下一行';
    if (h < 22) return '傍晚好，今天也有值得留下的话';
    return '夜里好，观星台只为你亮着';
  }
  function mastheadCard(ov, dist) {
    const d = new Date();
    const dateText = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${WEEKDAYS[d.getDay()]}`;
    const stamps = [];
    stamps.push(el('span', { class: 'stamp ' + (ov.dirWritable ? 'on' : 'off') }, el('i'), ov.dirWritable ? '本地保存正常' : '数据目录不可写'));
    if (dist) {
      stamps.push(dist.configured
        ? el('span', { class: 'stamp on' }, el('i'), `模型归纳 · ${dist.providerLabel || dist.provider}`)
        : el('span', { class: 'stamp off' }, el('i'), '可选模型未配置'));
    }
    stamps.push(el('span', { class: 'stamp night' }, el('i'), '世界沉睡 · 仅本机离线'));
    return el('div', { class: 'masthead' },
      el('div', { class: 'mast-left' },
        tuantuan(52, 'mascot mast-mascot'),
        el('div', null,
          el('div', { class: 'mast-date' }, dateText),
          el('div', { class: 'mast-greet' }, greetingText(d), ' · 纸上天文台'),
        ),
      ),
      el('div', { class: 'mast-right' }, stamps),
    );
  }
  // 今日摘星简报：一句真实生成的文案 + 三段真实数字（今日新原话 / 今日新事实 / 连续记录天数）
  function digestCard(today) {
    const raw = Number(today && today.raw) || 0;
    const facts = Number(today && today.facts) || 0;
    const streak = Number(today && today.streak) || 0;
    let line;
    if (raw === 0 && facts === 0) line = '今天的纸页还很安静，想说话时再来落一笔就好。';
    else if (facts > 0 && raw > 0) line = `今天落下 ${raw} 条新原话，整理出 ${facts} 条新事实。`;
    else if (raw > 0) line = `今天落下 ${raw} 条新原话，等你和模型一起慢慢整理。`;
    else line = `今天新收下 ${facts} 条事实，都是被认真留下的句子。`;
    const streakSub = streak > 0 ? '有记录的日子（今天没记也不扣）' : '今天或昨天还没有记录，不惩罚';
    const nums = [
      ['今日新原话', raw, '条'],
      ['今日新事实', facts, '条'],
      ['连续记录', streak, '天'],
    ];
    return el('div', { class: 'digest' },
      el('div', { class: 'digest-eyebrow' }, '今日摘星简报 · DAILY DIGEST'),
      el('div', { class: 'digest-line' }, line),
      el('div', { class: 'digest-nums' },
        ...nums.map(([lbl, val, unit]) => {
          const b = el('b', null, '0');
          countUp(b, val);
          return el('div', { class: 'digest-num' }, b, el('span', null, `${lbl}（${unit}）${lbl === '连续记录' ? ' · ' + streakSub : ''}`));
        }),
      ),
      el('span', { class: 'digest-star', 'aria-hidden': 'true' }, icon('sparkle', 22)),
    );
  }
  // 藏品：只把三个主数字做成小藏品（原话 / 有效事实 / 原文天数）；其余计数收进一条安静的收藏册
  function collectGrid(ov) {
    const s = ov.structure || {};
    const items = [
      ['bottle', '原话', ov.rawCount, '来自 raw/ 与 archive/，永不改写'],
      ['beads', '有效事实', ov.live, '只算当前有效、未被取代的'],
      ['clock', '原文天数', ov.rawDays, '有原话落笔的天数'],
    ];
    const shelf = [
      ['quill', '规律', s.rules || 0],
      ['sparkle', '经验', s.exps || 0],
      ['envelope', '日记', s.diaryDays || 0],
      ['doc', '信', s.letters || 0],
      ['stamp', '里程碑', s.marks || 0],
    ];
    return el('div', { class: 'collect-strip', role: 'group', 'aria-label': '藏品卡：关键计数' },
      el('div', { class: 'collect-grid' },
        ...items.map(([ic, lbl, val, sub]) => {
          const b = el('div', { class: 'collect-num' }, '0');
          countUp(b, Number(val) || 0);
          return el('div', { class: 'collect-card' },
            el('div', { class: 'collect-ico', style: { color: 'var(--accent-ink)' } }, icon(ic, 22)),
            el('div', null,
              b,
              el('div', { class: 'collect-lbl' }, lbl),
              el('div', { class: 'collect-sub' }, sub),
            ),
          );
        }),
      ),
      el('div', { class: 'collect-shelf', 'aria-label': '其余收藏' },
        el('span', { class: 'shelf-title' }, '收藏册'),
        ...shelf.map(([ic, lbl, val]) => el('span', { class: 'shelf-item' }, icon(ic, 14), `${lbl} `, el('b', null, String(Number(val) || 0)))),
      ),
    );
  }
  // 记忆潮汐：近 7 天每日原话数，做成七枚邮戳 —— 有原话盖墨印、今天套金环、空日留灰淡空戳；
  // 每枚戳带着自己的日期，点击直接翻到记忆库里对应那一天的日签，而不是只打开整条时间线。
  function tideCard(today) {
    const week = (today && Array.isArray(today.week)) ? today.week : [];
    if (!week.length) return null;
    const dow = ['日', '一', '二', '三', '四', '五', '六'];
    const todayKey = today && today.date;
    const total = week.reduce((a, d) => a + (Number(d.raw) || 0), 0);
    const seals = week.map((d) => {
      const n = Number(d.raw) || 0;
      const dt = new Date(`${d.date}T00:00:00`);
      const label = isNaN(dt.getTime()) ? d.date : `周${dow[dt.getDay()]} ${dt.getMonth() + 1}/${dt.getDate()}`;
      const isToday = d.date === todayKey;
      return el('button', {
        class: 'tide-day' + (isToday ? ' today' : '') + (n > 0 ? ' inked' : ' blank'), type: 'button',
        dataset: { day: d.date },
        'aria-label': `${label}：${n} 条原话，点击翻开这一天的记忆库`,
        title: `${label} · ${n} 条原话 · 翻开这一天`,
        on: { click: () => { state.sub.memory = 'raw'; state.rawTarget = { day: d.date }; setPage('memory', true); } },
      },
        el('span', { class: 'tide-seal', 'aria-hidden': 'true' },
          el('span', { class: 'tide-seal-dow' }, isToday ? '今' : dow[isNaN(dt.getTime()) ? 0 : dt.getDay()]),
          el('span', { class: 'tide-seal-n' }, n > 0 ? String(n) : '·'),
        ),
        el('span', { class: 'tide-dow' }, isToday ? '今天' : label.split(' ')[0]),
        el('span', { class: 'tide-n' }, n > 0 ? `${n} 条` : '空'),
      );
    });
    return el('div', { class: 'card tide-card' },
      el('h2', { class: 'card-title' }, '记忆潮汐', el('span', { class: 'hint' }, `近 7 天共 ${total} 条原话 · 有原话的日期盖了戳 · 点一枚直接翻到那一天`)),
      el('div', { class: 'tide', role: 'group', 'aria-label': '近 7 天每日原话数（邮戳）' }, ...seals),
    );
  }
  // 旧日回声：随机一条今天之前的公开原话（夹在书里的便签）；只读本地、私密/隔离永不出现；可「再翻一页」
  function echoCard(echo, recent) {
    const box = el('div', { class: 'echo-slot' });
    const draw = (e) => {
      clear(box);
      if (!e) {
        box.appendChild(el('div', { class: 'echo-empty' }, tuantuan(40, 'empty-art'), el('div', null, '还没有更早的原话可以回声', el('div', { class: 'muted' }, '等你写下一些日子，这里会随机翻出一句旧话。'))));
        return;
      }
      const dt = new Date(Number(e.at) || 0);
      const dateText = isNaN(dt.getTime()) ? '' : `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
      box.appendChild(el('div', { class: 'echo-card' },
        el('span', { class: 'echo-tape', 'aria-hidden': 'true' }),
        el('span', { class: 'echo-clip', 'aria-hidden': 'true' }),
        el('div', { class: 'echo-text' }, e.text || ''),
        el('div', { class: 'echo-meta' },
          el('span', null, `—— ${e.who || '当时的你'} · ${dateText}`),
          e.total ? el('span', { class: 'muted' }, `从 ${e.total} 条旧原话里随机翻出`) : null,
        ),
      ));
    };
    draw(echo);
    const btn = el('button', {
      class: 'btn ghost small', type: 'button',
      on: { click: async () => {
        btn.disabled = true;
        try {
          const r = await apiGet(`echo?seed=${Math.floor(Math.random() * 1e9) + 1}`);
          draw(r.echo || null);
        } catch (err) {
          toast('翻页失败：' + String((err && err.message) || err), true);
        } finally { btn.disabled = false; }
      } },
    }, icon('sparkle', 15), '再翻一页');
    const list = Array.isArray(recent) ? recent.slice(0, 3) : [];
    return el('div', { class: 'card echo-wrap' },
      el('h2', { class: 'card-title' }, '旧日回声', el('span', { class: 'hint' }, '随机翻出一条今天之前的公开原话'), btn),
      box,
      list.length ? el('div', { class: 'recent-mini' },
        el('div', { class: 'recent-mini-title' }, '最近记下的'),
        ...list.map((f) => el('div', { class: 'mini' },
          el('span', { class: `layer-tag ${f.layer}` }, f.layer), ' ',
          el('span', { class: 'fact-text' }, f.text),
          el('div', { class: 'ref-line' }, `${fmtTime(f.at)}${f.ref ? ` · 出处 ${f.ref}` : ' · 无出处'}`),
        )),
      ) : null,
    );
  }
  // 空馆迎宾：0 条原话时，团团提灯当向导 —— 一句怎么开始 + 只展示三个主数字 + 安静收藏册（不摆一排 0 卡片）
  function emptyWelcome(ov) {
    const d = new Date();
    const dateText = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${WEEKDAYS[d.getDay()]}`;
    const hero = el('div', { class: 'welcome-hero' },
      el('div', { class: 'welcome-art', 'aria-hidden': 'true' },
        tuantuan(104, 'mascot welcome-mascot'),
        el('span', { class: 'welcome-lantern' }, icon('lantern', 34)),
      ),
      el('div', { class: 'welcome-copy' },
        el('div', { class: 'welcome-date' }, dateText, ' · 纸上天文台'),
        el('h2', { class: 'welcome-title' }, '纸页还是空的，从第一句话开始'),
        el('p', { class: 'welcome-line' }, '在对话里和模型说「记住：……」，或照常聊天——原话会自动落进手帐；之后可以到「自动整理」里把它们整理成事实与经验。'),
        el('div', { class: 'welcome-steps' },
          el('span', { class: 'welcome-step' }, el('b', null, '①'), '说一句话，原话自动落盘'),
          el('span', { class: 'welcome-step' }, el('b', null, '②'), '本地规则反思免费，随时可跑'),
          el('span', { class: 'welcome-step' }, el('b', null, '③'), '模型归纳可选，不预设任何厂商'),
        ),
      ),
    );
    const b1 = el('div', { class: 'collect-num' }, '0'); countUp(b1, Number(ov.rawCount) || 0);
    const b2 = el('div', { class: 'collect-num' }, '0'); countUp(b2, Number(ov.live) || 0);
    const b3 = el('div', { class: 'collect-num' }, '0'); countUp(b3, Number(ov.rawDays) || 0);
    const nums = el('div', { class: 'collect-strip welcome-nums', role: 'group', 'aria-label': '藏品卡：关键计数' },
      el('div', { class: 'collect-grid' },
        el('div', { class: 'collect-card' }, el('div', { class: 'collect-ico', style: { color: 'var(--accent-ink)' } }, icon('bottle', 22)), el('div', null, b1, el('div', { class: 'collect-lbl' }, '原话'), el('div', { class: 'collect-sub' }, '等你落下第一句'))),
        el('div', { class: 'collect-card' }, el('div', { class: 'collect-ico', style: { color: 'var(--accent-ink)' } }, icon('beads', 22)), el('div', null, b2, el('div', { class: 'collect-lbl' }, '有效事实'), el('div', { class: 'collect-sub' }, '整理后才会出现'))),
        el('div', { class: 'collect-card' }, el('div', { class: 'collect-ico', style: { color: 'var(--accent-ink)' } }, icon('clock', 22)), el('div', null, b3, el('div', { class: 'collect-lbl' }, '原文天数'), el('div', { class: 'collect-sub' }, '有记录的日子'))),
      ),
    );
    return { hero, nums };
  }
  // 系统体检：结构速览 + 插件诊断默认折叠，普通用户首页不用先看到版本/工具数/YAML 参数
  function moreStatusCard(ov) {
    const s = ov.structure || {};
    const layerText = Object.entries(s.byLayer || {}).map(([k, v]) => `${k} ${v}`).join(' · ') || '暂无';
    const st = ov.plugin || {};
    const box = el('details', { class: 'card more-status' },
      el('summary', null, icon('shield', 17), '更多状态 / 系统体检', el('span', { class: 'hint' }, '记忆结构速览 · 插件版本与工具数 · 语义模式（排查时才需要展开）')),
      el('h3', { class: 'sub-title' }, '记忆结构速览', el('span', { class: 'hint' }, '原话 → 事实/决定/教训 → 规律/经验；另有日记/信/里程碑')),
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
      el('h3', { class: 'sub-title' }, '插件状态', el('span', { class: 'hint' }, '来自插件自身诊断')),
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
    return box;
  }

  // ── 最近回忆记录（回忆的回执）：模型自己判断哪条真用上，人工按钮只做纠正/撤回。
  //   模型显式用 mem_recall_used 自报；开启 recallSelfJudge 时最终回复后由当前模型补判未自报的公开事实。
  //   人工纠正走 /api/wb/recall/feedback；两条路径共用同一份净增量票状态机与有界排序系数。
  const RECALL_COLLAPSE_AT = 3;
  const recallOpen = new Set(); // 展开了全部命中的回执 id（跨重绘保留）
  function recallReceiptsCard(data, seq) {
    const receipts = Array.isArray(data && data.receipts) ? data.receipts : [];
    const stats = (data && data.stats) || { ok: 0, miss: 0 };
    const selfJudge = (data && data.selfJudge) || { enabled: false };
    let total = Number(data && data.total) || receipts.length;
    const box = el('div', { class: 'card recall-card' });
    let confirmClear = false;

    const paint = () => {
      clear(box);
      const headBtns = el('div', { class: 'recall-head-actions' });
      if (receipts.length) {
        if (!confirmClear) {
          const b = el('button', { class: 'btn ghost small', type: 'button', title: '清空最近回忆记录（不会撤销已学到的排序权重）',
            on: { click: () => { confirmClear = true; paint(); } } }, icon('broom', 14), '清空回执');
          headBtns.appendChild(b);
        } else {
          const yes = el('button', { class: 'btn danger-ghost small', type: 'button', on: { click: async () => {
            yes.disabled = true;
            try {
              const r = await apiPost('recall/clear', { confirm: true });
              if (!r.ok) throw new Error(r.error || '清空失败');
              receipts.length = 0; total = 0;
              if (data) { data.receipts = []; data.total = 0; data.stats = { ok: 0, miss: 0 }; }
              confirmClear = false;
              toast(r.note || '已清空回忆回执（已学的排序权重保留）');
              paint();
            } catch (e) { yes.disabled = false; toast('清空失败：' + String((e && e.message) || e), true); }
          } } }, '确认清空');
          const no = el('button', { class: 'btn ghost small', type: 'button', on: { click: () => { confirmClear = false; paint(); } } }, '取消');
          headBtns.appendChild(el('span', { class: 'recall-confirm-note' }, '只清回执，不撤销排序权重'));
          headBtns.appendChild(yes); headBtns.appendChild(no);
        }
      }
      box.appendChild(el('h2', { class: 'card-title' },
        icon('receipt', 18),
        '最近回忆记录',
        el('span', { class: 'hint' }, selfJudge.enabled
          ? '刚才在对话里回忆了什么 · 模型回复后自己复盘哪条用上了；下方按钮只在你发现判错时纠正'
          : '刚才在对话里回忆了什么 · 由模型自己判断并自报用上没有；按钮只做人工纠正'),
        headBtns,
      ));

      if (!receipts.length) {
        box.appendChild(el('div', { class: 'recall-empty' },
          tuantuan(46, 'empty-art'),
          el('div', null,
            el('strong', null, '还没有回忆回执'),
            el('div', { class: 'muted' }, '去对话里回忆一次（让模型用 mem_recall 查旧事），回执就会出现在这里；模型会自己复盘，不需要你来点判断。'),
          ),
        ));
      } else {
        box.appendChild(el('div', { class: 'recall-summary', role: 'group', 'aria-label': '回忆回执概览' },
          el('span', { class: 'recall-sum-chip' }, icon('telescope', 14), '最近 ', el('b', null, String(total)), ' 次回忆'),
          el('span', { class: 'recall-sum-chip ok' }, icon('check', 14), '帮上忙 ', el('b', null, String(stats.ok || 0)), ' 条'),
          el('span', { class: 'recall-sum-chip miss' }, icon('x', 14), '没用 ', el('b', null, String(stats.miss || 0)), ' 条'),
          el('span', { class: 'recall-sum-note' }, Number(stats.selfOk || 0) + Number(stats.selfMiss || 0) > 0
            ? `模型自评 ${Number(stats.selfOk || 0) + Number(stats.selfMiss || 0)} 条 · 人工纠正 ${Number(stats.manualOk || 0) + Number(stats.manualMiss || 0)} 条；再点一次人工票可撤回`
            : '模型会自己判断；人工按钮只做纠正，再点一次撤回'),
        ));
        const list = el('div', { class: 'recall-list' });
        for (const r of receipts) list.appendChild(recallReceiptRow(r, seq, paint));
        box.appendChild(list);
        if (total > receipts.length) {
          box.appendChild(el('div', { class: 'recall-r-none recall-more-note' }, `这里只列出最近 ${receipts.length} 条，共 ${total} 条；更早的回执仍保留在本机数据目录里。`));
        }
      }
      box.appendChild(el('div', { class: 'recall-foot' },
        icon('shield', 13),
        '回执只存在本机数据目录（最近 ' + String(Number(data && data.max) || 60) + ' 条），只记查询摘要和事实的短标题，不存原话全文。'
          + (selfJudge.enabled
            ? '开启的回忆自评只用当前会话模型：发送本次回执的公开事实、脱敏查询摘要与最终可见回复（仅密钥样式遮盖，不是敏感内容分类器）；不含私密/隔离事实、工具原文或中间步骤文本，可能计费。'
            : '不联网；模型可在对话中显式自报，未自报的回执保留为中性。')
          + '清空回执不会抹掉已经学到的排序权重。',
      ));
    };

    // 一条回执：时间（弱） + 查询（主） + 召回条数；命中条目每条带「帮上忙了 / 没用」
    function recallReceiptRow(r, seqId, repaint) {
      const facts = Array.isArray(r.facts) ? r.facts : [];
      const open = recallOpen.has(r.id);
      const shown = open ? facts : facts.slice(0, RECALL_COLLAPSE_AT);
      const row = el('article', { class: 'recall-receipt', dataset: { receipt: r.id } });
      row.appendChild(el('div', { class: 'recall-r-head' },
        el('div', { class: 'recall-r-query' },
          el('span', { class: 'recall-r-mark', 'aria-hidden': 'true' }, icon('telescope', 15)),
          el('span', { class: 'recall-r-qtext' }, r.q || '（空查询）'),
        ),
        el('div', { class: 'recall-r-meta' },
          el('time', { class: 'recall-r-time', datetime: new Date(Number(r.at) || 0).toISOString(), title: fmtTime(r.at) }, fmtAgo(r.at)),
          el('span', { class: 'recall-r-count' }, '召回 ', el('b', null, String(Number(r.n) || facts.length)), ' 条事实', (Number(r.rawN) || 0) > 0 ? ` · ${r.rawN} 句原话` : ''),
          r.judge && r.judge.status === 'done'
            ? el('span', { class: 'recall-r-count' }, `模型已自评${r.judge.judged ? ' · ' + String(r.judge.judged) + ' 条' : ''}`)
            : r.judge && r.judge.status === 'error'
              ? el('span', { class: 'recall-r-count' }, '自评暂未完成（不影响回执）')
              : r.judge && r.judge.status === 'skipped'
                ? el('span', { class: 'recall-r-count' }, `这一轮超过自动评审上限，未评分（${r.judge.error === 'turn_receipt_limit:8' ? '每轮最多 8 张' : '已跳过'}）`)
              : null,
        ),
      ));
      const hiddenN = Number(r.hidden) || 0;
      const hiddenNote = hiddenN > 0
        ? el('div', { class: 'recall-r-none recall-hidden-note' }, `另有 ${hiddenN} 条属于私密/隔离范围，或已不在事实库里，按隐私规则不在工作台展示。`)
        : null;
      if (!facts.length) {
        if (hiddenNote) row.appendChild(hiddenNote);
        else row.appendChild(el('div', { class: 'recall-r-none' }, '这次只召回了原话，没有命中事实；去「记忆库 → 原话时间线」可以翻到。'));
      } else {
        const ul = el('div', { class: 'recall-hits' });
        for (const f of shown) ul.appendChild(recallHit(f, r.id, repaint));
        row.appendChild(ul);
        if (facts.length > RECALL_COLLAPSE_AT) {
          const more = el('button', { class: 'btn ghost small recall-more', type: 'button', 'aria-expanded': open ? 'true' : 'false',
            on: { click: () => { if (open) recallOpen.delete(r.id); else recallOpen.add(r.id); repaint(); } } },
            open ? '收起' : `展开其余 ${facts.length - RECALL_COLLAPSE_AT} 条`);
          row.appendChild(el('div', { class: 'recall-more-wrap' }, more));
        }
        if (hiddenNote) row.appendChild(hiddenNote);
      }
      return row;
    }

    // 单条命中：层级签 + 标题 + 两个反馈按钮（aria-pressed 表示当前票）
    function recallHit(f, receiptId, repaint) {
      let vote = f.vote === 'ok' || f.vote === 'miss' ? f.vote : '';
      let voteSource = vote ? (f.voteSource === 'self' ? 'self' : 'manual') : '';
      let busy = false;
      const item = el('div', { class: 'recall-hit', dataset: { fact: f.id, vote: vote || 'none' } });
      item.appendChild(el('span', { class: `layer-tag ${f.layer}` }, f.layer));
      item.appendChild(el('span', { class: 'recall-hit-title', title: f.title }, f.title));
      const status = el('span', { class: 'recall-hit-state', 'aria-live': 'polite' }, '');
      const btnOk = el('button', { class: 'recall-vote ok', type: 'button', 'aria-pressed': vote === 'ok' ? 'true' : 'false', title: '人工纠正：这条帮上忙了（再点一次撤回人工票）',
        on: { click: () => send('ok') } }, icon('check', 14), '纠正：用上了');
      const btnMiss = el('button', { class: 'recall-vote miss', type: 'button', 'aria-pressed': vote === 'miss' ? 'true' : 'false', title: '人工纠正：这条没用（再点一次撤回人工票）',
        on: { click: () => send('miss') } }, icon('x', 14), '纠正：没用');
      item.appendChild(el('div', { class: 'recall-vote-wrap' }, status, btnOk, btnMiss));

      const reflect = (v, source = '') => {
        item.dataset.vote = v || 'none';
        item.dataset.voteSource = v ? source : '';
        btnOk.setAttribute('aria-pressed', v === 'ok' ? 'true' : 'false');
        btnMiss.setAttribute('aria-pressed', v === 'miss' ? 'true' : 'false');
        status.textContent = v === 'ok'
          ? (source === 'self' ? '模型自评：用上了' : '已记：帮上忙')
          : v === 'miss' ? (source === 'self' ? '模型自评：没用' : '已记：没用') : '';
      };
      reflect(vote, voteSource);

      async function send(which) {
        if (busy) return;
        busy = true;
        btnOk.disabled = true; btnMiss.disabled = true;
        const prev = vote;
        const prevSource = voteSource;
        // 点当前已选中的按钮 = 撤回（中性）；点另一个 = 改票
        const next = prev === which ? 'none' : which;
        try {
          const r = await apiPost('recall/feedback', { receiptId, factId: f.id, vote: next });
          if (!r || r.ok !== true) throw new Error((r && r.error) || '反馈失败');
          vote = next === 'none' ? '' : next;
          voteSource = vote ? 'manual' : '';
          f.vote = vote;
          f.voteSource = voteSource;
          if (data && data.stats) {
            if (prev === 'ok') data.stats.ok = Math.max(0, (data.stats.ok || 0) - 1);
            if (prev === 'miss') data.stats.miss = Math.max(0, (data.stats.miss || 0) - 1);
            if (vote === 'ok') data.stats.ok = (data.stats.ok || 0) + 1;
            if (vote === 'miss') data.stats.miss = (data.stats.miss || 0) + 1;
          }
          reflect(vote, voteSource);
          if (vote === 'ok') toast('记下了：这条帮上忙了（下次回忆会稍微靠前）');
          else if (vote === 'miss') toast('记下了：这条没用（下次回忆会稍微靠后）');
          else toast('已撤回这条反馈');
          // 刷新顶部统计数字（不重绘整张卡，焦点不丢）
          const chips = box.querySelectorAll('.recall-sum-chip b');
          if (chips.length >= 3 && data && data.stats) { chips[1].textContent = String(data.stats.ok || 0); chips[2].textContent = String(data.stats.miss || 0); }
        } catch (e) {
          vote = prev; voteSource = prevSource; reflect(prev, prevSource);
          toast('反馈没记上：' + String((e && e.message) || e), true);
        } finally {
          busy = false;
          btnOk.disabled = false; btnMiss.disabled = false;
        }
      }
      return item;
    }

    paint();
    return box;
  }

  // ── 自动注入占用 / 召回概览（实验功能，只读）：自动回忆每次塞进上下文的真实体积与注入情况
  //   数据来自 /api/wb/injection-stats（agent/pre-step 自动回忆的本地数值聚合，无正文/查询/事实 id）。
  //   口径：只统计自动注入（不含用户手调 mem_recall）；token 为本地确定性估算，不是账单。
  //   「自动注入率」= 实际注入轮次 / 评估轮次；同会话已注入过的条目不重复注入，记为未注入（不是检索成功率）。
  const injNum = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n).toLocaleString('zh-CN') : '0' }
  const injDec = (v) => { const n = Number(v); return Number.isFinite(n) ? (Math.round(n * 100) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '0' }
  const injPct = (v) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return '—'
    return (n * 100 >= 100 ? Math.round(n * 100) : Math.round(n * 1000) / 10) + '%'
  }
  function injectionStatsCard(data) {
    const d = data && typeof data === 'object' ? data : {}
    const sampled = d.sampled === true && (Number(d.window) || 0) > 0
    const coreLocked = d.coreLocked === true
    const enabled = d.enabled !== false
    const reloadRequired = d.reloadRequired === true
    const box = el('div', { class: 'card inject-card' });
    const headBtns = el('div', { class: 'inject-head-tag' }, el('span', { class: 'inject-exp-tag' }, '实验功能'));
    box.appendChild(el('h2', { class: 'card-title' },
      icon('gauge', 18),
      '注入占用 · 召回概览',
      el('span', { class: 'hint' }, '每次自动回忆塞进上下文的真实体积与注入情况 · 仅本地估算，不是账单'),
      headBtns,
    ));

    // 采样开关（写 workbench-config.json，需重载宿主生效；不即时假装生效，不删旧样本）
    const msg = el('div', { class: 'distill-msg inject-toggle-msg', role: 'status', 'aria-live': 'polite', hidden: true });
    const setMsg = (text, kind) => { msg.textContent = text || ''; msg.className = 'distill-msg inject-toggle-msg' + (kind ? ' ' + kind : ''); msg.hidden = !text; };
    const toggleRow = el('div', { class: 'inject-toggle-row' });
    if (coreLocked) {
      toggleRow.appendChild(el('span', { class: 'muted' }, 'core 档位：自动注入占用统计是实验功能，core 下强制关闭（如需使用请把 edition 设为 full）。'));
    } else {
      const btn = el('button', { class: 'btn ghost small inject-toggle-btn', type: 'button', id: 'injectToggleBtn' },
        enabled ? '停止采样（需重载生效）' : '开启采样（仅本地数字）');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        setMsg('正在保存设置…');
        try {
          const r = await apiPost('injection-stats/toggle', { enabled: !enabled });
          if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
          setMsg(r.reloadRequired
            ? '设置已保存。统计采样在插件启动时读取：需重载宿主后生效（已记录的旧样本保留，不会删除）。'
            : '设置已保存并生效。', 'ok');
          toast('设置已保存' + (r.reloadRequired ? '（需重载宿主生效）' : ''));
        } catch (e) { setMsg('未保存：' + String((e && e.message) || e), 'bad'); }
        btn.disabled = false;
      });
      toggleRow.appendChild(btn);
      toggleRow.appendChild(el('span', { class: 'muted' }, enabled
        ? '当前：采样中（只在本机记数字，不记正文/查询/事实 id）'
        : '当前：未采样（默认关闭；开启后只在本机记数字，不记正文/查询/事实 id）'));
      if (reloadRequired) toggleRow.appendChild(el('span', { class: 'badge warn' }, '已改设置 · 需重载宿主生效'));
    }
    box.appendChild(toggleRow);
    box.appendChild(msg);

    if (!sampled) {
      box.appendChild(el('div', { class: 'inject-empty' },
        tuantuan(46, 'empty-art'),
        el('div', null,
          el('strong', null, '还没有自动注入样本'),
          el('div', { class: 'muted' }, enabled
            ? '开启自动回忆后，每在对话里说一句需要回忆的话（自动塞入一段记忆），这里就会记下它的体积与注入情况；还没发生时不显示 0 以免误导。'
            : '自动注入占用统计当前未开启（实验功能，默认关）。点上面的「开启采样（仅本地数字）」保存后重载宿主，之后每次自动回忆都会在本机记一个数值样本。'),
        ),
      ));
      box.appendChild(el('div', { class: 'inject-foot' },
        icon('shield', 13),
        '只在本机数据目录记数值（条数 / 字符数 / 字节数 / 估算 token / 时间），不存注入正文、原始查询或事实 id，不联网、不调模型。',
      ));
      return box;
    }

    // 顶部口径行
    box.appendChild(el('div', { class: 'inject-meta' },
      el('span', { class: 'recall-sum-chip' }, icon('telescope', 14), '滚动窗口最近 ', el('b', null, String(d.window || 0)), ` / ${String(d.max || 120)} 次自动回忆评估`),
      el('span', { class: 'recall-sum-chip ok' }, icon('check', 14), '命中注入 ', el('b', null, String(d.hits || 0)), ' 次'),
      el('span', { class: 'recall-sum-chip miss' }, icon('x', 14), '未注入 ', el('b', null, String(d.empty || 0)), ' 次'),
      !enabled ? el('span', { class: 'recall-sum-chip miss inject-off-chip' }, '统计已关闭（仅显示旧样本）') : null,
      reloadRequired && enabled && d.configured && d.configured.effective === false
        ? el('span', { class: 'recall-sum-chip miss inject-reload-chip' }, '已保存关闭 · 需重载宿主生效（旧样本保留）') : null,
      reloadRequired && !(d.configured && d.configured.effective === false)
        ? el('span', { class: 'recall-sum-chip miss inject-reload-chip' }, '已保存开启 · 需重载宿主生效') : null,
      el('span', { class: 'recall-sum-note' }, d.since ? `窗口起始 ${fmtTime(d.since)} · 最近 ${fmtAgo(d.until)}` : ''),
    ));

    // 四个大数字
    const big = (label, num, unit, sub) => el('div', { class: 'inject-big' },
      el('div', { class: 'inject-big-lbl' }, label),
      el('div', { class: 'inject-big-num' }, el('b', null, num), unit ? el('span', { class: 'inject-big-unit' }, unit) : null),
      el('div', { class: 'inject-big-sub' }, sub || ''),
    );
    box.appendChild(el('div', { class: 'inject-grid', role: 'group', 'aria-label': '自动注入占用概览' },
      big('实际自动注入', injNum(d.hits), '次', `共评估 ${injNum(d.attempts)} 次 · 未注入 ${injNum(d.empty)} 次`),
      big('自动注入率', injPct(d.hitRate), '', `本轮实际注入了记忆的轮次 / 评估轮次（${injNum(d.hits)}/${injNum(d.attempts)}）；同会话已注入过的条目不重复注入，记为未注入`),
      big('每次注入块', injNum(d.avgBlockChars), '字符', `≈ ${injNum(d.avgBlockBytes)} 字节 · 纯正文 ${injNum(d.avgBodyChars)} 字符`),
      big('每次估算 token', injNum(d.avgTokens), 'token', `约数（本地估算）· 最近一次注入约 ${injNum(d.lastTokens)} token`),
    ));

    // 趋势：最近样本的注入块字符数（空心 = 未注入/空召回）
    const trend = Array.isArray(d.trend) ? d.trend.slice(-30) : []
    if (trend.length) {
      const maxC = Math.max(1, ...trend.map((t) => Number(t.blockChars) || 0))
      const bars = el('div', { class: 'inject-trend', role: 'img', 'aria-label': `最近 ${trend.length} 次自动回忆的注入块字符数` });
      for (const t of trend) {
        const chars = Number(t.blockChars) || 0
        const items = Number(t.items) || 0
        const h = items > 0 ? Math.max(8, Math.round((chars / maxC) * 100)) : 6
        const tip = `${fmtTime(t.at)} · ${items > 0 ? `${items} 条 · ${injNum(chars)} 字符 · 约 ${injNum(t.tokens)} token` : '未注入（空召回）'}`
        bars.appendChild(el('span', {
          class: 'inject-bar' + (items > 0 ? '' : ' is-empty'),
          title: tip,
          style: { height: `${h}%` },
        }));
      }
      box.appendChild(el('div', { class: 'inject-trend-wrap' },
        el('div', { class: 'inject-trend-head' },
          el('span', null, '最近样本 · 注入块字符数'),
          el('span', { class: 'inject-trend-legend' },
            el('i', { class: 'inject-dot solid', 'aria-hidden': 'true' }), '命中注入 ',
            el('i', { class: 'inject-dot hollow', 'aria-hidden': 'true' }), '未注入（空召回）',
          ),
        ),
        bars,
        el('div', { class: 'inject-trend-foot' },
          `范围 ${injNum(d.minBlockChars)} – ${injNum(d.maxBlockChars)} 字符 · 平均每次命中注入 ${injDec(d.avgItems)} 条（事实 ${injDec(d.avgFacts)} / 原话 ${injDec(d.avgRaw)}）`,
        ),
      ));
    }

    box.appendChild(el('div', { class: 'inject-foot' },
      icon('shield', 13),
      '口径：只统计自动回忆真正注入的那段记忆（含首行提示与「· [事实]/[原话]」轻量标签，不含压缩摘要、用户输入或模型输出），不含用户手调 mem_recall。'
      + '「自动注入率」= 本轮实际注入了记忆的轮次 / 参与评估的轮次；同会话已注入过的条目不重复注入，会记为未注入（不是检索成功率）。'
      + 'token 为本地估算（CJK 每字约 1、其余字符每 4 个约 1），不是真实 tokenizer，也不等于计费。只存数字，不存正文、查询或事实 id，不联网。',
    ));
    return box;
  }

  async function renderOverview(seq) {
    const [ov, graph, dist, receipts, injectStats] = await Promise.all([
      apiGet('overview'),
      apiGet('graph?facts=28').catch(() => null),
      apiGet('distill').catch(() => null),
      apiGet('recall/receipts?limit=8').catch(() => null),
      apiGet('injection-stats').catch(() => null),
    ]);
    if (!alive(seq)) return;
    const nodes = [];
    const isEmpty = (Number(ov.rawCount) || 0) === 0 && (Number(ov.live) || 0) === 0;

    // 四段：晨报 masthead → 今日摘星 + 潮汐 → 星轨 + 全文 → 旧日回声 / 最近回声摘要（结构速览与插件诊断折叠到「更多状态」）
    if (isEmpty) {
      const w = emptyWelcome(ov);
      nodes.push(w.hero, w.nums);
    } else {
      nodes.push(mastheadCard(ov, dist));
      nodes.push(digestCard(ov.today || {}));
      nodes.push(collectGrid(ov));
    }
    const tide = tideCard(ov.today || {});
    if (tide) nodes.push(tide);

    // 记忆轨道 / 关系可视化（保留圆点星轨 + 右侧全文阅读）
    if (graph && graph.nodes && graph.nodes.length) {
      nodes.push(renderOrbitCard(graph, ov));
    } else {
      nodes.push(el('div', { class: 'card' }, el('h2', { class: 'card-title' }, '记忆轨道'), emptyBox('暂无关系数据', '记下事实并带 ref 后，这里会画出 原话 → 事实 的关系图。')));
    }

    nodes.push(echoCard(ov.echo || null, ov.recentFacts || []));
    // 最近回忆记录：接在旧日回声之后、系统体检之前；接口失败也给出安静空态，不打断总览。
    nodes.push(recallReceiptsCard(receipts || { receipts: [], total: 0, stats: { ok: 0, miss: 0 } }, seq));
    // 自动注入占用 / 召回概览（实验功能）：在最近回忆记录之后、系统体检之前；接口失败时给安静空态，不打断总览。
    nodes.push(injectionStatsCard(injectStats || {}));
    nodes.push(moreStatusCard(ov));

    swap(seq, nodes);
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

  // 总览记忆星轨：每条近期事实缩成一颗圆点，越靠内越新；长文只在右侧阅读卡完整展开。
  const ORBIT_LAYERS = {
    L1: { name: '决定', color: '#c88a24', ink: '#83550c', soft: '#fbf1dc' },
    L2: { name: '事实', color: '#548bb0', ink: '#2f6487', soft: '#e8f1f8' },
    L3: { name: '教训', color: '#41966f', ink: '#23684b', soft: '#e3f1e9' },
    L4: { name: '原则', color: '#8a6fbb', ink: '#614694', soft: '#f0e9f8' },
    L5: { name: '偏好', color: '#4a9aa5', ink: '#2d717b', soft: '#e4f3f5' },
  };
  function orbitLayer(n) {
    return ORBIT_LAYERS[n && n.layer] || { name: '记录', color: '#74857a', ink: '#4f6056', soft: '#edf1ee' };
  }
  function renderOrbitCard(graph, ov) {
    const facts = graph.nodes.filter((n) => n.type === 'fact');
    const live = facts.filter((n) => !n.old);
    const old = facts.filter((n) => n.old);
    const ordered = live.concat(old);
    const rawCount = graph.nodes.filter((n) => n.type === 'raw').length;

    const map = el('div', { class: 'orbit-map', role: 'group', 'aria-label': '近期记忆轨道：越靠内越新，圆点颜色代表层级' });
    // 三条等距轨道。默认把最新 8 条放内圈，其余向外铺开；数据少时自动减少圈数。
    const cut1 = Math.min(live.length, 8);
    const cut2 = Math.min(ordered.length, cut1 + 10);
    const groups = ordered.length <= 10
      ? [{ radius: 38, items: ordered.slice(0), offset: -Math.PI / 2 }]
      : ordered.length <= 20
        ? [{ radius: 31, items: ordered.slice(0, cut1), offset: -Math.PI / 2 }, { radius: 46, items: ordered.slice(cut1), offset: -Math.PI / 2 + 0.18 }]
        : [{ radius: 26, items: ordered.slice(0, cut1), offset: -Math.PI / 2 }, { radius: 38, items: ordered.slice(cut1, cut2), offset: -Math.PI / 2 + 0.18 }, { radius: 48, items: ordered.slice(cut2), offset: -Math.PI / 2 - 0.1 }];
    const ringSizes = groups.length === 3 ? [24, 12, 2] : groups.length === 2 ? [14, 4] : [16];
    groups.forEach((g, gi) => {
      map.appendChild(el('div', { class: 'orbit-ring', style: { inset: `${ringSizes[gi]}%` }, 'aria-hidden': 'true' }));
    });
    map.appendChild(el('div', { class: 'orbit-glow', 'aria-hidden': 'true' }));
    map.appendChild(el('div', { class: 'orbit-core', 'aria-hidden': 'true' },
      el('strong', null, String(live.length)),
      el('span', null, '近期有效'),
    ));

    const layerBadge = el('span', { class: 'orbit-layer-badge' });
    const readerText = el('div', { class: 'orbit-reader-text', 'aria-live': 'polite' });
    const readerRel = el('div', { class: 'orbit-reader-rel', hidden: true });
    const readerMeta = el('div', { class: 'orbit-reader-meta' });
    const reader = el('div', { class: 'orbit-reader' },
      el('div', { class: 'orbit-reader-head' },
        el('span', { class: 'orbit-eyebrow' }, '选中的记忆'),
        layerBadge,
        el('span', { class: 'orbit-reader-hint' }, '点左侧圆点切换'),
      ),
      readerText,
      readerRel,
      readerMeta,
    );

    const dots = [];
    let pickedId = null;
    let pickToken = 0;
    async function pick(n) {
      pickedId = n.id;
      for (const x of dots) {
        const on = x.n.id === n.id;
        x.dot.classList.toggle('selected', on);
        x.dot.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      const token = ++pickToken;
      const layer = orbitLayer(n);
      reader.style.setProperty('--dot', layer.color);
      reader.style.setProperty('--dot-soft', layer.soft);
      layerBadge.textContent = `${n.layer || '—'} · ${layer.name}${n.old ? ' · 已取代' : ''}`;
      layerBadge.style.background = layer.soft;
      layerBadge.style.color = layer.ink;
      clear(readerMeta);
      readerMeta.appendChild(el('span', null, `时间 · ${fmtTime(n.at)}`));
      readerMeta.appendChild(el('span', null, n.hasRef ? '有原话出处' : '独立留存 · 暂无引用原话'));
      clear(readerRel); readerRel.hidden = true;
      readerText.textContent = n.label || '（空）';
      readerText.scrollTop = 0;
      const factId = String(n.id).replace(/^fact:/, '');
      try {
        const d = await apiGet(`facts/detail?id=${encodeURIComponent(factId)}`);
        if (token !== pickToken || !d.found) return;
        readerText.textContent = d.fact.text || n.label || '（空）';
        clear(readerMeta);
        readerMeta.appendChild(el('span', null, `时间 · ${fmtTime(d.fact.at || n.at)}`));
        readerMeta.appendChild(el('span', null, `层级 · ${d.fact.layer || n.layer || '—'}`));
        readerMeta.appendChild(el('span', null, d.raw ? '有原话出处' : '独立留存 · 暂无引用原话'));
        if (d.fact.ref) readerMeta.appendChild(el('span', { class: 'mono' }, `出处 ${d.fact.ref}`));
        const older = d.supersedesChain || [];
        const newer = d.supersededBy || [];
        if (older.length || newer.length || (d.cards || []).length) {
          clear(readerRel); readerRel.hidden = false;
          if (older.length) readerRel.appendChild(el('div', null, `这条新记录取代了 ${older.length} 条旧记录`, el('span', { class: 'orbit-rel-text' }, older[0].text || '')));
          if (newer.length) readerRel.appendChild(el('div', null, `这条旧记录已被 ${newer.length} 条新记录取代`, el('span', { class: 'orbit-rel-text' }, newer[0].text || '')));
          if ((d.cards || []).length) readerRel.appendChild(el('div', null, `有 ${d.cards.length} 张方法卡支撑这条记忆`));
        }
      } catch (e) {
        if (token !== pickToken) return;
        // 详情接口偶发失败时保留已经拿到的摘要，不把阅读区变成报错白块。
        readerMeta.appendChild(el('span', { class: 'orbit-meta-warn' }, '全文读取失败，当前显示摘要'));
      }
    }

    groups.forEach((g, gi) => {
      g.items.forEach((n, i) => {
        const angle = g.offset + (i * Math.PI * 2) / Math.max(1, g.items.length);
        const x = 50 + Math.cos(angle) * g.radius;
        const y = 50 + Math.sin(angle) * g.radius;
        const layer = orbitLayer(n);
        const dot = el('button', {
          class: `orbit-dot${n.old ? ' old' : ''}`,
          type: 'button',
          title: n.label || '',
          'aria-pressed': 'false',
          'aria-label': `${n.old ? '已取代旧记录' : '有效事实'}，${outputLayerName(layer)}，${fmtTime(n.at)}：${n.label || ''}`,
          style: { left: `${x.toFixed(2)}%`, top: `${y.toFixed(2)}%` },
        });
        dot.style.setProperty('--dot', layer.color);
        dot.style.setProperty('--dot-soft', layer.soft);
        dot.addEventListener('click', () => pick(n));
        map.appendChild(dot);
        dots.push({ dot, n });
      });
    });
    if (dots.length) pick(dots[0].n);

    const counts = new Map();
    for (const n of live) counts.set(n.layer || '—', (counts.get(n.layer || '—') || 0) + 1);
    const legend = el('div', { class: 'orbit-legend' },
      ...Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([key, num]) => {
        const layer = orbitLayer({ layer: key });
        return el('span', { class: 'orbit-key' }, el('i', { style: { background: layer.color } }), `${layer.name} ${key} · ${num}`);
      }),
      old.length ? el('span', { class: 'orbit-key' }, el('i', { class: 'hollow' }), `旧记录 · ${old.length}`) : null,
      el('span', { class: 'orbit-note' }, `越靠内越新 · 近期 ${live.length} 条有效事实${rawCount ? ` · 关联原话 ${rawCount}` : ''}`),
    );
    const more = el('button', {
      class: 'btn ghost small orbit-more', type: 'button',
      on: { click: () => { state.sub.memory = 'graph'; setPage('memory', true); } },
    }, '打开记忆年轮 ↗');

    return el('div', { class: 'card orbit-card' },
      el('h2', { class: 'card-title' }, '记忆轨道图', el('span', { class: 'hint' }, '越靠内越新 · 点圆点读全文'), more),
      facts.length
        ? el('div', { class: 'orbit-grid' }, el('div', { class: 'orbit-map-wrap' }, map), reader)
        : emptyBox('暂无记忆轨道', '记下带出处的有效事实后，这里会出现它们的轨道。'),
      legend,
    );
  }
  function outputLayerName(layer) { return layer && layer.name ? layer.name : '记录'; }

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
    const GROUP_META = {
      advanced: ['drawer', '进阶整理', '合并、反思、归纳、导出这些「整理记忆」的动作，按需开'],
      personal: ['book', '个人记录', '日记、信件、里程碑这些写给自己看的东西'],
      experimental: ['sparkle', '实验功能', '还在打磨的能力；开了可能变，关掉不影响基础记忆'],
    };
    const gm = GROUP_META[groupId] || ['drawer', grp ? grp.name : '模块', ''];
    if (grp) list.appendChild(el('div', { class: 'group-head' }, icon(gm[0], 18), el('strong', null, gm[1]), el('span', null, gm[2] || '')));
    for (const m of (grp ? grp.modules : [])) {
      const row = el('div', { class: 'mod-row', dataset: { tool: m.tool } });
      const expandBtn = el('button', { class: 'mod-expand', type: 'button', 'aria-expanded': 'false', 'aria-label': `展开 ${m.name} 详情` },
        (() => { const s = svgEl('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': 'true' }); s.appendChild(svgEl('path', { d: 'M9 6l6 6-6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); return s; })(),
      );
      const stateBadge = el('span', { class: `badge ${m.state === 'on' ? 'ok' : m.state === 'off' ? 'muted' : 'warn'}` }, m.state === 'on' ? '已开启' : m.state === 'off' ? '已关闭' : m.stateText);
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
          el('div', { class: 'mod-name' }, m.name, stateBadge),
          el('div', { class: 'mod-purpose' }, m.purpose),
        ),
        sw,
      );
      const body = el('div', { class: 'mod-body' },
        el('dl', null,
          el('dt', null, '内部标识'), el('dd', null, el('span', { class: 'mono' }, m.tool)),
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

  // 原话时间线（搜索/角色筛选下推到服务端全库检索，不再只过滤已加载的 80 条）
  const RAW_PAGE_LIMIT = 80;
  async function renderRaw(seq) {
    // 一次性目标：从潮汐点进来时，把它换成服务端日期筛选；其它入口进来仍是全部日期。
    const pendingDay = state.rawTarget && state.rawTarget.day ? String(state.rawTarget.day) : '';
    state.rawTarget = null;
    let activeDay = pendingDay;
    let revealPending = !!pendingDay;
    const roleSel = el('select', { class: 'select', style: { width: 'auto' }, 'aria-label': '按角色筛选' },
      el('option', { value: '' }, '全部角色'),
      el('option', { value: '用户' }, '用户'),
      el('option', { value: '助手' }, '助手'),
    );
    const search = el('input', { class: 'input', type: 'search', placeholder: '搜原话关键字（全库检索）…', style: { maxWidth: '280px' }, 'aria-label': '搜索原话' });
    const info = el('span', { class: 'muted', id: 'rawSearchInfo', 'aria-live': 'polite' }, '');
    const scopeText = el('span', { class: 'raw-scope-text' });
    const clearDayBtn = el('button', { class: 'raw-scope-clear', type: 'button', title: '取消日期筛选，回到最近的原话' }, '查看全部日期');
    const scope = el('div', { class: 'raw-scope', hidden: true },
      el('span', { class: 'raw-scope-pin', 'aria-hidden': 'true' }), scopeText, clearDayBtn);
    const listWrap = el('div', { class: 'raw-days' });
    const bar = el('div', { class: 'row', style: { marginBottom: '12px' } }, roleSel, search, el('span', { class: 'spacer' }), info);
    swap(seq, el('div', { class: 'card raw-card' }, bar, scope, listWrap));

    let reqSeq = 0, loaded = [], hasMore = false;
    clearDayBtn.addEventListener('click', () => { activeDay = ''; scope.hidden = true; load(); search.focus(); });
    // 每一天是一张独立日笺：左栏撕历牌只写这一天，右栏只放这一天的原话；
    // 下一天重新开一张，不靠一条细线猜自己滚进哪天了。
    function rawDayBlock(meta, records, { target = false, filteredOut = false } = {}) {
      const headId = `rawDay-${meta.key}-${target ? 'target' : 'list'}`;
      const roleBits = [];
      const nUser = records.filter((r) => r.who === '用户').length;
      const nAssistant = records.filter((r) => r.who === '助手').length;
      if (nUser) roleBits.push(`用户 ${nUser}`);
      if (nAssistant) roleBits.push(`助手 ${nAssistant}`);
      const rail = el('div', { class: 'raw-day-rail', 'aria-hidden': 'true' },
        el('span', { class: 'raw-day-year' }, meta.year === '—' ? '未记日期' : `${meta.year}年${meta.month}月`),
        el('strong', { class: 'raw-day-num' }, meta.day),
        el('span', { class: 'raw-day-week' }, meta.weekday || '—'),
        meta.relative ? el('span', { class: 'raw-day-rel' }, meta.relative) : null,
      );
      const main = el('div', { class: 'raw-day-main' },
        el('header', { class: 'raw-day-head' },
          el('h3', { class: 'raw-day-title', id: headId, tabindex: '-1' }, meta.full,
            meta.relative ? el('span', { class: 'raw-day-badge' }, meta.relative) : null),
          el('span', { class: 'raw-day-stats' }, `${records.length} 条原话${roleBits.length ? ` · ${roleBits.join(' · ')}` : ''}`),
        ),
        records.length
          ? el('div', { class: 'list raw-day-list' }, ...records.map((r) => rawItem(r)))
          : el('div', { class: 'raw-day-empty', role: 'status' },
              el('strong', null, filteredOut ? '这一天没有符合当前筛选的公开原话' : '这一天没有公开原话'),
              el('span', null, filteredOut ? '日期没有被清掉；试着清空关键字，或把角色切回「全部角色」。' : '空戳也是日子的一部分；私密与隔离记录不会在这里显示。')),
      );
      return el('section', { class: 'raw-day' + (target ? ' is-target' : ''), dataset: { day: meta.key, tone: String(meta.tone) }, 'aria-labelledby': headId }, rail, main);
    }
    const recordKey = (r) => String(r.uid || r.rid || `${r.at}:${r.who}:${r.text}`);
    function moreFooter(dayMeta) {
      const note = hasMore
        ? (dayMeta ? `已显示当天最近 ${loaded.length} 条，更早的原话还没翻完` : `已显示最近 ${loaded.length} 条，更早的原话还没翻完`)
        : (dayMeta ? '这一天的公开原话已经全部翻到' : '公开原话已经翻到最早一条');
      const foot = el('div', { class: 'raw-more' }, el('span', { class: 'raw-more-note' }, note));
      if (hasMore) {
        const btn = el('button', { class: 'raw-more-btn', type: 'button', title: '保持当前日期、角色与关键字筛选，继续加载更早的原话' }, '继续往前翻');
        btn.addEventListener('click', () => load({ append: true }));
        foot.appendChild(btn);
      } else foot.appendChild(el('span', { class: 'raw-more-end', role: 'status' }, dayMeta ? '这一天的书页到底了' : '时间线的书页到底了'));
      return foot;
    }
    async function load({ append = false } = {}) {
      const my = ++reqSeq;
      const dayMeta = activeDay ? rawDayMeta(activeDay) : null;
      scope.hidden = !dayMeta;
      if (dayMeta) scopeText.textContent = `正在翻阅 ${dayMeta.full} · ${dayMeta.weekday}${dayMeta.relative ? ` · ${dayMeta.relative}` : ''}`;
      const oldMoreBtn = append ? listWrap.querySelector('.raw-more-btn') : null;
      if (append && oldMoreBtn) { oldMoreBtn.disabled = true; oldMoreBtn.textContent = '正在翻到更早的原话…'; }
      else { clear(listWrap); listWrap.appendChild(loadingBox('检索原话…')); }
      const offset = append ? loaded.length : 0;
      const qs = new URLSearchParams({ limit: String(RAW_PAGE_LIMIT), offset: String(offset) });
      const kw = search.value.trim(); const role = roleSel.value;
      if (kw) qs.set('q', kw);
      if (role) qs.set('role', role);
      if (activeDay) qs.set('date', activeDay);
      let data;
      try { data = await apiGet('raw?' + qs.toString()); }
      catch (e) {
        if (my !== reqSeq || !alive(seq)) return;
        if (append && oldMoreBtn) { oldMoreBtn.disabled = false; oldMoreBtn.textContent = '继续往前翻'; toast(String((e && e.message) || e), true); }
        else { clear(listWrap); listWrap.appendChild(errorBox(String((e && e.message) || e))); }
        return;
      }
      if (my !== reqSeq || !alive(seq)) return;
      const page = Array.isArray(data.records) ? data.records : [];
      if (!append) loaded = [];
      const seen = new Set(loaded.map(recordKey));
      let fresh = 0;
      for (const r of page) { const k = recordKey(r); if (seen.has(k)) continue; seen.add(k); loaded.push(r); fresh++; }
      hasMore = !!data.truncated && fresh > 0;
      clear(listWrap);
      if (dayMeta) {
        const filterBits = [];
        if (kw) filterBits.push(`关键字「${kw}」`);
        if (role) filterBits.push(`角色「${role}」`);
        info.textContent = `服务端全库检索 · 已加载 ${loaded.length} 条${hasMore ? `（已显示最近 ${loaded.length} 条，还有更早的）` : ''} · 只看 ${dayMeta.full}${filterBits.length ? ` · 筛选 ${filterBits.join(' + ')}` : ''} · 私密/隔离原话不展示`;
        const section = rawDayBlock(dayMeta, loaded, { target: true, filteredOut: filterBits.length > 0 });
        listWrap.appendChild(section);
        if (loaded.length) listWrap.appendChild(moreFooter(dayMeta));
        if (revealPending) {
          revealPending = false;
          // 潮汐卡片常在页面下方；换页后把目标日笺滚到视野中，并把焦点交给日期标题。
          requestAnimationFrame(() => {
            if (!alive(seq)) return;
            try { section.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' }); } catch { /* older engines */ }
            const title = section.querySelector('.raw-day-title');
            if (title) { try { title.focus({ preventScroll: true }); } catch { /* ignore */ } }
          });
        }
        return;
      }
      if (!loaded.length) { info.textContent = '服务端全库检索 · 已加载 0 条 · 没有符合条件的公开原话'; listWrap.appendChild(emptyBox('没有符合条件的原话', '原话由对话自动落盘；原文轨永不改写。')); return; }
      // 接口按新→旧返回；这里只在客户端按本地日历日切栏，不改原话、不重新排序。
      const groups = [];
      for (const r of loaded) {
        const meta = rawDayMeta(r.at);
        let group = groups[groups.length - 1];
        if (!group || group.meta.key !== meta.key) { group = { meta, records: [] }; groups.push(group); }
        group.records.push(r);
      }
      for (const group of groups) listWrap.appendChild(rawDayBlock(group.meta, group.records));
      listWrap.appendChild(moreFooter(null));
      info.textContent = `服务端全库检索 · 已加载 ${loaded.length} 条${hasMore ? `（已显示最近 ${loaded.length} 条，还有更早的）` : '（已到末尾）'} · 按天分成 ${groups.length} 栏 · 私密/隔离原话不展示`;
    }
    function rawItem(r) {
      const isUser = r.who === '用户';
      const stamp = fmtTime(r.at);
      const clock = stamp.includes(' ') ? stamp.split(' ')[1] : stamp;
      const iso = dayKeyOf(r.at) ? new Date(Number(r.at)).toISOString() : '';
      const item = el('div', { class: 'item raw-item', dataset: { rid: r.rid || r.uid || '' } });
      const head = el('div', { class: 'item-head', tabindex: '0', role: 'button', 'aria-expanded': 'false' },
        el('span', { class: `who ${isUser ? 'user' : 'assistant'}` }, r.who || '未知'),
        el('time', { class: 'when', datetime: iso, title: Number(r.at) ? stamp : '时间未知' }, clock),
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
              ' ', el('button', { class: 'btn ghost small', type: 'button', on: { click: () => { state.sub.memory = 'facts'; setPage('memory'); setTimeout(() => { const elx = document.getElementById('factSearch'); if (elx) { elx.value = String(f.id); elx.dispatchEvent(new Event('input')); elx.focus(); } }, 300); } } }, '在事实页查看'),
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
    let tmr = 0;
    search.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(load, 300); });
    roleSel.addEventListener('change', load);
    await load();
  }

  // 事实（只展示当前有效；搜索/按层筛选下推到服务端全库）
  const FACTS_PAGE_LIMIT = 300;
  async function renderFacts(seq) {
    const first = await apiGet(`facts?limit=${FACTS_PAGE_LIMIT}`);
    if (!alive(seq)) return;
    const layerSel = el('select', { class: 'select', style: { width: 'auto' }, 'aria-label': '按层筛选' },
      el('option', { value: '' }, `全部层（${first.total}）`),
      ...Object.entries(first.layers || {}).sort().map(([k, v]) => el('option', { value: k }, `${k}（${v}）`)),
    );
    const search = el('input', { class: 'input', id: 'factSearch', type: 'search', placeholder: '搜事实关键字（全库检索，或输入 id）…', style: { maxWidth: '280px' }, 'aria-label': '搜索事实' });
    const info = el('span', { class: 'muted', id: 'factSearchInfo' }, '');
    const listWrap = el('div', { class: 'list' });
    const bar = el('div', { class: 'row', style: { marginBottom: '12px' } }, layerSel, search, el('span', { class: 'spacer' }), info);
    swap(seq, el('div', { class: 'card' }, bar, listWrap));

    let reqSeq = 0;
    async function load() {
      const my = ++reqSeq;
      clear(listWrap); listWrap.appendChild(loadingBox('检索事实…'));
      const qs = new URLSearchParams({ limit: String(FACTS_PAGE_LIMIT) });
      const kw = search.value.trim(); const layer = layerSel.value;
      if (kw) qs.set('q', kw);
      if (layer) qs.set('layer', layer);
      let data;
      try { data = await apiGet('facts?' + qs.toString()); }
      catch (e) { if (my !== reqSeq || !alive(seq)) return; clear(listWrap); listWrap.appendChild(errorBox(String((e && e.message) || e))); return; }
      if (my !== reqSeq || !alive(seq)) return;
      const shown = data.facts || [];
      info.textContent = `服务端全库检索 · 共 ${data.total} 条有效事实，命中 ${data.matched ?? shown.length} 条${data.truncated ? `（列表上限 ${FACTS_PAGE_LIMIT}，请加关键字/按层缩小）` : ''} · 被取代/缺出处/重复项不展示`;
      clear(listWrap);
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
          if (d.calibration) body.appendChild(el('div', { class: 'calibration-line' }, calibrationText(d.calibration)));
          if (d.raw) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '出处原话（永不改写）',
              ' ', el('button', { class: 'btn ghost small', type: 'button', id: `gotoRaw-${f.id}`, on: { click: () => { state.sub.memory = 'raw'; setPage('memory'); setTimeout(() => { const elx = document.querySelector('input[aria-label="搜索原话"]'); if (elx) { elx.value = String(d.fact.ref || ''); elx.dispatchEvent(new Event('input')); elx.focus(); } }, 350); } } }, '在原话时间线定位 ↗')));
            body.appendChild(el('div', { class: 'mini' }, el('div', { class: 'muted' }, `${d.raw.who || ''} · ${fmtTime(d.raw.at)}`), el('div', { class: 'raw-text' }, d.raw.text)));
          } else if (d.fact.hasRef) {
            body.appendChild(el('h4', { class: 'muted', style: { margin: '10px 0 4px' } }, '出处原话（永不改写）'));
            body.appendChild(el('div', { class: 'mini muted' }, `出处 ${d.fact.ref} 当前不可见（原话可能属于私密/隔离记录或已被归档），仅展示事实摘要。`));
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
    let tmr = 0;
    search.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(load, 300); });
    layerSel.addEventListener('change', load);
    await load();
  }

  // 记忆库 · 关系图：把旧「记忆年轮」搬进工作台，数据接当前记忆库而不是旧静态页。
  const RING_LAYERS = {
    L1: { name: '决定', color: '#ff9f7f', soft: '#fff0e8', ink: '#98523a' },
    L2: { name: '事实', color: '#ffd479', soft: '#fff6dd', ink: '#8a6518' },
    L3: { name: '教训', color: '#a8e6a1', soft: '#ebf8e9', ink: '#3f7a3a' },
    L4: { name: '原则', color: '#9fd0ff', soft: '#e9f3ff', ink: '#356c9f' },
    L5: { name: '偏好', color: '#d7b3ff', soft: '#f4ebff', ink: '#7048a0' },
  };
  const RING_CATS = [
    { k: '端口与入口', c: '#7fd1ff', re: /端口|入口|7227|18800|5200|5100|网关|反向代理|宿主|转发|监听/i },
    { k: '插件与配置', c: '#9fb8ff', re: /插件|plugin|bundle|cordis|配置|config|profile|模块|module|yml|yaml|package\.json/i },
    { k: '进程与服务', c: '#7fe0c0', re: /进程|pid|PID|启动|重启|服务|热重载|stop|process|看门狗/i },
    { k: '编码与文件', c: '#ffd479', re: /编码|BOM|UTF|乱码|文件|路径|备份|目录|读写|\.py|\.js|\.mjs|\.json/i },
    { k: '画图与提示词', c: '#ffb0d0', re: /画|图|prompt|LoRA|ckpt|ComfyUI|姿势|表情|出图|lora|seed|cfg/i },
    { k: '记忆与台账', c: '#c9a6ff', re: /记忆|台账|事实|原文|brain|facts|raw|经验|压缩|摘要|召回/i },
    { k: '网络与代理', c: '#8fd3ff', re: /代理|proxy|clash|mihomo|节点|订阅|DNS|网络|CDN|机场/i },
    { k: '雨课堂与刷课', c: '#ffd0a0', re: /雨课堂|刷课|视频|课件|作业|测验|学堂|yuketang/i },
    { k: '浏览器自动化', c: '#a8e6a1', re: /浏览器|Edge|Chrome|Playwright|CDP|9222|标签页|自动化|iframe/i },
    { k: '语音与声音', c: '#ffc4a0', re: /语音|TTS|音色|SoVITS|IndexTTS|移调|合成|mp3|silk/i },
    { k: '他的口味', c: '#ffe08a', re: /喜欢|口味|偏好|难受|哄|抱|亲|爱吃|甜|咸|奶茶|豆腐脑/i },
    { k: '其它', c: '#93a4b8', re: /$^/ },
  ];
  const RING_TZ = 480 * 60000, RING_DAY = 86400000, RING_TAU = Math.PI * 2;
  const ringDayKey = (ms) => new Date(ms + RING_TZ).toISOString().slice(0, 10);
  const ringJitter = (s) => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) % 997; return h / 997 - 0.5; };
  const ringCat = (text) => { for (let i = 0; i < RING_CATS.length; i++) if (RING_CATS[i].re.test(text)) return i; return RING_CATS.length - 1; };
  const ringExcerpt = (s, n = 88) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
  function fmtRingTime(item) {
    if (!item.at) return '—';
    if (item.dateOnly) return new Date(item.at + RING_TZ).toISOString().slice(0, 10);
    return fmtTime(item.at);
  }

  async function renderGraph(seq) {
    const data = await apiGet('rings');
    if (!alive(seq)) return;
    const rawData = Array.isArray(data.raw) ? data.raw : [];
    const facts = Array.isArray(data.facts) ? data.facts : [];
    const oldFacts = Array.isArray(data.old) ? data.old : [];
    const marks = Array.isArray(data.marks) ? data.marks : [];
    if (!rawData.length) {
      swap(seq, el('div', { class: 'card' }, el('h2', { class: 'card-title' }, '记忆年轮'), emptyBox('还没有可以点亮的星', '等原文轨里有了记录，年轮就会一圈圈长出来。')));
      return;
    }

    // ── 几何：一天一圈，话多的那天鼓起来；同一类事实落在同一个扇区。
    const groups = new Map();
    for (const r of rawData) {
      const t = Number(r[0]) || 0; if (!t) continue;
      const k = ringDayKey(t); if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const dayList = [...groups.keys()].sort();
    const D = dayList.length;
    const DAYRISE = Math.min(92, 800 / Math.max(1, D));
    const TURNS = 0.82, SLICE = RING_TAU / RING_CATS.length, D0 = 2200;
    const dayInfo = dayList.map((k) => {
      const arr = groups.get(k);
      return { k, arr, R: 122 + 205 * Math.sqrt(Math.min(1, arr.length / 420)) };
    });
    const dayIndex = new Map(dayList.map((k, i) => [k, i]));
    const nearestDay = (ms) => {
      const exact = dayIndex.get(ringDayKey(ms));
      if (exact !== undefined) return exact;
      let best = 0, dist = Infinity;
      for (let i = 0; i < D; i++) { const d = Math.abs(new Date(dayInfo[i].k + 'T00:00:00+08:00').getTime() - ms); if (d < dist) { dist = d; best = i; } }
      return best;
    };
    const rawPts = [];
    let maxR = 0;
    for (let di = 0; di < D; di++) {
      const { k, arr, R } = dayInfo[di];
      const start = new Date(k + 'T00:00:00+08:00').getTime();
      const span = Math.max(1, Math.min(RING_DAY, (arr[arr.length - 1][0] - start) + 1));
      for (let j = 0; j < arr.length; j++) {
        const r = arr[j];
        const frac = arr.length > 1 ? Math.max(0, Math.min(1, (r[0] - start) / span)) : 0;
        const a = di * TURNS * RING_TAU + frac * TURNS * RING_TAU * 0.98;
        const rr = R * (1 + 0.06 * Math.sin(j * 0.7));
        maxR = Math.max(maxR, rr);
        rawPts.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, y: (di - (D - 1) / 2) * DAYRISE + (j / arr.length) * DAYRISE * 0.9 - DAYRISE * 0.45, a, di, t: r[0], at: r[0], w: r[1], text: r[2], rid: r[3], uid: r[4] || '' });
      }
    }
    const rawByRef = new Map();
    rawPts.forEach((p, i) => { if (p.rid) rawByRef.set(String(p.rid), i); if (p.uid) rawByRef.set(String(p.uid), i); });
    const factPts = facts.map((f, i) => {
      const di = nearestDay(f.at), base = dayInfo[di], ci = ringCat(f.text);
      const a = -Math.PI / 2 + ci * SLICE + SLICE * 0.92 * ringJitter(f.id || f.text);
      const R = base.R + 62 + (ci % 2) * 16 + ringJitter((f.id || '') + 'r') * 30 + ringJitter((f.id || '') + 'R') * 16;
      maxR = Math.max(maxR, R + 4);
      return { ...f, x: Math.cos(a) * R, z: Math.sin(a) * R, y: (di - (D - 1) / 2) * DAYRISE + ringJitter((f.id || '') + 'Y') * Math.min(22, DAYRISE * 1.35), a, di, R, ci };
    });
    const factById = new Map(factPts.map((p, i) => [String(p.id), i]));
    const factsByRef = new Map();
    for (let i = 0; i < factPts.length; i++) {
      const ri = rawByRef.get(String(factPts[i].ref || ''));
      factPts[i].refIdx = ri === undefined ? -1 : ri;
      if (ri !== undefined) { if (!factsByRef.has(ri)) factsByRef.set(ri, []); factsByRef.get(ri).push(i); }
    }
    const ghostPts = oldFacts.map((f) => {
      const di = nearestDay(f.at), base = dayInfo[di], ci = ringCat(f.text);
      const a = -Math.PI / 2 + ci * SLICE + SLICE * 0.92 * ringJitter((f.id || f.text) + 'g');
      const R = base.R + 62 + (ci % 2) * 16 + ringJitter((f.id || '') + 'oldr') * 30;
      const p = { ...f, x: Math.cos(a) * R, z: Math.sin(a) * R, y: (di - (D - 1) / 2) * DAYRISE + ringJitter((f.id || '') + 'oldY') * Math.min(22, DAYRISE * 1.35), a, di, R, ci, refIdx: -1 };
      const ri = rawByRef.get(String(f.ref || '')); if (ri !== undefined) p.refIdx = ri;
      return p;
    });
    const ghostById = new Map(ghostPts.map((p, i) => [String(p.id), i]));
    const markPts = marks.map((m, i) => {
      const di = nearestDay(m.at), base = dayInfo[di], a = di * TURNS * RING_TAU + 1.15 + i * 0.2, R = base.R + 24;
      return { ...m, x: Math.cos(a) * R, z: Math.sin(a) * R, y: (di - (D - 1) / 2) * DAYRISE, a, di, R };
    });

    // ── DOM：安静的墨绿阅读卡（沿用总览） + 一块属于记忆自己的深蓝夜空。
    const stage = el('div', { class: 'ring-stage' });
    const canvas = el('canvas', { class: 'ring-canvas', tabindex: '0', role: 'img', 'aria-describedby': 'ringKeyHint', 'aria-label': `记忆年轮关系图：${rawData.length} 句原话、${facts.length} 条有效事实、${marks.length} 个里程碑` });
    const tip = el('div', { class: 'ring-tip', hidden: true, role: 'status' });
    stage.appendChild(canvas); stage.appendChild(tip);
    stage.appendChild(el('div', { class: 'ring-hud' }, el('strong', null, '记忆年轮'), el('span', null, `${rawData.length} 句原话 · ${facts.length} 条事实 · ${marks.length} 枚里程碑`), el('small', null, `${D} 天，一天一圈 · 圈鼓的地方那天话多`)));
    // 操作提示直接贴在观星台上：右键拖动早就负责平移，但以前没写出来，用户只看见「拖 = 转」。
    const ringHint = (keys, label) => el('span', { class: 'ring-hint-item' }, ...keys.map((k) => el('kbd', { class: 'ring-kbd' }, k)), el('span', null, label));
    stage.appendChild(el('div', { class: 'ring-key-hint', id: 'ringKeyHint', role: 'note', 'aria-label': '年轮操作提示' },
      ringHint(['左键拖'], '旋转'),
      ringHint(['右键拖'], '平移'),
      ringHint(['Shift', '拖'], '平移'),
      ringHint(['滚轮'], '缩放'),
      ringHint(['双击'], '复位'),
      ringHint(['点星珠'], '读全文'),
    ));
    // 角部细刻度罗盘：纯装饰（aria-hidden），只做纸上观测台的方位感，不参与命中
    (() => {
      const comp = svgEl('svg', { class: 'ring-compass', viewBox: '0 0 48 48', 'aria-hidden': 'true' });
      comp.appendChild(svgEl('circle', { cx: 24, cy: 24, r: 20, fill: 'none', stroke: '#9FD0FF', 'stroke-opacity': '.38', 'stroke-width': 1 }));
      comp.appendChild(svgEl('circle', { cx: 24, cy: 24, r: 13, fill: 'none', stroke: '#9FD0FF', 'stroke-opacity': '.22', 'stroke-width': .8, 'stroke-dasharray': '2 3' }));
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2, r1 = i % 4 === 0 ? 15.5 : 17.5, r2 = 20;
        comp.appendChild(svgEl('line', { x1: 24 + Math.cos(a) * r1, y1: 24 + Math.sin(a) * r1, x2: 24 + Math.cos(a) * r2, y2: 24 + Math.sin(a) * r2, stroke: '#9FD0FF', 'stroke-opacity': i % 4 === 0 ? '.7' : '.4', 'stroke-width': i % 4 === 0 ? 1.2 : .8 }));
      }
      comp.appendChild(svgEl('path', { d: 'M24 11l2.2 10.8L24 24l-2.2-2.2z', fill: '#FFD479', 'fill-opacity': '.9' }));
      comp.appendChild(svgEl('path', { d: 'M24 37l2.2-10.8L24 24l-2.2 2.2z', fill: '#9FD0FF', 'fill-opacity': '.55' }));
      comp.appendChild(svgEl('circle', { cx: 24, cy: 24, r: 1.4, fill: '#FFF6DE' }));
      stage.appendChild(comp);
    })();
    const reader = el('div', { class: 'orbit-reader ring-reader' });

    let spin = true, showOld = false;
    let selected = null, selectedDay = D - 1;
    const spinBtn = el('button', { class: 'ring-tool', type: 'button', 'aria-pressed': 'true', title: '空格键也可以暂停或继续自转' }, '自转 · 开');
    const oldBtn = el('button', { class: 'ring-tool', type: 'button', 'aria-pressed': 'false', title: '把被取代或归档的旧事实显示成空心珠' }, `旧记录 · ${oldFacts.length}`);
    const zoomOutBtn = el('button', { class: 'ring-tool', type: 'button', title: '缩小视野（也可滚轮或按 -）', 'aria-label': '缩小年轮视野' }, '缩小');
    const zoomInBtn = el('button', { class: 'ring-tool', type: 'button', title: '放大视野（也可滚轮或按 +）', 'aria-label': '放多年轮视野' }, '放大');
    const resetBtn = el('button', { class: 'ring-tool ring-reset', type: 'button', title: '回到初始视角并恢复自动旋转' }, '复位');
    const head = el('div', { class: 'ring-head' },
      el('h2', { class: 'card-title', style: { margin: '0' } }, '记忆年轮', el('span', { class: 'hint' }, '原话成星，事实成珠；点一颗星，右边读它和它的来处')),
      el('div', { class: 'ring-tools' }, spinBtn, oldBtn, zoomOutBtn, zoomInBtn, resetBtn),
    );
    const legend = el('div', { class: 'ring-legend' },
      el('span', { class: 'ring-key' }, el('i', { style: { background: '#7fb2ff' } }), '他说的'),
      el('span', { class: 'ring-key' }, el('i', { style: { background: '#8fe0c4' } }), '我说的'),
      el('span', { class: 'ring-key' }, el('i', { class: 'bead', style: { background: '#ffd479' } }), '事实珠'),
      el('span', { class: 'ring-key' }, el('i', { class: 'star-key' }), '里程碑'),
      el('span', { class: 'ring-layer-key' }, ...Object.entries(RING_LAYERS).map(([k, v]) => {
        const n = factPts.filter((f) => (f.layer || 'L2') === k).length;
        return el('span', { class: 'ring-key' }, el('i', { class: 'bead', style: { background: v.color } }), `${k} ${v.name} · ${n}`);
      })),
      el('span', { class: 'ring-note' }, `内圈旧 · 外圈新 · 共 ${D} 圈 · 覆盖全部可见记录；阅读卡里一条原话最多列 8 条关联事实，其余在「事实」页可查`),
    );
    const card = el('div', { class: 'card ring-card' }, head, el('div', { class: 'ring-grid' }, stage, reader), legend);
    swap(seq, card);
    if (!alive(seq)) return;

    // ── 侧边阅读卡：全文 + 可点的关系，换一颗珠子阅读卡跟着换。
    const readBadge = (text, color, soft) => {
      reader.style.setProperty('--dot', color); reader.style.setProperty('--dot-soft', soft);
      return el('span', { class: 'orbit-layer-badge', style: { background: soft, color: '#34443c' } }, text);
    };
    const relButton = (label, text, go) => el('button', { class: 'ring-rel-link', type: 'button', on: { click: go } },
      el('span', { class: 'ring-rel-kind' }, label), el('span', { class: 'ring-rel-body' }, ringExcerpt(text, 120)));
    function updateReader() {
      clear(reader);
      let badgeText = '', color = '#7fb2ff', soft = '#e8f1ff', text = '', meta = [], rel = [];
      if (!selected) return;
      if (selected.kind === 'raw') {
        const p = rawPts[selected.idx], his = p.w === 1;
        badgeText = his ? '他的原话' : '我的原话'; color = his ? '#7fb2ff' : '#69cfb4'; soft = his ? '#e8f1ff' : '#e5f8f1';
        text = p.text; meta = [`时间 · ${fmtRingTime(p)}`, his ? '说话人 · 他' : '说话人 · 我（助手）', p.rid ? `编号 · ${p.rid}` : ''].filter(Boolean);
        const refs = factsByRef.get(selected.idx) || [];
        if (refs.length) {
          rel.push(el('div', { class: 'ring-rel-label' }, `被 ${refs.length} 条有效事实引用`));
          refs.slice(0, 8).forEach((fi) => { const f = factPts[fi]; rel.push(relButton(`${f.layer} · ${(RING_LAYERS[f.layer] || RING_LAYERS.L2).name}`, f.text, () => select({ kind: 'fact', idx: fi }))); });
          if (refs.length > 8) rel.push(el('div', { class: 'ring-rel-more' }, `还有 ${refs.length - 8} 条，点上面任意一条可在年轮上继续看。`));
        } else rel.push(el('div', { class: 'ring-rel-empty' }, '这句话暂时没有被有效事实引用，是一颗自由的原话星。'));
      } else if (selected.kind === 'fact') {
        const p = factPts[selected.idx], L = RING_LAYERS[p.layer] || RING_LAYERS.L2;
        badgeText = `${p.layer} · ${L.name}`; color = L.color; soft = L.soft;
        text = p.text; meta = [`时间 · ${fmtRingTime(p)}`, `层级 · ${p.layer} · ${L.name}`, `扇区 · ${RING_CATS[p.ci].k}`];
        if (p.refIdx >= 0) rel.push(relButton('出自原话', rawPts[p.refIdx].text, () => select({ kind: 'raw', idx: p.refIdx })));
        else if (p.ref) rel.push(el('div', { class: 'ring-rel-empty' }, `标了出处 ${p.ref}，对应的原话不在当前可见的记录里。`));
        if (p.supersedes) {
          if (ghostById.has(String(p.supersedes))) { const gi = ghostById.get(String(p.supersedes)); rel.push(relButton('取代了旧记录', ghostPts[gi].text, () => { setOld(true); select({ kind: 'old', idx: gi }); })); }
          else rel.push(el('div', { class: 'ring-rel-empty' }, `取代了旧记录 ${p.supersedes}（那条不在当前可见记录里）。`));
        }
        if (!rel.length) rel.push(el('div', { class: 'ring-rel-empty' }, '独立留存的记录，暂无引用或取代关系。'));
      } else if (selected.kind === 'old') {
        const p = ghostPts[selected.idx], L = RING_LAYERS[p.layer] || RING_LAYERS.L2;
        badgeText = `${p.layer} · 旧记录`; color = '#b9a486'; soft = '#f4eee3';
        text = p.text; meta = [`时间 · ${fmtRingTime(p)}`, `层级 · ${p.layer} · ${L.name}`, '状态 · 已被取代或归档（旧条目保留可回查）'];
        if (p.by && factById.has(String(p.by))) { const fi = factById.get(String(p.by)); rel.push(relButton('被这条新记录取代', factPts[fi].text, () => select({ kind: 'fact', idx: fi }))); }
        if (p.refIdx >= 0) rel.push(relButton('它曾引用的原话', rawPts[p.refIdx].text, () => select({ kind: 'raw', idx: p.refIdx })));
        if (!rel.length) rel.push(el('div', { class: 'ring-rel-empty' }, '旧条目只留痕，不再被检索为有效事实。'));
      } else {
        const p = markPts[selected.idx];
        badgeText = `里程碑 · ${p.kind}`; color = '#f0bb3e'; soft = '#fff4cf';
        text = p.text; meta = [`时间 · ${fmtRingTime(p)}`, `类别 · ${p.kind}`, '白核金环 · 永不衰减的标记'];
        rel.push(el('div', { class: 'ring-rel-empty' }, '里程碑是自己的一束光，不挂在事实引用链上。'));
      }
      const relBox = el('div', { class: 'orbit-reader-rel ring-reader-rel' }, ...rel);
      reader.appendChild(el('div', { class: 'orbit-reader-head' }, el('span', { class: 'orbit-eyebrow' }, '选中的记忆'), readBadge(badgeText, color, soft), el('span', { class: 'orbit-reader-hint' }, '点年轮上的星珠切换')));
      reader.appendChild(el('div', { class: 'orbit-reader-text ring-reader-text' }, text));
      reader.appendChild(relBox);
      reader.appendChild(el('div', { class: 'orbit-reader-meta' }, ...meta.map((m) => el('span', null, m))));
    }
    function select(hit) {
      selected = hit;
      const list = hit.kind === 'raw' ? rawPts : hit.kind === 'fact' ? factPts : hit.kind === 'old' ? ghostPts : markPts;
      selectedDay = list[hit.idx] ? list[hit.idx].di : D - 1;
      updateReader();
    }
    if (factPts.length) select({ kind: 'fact', idx: factPts.length - 1 });
    else if (marks.length) select({ kind: 'mark', idx: marks.length - 1 });
    else select({ kind: 'raw', idx: rawPts.length - 1 });
    function setOld(on) {
      showOld = !!on; oldBtn.setAttribute('aria-pressed', showOld ? 'true' : 'false');
      oldBtn.textContent = showOld ? `旧记录 · ${oldFacts.length} · 开` : `旧记录 · ${oldFacts.length}`;
      // 把历史回声收起时，别让阅读卡停在一颗已经看不见的旧珠上。
      if (!showOld && selected && selected.kind === 'old') {
        const old = ghostPts[selected.idx];
        if (old && old.by && factById.has(String(old.by))) select({ kind: 'fact', idx: factById.get(String(old.by)) });
        else if (factPts.length) select({ kind: 'fact', idx: factPts.length - 1 });
      }
    }
    oldBtn.addEventListener('click', () => setOld(!showOld));
    spinBtn.addEventListener('click', () => { spin = !spin; spinBtn.setAttribute('aria-pressed', spin ? 'true' : 'false'); spinBtn.textContent = spin ? '自转 · 开' : '已暂停'; });

    // ── Canvas 夜空：预渲染底图；年轮、事实珠、连线每帧按视角投影。
    const g = canvas.getContext('2d');
    let W = 0, H = 0, dpr = 1, sky = null, zoom = 0.6;
    let yaw = 0.72, pitch = -0.16, panX = 0, panY = 0;
    canvas.dataset.pan = '0,0';
    const fitZoom = (w, h) => Math.max(0.12, Math.min(1.25, Math.min((h * 0.44) / Math.max(60, ((D - 1) * DAYRISE + DAYRISE * 1.6) / 2), (w * 0.44) / Math.max(220, maxR + 26))));
    function paintSky() {
      sky = document.createElement('canvas'); sky.width = Math.max(1, Math.round(W * dpr)); sky.height = Math.max(1, Math.round(H * dpr));
      const c = sky.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bg = c.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, '#060a19'); bg.addColorStop(0.46, '#0a1226'); bg.addColorStop(0.78, '#17172a'); bg.addColorStop(1, '#2a1e20');
      c.fillStyle = bg; c.fillRect(0, 0, W, H);
      let glow = c.createRadialGradient(W * 0.26, H * 0.24, 0, W * 0.26, H * 0.24, Math.max(W, H) * 0.68);
      glow.addColorStop(0, 'rgba(66,122,220,.16)'); glow.addColorStop(0.55, 'rgba(56,104,180,.045)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, W, H);
      glow = c.createRadialGradient(W * 0.7, H * 0.82, 0, W * 0.7, H * 0.82, Math.max(W, H) * 0.62);
      glow.addColorStop(0, 'rgba(230,158,92,.105)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, W, H);
      // 淡星云：三团很轻的靛/青/紫雾，只增加一点观测台的呼吸感
      glow = c.createRadialGradient(W * 0.52, H * 0.44, 0, W * 0.52, H * 0.44, Math.max(W, H) * 0.42);
      glow.addColorStop(0, 'rgba(120,150,255,.075)'); glow.addColorStop(0.6, 'rgba(90,120,220,.028)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, W, H);
      glow = c.createRadialGradient(W * 0.18, H * 0.7, 0, W * 0.18, H * 0.7, Math.max(W, H) * 0.34);
      glow.addColorStop(0, 'rgba(120,220,200,.05)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, W, H);
      glow = c.createRadialGradient(W * 0.86, H * 0.2, 0, W * 0.86, H * 0.2, Math.max(W, H) * 0.3);
      glow.addColorStop(0, 'rgba(190,140,255,.045)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, W, H);
      let seed = 73939133;
      const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      c.fillStyle = '#edf4ff';
      for (let i = 0; i < Math.round(W * H / 5200); i++) {
        const x = rnd() * W, y = rnd() * H, r = rnd() < 0.88 ? rnd() * 0.9 + 0.25 : rnd() * 1.45 + 0.7;
        c.globalAlpha = (rnd() * 0.42 + 0.12) * (1 - y / H * 0.42); c.beginPath(); c.arc(x, y, r, 0, RING_TAU); c.fill();
      }
      c.globalAlpha = 1;
    }
    function resize() {
      const rect = canvas.getBoundingClientRect();
      W = Math.max(280, Math.round(rect.width || stage.clientWidth || 520)); H = Math.max(300, Math.round(rect.height || stage.clientHeight || 580));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      paintSky(); zoom = fitZoom(W, H);
    }
    resize();
    const rawN = rawPts.length, rawX = new Float32Array(rawN), rawY = new Float32Array(rawN), rawS = new Float32Array(rawN);
    function projected(p, cy, sy, cp, sp) {
      const x = p.x * cy - p.z * sy, z0 = p.x * sy + p.z * cy;
      const y = p.y * cp - z0 * sp, z = p.y * sp + z0 * cp;
      const s = (D0 / zoom) / ((D0 / zoom) + z);
      return { x: W / 2 + panX + x * s * zoom, y: H / 2 + panY + y * s * zoom, z, s };
    }
    function screenPositions() {
      const obj = { cy: Math.cos(yaw), sy: Math.sin(yaw), cp: Math.cos(pitch), sp: Math.sin(pitch) };
      for (let i = 0; i < rawN; i++) { const p = rawPts[i], q = projected(p, obj.cy, obj.sy, obj.cp, obj.sp); rawX[i] = q.x; rawY[i] = q.y; rawS[i] = q.s; }
      obj.f = factPts.map((p) => projected(p, obj.cy, obj.sy, obj.cp, obj.sp));
      obj.g = ghostPts.map((p) => projected(p, obj.cy, obj.sy, obj.cp, obj.sp));
      obj.m = markPts.map((p) => projected(p, obj.cy, obj.sy, obj.cp, obj.sp));
      return obj;
    }
    // 命中测试只依赖当前投影和指针位置，不能依赖上一帧的 hover：
    // 按住鼠标时 draw() 不计算悬停，快速点击的 pointerup 读到的 hover 可能是 null。
    function hitAt(px, py, view) {
      let best = null, score = 1;
      for (let i = 0; i < rawN; i++) { const dx = rawX[i] - px, dy = rawY[i] - py, d = dx * dx + dy * dy; if (d < 8.5 * 8.5) { const sc = d / (8.5 * 8.5); if (sc < score) { score = sc; best = { kind: 'raw', idx: i, x: rawX[i], y: rawY[i] }; } } }
      for (let i = 0; i < factPts.length; i++) { const dx = view.f[i].x - px, dy = view.f[i].y - py, d = dx * dx + dy * dy; if (d < 10.5 * 10.5) { const sc = d / (10.5 * 10.5) * 0.92; if (sc < score) { score = sc; best = { kind: 'fact', idx: i, x: view.f[i].x, y: view.f[i].y }; } } }
      if (showOld) for (let i = 0; i < ghostPts.length; i++) { const dx = view.g[i].x - px, dy = view.g[i].y - py, d = dx * dx + dy * dy; if (d < 9 * 9) { const sc = d / 81 * 0.95; if (sc < score) { score = sc; best = { kind: 'old', idx: i, x: view.g[i].x, y: view.g[i].y }; } } }
      for (let i = 0; i < markPts.length; i++) { const dx = view.m[i].x - px, dy = view.m[i].y - py, d = dx * dx + dy * dy; if (d < 15 * 15) { const sc = d / 225 * 0.75; if (sc < score) { score = sc; best = { kind: 'mark', idx: i, x: view.m[i].x, y: view.m[i].y }; } } }
      return best;
    }
    // 一次只认一根主动指针：button 记住是哪颗键按下，决定松手时能不能当成「点星珠」；
    // pan 表示这次拖动是平移（右键 / 中键 / Shift+左键），否则是旋转。
    const pointer = { x: -999, y: -999, inside: false, down: false, pan: false, button: -1, lastX: 0, lastY: 0, moved: false };
    let hover = null, hoverKey = '', last = performance.now();
    function setTip(hit, x, y) {
      if (!hit) { if (hoverKey !== '') { tip.hidden = true; hoverKey = ''; } return; }
      const key = hit.kind + ':' + hit.idx;
      if (key !== hoverKey) {
        hoverKey = key; clear(tip);
        let tag = '', text = '', color = '#9fd0ff';
        if (hit.kind === 'raw') { const p = rawPts[hit.idx]; tag = p.w === 1 ? '他的原话' : '我的原话'; text = p.text; color = p.w === 1 ? '#7fb2ff' : '#8fe0c4'; }
        else if (hit.kind === 'fact') { const p = factPts[hit.idx], L = RING_LAYERS[p.layer] || RING_LAYERS.L2; tag = `${p.layer} · ${L.name}`; text = p.text; color = L.color; }
        else if (hit.kind === 'old') { const p = ghostPts[hit.idx]; tag = '旧记录 · 已被取代'; text = p.text; color = '#cbb798'; }
        else { const p = markPts[hit.idx]; tag = `里程碑 · ${p.kind}`; text = p.text; color = '#ffd65c'; }
        tip.appendChild(el('span', { class: 'ring-tip-kind', style: { color } }, tag));
        tip.appendChild(el('span', { class: 'ring-tip-text' }, ringExcerpt(text, 110)));
        tip.appendChild(el('span', { class: 'ring-tip-more' }, '点击读全文 →'));
        tip.hidden = false;
      }
      const tw = tip.offsetWidth || 240, th = tip.offsetHeight || 62;
      tip.style.left = Math.max(10, Math.min(W - tw - 10, x + 16)) + 'px';
      tip.style.top = Math.max(10, Math.min(H - th - 10, y + 16)) + 'px';
    }
    function draw(now) {
      if (!alive(seq) || !W || !H) return;
      const dt = Math.min(64, Math.max(0, now - last)); last = now;
      if (spin && !pointer.down) yaw += dt * 0.000105;
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.globalAlpha = 1; g.clearRect(0, 0, W, H); g.drawImage(sky, 0, 0, W, H);
      const view = screenPositions();
      const { cy, sy, cp, sp, f: F, g: G, m: M } = view;
      const rot = { cy, sy, cp, sp };
      // 每几圈画一条若隐若现的轨道线；选中记录所在的那天泛暖光。
      const step = Math.max(1, Math.round(D / 9));
      for (let di = 0; di < D; di++) {
        if (di % step !== 0 && di !== selectedDay) continue;
        const info = dayInfo[di]; g.beginPath();
        for (let k = 0; k <= 72; k++) { const a = k / 72 * RING_TAU, q = projected({ x: Math.cos(a) * info.R, z: Math.sin(a) * info.R, y: (di - (D - 1) / 2) * DAYRISE }, cy, sy, cp, sp); k ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y); }
        g.strokeStyle = di === selectedDay ? 'rgba(255,209,125,.25)' : 'rgba(125,164,232,.085)'; g.lineWidth = di === selectedDay ? 1.15 : 0.85; g.stroke();
        if (di % step === 0) {
          const a = di * TURNS * RING_TAU + 0.35, q = projected({ x: Math.cos(a) * (info.R + 52), z: Math.sin(a) * (info.R + 52), y: (di - (D - 1) / 2) * DAYRISE }, cy, sy, cp, sp);
          g.fillStyle = 'rgba(155,180,226,.5)'; g.font = '10px "Microsoft YaHei UI",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(dayList[di].slice(5), q.x, q.y);
        }
      }
      // 分类扇区：细放射线 + 外圈抽屉名。
      const midDi = Math.round((D - 1) / 2), labR = maxR + 28;
      g.save();
      for (let ci = 0; ci < RING_CATS.length; ci++) {
        const a0 = -Math.PI / 2 + ci * SLICE - SLICE / 2;
        g.beginPath();
        for (let t = 0; t <= 8; t++) { const RR = 118 + t * (maxR - 118) / 8, q = projected({ x: Math.cos(a0) * RR, z: Math.sin(a0) * RR, y: 0 }, cy, sy, cp, sp); t ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y); }
        g.strokeStyle = 'rgba(130,164,230,.075)'; g.lineWidth = 0.8; g.stroke();
        const aL = -Math.PI / 2 + ci * SLICE, q = projected({ x: Math.cos(aL) * labR, z: Math.sin(aL) * labR, y: 0 }, cy, sy, cp, sp), cat = RING_CATS[ci];
        g.globalAlpha = 0.7; g.fillStyle = cat.c; g.font = '10px "Microsoft YaHei UI",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(cat.k, q.x, q.y);
      }
      g.restore();
      // 原话：蓝是他，青是我。分两批画，远近只做很轻的虚实变化。
      const pHis = new Path2D(), pMe = new Path2D();
      for (let i = 0; i < rawN; i++) {
        const p = rawPts[i], x = rawX[i], y = rawY[i], r = Math.max(0.85, 1.5 * rawS[i]), path = p.w === 1 ? pHis : pMe;
        path.moveTo(x + r, y); path.arc(x, y, r, 0, RING_TAU);
      }
      g.fillStyle = 'rgba(132,184,255,.48)'; g.fill(pHis);
      g.fillStyle = 'rgba(142,226,198,.42)'; g.fill(pMe);
      // 事实到原话的细丝：不抢珠子的光，只有凑近时才亮。
      const threads = new Path2D();
      for (let i = 0; i < factPts.length; i++) { const p = factPts[i]; if (p.refIdx < 0) continue; threads.moveTo(F[i].x, F[i].y); threads.lineTo(rawX[p.refIdx], rawY[p.refIdx]); }
      g.strokeStyle = 'rgba(255,172,204,.009)'; g.lineWidth = 0.45; g.stroke(threads);
      // 历史回声：默认收起来；打开时是淡金色空心珠。
      if (showOld) { g.strokeStyle = 'rgba(255,224,170,.27)'; g.lineWidth = 0.9; for (let i = 0; i < ghostPts.length; i++) { const q = G[i], r = Math.max(1.15, 1.65 * q.s); g.beginPath(); g.arc(q.x, q.y, r, 0, RING_TAU); g.stroke(); } }
      // 有效事实珠：按层级颜色成批点亮，内层轻微光晕只留给稀有层。
      for (const [layer, L] of Object.entries(RING_LAYERS)) {
        const path = new Path2D(); let count = 0;
        for (let i = 0; i < factPts.length; i++) { const p = factPts[i]; if ((p.layer || 'L2') !== layer) continue; const q = F[i], r = Math.max(1.15, 1.75 * q.s); path.moveTo(q.x + r, q.y); path.arc(q.x, q.y, r, 0, RING_TAU); count++; }
        if (count) { g.fillStyle = L.color; g.globalAlpha = 0.95; g.fill(path); }
      }
      g.globalAlpha = 1;
      // 里程碑：白核、金环、四射微光，和事实珠分开。
      for (let i = 0; i < markPts.length; i++) {
        const q = M[i], r = 4.4 * q.s;
        g.strokeStyle = 'rgba(255,214,92,.9)'; g.lineWidth = 1.35;
        for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + now / 9000, ca = Math.cos(a), sa = Math.sin(a); g.beginPath(); g.moveTo(q.x + ca * r * 1.55, q.y + sa * r * 1.55); g.lineTo(q.x + ca * r * 4.4, q.y + sa * r * 4.4); g.stroke(); }
        g.strokeStyle = 'rgba(255,214,92,.95)'; g.lineWidth = 1.45; g.beginPath(); g.arc(q.x, q.y, r * 1.1, 0, RING_TAU); g.stroke();
        g.globalAlpha = 0.18; g.fillStyle = '#ffd65c'; g.beginPath(); g.arc(q.x, q.y, r * 3.3, 0, RING_TAU); g.fill(); g.globalAlpha = 1;
        g.fillStyle = '#fffdf4'; g.beginPath(); g.arc(q.x, q.y, r * 0.62, 0, RING_TAU); g.fill();
      }

      // ── 命中：优先认星珠，再认事实和原话；命中后画高亮连线。
      const best = pointer.inside && !pointer.moved && !pointer.down ? hitAt(pointer.x, pointer.y, view) : null;
      hover = best;
      function ringAt(x, y, r, color, width) { g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.arc(x, y, r, 0, RING_TAU); g.stroke(); }
      // 选中的链始终亮着；悬停另一颗时临时提亮它自己的关系。
      if (selected) {
        if (selected.kind === 'fact') {
          const p = factPts[selected.idx], q = F[selected.idx];
          if (p.refIdx >= 0) { g.strokeStyle = 'rgba(255,172,204,.76)'; g.lineWidth = 1.25; g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(rawX[p.refIdx], rawY[p.refIdx]); g.stroke(); ringAt(rawX[p.refIdx], rawY[p.refIdx], 5.2, 'rgba(255,224,235,.92)', 1.25); }
          if (p.supersedes && ghostById.has(String(p.supersedes)) && showOld) { const gi = ghostById.get(String(p.supersedes)); g.strokeStyle = 'rgba(255,194,120,.8)'; g.lineWidth = 1.15; g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(G[gi].x, G[gi].y); g.stroke(); }
          ringAt(q.x, q.y, 8.2, 'rgba(255,248,220,.95)', 1.4);
          g.save(); g.setLineDash([3, 4]); ringAt(q.x, q.y, 12.6, 'rgba(255,248,220,.5)', 1); g.restore();
        } else if (selected.kind === 'raw') {
          for (const fi of (factsByRef.get(selected.idx) || []).slice(0, 24)) { g.strokeStyle = 'rgba(255,182,208,.43)'; g.lineWidth = 0.95; g.beginPath(); g.moveTo(rawX[selected.idx], rawY[selected.idx]); g.lineTo(F[fi].x, F[fi].y); g.stroke(); ringAt(F[fi].x, F[fi].y, 5.3, 'rgba(255,221,234,.78)', 1); }
          ringAt(rawX[selected.idx], rawY[selected.idx], 7.2, rawPts[selected.idx].w === 1 ? 'rgba(186,222,255,.97)' : 'rgba(180,255,231,.97)', 1.5);
          g.save(); g.setLineDash([3, 4]); ringAt(rawX[selected.idx], rawY[selected.idx], 11.4, rawPts[selected.idx].w === 1 ? 'rgba(186,222,255,.5)' : 'rgba(180,255,231,.5)', 1); g.restore();
        } else if (selected.kind === 'old' && showOld) ringAt(G[selected.idx].x, G[selected.idx].y, 6.5, 'rgba(255,224,170,.95)', 1.25);
        else ringAt(M[selected.idx].x, M[selected.idx].y, 13, 'rgba(255,238,180,.95)', 1.25);
      }
      if (best && (!selected || best.kind !== selected.kind || best.idx !== selected.idx)) {
        ringAt(best.x, best.y, best.kind === 'raw' ? 6 : 8, 'rgba(255,255,255,.92)', 1.2);
        g.save(); g.globalAlpha = .38; ringAt(best.x, best.y, best.kind === 'raw' ? 9.4 : 11.6, 'rgba(255,224,150,.9)', .9); g.restore();
      }
      setTip(best, best ? best.x : 0, best ? best.y : 0);
      canvas.style.cursor = pointer.down ? (pointer.pan ? 'move' : 'grabbing') : best ? 'pointer' : 'grab';
    }
    let raf = 0, running = true;
    function loop(now) { if (!running || !alive(seq)) return; draw(now); raf = requestAnimationFrame(loop); }
    raf = requestAnimationFrame(loop);
    stopActiveRings = () => { running = false; cancelAnimationFrame(raf); observer.disconnect(); };

    // ── 鼠标 / 触控：左键（或单指）拖动 = 绕年轮观察旋转；右键 / 中键 / Shift+左键拖动 = 平移画面；
    // 滚轮与工具条按钮 = 缩放；双击或 R = 复位；只有真正的左键单击才选中星珠，右键平移不会误选。
    // 拖动期间用 pointer capture，把鼠标移出画布也继续收到事件；右键菜单与中键自动滚动都拦掉。
    const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) }; };
    canvas.addEventListener('pointerdown', (e) => {
      if (![0, 1, 2].includes(e.button)) return;
      canvas.focus({ preventScroll: true });
      const p = local(e); pointer.x = p.x; pointer.y = p.y; pointer.inside = true; pointer.down = true; pointer.moved = false;
      pointer.button = e.button;
      pointer.pan = e.button === 1 || e.button === 2 || e.shiftKey;
      pointer.lastX = e.clientX; pointer.lastY = e.clientY;
      canvas.dataset.gesture = pointer.pan ? 'pan' : 'rotate';
      canvas.dataset.gestureButton = ['left', 'middle', 'right'][e.button];
      canvas.style.cursor = pointer.pan ? 'move' : 'grabbing';
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 合成事件/旧浏览器没有捕获也能拖 */ }
      if (e.button === 1 || e.button === 2) e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = local(e); pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
      if (!pointer.down) return;
      const dx = e.clientX - pointer.lastX, dy = e.clientY - pointer.lastY; pointer.lastX = e.clientX; pointer.lastY = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 0) pointer.moved = true;
      // 平移直接改投影中心；旋转改 yaw/pitch，并在用户真正转动时停掉自转，避免松手后画面飘走。
      if (pointer.pan) { panX += dx; panY += dy; canvas.dataset.pan = `${Math.round(panX)},${Math.round(panY)}`; }
      else { yaw += dx * 0.006; pitch = Math.max(-1.2, Math.min(1.2, pitch + dy * 0.004)); if (spin && Math.abs(dx) + Math.abs(dy) > 0) { spin = false; spinBtn.setAttribute('aria-pressed', 'false'); spinBtn.textContent = '已暂停'; } }
    });
    const endPointer = (e) => {
      if (!pointer.down) return;
      pointer.down = false; pointer.moved = false; pointer.pan = false; pointer.button = -1;
      if (canvas.dataset.gesture) canvas.dataset.lastGesture = canvas.dataset.gesture;
      delete canvas.dataset.gesture; delete canvas.dataset.gestureButton;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* 已释放则忽略 */ }
    };
    canvas.addEventListener('pointerup', (e) => {
      const wasMoved = pointer.moved, button = pointer.button;
      endPointer(e);
      if (!wasMoved && button === 0) {
        const p = local(e); pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
        const hit = hitAt(p.x, p.y, screenPositions());
        if (hit) select({ kind: hit.kind, idx: hit.idx });
      }
    });
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('pointerleave', () => { pointer.inside = false; pointer.x = pointer.y = -999; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('auxclick', (e) => e.preventDefault());
    canvas.addEventListener('dblclick', () => { resetView(); });
    const zoomBy = (factor) => { zoom = Math.max(fitZoom(W, H) * 0.48, Math.min(3.4, zoom * factor)); };
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(e.deltaY > 0 ? 0.92 : 1.08); }, { passive: false });
    zoomOutBtn.addEventListener('click', () => zoomBy(0.86));
    zoomInBtn.addEventListener('click', () => zoomBy(1.16));
    function resetView() { yaw = 0.72; pitch = -0.16; zoom = fitZoom(W, H); panX = 0; panY = 0; canvas.dataset.pan = '0,0'; spin = true; spinBtn.setAttribute('aria-pressed', 'true'); spinBtn.textContent = '自转 · 开'; }
    resetBtn.addEventListener('click', resetView);
    // 键盘同样能平移：Shift+方向键挪画面；不按 Shift 时方向键留给旋转/俯仰。
    canvas.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); spinBtn.click(); }
      else if (e.key === 'r' || e.key === 'R') resetView();
      else if (e.key === 'ArrowLeft') { e.preventDefault(); if (e.shiftKey) { panX -= 26; canvas.dataset.pan = `${Math.round(panX)},${Math.round(panY)}`; } else yaw -= 0.12; }
      else if (e.key === 'ArrowRight') { e.preventDefault(); if (e.shiftKey) { panX += 26; canvas.dataset.pan = `${Math.round(panX)},${Math.round(panY)}`; } else yaw += 0.12; }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (e.shiftKey) { panY -= 26; canvas.dataset.pan = `${Math.round(panX)},${Math.round(panY)}`; } else pitch = Math.max(-1.2, pitch - 0.08); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (e.shiftKey) { panY += 26; canvas.dataset.pan = `${Math.round(panX)},${Math.round(panY)}`; } else pitch = Math.min(1.2, pitch + 0.08); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomBy(1.1); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomBy(1 / 1.1); }
    });
    let resizeTimer = 0;
    const ro = new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (alive(seq)) resize(); }, 120); });
    ro.observe(stage);
    const observer = { disconnect: () => { ro.disconnect(); clearTimeout(resizeTimer); } };
  }

  // ══════════════════════════════════════════════════════════
  // 自动整理（状态 + 真实操作入口 + 模型归纳设置 + 日志）
  // ══════════════════════════════════════════════════════════
  const ORG_THEMES = ['端口与入口', '插件与配置', '记忆与台账', '画图与提示词', '进程与服务', '网络与代理', '浏览器自动化', '语音与声音', '编码与文件', '雨课堂与刷课', '其它'];
  let orgFlash = null; // 操作完成后刷新页面时保留一条结果提示
  function takeFlash() { const f = orgFlash; orgFlash = null; return f; }
  function availRow(label, a) {
    const on = !!(a && a.enabled);
    return el('div', { class: 'avail-row' },
      el('span', { class: 'avail-label' }, label),
      el('span', { class: `badge ${on ? 'ok' : 'muted'}` }, on ? '可用' : '不可用'),
      el('span', { class: 'avail-text' }, (a && a.text) || ''),
      (!on && a && a.reason) ? el('span', { class: 'avail-reason' }, `原因：${a.reason}`) : null,
    );
  }
  // 今日整理台：三枚小灯（拾取原话 → 模型/规则候选 → 人审入册），亮起由真实配置决定
  function orgFlowCard(data, candCount) {
    const mode = data.mode || {};
    const av = data.availability || {};
    const rs = data.reflectState || {};
    const reflectOn = !!(av.localReflect && av.localReflect.enabled);
    const pickLit = reflectOn || !!(av.manualDistill && av.manualDistill.enabled);
    const candLit = !!(av.manualDistill && av.manualDistill.enabled) || !!(av.autoDistill && av.autoDistill.enabled);
    const reviewLit = candCount > 0 || (rs.lastRun && Number(rs.lastRun.count) > 0);
    const step = (lit, ico, title, sub) => el('div', { class: 'flow-step' + (lit ? ' lit' : '') },
      el('div', { class: 'flow-top' }, el('span', { class: 'lamp', 'aria-hidden': 'true' }), icon(ico, 16), title),
      el('div', { class: 'flow-sub' }, sub),
    );
    const noModel = !mode.distillKeyAvailable;
    return el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, '今日整理台', el('span', { class: 'hint' }, '灯亮 = 这一步当前真的可用；全由真实配置决定')),
      el('div', { class: 'org-flow', role: 'group', 'aria-label': '整理流程三步' },
        step(pickLit, 'doc', '① 拾取原话', pickLit ? '本地规则 / 模型均可拾取' : '尚未就绪'),
        step(candLit, 'flame', '② 生成候选', candLit ? '可手动归纳或已开自动候选' : (noModel ? '还没选模型服务；纸笔整理照常可用' : '可在下方开启')),
        step(reviewLit, 'check', '③ 人审入册', candCount > 0 ? `待审候选 ${candCount} 条，等你定夺` : '升格后才会进入上下文'),
      ),
    );
  }

  // 候选稿笺：像一叠待审稿笺（层彩细条 + 触发来源 + 可展开全文 + 主操作「收入记忆册」/ 克制「让它飘走」）
  function candidatesBlock(items, opts) {
    const o = opts || {};
    const candMsg = el('div', { class: 'distill-msg', id: 'orgCandMsg', role: 'status', 'aria-live': 'polite', hidden: true });
    const setMsg = (node, text, kind) => { node.textContent = text || ''; node.className = 'distill-msg' + (kind ? ' ' + kind : ''); node.hidden = !text; };
    const done = (text, kind) => { orgFlash = { text, kind: kind || 'ok' }; renderPage(); };
    const rows = [];
    for (const it of items) {
      const promoteBtn = el('button', { class: 'btn primary small', type: 'button', id: `orgPromote-${it.slug}`, 'aria-label': `收入记忆册：升格候选 ${it.slug}` }, '收入记忆册');
      const undoBtn = el('button', { class: 'btn text-danger small', type: 'button', id: `orgUndo-${it.slug}`, 'aria-label': `让它飘走：撤销候选 ${it.slug}`, title: '让它飘走 = 撤销这条候选（删除候选文件，不进入记忆册）' }, '让它飘走');
      promoteBtn.addEventListener('click', async () => {
        promoteBtn.disabled = true; undoBtn.disabled = true; setMsg(candMsg, `正在升格 ${it.slug}…`);
        try {
          const r = await apiPost('organize/promote', { slug: it.slug });
          if (!r.ok) { setMsg(candMsg, `升格失败：${r.error || '未知'}`, 'bad'); promoteBtn.disabled = false; undoBtn.disabled = false; return; }
          try { const rc = promoteBtn.getBoundingClientRect(); stardust(rc.left + rc.width / 2, rc.top + rc.height / 2); } catch { /* ignore */ }
          toast('已升格'); done(`已升格：${it.slug}（以后命中触发词就会进上下文）`, 'ok');
        } catch (e) { setMsg(candMsg, String((e && e.message) || e), 'bad'); promoteBtn.disabled = false; undoBtn.disabled = false; }
      });
      undoBtn.addEventListener('click', async () => {
        promoteBtn.disabled = true; undoBtn.disabled = true; setMsg(candMsg, `正在撤销 ${it.slug}…`);
        try {
          const r = await apiPost('organize/undo', { slug: it.slug });
          if (!r.ok) { setMsg(candMsg, `撤销失败：${r.error || '未知'}`, 'bad'); promoteBtn.disabled = false; undoBtn.disabled = false; return; }
          toast('已撤销'); done(`已撤销：${it.slug}（文件已删除）`, 'ok');
        } catch (e) { setMsg(candMsg, String((e && e.message) || e), 'bad'); promoteBtn.disabled = false; undoBtn.disabled = false; }
      });
      const zone = it.zone || 'general';
      // 有层级用层彩；模型候选没有层时不空着，用中性星点金线标记（不是渲染缺了彩条）。
      const layerColor = { L1: '#c88a24', L2: '#548bb0', L3: '#41966f', L4: '#8a6fbb', L5: '#4a9aa5' }[it.layer] || '';
      const strip = layerColor || (zone === 'auto' ? 'var(--accent-line)' : 'var(--gold)');
      const noLayer = !layerColor;
      const bodyText = String(it.body || '');
      const long = bodyText.length > 140;
      const bodyEl = el('div', { class: 'cand-body' }, long ? bodyText.slice(0, 140) + '…' : bodyText);
      let details = null;
      if (long) {
        let open = false;
        const more = el('button', { class: 'btn ghost small', type: 'button', 'aria-label': `展开全文：${it.slug}` }, '展开全文');
        more.addEventListener('click', () => { open = !open; bodyEl.textContent = open ? bodyText : bodyText.slice(0, 140) + '…'; more.textContent = open ? '收起全文' : '展开全文'; });
        details = el('div', { class: 'cand-details' }, more);
      }
      rows.push(el('div', { class: 'cand-row cand-paper' + (noLayer ? ' cand-neutral' : ''), dataset: { slug: it.slug }, style: { '--strip': strip } },
        el('div', { class: 'cand-body-top' },
          bodyEl,
          el('div', { class: 'cand-actions' },
            promoteBtn,
            el('span', { class: 'cand-undo-wrap' }, undoBtn, el('span', { class: 'cand-undo-note' }, '撤销候选')),
          ),
        ),
        el('div', { class: 'cand-foot' },
          el('span', { class: 'cand-tag' }, noLayer ? el('i', { class: 'cand-star', 'aria-hidden': 'true' }) : null, zone === 'auto' ? '自动归纳' : '模型归纳'),
          el('span', { class: 'mono cand-id' }, it.slug),
          it.when && it.when.length ? el('span', { class: 'cand-when' }, `触发：${it.when.join('、')}`) : null,
          it.evidence && it.evidence.length ? el('span', { class: 'cand-ev' }, `依据：${it.evidence.join(', ')}`) : null,
          details,
        ),
      ));
    }
    return el('div', { class: o.card ? 'card org-block' : 'org-block', id: 'orgCandidates' },
      o.card ? el('h2', { class: 'card-title' }, '待审候选', el('span', { class: 'hint' }, `共 ${items.length} 条；收入记忆册后才会进入上下文注入，让它飘走会删除该候选文件`)) : null,
      o.card ? null : el('h3', { class: 'sub-title' }, '候选审核', el('span', { class: 'hint' }, `自动/手动归纳产出的候选 ${items.length} 条；收入记忆册后才会进入上下文注入，「让它飘走」= 撤销候选（删除该候选文件）`)),
      candMsg,
      items.length ? el('div', { class: 'cand-list' }, rows) : el('div', { class: 'muted' }, '没有待审核的候选。'),
    );
  }

  // 运行状态概览（晨报式）：现在是否可用 / 待审几条 / 上次整理 / 三个快捷入口 —— 详细候选只在待审、表单只在设置、日志只在日志
  function orgStatusCard(data, dist, items) {
    const av = data.availability || {};
    const rs = data.reflectState || {};
    const mode = data.mode || {};
    const d = (dist && dist.ok !== false) ? dist : null;
    const modelReady = !!(d && d.configured);
    const candN = items.length;
    const lastAt = rs.lastRun ? Number(rs.lastRun.at || rs.lastRun) : 0;
    const lastLine = lastAt ? `${fmtTime(lastAt)}${typeof rs.lastRun === 'object' && rs.lastRun.count !== undefined ? ` · 产出 ${rs.lastRun.count} 条` : ''}` : '还没有整理记录';
    const headLine = modelReady
      ? `一切就绪：本地反思随时可用，模型归纳已配置（${d.providerLabel || d.provider}${d.model ? ' · ' + d.model : ''}）。`
      : '本地反思（不联网、免费）现在就能用；模型归纳还没配置，配置后即可手动归纳或开启自动候选。';
    const quick = (id, ico, title, sub, tab) => el('button', {
      class: 'org-quick-btn', type: 'button', id,
      on: { click: () => { setSub(tab); const t = subtabs.querySelector(`[data-sub="${tab}"]`); if (t) t.focus(); } },
    }, el('span', { class: 'org-quick-ico' }, icon(ico, 20)), el('span', { class: 'org-quick-text' }, el('strong', null, title), el('span', null, sub)));
    return el('div', { class: 'card org-status-card' },
      el('div', { class: 'org-status-head' },
        el('div', null,
          el('div', { class: 'org-status-eyebrow' }, '整理台 · 今日概览'),
          el('div', { class: 'org-status-line' }, headLine),
        ),
        candN > 0
          ? el('span', { class: 'badge gem org-status-badge' }, `待审 ${candN} 条`)
          : el('span', { class: 'badge ok org-status-badge' }, '没有待审候选'),
      ),
      el('dl', { class: 'org-status-kv' },
        el('div', null, el('dt', null, '本地反思'), el('dd', null, (av.localReflect && av.localReflect.enabled) ? '可用 · 今日 ' + (rs.completedToday ?? 0) + ' 次' : '不可用')),
        el('div', null, el('dt', null, '模型归纳'), el('dd', null, modelReady ? '已配置，可手动归纳' : '未配置（可选）')),
        el('div', null, el('dt', null, '上次整理'), el('dd', null, lastLine)),
      ),
      el('div', { class: 'org-quick', role: 'group', 'aria-label': '快捷入口' },
        quick('orgGoCandidates', 'check', '去审候选', candN > 0 ? `${candN} 条等你定夺` : '看看待审稿笺', 'candidates'),
        quick('orgGoSettings', 'shield', '配置模型', modelReady ? '查看 / 更换服务与 Key' : '选择服务商、填写模型与 Key', 'settings'),
        quick('orgGoLogs', 'doc', '看日志', '每次整理的真实留痕', 'logs'),
      ),
      el('details', { class: 'org-avail-more' },
        el('summary', null, '可用性（分项）', el('span', { class: 'hint' }, '每项能力当前是否可用、以及原因')),
        el('div', { class: 'avail-list' },
          availRow('本地反思', av.localReflect),
          availRow('手动模型归纳', av.manualDistill),
          availRow('自动候选', av.autoDistill),
          availRow('每日归纳', av.distillDaily),
          availRow('空闲自动反思', av.autoReflect),
        ),
      ),
    );
  }

  async function renderOrganize(seq, sub) {
    const [data, dist, cand, comp, sem] = await Promise.all([
      apiGet('organize'),
      apiGet('distill').catch((e) => ({ ok: false, error: String((e && e.message) || e) })),
      apiGet('organize/candidates').catch(() => ({ ok: false, items: [] })),
      apiGet('compression').catch((e) => ({ ok: false, error: String((e && e.message) || e) })),
      apiGet('semantic').catch((e) => ({ ok: false, error: String((e && e.message) || e) })),
    ]);
    if (!alive(seq)) return;
    const items = (cand && cand.items) || [];
    if (state.candCount !== items.length) { state.candCount = items.length; if (state.page === 'organize') renderSubtabs(); }
    const av = data.availability || {};
    const log = data.log || [];
    const logs = [];
    const logByDay = new Map();
    for (const l of log) {
      const dt = new Date(Number(l.at) || 0);
      const k = isNaN(dt.getTime()) ? '未知日期' : `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
      if (!logByDay.has(k)) logByDay.set(k, []);
      logByDay.get(k).push(logRow(l));
      logs.push(logRow(l));
    }
    const logGrouped = [];
    for (const [k, rows] of logByDay) {
      logGrouped.push(el('div', { class: 'log-day-head' }, icon('clock', 15), k, el('span', { class: 'muted' }, `${rows.length} 条`)));
      for (const r of rows) logGrouped.push(r);
    }
    const logsCard = el('div', { class: 'card' },
      el('h2', { class: 'card-title' }, `整理日志`, el('span', { class: 'hint' }, `共 ${log.length} 条真实记录（来自 organize-log.jsonl / runs.jsonl / distill-daily.jsonl）`)),
      logs.length ? el('div', { class: 'log-list' }, logGrouped) : emptyBox('还没有整理日志', '自动整理真实写盘后才会留痕；dryRun 演练不记日志。'),
    );
    const flash = takeFlash();
    const flashBox = flash ? el('div', { class: `distill-msg ${flash.kind}`, role: 'status' }, flash.text) : null;

    if (sub === 'candidates') {
      // 待审候选：操作卡（本地反思 / 手动模型归纳 / 候选稿笺）只在这里
      swap(seq, flashBox, organizeActionsCard(av, items));
      return;
    }
    if (sub === 'settings') {
      // 模型归纳设置：表单只在这里；下方是可选语义召回（本地模型）的状态与显式准备入口
      swap(seq, flashBox, distillSettingsCard(dist), semanticCard(sem));
      return;
    }
    if (sub === 'compression') {
  // 对话压缩（留页引擎）：状态 / 启停 / 费用与隐私说明 / 真实统计
      swap(seq, flashBox, compressionCard(comp));
      return;
    }
    if (sub === 'logs') {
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
      swap(seq, flashBox, logsCard, extra, distill);
      return;
    }
    // 默认 status：只放晨报式概览（是否可用 / 待审几条 / 上次整理 / 三个快捷入口），不再铺候选全文与整套设置
    swap(seq, flashBox, orgFlowCard(data, items.length), orgStatusCard(data, dist, items));
  }

  // ── 整理操作卡（自动整理页内）：本地反思 / 手动模型归纳 / 候选审核 ──
  function organizeActionsCard(av, items) {
    const card = el('div', { class: 'card org-card', id: 'organizeCard' });
    card.appendChild(el('h2', { class: 'card-title' }, '整理操作', el('span', { class: 'hint' }, '按钮真实执行并写盘；失败不会改坏已有数据')));
    const done = (text, kind) => { orgFlash = { text, kind: kind || 'ok' }; renderPage(); };

    // 1) 本地反思（不联网、不调模型）
    const reflMsg = el('div', { class: 'distill-msg', id: 'orgReflectMsg', role: 'status', 'aria-live': 'polite', hidden: true });
    const setMsg = (node, text, kind) => { node.textContent = text || ''; node.className = 'distill-msg' + (kind ? ' ' + kind : ''); node.hidden = !text; };
    const reflBtn = el('button', { class: 'btn primary', id: 'orgReflectBtn', type: 'button' }, '立即运行本地反思');
    reflBtn.addEventListener('click', async () => {
      reflBtn.disabled = true; setMsg(reflMsg, '正在运行本地反思…');
      try {
        const r = await apiPost('organize/reflect', { mode: 'auto' });
        if (!r.ok) { setMsg(reflMsg, `未完成：${r.error || '反思失败'}`, 'bad'); reflBtn.disabled = false; return; }
        if (r.status === 'nothing') { setMsg(reflMsg, r.message || '没有新的原话需要反思。', 'ok'); reflBtn.disabled = false; return; }
        toast('本地反思完成');
        done(r.message || '本地反思完成', 'ok');
      } catch (e) { setMsg(reflMsg, String((e && e.message) || e), 'bad'); reflBtn.disabled = false; }
    });
    const reflBlock = el('div', { class: 'org-block' },
      el('h3', { class: 'sub-title' }, '本地反思', el('span', { class: 'hint' }, '本地规则，不调模型、不联网、免费')),
      el('div', { class: 'row' }, reflBtn,
        el('span', { class: 'muted' }, av.autoReflect && av.autoReflect.enabled ? '空闲自动反思已开启；也可以现在手动跑一次' : '空闲自动反思未开启（YAML reflectAuto=false）；仍可手动运行')),
      reflMsg,
    );
    card.appendChild(reflBlock);

    // 2) 手动模型归纳（会真实调用模型，可能产生费用）
    const md = av.manualDistill || { enabled: false, reason: '状态未知' };
    const distMsg = el('div', { class: 'distill-msg', id: 'orgDistillMsg', role: 'status', 'aria-live': 'polite', hidden: true });
    const themeSel = el('select', { class: 'select', id: 'orgDistillTheme', 'aria-label': '归纳主题', style: { width: 'auto' } },
      el('option', { value: '' }, '自动（事实最多的主题）'),
      ...ORG_THEMES.map((t) => el('option', { value: t }, t)),
    );
    const distBtn = el('button', { class: 'btn', id: 'orgDistillBtn', type: 'button', disabled: !md.enabled }, '归纳一个主题（调用模型）');
    distBtn.addEventListener('click', async () => {
      distBtn.disabled = true; setMsg(distMsg, '正在调用模型归纳（可能需要几十秒）…');
      try {
        const r = await apiPost('organize/distill', { theme: themeSel.value, max: 1 });
        if (!r.ok) { setMsg(distMsg, `归纳未完成：${r.error || '失败'}`, 'bad'); distBtn.disabled = !md.enabled; return; }
        toast(`已写出候选 ${r.written} 条`);
        done(r.message || `已写出候选 ${r.written} 条`, 'ok');
      } catch (e) { setMsg(distMsg, String((e && e.message) || e), 'bad'); distBtn.disabled = !md.enabled; }
    });
    const distBlock = el('div', { class: 'org-block' },
      el('h3', { class: 'sub-title' }, '手动模型归纳', el('span', { class: 'hint' }, '会向配置的模型服务发一次真实请求，可能计费；产出先落成候选，升格后才生效')),
      el('div', { class: 'row' }, themeSel, distBtn,
        !md.enabled ? el('span', { class: 'badge warn', id: 'orgDistillReason' }, md.reason || '当前不可用') : el('span', { class: 'badge ok' }, '可用')),
      distMsg,
    );
    card.appendChild(distBlock);

    // 3) 候选审核（稿笺化；升格 / 撤销）
    card.appendChild(candidatesBlock(items, { card: false }));
    return card;
  }

  // ── 可选语义召回卡片（自动整理 → 模型归纳设置 内）：状态 + 显式准备（用户点按钮才联网） ──
  function semanticCard(sem) {
    const card = el('div', { class: 'card', id: 'semanticCard' });
    card.appendChild(el('h2', { class: 'card-title' }, '语义召回（可选增强）',
      el('span', { class: 'hint' }, '本地向量模型；不装也能用（退回字面匹配），默认绝不联网下载')));
    if (!sem || sem.ok === false) {
      card.appendChild(el('div', { class: 'error-box', role: 'alert' }, `读取语义召回状态失败：${(sem && sem.error) || '未知原因'}`));
      return card;
    }
    const st = sem.state || {};
    const job = sem.job || null;
    const badgeCls = st.state === 'on' ? 'ok' : (st.state === 'literal' ? 'warn' : (st.state === 'off' ? 'muted' : 'muted'));
    const block = (title, hint, ...kids) => el('div', { class: 'org-block' },
      el('h3', { class: 'sub-title' }, title, hint ? el('span', { class: 'hint' }, hint) : null), ...kids);
    const fileList = el('ul', { class: 'log-list', id: 'semanticFiles', style: { margin: '4px 0 0' } },
      ...(sem.files || []).map((f) => el('li', { class: 'muted' },
        `${f.path}：${!f.exists ? '缺失' : (f.hashOk ? '已就绪（哈希通过）' : '存在但校验未通过')}${f.exists ? `（${f.bytes ?? f.size} bytes）` : ''}`)));
    card.appendChild(block('当前状态', '真实探测：只读本地文件，不加载模型、不联网',
      el('div', { class: 'row' },
        el('span', { class: 'badge ' + badgeCls, id: 'semanticBadge' }, st.label || st.state || '未知'),
        el('span', { class: 'muted', id: 'semanticStateText' }, st.text || '')),
      el('dl', { class: 'kv', style: { marginTop: '8px' } },
        el('dt', null, '模型'), el('dd', null, `${sem.modelId} / ${sem.dtype}`),
        el('dt', null, '模型目录'), el('dd', null, sem.cacheDir || '—'),
        el('dt', null, '运行库目录'), el('dd', null, sem.runtimeDir || '—'),
        el('dt', null, '运行库'), el('dd', null, sem.runtimeReady ? '已就绪' : '未安装（可选）'),
        el('dt', null, '准备状态'), el('dd', null, sem.ready ? '模型与运行库已就绪' : `未就绪（模型 ${sem.modelReady ? '✓' : '✗'} / 运行库 ${sem.runtimeReady ? '✓' : '✗'}）`),
      ),
      fileList,
      el('div', { class: 'distill-msg', id: 'semanticNotice', role: 'note' }, sem.notice || '')));

    // 准备：必须勾选同意才可点击；POST semantic/prepare {consent:true}
    const msg = el('div', { class: 'distill-msg', id: 'semanticMsg', role: 'status', 'aria-live': 'polite', hidden: true });
    const setMsg = (text, kind) => { msg.textContent = text || ''; msg.className = 'distill-msg' + (kind ? ' ' + kind : ''); msg.hidden = !text; };
    const consentChk = el('input', { type: 'checkbox', id: 'semanticConsent' });
    const btnPrep = el('button', { class: 'btn primary', id: 'semanticPrepare', type: 'button', disabled: true }, '准备语义模型与运行库（联网下载）');
    const btnClean = el('button', { class: 'btn ghost', id: 'semanticClean', type: 'button' }, '清理未完成文件');
    consentChk.addEventListener('change', () => { btnPrep.disabled = !consentChk.checked; });
    let pollTimer = null;
    const renderJob = (j) => {
      const host = document.getElementById('semanticJob');
      if (!host) return;
      clear(host);
      if (!j) return;
      const phaseText = j.running ? `进行中：${j.phase || ''} — ${j.detail || ''}` : (j.ok ? '已完成：模型与运行库已就绪' : `失败：${j.error || '未知原因'}`);
      host.appendChild(el('div', { class: 'distill-msg ' + (j.running ? '' : (j.ok ? 'ok' : 'bad')) }, phaseText));
      for (const s of (j.steps || []).slice(-8)) host.appendChild(el('div', { class: 'muted', style: { fontSize: '12px' } }, `${fmtTime(s.at)} · ${s.phase} · ${s.detail}`));
    };
    const poll = async () => {
      try {
        const r = await apiGet('semantic');
        renderJob(r && r.job);
        if (r && r.job && r.job.running) { pollTimer = setTimeout(poll, 1500); return; }
        if (r && r.job && r.job.ok) { toast('语义模型与运行库已就绪'); renderPage(); }
        else if (r && r.job && !r.job.running && r.job.error) { btnPrep.disabled = !consentChk.checked; }
      } catch { /* ignore */ }
    };
    btnPrep.addEventListener('click', async () => {
      if (!consentChk.checked) return;
      btnPrep.disabled = true;
      setMsg('已开始：将联网安装可选运行库并下载模型（可能需几分钟）…');
      try {
        const r = await apiPost('semantic/prepare', { consent: true, installRuntime: true });
        if (!r.ok) { setMsg(`未开始：${r.error || '失败'}`, 'bad'); btnPrep.disabled = !consentChk.checked; return; }
        renderJob(r.job);
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = setTimeout(poll, 800);
      } catch (e) { setMsg(String((e && e.message) || e), 'bad'); btnPrep.disabled = !consentChk.checked; }
    });
    btnClean.addEventListener('click', async () => {
      try { const r = await apiPost('semantic/clean', {}); setMsg(r.ok ? `已清理未完成文件 ${r.removed || 0} 个` : `清理失败：${r.error || ''}`, r.ok ? 'ok' : 'bad'); }
      catch (e) { setMsg(String((e && e.message) || e), 'bad'); }
    });
    const jobHost = el('div', { id: 'semanticJob' });
    if (job) setTimeout(() => { renderJob(job); if (job.running) poll(); }, 0);
    card.appendChild(block('准备（需你明确同意才联网）', '不点就不会联网；下载后按官方 sha256 校验，失败自动清理；已就绪的文件会跳过',
      el('div', { class: 'row' },
        el('label', { class: 'muted', style: { display: 'flex', gap: '6px', alignItems: 'center' } }, consentChk,
          `我同意联网下载可选运行库（${sem.runtimePackage || '@huggingface/transformers'}）与模型 ${sem.modelId} / ${sem.dtype}（约 24 MB，来源为官方模型托管站）`)),
      el('div', { class: 'row', style: { marginTop: '8px' } }, btnPrep, btnClean),
      el('div', { class: 'muted', style: { marginTop: '6px' } }, '也可以离线自行准备：运行 scripts/semantic-setup.mjs prepare --yes，或按 models/README.md 手动放置文件。'),
      msg, jobHost));
    return card;
  }

  // ── 对话压缩卡片（自动整理页内）：留页压缩引擎的正式入口 ──
  // 只展示后端真实返回的状态与统计（无记录显示 0 / 尚无记录），不造假数据。
  function compressionCard(comp) {
    const card = el('div', { class: 'card', id: 'compressionCard' });
    card.appendChild(el('h2', { class: 'card-title' }, '留页 · 对话压缩',
      el('span', { class: 'hint' }, 'memory-tracks 的专属压缩引擎：最近对话留在上下文，较早对话归档并压成摘要')));
    if (!comp || comp.ok === false) {
      card.appendChild(el('div', { class: 'error-box', role: 'alert' }, `读取对话压缩状态失败：${(comp && comp.error) || '未知原因'}`));
      return card;
    }
    const st = comp.stats || {};
    const host = comp.host || {};
    const backend = comp.backend || {};
    const route = comp.route || {};
    const badgeCls = comp.mounted ? 'ok' : (comp.status === 'blocked' || comp.status === 'failed' ? 'warn' : 'muted');
    const statusText = comp.mounted
      ? '已启用 · 正在由留页负责压缩'
      : comp.status === 'blocked' ? '已请求启用 · 未能启用（已回退宿主压缩）'
        : comp.status === 'failed' ? '启用失败（已回退宿主压缩）'
          : (comp.coreLocked ? 'core 档强制关闭' : (comp.configured && comp.configured.effectiveOwner === false ? '已停用（回退宿主压缩）' : '未启用'));
    const block = (title, hint, ...kids) => el('div', { class: 'org-block' },
      el('h3', { class: 'sub-title' }, title, hint ? el('span', { class: 'hint' }, hint) : null), ...kids);

    // 开关来源：full 档默认开启（rc.5 起）与用户显式设置分开说清楚，别让用户猜是谁开的。
    const srcLabel = (() => {
      const c = comp.configured || {}
      if (comp.coreLocked) return 'core 档强制关闭'
      if (c.source === 'workbench') return `工作台设置（覆盖 YAML，当前保存为 ${c.workbenchOwner === true ? '启用' : '停用'}）`
      if (c.source === 'default') return 'full 档默认开启（配置未显式写 owner；1.3.0-rc.5 起为正式主能力）'
      if (c.source === 'config') return c.yamlOwner ? 'YAML 显式 owner: true' : 'YAML 显式 owner: false（停用）'
      return '未知'
    })()
    // 被挡时的最短恢复路径：能一键处理的给动作，宿主侧前提改不了的给准确步骤，不造假按钮。
    const blockedHelp = (() => {
      if (comp.coreLocked) return ''
      if (comp.status !== 'blocked' && comp.status !== 'failed') return ''
      const code = comp.code || ''
      if (code === 'bili_active' || code === 'bili_gate') return '处理办法：这个 profile 里还装着 billion-context（旧压缩栈），两者不能同时接管压缩。请从该 profile 的 bundle/依赖里移除 billion-context 后重启 DSH，本插件会自动接管。'
      if (code === 'seat_occupied') return `处理办法：压缩座位当前被 ${comp.seat && comp.seat.occupiedBy || '其它实现'} 占用。请先停用/卸载其它压缩实现（如宿主的 compaction-basic），重启 DSH 后本插件接管。`
      if (code === 'host_missing') return '处理办法：没找到宿主压缩接口模块。请确认 DSH 完整安装且版本在插件兼容范围内；也可设置环境变量 DSH_HOST_NODE_MODULES 指向 DSH 安装目录下的 node_modules。'
      if (code === 'host_incompatible') return '处理办法：宿主版本与插件要求的压缩接口不兼容（上方「宿主版本」一行列出缺少的接口）。请升级 DSH 到受支持版本后再试。'
      if (comp.status === 'failed') return '安装期异常（fail-soft）：本插件没有占座，宿主压缩照常工作。可查看「最近错误」或重启 DSH 重试。'
      return '当前由宿主自己的压缩实现负责压缩，不影响正常聊天。'
    })()

    // 1) 当前状态
    const statusKids = [
      el('div', { class: 'row' },
        el('span', { class: 'badge ' + badgeCls, id: 'compressionBadge' }, statusText),
        el('span', { class: 'muted' }, `当前压缩后端：${backend.label || '未知'}`)),
      comp.reason ? el('div', { class: 'distill-msg bad', id: 'compressionReason', role: 'status' }, comp.reason) : null,
      blockedHelp ? el('div', { class: 'distill-msg', id: 'compressionHelp', role: 'note' }, blockedHelp) : null,
      comp.mounted && comp.engine && comp.engine.circuitOpen
        ? el('div', { class: 'distill-msg bad', id: 'compressionCircuit', role: 'status' },
          `熔断中：连续失败 ${comp.engine.consecutiveFailures} 次，自动压缩已暂停（手动 /compact 仍可尝试）；最近错误：${comp.engine.lastFailure || '—'}`)
        : null,
      el('dl', { class: 'kv', style: { marginTop: '8px' } },
        el('dt', null, '宿主版本'), el('dd', null, host.version ? `${host.version}${host.compatible ? ' · 接口兼容' : ' · 接口不兼容：缺少 ' + (host.missing || []).join(', ')}` : (host.found ? '未知' : '未找到宿主压缩模块')),
        el('dt', null, 'ctx.compaction 座位'), el('dd', null, comp.seat && comp.seat.occupiedBy ? comp.seat.occupiedBy : '空'),
        el('dt', null, 'billion-context'), el('dd', null, comp.bili && (comp.bili.active || comp.bili.gate) ? '在位（与 owner 冲突，需先移除 billion-context bundle）' : '未检测到'),
        el('dt', null, '模型路由'), el('dd', null, route.summary || '跟随宿主当前会话模型路由'),
        el('dt', null, '留页的保留策略'), el('dd', { id: 'compressionRetention' }, Number(comp.engine && comp.engine.keepTurns) > 0
          ? `最近 ${Number(comp.engine.keepTurns)} 轮真人对话（同一轮连发合并）连同回答、工具步骤原样保留；更早对话归档到 raw/ 对话库后再压入摘要`
          : '未开启按轮保留；仅按尾部 token 比例保留，较早对话归档到 raw/ 对话库后再压入摘要'),
        el('dt', null, '开关来源'), el('dd', null, srcLabel),
      ),
    ];
    card.appendChild(block('当前状态', '真实状态：来自插件启动时的探测与挂载结果', ...statusKids));

    // 2) 启停
    const msg = el('div', { class: 'distill-msg', id: 'compressionMsg', role: 'status', 'aria-live': 'polite', hidden: true });
    const setMsg = (text, kind) => { msg.textContent = text || ''; msg.className = 'distill-msg' + (kind ? ' ' + kind : ''); msg.hidden = !text; };
    const want = comp.coreLocked ? false : (comp.configured && comp.configured.effectiveOwner === true);
    const btnOn = el('button', { class: 'btn primary', id: 'compressionEnable', type: 'button', disabled: comp.coreLocked || want }, '启用留页压缩');
    const btnOff = el('button', { class: 'btn', id: 'compressionDisable', type: 'button', disabled: comp.coreLocked || !want }, '停用留页（回退宿主压缩）');
    const toggle = async (enabled) => {
      btnOn.disabled = true; btnOff.disabled = true;
      setMsg(enabled ? '正在保存启用设置…' : '正在保存停用设置…');
      try {
        const r = await apiPost('compression/toggle', { enabled });
        if (!r.ok) { setMsg(`未保存：${r.error || '失败'}`, 'bad'); btnOn.disabled = comp.coreLocked || want; btnOff.disabled = comp.coreLocked || !want; return; }
        toast(enabled ? '已保存：启用留页压缩' : '已保存：停用留页压缩');
        orgFlash = { text: r.reloadRequired ? '设置已保存。压缩引擎座位在 DSH 启动时注册，需重启 DSH 后生效。' : '设置已保存并生效。', kind: 'ok' };
        renderPage();
      } catch (e) { setMsg(String((e && e.message) || e), 'bad'); btnOn.disabled = comp.coreLocked || want; btnOff.disabled = comp.coreLocked || !want; }
    };
    btnOn.addEventListener('click', () => toggle(true));
    btnOff.addEventListener('click', () => toggle(false));
    const toggleKids = [
      el('div', { class: 'row' }, btnOn, btnOff),
      comp.reloadRequired
        ? el('div', { class: 'distill-msg', role: 'status' }, comp.reloadHint || '需重启 DSH 后生效')
        : el('div', { class: 'muted', style: { marginTop: '6px' } }, comp.reloadHint || '当前生效状态与已保存设置一致'),
      comp.coreLocked ? el('div', { class: 'muted', style: { marginTop: '6px' } }, 'core 档位不提供对话压缩；如需使用请把 edition 设为 full。') : null,
      msg,
    ];
    card.appendChild(block('启用 / 停用', '启用后由留页负责自动压缩；停用后回退宿主压缩（重启 DSH 生效）', ...toggleKids));

    // 3) 费用与隐私
    card.appendChild(block('费用与隐私', '启用前请先读这一段',
      el('div', { class: 'distill-msg', id: 'compressionPrivacy', role: 'note' }, comp.privacy || '')));

    // 4) 最近统计（全部来自真实压缩结果；无记录显示 0 / 尚无记录）
    const has = Number(st.attempts) || 0;
    const fmtTok = (n) => (n === null || n === undefined) ? '—' : Number(n).toLocaleString('zh-CN');
    const statsKids = [
      el('dl', { class: 'kv', id: 'compressionStats' },
        el('dt', null, '尝试次数'), el('dd', null, String(has)),
        el('dt', null, '成功 / 失败'), el('dd', null, `${Number(st.ok) || 0} / ${Number(st.failed) || 0}`),
        el('dt', null, '最近一次'), el('dd', null, st.lastAt ? `${fmtTime(st.lastAt)}${st.lastTrigger ? '（' + st.lastTrigger + '）' : ''}` : '尚无记录'),
        el('dt', null, '最近成功'), el('dd', null, st.lastOkAt ? fmtTime(st.lastOkAt) : '尚无记录'),
        el('dt', null, '最近一次节省（估算）'), el('dd', null, st.lastSavedTokens === null || st.lastSavedTokens === undefined ? '尚无记录' : `${fmtTok(st.lastSavedTokens)} tokens（被替换 ${fmtTok(st.lastShadowedTokens)} → 摘要 ${fmtTok(st.lastFramedTokens)}）`),
        el('dt', null, '最近保留近期轮数'), el('dd', { id: 'compressionLastKeptTurns' }, Number.isFinite(st.lastKeepTurns)
          ? `${st.lastKeepTurns} 轮${Number.isFinite(st.lastRequestedKeepTurns) && st.lastRequestedKeepTurns > st.lastKeepTurns ? `（紧急降级；配置请求 ${st.lastRequestedKeepTurns} 轮）` : ''} · 累计紧急降级 ${Number(st.degradedCount) || 0} 次`
          : '尚未记录'),
        el('dt', null, '累计节省（估算）'), el('dd', null, `${fmtTok(st.totalSavedTokensEst)} tokens`),
        el('dt', null, '连续失败'), el('dd', null, `${Number(st.consecutiveFailures) || 0} 次${st.circuitOpenUntil && st.circuitOpenUntil > Date.now() ? '（熔断至 ' + fmtTime(st.circuitOpenUntil) + '）' : ''}`),
        el('dt', null, '最近错误'), el('dd', null, st.lastError ? String(st.lastError).slice(0, 200) : '无'),
      ),
    ];
    card.appendChild(block('留页的最近压缩统计', '来自真实压缩结果（owner-stats.json），不包含原文或摘要内容', ...statsKids));
    return card;
  }

  // ── 模型归纳设置卡片（自动整理页内；沿用现有卡片视觉语言） ──
  // 安全约定：Key 只写不回显、不预填；所有状态文案用 textContent。
  function distillSettingsCard(dist) {
    let cur = (dist && dist.ok !== false) ? { ...dist } : null;
    // 不预设任何厂商：服务商列表只是可选项；未选择时下拉停在禁用的占位项。
    const providers = (cur && Array.isArray(cur.providers) && cur.providers.length) ? cur.providers : [
      { id: 'dashscope', label: 'DashScope（阿里云百炼）', defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { id: 'openai', label: 'OpenAI 兼容服务', defaultBaseUrl: 'https://api.openai.com/v1' },
    ];
    const card = el('div', { class: 'card distill-card', id: 'distillCard' });
    if (!cur) {
      card.appendChild(el('h2', { class: 'card-title' }, '模型归纳设置'));
      card.appendChild(el('div', { class: 'error-box', role: 'alert' }, `读取模型归纳设置失败：${(dist && dist.error) || '未知原因'}`));
      return card;
    }
    const statusHost = el('div', { class: 'row distill-status', id: 'distillStatus' });
    const unsupportedAlert = el('div', { class: 'error-box', id: 'distillStorageAlert', role: 'alert' },
      '当前系统没有可用的密钥保护（DPAPI / safeStorage 均不可用）：为防明文落盘，工作台不会保存 API Key。你仍可填写 Key 后点「测试连接」按本次输入临时测试（不落盘）；或改用环境变量 DASHSCOPE_API_KEY / OPENAI_API_KEY，或配置 distillKeyPath。');
    const msg = el('div', { class: 'distill-msg', id: 'distillMsg', role: 'status', 'aria-live': 'polite' });
    const setMsg = (text, kind) => {
      msg.textContent = text || '';
      msg.className = 'distill-msg' + (kind ? ' ' + kind : '');
      msg.hidden = !text;
    };
    const providerSel = el('select', { class: 'select', id: 'distillProvider', 'aria-label': '模型服务提供商' });
    // 首项为禁用占位：未选择服务商时 value 为空串，必须由用户主动选择（不隐式落到任何厂商）。
    const phOpt = el('option', { value: '', disabled: true, selected: true }, '请选择模型服务');
    providerSel.appendChild(phOpt);
    for (const p of providers) providerSel.appendChild(el('option', { value: p.id }, p.label));
    const MODEL_PH_NEUTRAL = '请先选择服务商，再填写模型名';
    const BASE_PH_NEUTRAL = '选择服务商后留空使用该服务商默认地址，或填写自定义 Base URL';
    const modelInput = el('input', { class: 'input', id: 'distillModel', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: MODEL_PH_NEUTRAL, 'aria-label': '模型名' });
    const baseInput = el('input', { class: 'input', id: 'distillBaseUrl', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: BASE_PH_NEUTRAL, 'aria-label': 'Base URL（可选，高级）' });
    const keyInput = el('input', { class: 'input', id: 'distillKey', type: 'password', autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'API Key（只写不回显）' });
    const autoChk = el('input', { type: 'checkbox', id: 'distillAuto' });
    const dailyChk = el('input', { type: 'checkbox', id: 'distillDaily' });
    const btnSave = el('button', { class: 'btn primary', id: 'distillSave', type: 'button' }, '保存设置');
    const btnTest = el('button', { class: 'btn tint', id: 'distillTest', type: 'button' }, '测试连接');
    const btnReplace = el('button', { class: 'btn ghost', id: 'distillReplace', type: 'button' }, '替换密钥');
    const btnClear = el('button', { class: 'btn text-danger', id: 'distillClear', type: 'button' }, '清除密钥');
    const btnHint = el('span', { class: 'hint', id: 'distillBusyHint' }, '');

    const providerDef = (id) => providers.find((p) => p.id === id) || null;
    const renderStatus = () => {
      clear(statusHost);
      const src = cur.keySourceText || '未配置';
      // 去胶囊化：一句清楚的状态（#distillStatus 的一行文字）+ 至多一个关键警示徽章。
      const seg = (text) => el('span', { class: 'st-seg' }, text);
      const modelTxt = !cur.providerSelected
        ? '未选择模型服务'
        : !cur.modelSet
          ? `已选服务商：${cur.providerLabel || cur.provider} · 未填写模型名`
          : `${cur.providerLabel || cur.provider} · ${cur.model}`;
      const keyTxt = cur.configured
        ? (cur.keyConfigured ? `已配置 · ${src}${cur.keyTail ? ' ' + cur.keyTail : ''}` : '未配置 Key（本机端点按无鉴权调用）')
        : '未配置 API Key';
      const modelEl = el('span', { class: 'st-seg st-model', id: 'distillModelBadge' }, modelTxt);
      const keyEl = el('span', { class: 'st-seg st-key', id: 'distillKeyBadge' }, keyTxt);
      const parts = [modelEl, el('span', { class: 'st-dot', 'aria-hidden': 'true' }, '·'), keyEl];
      if (cur.incompleteReason) parts.push(el('span', { class: 'st-seg st-hint', id: 'distillIncompleteBadge' }, cur.incompleteReason));
      statusHost.appendChild(el('div', { class: 'distill-status-line' }, ...parts));
      // 后台自动开关只用一个中性短语，不再堆一排徽章。
      const autoOn = !!(cur.autoDistill || cur.distillDaily);
      const autoTxt = cur.autoLocked
        ? '后台自动归纳：core 档位强制关闭'
        : autoOn
          ? `后台自动归纳：${[cur.autoDistill ? '自动候选' : '', cur.distillDaily ? '每日归纳' : ''].filter(Boolean).join(' + ')}已开启`
          : '后台自动归纳：未开启（默认关闭）';
      statusHost.appendChild(el('div', { class: 'distill-status-sub' }, seg(autoTxt)));
      // 存储保护：未配置 Key 时写「可用（保存时加密）」，不要读起来像已经存了 Key。
      let storageText = '';
      if (cur.storage === 'os-dpapi') storageText = cur.keyConfigured ? '密钥保护：由当前 Windows 用户加密保护（DPAPI）' : '密钥保护：可用（保存时由 Windows DPAPI 加密）';
      else if (cur.storage === 'safeStorage') storageText = cur.keyConfigured ? '密钥保护：系统安全存储（safeStorage）' : '密钥保护：可用（保存时由系统安全存储加密）';
      else if (cur.storage === 'plain') storageText = '密钥保护：未加密（仅开发诊断模式）';
      else if (cur.storage === 'unsupported') storageText = '密钥保护不可用：不会保存 API Key（不以明文落盘）';
      if (storageText) statusHost.appendChild(el('div', { class: 'distill-status-sub' }, el('span', { class: 'st-seg', id: 'distillStorageBadge' }, storageText)));
      // 只留一个关键警示徽章（按严重程度取第一条）；其余全部进高级区，避免一排焦虑胶囊。
      const alerts = [];
      if (cur.corrupt) alerts.push({ cls: 'warn', text: '设置文件损坏，已回退默认值' });
      if (cur.baseUrlInvalid) alerts.push({ cls: 'warn', id: 'distillBaseBad', text: `Base URL 不合法（${cur.baseUrlInvalid}）：已回退默认地址，不会调用模型；请重新填写或清空` });
      if (cur.keyBindMismatch) alerts.push({ cls: 'warn', text: '已保存的 Key 绑定的服务目标与当前不同，不会使用；请重新输入' });
      if (cur.keyDropped) alerts.push({ cls: 'warn', text: '旧版 Key 记录未绑定服务目标，已忽略；请重新输入' });
      if (cur.keyPlain) alerts.push({ cls: 'warn', id: 'distillKeyPlain', text: '旧版明文 Key：将在保存或启动时自动升级为系统加密存储' });
      if (cur.keyUnprotected) alerts.push({ cls: 'bad', id: 'distillKeyUnprotected', text: '旧版明文 Key 在当前系统无法安全加密，已忽略；请清除后改用环境变量/keyfile 或重新输入' });
      if (cur.keyUnreadable) alerts.push({ cls: 'bad', id: 'distillKeyUnreadable', text: `已保存的密钥无法解密（${cur.keyError || '系统保护不可用'}）：不会降级明文，请重新输入或清除` });
      if (cur.keyfileError) alerts.push({ cls: 'warn', text: `keyfile 读取失败：${cur.keyfileError}` });
      if (alerts.length) {
        // 至多一个警示徽章（按严重度取第一条）；其余（较少见的组合）降级成一行安静小字说明，
        // 既不再堆一排焦虑胶囊，也不吞掉「已忽略/需重填」这类必须让用户知道的事实。
        const a = alerts[0];
        const attrs = { class: `badge ${a.cls} distill-alert`, role: 'note' };
        if (a.id) attrs.id = a.id;
        statusHost.appendChild(el('div', { class: 'distill-alert-row' }, el('span', attrs, a.text)));
        for (const rest of alerts.slice(1)) {
          const rAttrs = { class: 'distill-alert-note', role: 'note' };
          if (rest.id) rAttrs.id = rest.id;
          statusHost.appendChild(el('div', { class: 'distill-status-sub' }, el('span', rAttrs, rest.text)));
        }
      }
      const keyPh = !cur.canPersistKey
        ? '当前系统无法安全保存 Key：可填入仅用于「测试连接」（不落盘）'
        : cur.keyConfigured && cur.keySource === 'workbench'
          ? `已配置（${cur.keyTail || '••••'}）· 留空表示不改`
          : cur.keyConfigured
            ? `当前来自${src} · 留空沿用`
            : '粘贴 API Key（只写不回显）';
      keyInput.placeholder = keyPh;
      keyInput.value = '';
      unsupportedAlert.style.display = cur.canPersistKey === false ? '' : 'none';
    };
    const syncForm = () => {
      // 未选择（provider 为空）时停在禁用占位项，绝不默认选中任何厂商。
      providerSel.value = cur.providerSelected ? cur.provider : '';
      if (providerSel.selectedIndex < 0) providerSel.selectedIndex = 0;
      modelInput.value = cur.model || '';
      const pd = providerDef(providerSel.value);
      modelInput.placeholder = pd ? '填写该服务商提供的模型名' : MODEL_PH_NEUTRAL;
      baseInput.value = cur.baseUrlIsDefault ? '' : (cur.baseUrl || '');
      baseInput.placeholder = pd ? (pd.defaultBaseUrl || BASE_PH_NEUTRAL) : BASE_PH_NEUTRAL;
      autoChk.checked = !!cur.autoDistill;
      dailyChk.checked = !!cur.distillDaily;
      autoChk.disabled = !!cur.autoLocked;
      dailyChk.disabled = !!cur.autoLocked;
      renderStatus();
    };
    const setBusy = (b) => {
      btnSave.disabled = b; btnTest.disabled = b; btnReplace.disabled = b; btnClear.disabled = b;
      btnHint.textContent = b ? '处理中…' : '';
      card.setAttribute('aria-busy', b ? 'true' : 'false');
    };
    providerSel.addEventListener('change', () => {
      const d = providerDef(providerSel.value);
      modelInput.placeholder = d ? '填写该服务商提供的模型名' : MODEL_PH_NEUTRAL;
      baseInput.placeholder = d ? (d.defaultBaseUrl || BASE_PH_NEUTRAL) : BASE_PH_NEUTRAL;
    });
    btnReplace.addEventListener('click', () => {
      keyInput.value = '';
      keyInput.focus();
      setMsg('请输入新的 API Key，然后点「保存设置」；同一服务目标下留空保存不会改动已有密钥。', '');
    });
    btnSave.addEventListener('click', async () => {
      if (btnSave.disabled) return;
      setBusy(true); setMsg('');
      try {
        const body = {
          provider: providerSel.value,
          model: modelInput.value.trim(),
          baseUrl: baseInput.value.trim(),
          autoDistill: autoChk.checked === true,
          distillDaily: dailyChk.checked === true,
        };
        if (keyInput.value.trim()) body.key = keyInput.value.trim();
        if (body.key && cur.canPersistKey === false) {
          setMsg('保存失败：当前系统没有可用的密钥保护，不会保存 API Key（不以明文落盘）。请清空 Key 输入框后再保存其它设置；或直接用「测试连接」临时使用本次输入（不落盘），或改用环境变量 / distillKeyPath。', 'bad');
          return;
        }
        const r = await apiPost('distill/save', body);
        if (r && r.ok) {
          cur = { ...cur, ...r };
          syncForm();
          if (r.keyCleared === 'target_changed') {
            setMsg((r.keyClearedText || '服务目标变了，旧 Key 已清除，请重新输入新目标的 API Key') + '。其他设置已保存并即时生效。', 'bad');
          } else {
            setMsg(r.saved ? '已保存，设置即时生效（无需重启）。' : '已保存。', 'ok');
          }
        } else {
          setMsg('保存失败：' + ((r && r.error) || '未知错误'), 'bad');
        }
      } catch (e) {
        setMsg('保存失败：' + String((e && e.message) || e), 'bad');
      } finally { setBusy(false); }
    });
    btnTest.addEventListener('click', async () => {
      if (btnTest.disabled) return;
      setBusy(true); setMsg('正在测试连接（只发一次最小请求，不会写入记忆或候选）…', '');
      try {
        const body = { provider: providerSel.value, model: modelInput.value.trim(), baseUrl: baseInput.value.trim() };
        if (keyInput.value.trim()) body.key = keyInput.value.trim();
        const r = await apiPost('distill/test', body);
        if (r && r.ok) setMsg(r.message || `连接成功（${r.ms ?? 0} ms）`, 'ok');
        else setMsg('测试失败：' + ((r && r.error) || '未知错误'), 'bad');
      } catch (e) {
        setMsg('测试失败：' + String((e && e.message) || e), 'bad');
      } finally { setBusy(false); }
    });
    btnClear.addEventListener('click', async () => {
      if (btnClear.disabled) return;
      setBusy(true); setMsg('');
      try {
        const r = await apiPost('distill/clear', {});
        if (r && r.ok) {
          cur = { ...cur, ...r };
          syncForm();
          let t = r.cleared ? '已清除工作台保存的 API Key。' : '工作台没有保存的 API Key。'
          if (r.keyConfigured && r.keySource && r.keySource !== 'workbench') t += `当前仍会使用来自${r.keySourceText}的 Key（清除只影响工作台保存的密钥）。`
          setMsg(t, 'ok');
        } else {
          setMsg('清除失败：' + ((r && r.error) || '未知错误'), 'bad');
        }
      } catch (e) {
        setMsg('清除失败：' + String((e && e.message) || e), 'bad');
      } finally { setBusy(false); }
    });

    card.appendChild(el('h2', { class: 'card-title' }, '模型归纳设置', el('span', { class: 'hint' }, '默认关闭自动调用；只有手动测试/归纳，或你开启自动模式后，才会请求模型服务（保存设置本身不联网）')));
    card.appendChild(statusHost);
    card.appendChild(unsupportedAlert);
    card.appendChild(el('div', { class: 'distill-slip distill-notice', role: 'note' },
      '费用与隐私提示：测试与归纳会把相关记忆片段发给你配置的模型服务（可能产生费用）；Key 只写不回显，由系统加密保护（Windows 为当前用户 DPAPI）后保存在当前用户的应用配置目录，不进入记忆数据目录/备份/导出。'));
    card.appendChild(el('div', { class: 'distill-grid' },
      el('div', { class: 'field' },
        el('label', { for: 'distillProvider' }, '模型服务提供商'),
        providerSel,
        el('span', { class: 'muted' }, '不预设任何厂商，请主动选择：DashScope（阿里云百炼）或任意 OpenAI 兼容服务（如自建/本地推理）。未选择时无法保存/测试/开启自动归纳。'),
      ),
      el('div', { class: 'field' },
        el('label', { for: 'distillModel' }, '模型名'),
        modelInput,
        el('span', { class: 'muted' }, '请填写所选服务商提供的模型名（不提供默认模型）。'),
      ),
      el('div', { class: 'field distill-key-field' },
        el('label', { for: 'distillKey' }, 'API Key（只写不回显，不预填）'),
        keyInput,
        el('span', { class: 'muted' }, '已配置时只显示「已配置」与来源；同一服务目标下留空保存表示不改已有 Key。若更换了提供商或 Base URL，旧 Key 不会沿用到新目标：本次填了新 Key 就替换，没填就清除并提示重输。'),
      ),
    ));
    const adv = el('details', { class: 'distill-adv' },
      el('summary', null, '高级选项：自定义 Base URL、内部标识（可选）'),
      el('div', { class: 'field' },
        el('label', { for: 'distillBaseUrl' }, 'Base URL'),
        baseInput,
        el('span', { class: 'muted' }, '选择服务商后留空使用该服务商的默认地址，或填写自定义地址。远程只允许 HTTPS；只有本机回环地址（127.0.0.1 / localhost / [::1]）可用 HTTP；不能带用户名密码、? 查询串或 # 片段；不会自动跟随重定向。'),
      ),
      el('div', { class: 'field distill-ids' },
        el('span', { class: 'muted' }, '内部标识（配置键名，排查或手改 YAML 时对照）：自动候选 = autoDistill；每日归纳 = distillDaily；空闲自动反思 = reflectAuto；功能开关页的模块 ID 形如 mem_*。日常使用不需要关心这些名字。'),
      ),
    );
    card.appendChild(adv);
    card.appendChild(el('div', { class: 'distill-actions' },
      btnSave, btnTest, btnReplace, btnClear, btnHint,
    ));
    card.appendChild(el('div', { class: 'distill-toggles' },
      el('label', { class: 'distill-toggle', for: 'distillAuto' },
        autoChk,
        el('span', null, el('strong', null, '自动候选'), ' — 事实轨新增达到门槛后自动归纳候选规则，需人工升格；会产生模型调用/可能费用；默认关闭。'),
      ),
      el('label', { class: 'distill-toggle', for: 'distillDaily' },
        dailyChk,
        el('span', null, el('strong', null, '每日归纳'), ' — 每天最多一次按主题归纳候选规则；会产生模型调用/可能费用；默认关闭。'),
      ),
      el('div', { class: 'muted' }, '勾选后点「保存设置」即时生效，无需重启；本地规则反思始终不调模型、不受影响。'),
    ));
    card.appendChild(msg);
    msg.hidden = true;
    syncForm();
    return card;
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
      el('div', { class: 'ribbon', role: 'group', 'aria-label': '时光宝匣状态' },
        el('span', { class: 'ribbon-item' }, icon('chest', 18), '时光宝匣 · 总大小 ', el('b', null, fmtBytes(total))),
        el('span', { class: 'ribbon-item' }, icon('shield', 18), d.writable ? '可写 · 正常' : '不可写'),
        el('span', { class: 'ribbon-item' }, icon('doc', 18), '条目 ', el('b', null, String((d.entries || []).length))),
      ),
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
        if (!r.ok) resultBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '备份失败'));
        else {
          resultBox.appendChild(el('div', null, `备份完成：${r.result.file || ''}（${r.result.files ?? '?'} 个文件，${fmtBytes(r.result.bytes || 0)}）`));
          toast('备份完成');
          renderPage();
        }
      } catch (e) { resultBox.hidden = false; clear(resultBox); resultBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      createBtn.disabled = false;
    });
    const backupRows = backups.map((x) => el('tr', null,
      el('td', null, el('span', { class: 'mono break' }, x.name)),
      el('td', null, fmtBytes(x.bytes)),
      el('td', null, fmtTime(x.mtimeMs)),
    ));
    // 恢复：先预演（服务端签发一次性令牌），确认后带令牌写入；路径一改令牌作废，必须重新预演
    const pathInput = el('input', { class: 'input', placeholder: '备份文件绝对路径（可在上方列表点「选此包」）', 'aria-label': '备份文件路径' });
    const planBtn = el('button', { class: 'btn', type: 'button' }, '预演恢复（只读）');
    const planBox = el('div', { class: 'plan-box', hidden: true });
    const confirmChk = el('input', { type: 'checkbox', id: 'restoreConfirm' });
    const doBtn = el('button', { class: 'btn danger', type: 'button', disabled: true }, '确认恢复（只补缺，不覆盖）');
    let planToken = '';
    const syncRestore = () => { doBtn.disabled = !(confirmChk.checked && pathInput.value.trim() && planToken); };
    confirmChk.addEventListener('change', syncRestore);
    pathInput.addEventListener('input', () => { planToken = ''; syncRestore(); });
    planBtn.addEventListener('click', async () => {
      planBox.hidden = false; clear(planBox); planBox.appendChild(loadingBox('预演中…'));
      planToken = '';
      try {
        const r = await apiPost('restore/plan', { path: pathInput.value.trim() });
        clear(planBox);
        if (!r.ok) { planBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '预演失败')); }
        else {
          planToken = r.token || '';
          const p = r.plan;
          planBox.appendChild(el('div', null, `将补入 ${p.wouldAdd ?? 0} 个文件，跳过已存在 ${p.skipped ?? 0} 个（只补缺，不覆盖）。预演结果 ${Math.round((r.expiresInSec || 600) / 60)} 分钟内有效，确认前若改了路径需重新预演。`));
          if ((p.sample || []).length) planBox.appendChild(el('pre', null, p.sample.join('\n')));
        }
      } catch (e) { clear(planBox); planBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      syncRestore();
    });
    doBtn.addEventListener('click', async () => {
      if (!confirmChk.checked || !planToken) return;
      doBtn.disabled = true;
      try {
        const r = await apiPost('restore', { path: pathInput.value.trim(), confirm: true, token: planToken });
        planBox.hidden = false; clear(planBox);
        if (!r.ok) planBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '恢复失败'));
        else {
          planBox.appendChild(el('div', null, `恢复完成：新增 ${r.result.added ?? 0} 个，补空 ${r.result.filled ?? 0} 个，跳过 ${r.result.skipped ?? 0} 个。`));
          toast('恢复完成');
        }
      } catch (e) { clear(planBox); planBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      planToken = ''; // 令牌一次性：用过即作废
      confirmChk.checked = false;
      syncRestore();
    });
    const pick = (p) => { pathInput.value = p; pathInput.dispatchEvent(new Event('input')); };
    const rowsWithPick = backups.map((x) => el('tr', null,
      el('td', null, el('span', { class: 'mono break' }, x.name)),
      el('td', null, fmtBytes(x.bytes)),
      el('td', null, fmtTime(x.mtimeMs)),
      el('td', null, el('button', { class: 'btn small', type: 'button', on: { click: () => pick(x.path) } }, '选此包')),
    ));
    const lastB = backups[0];
    swap(seq,
      el('div', { class: 'ribbon', role: 'group', 'aria-label': '备份状态' },
        el('span', { class: 'ribbon-item' }, icon('save', 18), '备份 ', el('b', null, String(backups.length)), ' 个'),
        el('span', { class: 'ribbon-item' }, icon('clock', 18), lastB ? `最近一次 ${fmtTime(lastB.mtimeMs)}` : '还没有备份'),
        el('span', { class: 'ribbon-item' }, icon('shield', 18), '只补缺不覆盖'),
      ),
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
        if (!r.ok) exportBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '导出失败'));
        else { exportBox.appendChild(el('div', null, `已导出：${r.result.file || ''}（事实 ${r.result.facts ?? 0} · 对话 ${r.result.threads ?? 0} · 日记 ${r.result.diaryDays ?? 0} 天 · ${fmtBytes(r.result.bytes || 0)}）`)); toast('导出完成'); renderPage(); }
      } catch (e) { clear(exportBox); exportBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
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
    let planToken = '';
    const sync = () => { doBtn.disabled = !(confirmChk.checked && pathInput.value.trim() && planToken); };
    confirmChk.addEventListener('change', sync);
    pathInput.addEventListener('input', () => { planToken = ''; sync(); });
    sidInput.addEventListener('input', () => { planToken = ''; sync(); });
    planBtn.addEventListener('click', async () => {
      importBox.hidden = false; clear(importBox); importBox.appendChild(loadingBox('预演中…'));
      planToken = '';
      try {
        const r = await apiPost('import/plan', { path: pathInput.value.trim(), sid: sidInput.value.trim() });
        clear(importBox);
        if (!r.ok) importBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '预演失败'));
        else {
          planToken = r.token || '';
          const p = r.plan;
          importBox.appendChild(el('div', null, `读到 ${p.read ?? 0} 条，将写入 ${p.written ?? 0} 条，跳过 ${p.skipped ?? 0} 条（重复/已有）。预演结果 ${Math.round((r.expiresInSec || 600) / 60)} 分钟内有效，确认前若改了路径或会话需重新预演。`));
        }
      } catch (e) { clear(importBox); importBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      sync();
    });
    doBtn.addEventListener('click', async () => {
      if (!confirmChk.checked || !planToken) return;
      doBtn.disabled = true;
      try {
        const r = await apiPost('import', { path: pathInput.value.trim(), sid: sidInput.value.trim(), confirm: true, token: planToken });
        importBox.hidden = false; clear(importBox);
        if (!r.ok) importBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '导入失败'));
        else { importBox.appendChild(el('div', null, `导入完成：写入 ${r.result.written ?? 0} 条，跳过 ${r.result.skipped ?? 0} 条。`)); toast('导入完成'); }
      } catch (e) { clear(importBox); importBox.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      planToken = '';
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
        if (!r.ok) box.appendChild(el('div', { class: 'error-box', role: 'alert' }, r.error || '重建失败'));
        else if (r.rebuilt) { box.appendChild(el('div', null, '索引缓存已重建（不改动 raw/ 与 facts.jsonl）。')); toast('索引重建完成'); renderPage(); }
        else { box.appendChild(el('div', { class: 'error-box', role: 'alert' }, `索引缓存没有写进磁盘：${r.warning || r.index?.reason || '请检查 index/ 目录权限'}（内存索引${r.rebuiltMemory ? '仍可用，检索不受影响' : '不可用'}）`)); toast('索引未持久化', true); }
      } catch (e) { clear(box); box.appendChild(el('div', { class: 'error-box', role: 'alert' }, String(e.message || e))); }
      confirmChk.checked = false;
    });
    const modeText = { ready: '就绪（使用缓存）', unbuilt: '尚未构建', inventory: '仅清点（未构建缓存）', fallback: '回退直扫（不落缓存）' }[d.mode] || d.mode || '未知';
    swap(seq,
      el('div', { class: 'ribbon', role: 'group', 'aria-label': '索引状态' },
        el('span', { class: 'ribbon-item' }, icon('compass', 18), '索引 · ', el('b', null, modeText)),
        el('span', { class: 'ribbon-item' }, icon('doc', 18), '记录 ', el('b', null, String(d.records ?? '—'))),
        el('span', { class: 'ribbon-item' }, icon('save', 18), '缓存 ', fmtBytes(d.cacheFileBytes || d.cacheBytes || 0)),
      ),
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
    // 启动时默认进入总览；但若 meta 返回前用户已经点了左侧导航（state.seq > 0），
    // 不能再把页面翻回总览（否则会吞掉用户的首次点击）。
    if (state.seq === 0) setPage('overview');
    // 团团：点击转一圈轨道（只做装饰，不参与数据）
    const mascotBtn = $('brandMascot');
    if (mascotBtn) mascotBtn.addEventListener('click', () => {
      mascotBtn.classList.remove('wobble');
      void mascotBtn.offsetWidth;
      mascotBtn.classList.add('wobble');
      setTimeout(() => { try { mascotBtn.classList.remove('wobble'); } catch { /* ignore */ } }, 700);
    });
  })();
})();
