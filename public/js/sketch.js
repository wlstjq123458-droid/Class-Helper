/* 수업 화면 ②의 슬라이드 위 필기: 펜 · 형광펜 · 지우개
 * 그린 내용은 이 브라우저(localStorage)에만 남는다. 서버나 학생 화면으로 보내지 않는다.
 * 좌표는 슬라이드 크기에 대한 비율(0~1)로 적어 두어, 전체 화면을 오가거나 창 크기가 바뀌어도 같은 자리에 그려진다. */
(function () {
  'use strict';
  const { h, icon } = CH;

  const COLORS = [['빨강', '#e5484d'], ['파랑', '#2563eb'], ['검정', '#111827'], ['노랑', '#f5b301']];
  // "다른 색 고르기"를 누르면 펼쳐지는 색 (8칸 × 2줄)
  const PALETTE = [
    ['빨강', '#e5484d'], ['주황', '#f97316'], ['노랑', '#f5b301'], ['연두', '#84cc16'], ['초록', '#16a34a'], ['청록', '#0d9488'], ['하늘', '#0ea5e9'], ['파랑', '#2563eb'],
    ['남색', '#1e3a8a'], ['보라', '#7c3aed'], ['자주', '#c026d3'], ['분홍', '#ec4899'], ['갈색', '#92400e'], ['회색', '#6b7280'], ['검정', '#111827'], ['흰색', '#ffffff'],
  ];
  const RECENT_KEY = 'ch-sketch-colors'; // 직접 골라서 쓴 색 (이 브라우저에만 남는다)
  const MAX_RECENT = 6;
  const HEX = /^#[0-9a-f]{6}$/;
  const SIZES = [['가늘게', 0.0022, 5], ['보통', 0.004, 9], ['굵게', 0.0075, 14]]; // 이름, 슬라이드 너비에 대한 굵기, 버튼 점 크기
  const TOOLS = [['pen', '펜'], ['hl', '형광펜'], ['eraser', '지우개']];
  const HL_WIDTH = 5; // 형광펜은 펜보다 이만큼 굵다
  const HL_ALPHA = 0.35;
  const ERASE_PX = 12; // 지우개가 닿는 범위 (화면 픽셀)
  const MAX_UNDO = 40;
  const MAX_SAVE = 1500000; // 이보다 커지면 저장하지 않는다 (브라우저 저장 공간 한도)

  /**
   * @param stage      슬라이드가 그려지는 무대. 전체 화면이 되는 요소라서 도구도 이 안에 넣는다.
   * @param storageKey 강의자료마다 다른 저장 이름
   * @param onChange   켜짐/꺼짐이 바뀌었을 때 (수업 화면이 버튼 모양을 바꾼다)
   */
  CH.sketch = function createSketch({ stage, storageKey, onChange }) {
    const S = {
      on: false, tool: 'pen', color: COLORS[0][1], size: 1,
      slide: 0, pages: load(), cur: null, pointer: null, erased: false, undo: [], raf: 0, saveOff: false,
      pal: false, recent: loadRecent(),
    };

    const canvas = h('canvas', { class: 'sk-canvas', 'aria-hidden': 'true' });
    const ctx = canvas.getContext('2d');
    const bar = h('div', { class: 'sk-bar', role: 'toolbar', 'aria-label': '필기 도구', hidden: true });
    const fab = h('button', { class: 'sk-fab', type: 'button', title: '슬라이드에 필기하기 (D 키)', 'aria-label': '필기 켜기', onclick: () => setOn(true) }, icon('edit', 18));
    // 색을 직접 고르는 칸. 고르는 동안에는 도구 막대를 다시 그리지 않는다 (다시 그리면 색 고르는 창이 닫힌다).
    const rgb = h('input', { type: 'color', 'aria-label': '색 직접 고르기' });
    rgb.addEventListener('input', () => {
      if (!HEX.test(rgb.value)) return;
      S.color = rgb.value;
      bar.querySelectorAll('.sk-live').forEach((el) => { el.style.background = S.color; });
    });
    rgb.addEventListener('change', () => { S.pal = false; renderBar(); });
    stage.append(canvas, bar, fab);

    // ── 저장 ──

    function load() {
      try {
        const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
        return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
      } catch (e) {
        return {};
      }
    }

    function save() {
      if (S.saveOff) return;
      try {
        const kept = {};
        for (const [no, list] of Object.entries(S.pages)) if (list && list.length) kept[no] = list;
        const text = JSON.stringify(kept);
        if (text.length > MAX_SAVE) return;
        if (text === '{}') localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, text);
      } catch (e) {
        S.saveOff = true; // 저장 공간이 없거나 막혀 있으면 화면에만 그린다
      }
    }

    function loadRecent() {
      try {
        const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
        return Array.isArray(list) ? list.filter((c) => typeof c === 'string' && HEX.test(c)).slice(0, MAX_RECENT) : [];
      } catch (e) {
        return [];
      }
    }

    /** 직접 고른 색으로 실제로 그렸을 때, 다음에 바로 고를 수 있게 적어 둔다 */
    function remember(color) {
      if (!HEX.test(color) || PALETTE.some(([, c]) => c === color) || S.recent[0] === color) return;
      S.recent = [color, ...S.recent.filter((c) => c !== color)].slice(0, MAX_RECENT);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(S.recent)); } catch (e) { /* 저장하지 못해도 이번에는 쓸 수 있다 */ }
    }

    const strokes = () => S.pages[S.slide] || (S.pages[S.slide] = []);

    // ── 자리 맞추기: 필기 판을 슬라이드가 실제로 그려진 네모에 꼭 맞춘다 ──

    function contentRect() {
      const stageRect = stage.getBoundingClientRect();
      const el = stage.querySelector('.slide-pdf canvas, #slide-host .slide');
      let r = stageRect;
      if (el) {
        r = el.getBoundingClientRect();
        if (el.tagName === 'CANVAS' && el.width && el.height && r.width && r.height) {
          // PDF 는 무대 안에 비율을 지켜 들어가 있다 (object-fit: contain). 여백을 빼고 실제 쪽의 네모만 구한다.
          const ratio = el.width / el.height;
          let w = r.width;
          let hgt = r.width / ratio;
          if (hgt > r.height) { hgt = r.height; w = r.height * ratio; }
          r = { left: r.left + (r.width - w) / 2, top: r.top + (r.height - hgt) / 2, width: w, height: hgt };
        }
      }
      return { x: r.left - stageRect.left - stage.clientLeft, y: r.top - stageRect.top - stage.clientTop, w: r.width, h: r.height };
    }

    function layout() {
      const box = contentRect();
      if (box.w < 2 || box.h < 2) return;
      canvas.style.left = box.x + 'px';
      canvas.style.top = box.y + 'px';
      canvas.style.width = box.w + 'px';
      canvas.style.height = box.h + 'px';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(box.w * dpr);
      const hgt = Math.round(box.h * dpr);
      if (canvas.width !== w || canvas.height !== hgt) {
        canvas.width = w;
        canvas.height = hgt;
      }
      draw();
    }

    // ── 그리기 ──

    function drawStroke(st) {
      const W = canvas.width;
      const H = canvas.height;
      const p = st.p;
      const hl = st.t === 'hl';
      ctx.globalAlpha = hl ? HL_ALPHA : 1;
      ctx.strokeStyle = st.c;
      ctx.fillStyle = st.c;
      ctx.lineWidth = Math.max(1, st.w * W * (hl ? HL_WIDTH : 1));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (p.length <= 2) {
        ctx.beginPath();
        ctx.arc(p[0] * W, p[1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      // 점 사이를 곡선으로 이어 손으로 쓴 선이 각지지 않게 한다. 한 번에 그려야 형광펜이 겹친 곳도 같은 진하기가 된다.
      ctx.beginPath();
      ctx.moveTo(p[0] * W, p[1] * H);
      for (let i = 2; i < p.length - 2; i += 2) {
        const x = p[i] * W;
        const y = p[i + 1] * H;
        ctx.quadraticCurveTo(x, y, (x + p[i + 2] * W) / 2, (y + p[i + 3] * H) / 2);
      }
      ctx.lineTo(p[p.length - 2] * W, p[p.length - 1] * H);
      ctx.stroke();
    }

    function draw() {
      S.raf = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const st of S.pages[S.slide] || []) drawStroke(st);
      if (S.cur) drawStroke(S.cur);
      ctx.globalAlpha = 1;
    }

    const drawSoon = () => { if (!S.raf) S.raf = requestAnimationFrame(draw); };

    // ── 입력 ──

    const round = (n) => Math.round(Math.min(Math.max(n, 0), 1) * 10000) / 10000;

    function point(e) {
      const r = canvas.getBoundingClientRect();
      return [round((e.clientX - r.left) / r.width), round((e.clientY - r.top) / r.height)];
    }

    function pushUndo() {
      S.undo.push(strokes().slice());
      if (S.undo.length > MAX_UNDO) S.undo.shift();
    }

    /** 점 (px, py) 에서 선분 (ax, ay)-(bx, by) 까지의 거리 */
    function segDist(px, py, ax, ay, bx, by) {
      const dx = bx - ax;
      const dy = by - ay;
      const len = dx * dx + dy * dy;
      const t = len ? Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / len, 0), 1) : 0;
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }

    /** 지우개: 닿은 선을 통째로 지운다 */
    function eraseAt(pt) {
      const r = canvas.getBoundingClientRect();
      const px = pt[0] * r.width;
      const py = pt[1] * r.height;
      const list = strokes();
      const kept = list.filter((st) => {
        const p = st.p;
        const reach = ERASE_PX + (st.w * r.width * (st.t === 'hl' ? HL_WIDTH : 1)) / 2;
        if (p.length <= 2) return Math.hypot(px - p[0] * r.width, py - p[1] * r.height) > reach;
        for (let i = 0; i < p.length - 2; i += 2) {
          if (segDist(px, py, p[i] * r.width, p[i + 1] * r.height, p[i + 2] * r.width, p[i + 3] * r.height) <= reach) return false;
        }
        return true;
      });
      if (kept.length !== list.length) {
        S.pages[S.slide] = kept;
        S.erased = true;
        drawSoon();
      }
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (!S.on || S.pointer !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      S.pointer = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 잡지 못해도 그릴 수 있다 */ }
      pushUndo();
      if (S.pal) {
        S.pal = false;
        renderBar();
      }
      if (S.tool === 'eraser') {
        S.erased = false;
        eraseAt(point(e));
      } else {
        remember(S.color);
        S.cur = { t: S.tool, c: S.color, w: SIZES[S.size][1], p: point(e) };
        drawSoon();
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== S.pointer) return;
      e.preventDefault();
      // 빠르게 움직이면 브라우저가 여러 점을 한 번에 묶어 준다. 풀어서 다 쓰면 선이 매끄럽다.
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) {
        const pt = point(ev);
        if (S.tool === 'eraser') {
          eraseAt(pt);
          continue;
        }
        const p = S.cur.p;
        if (Math.abs(pt[0] - p[p.length - 2]) + Math.abs(pt[1] - p[p.length - 1]) < 0.0012) continue; // 거의 안 움직였으면 점을 늘리지 않는다
        p.push(pt[0], pt[1]);
      }
      drawSoon();
    });

    function finish(e) {
      if (e.pointerId !== S.pointer) return;
      S.pointer = null;
      if (S.cur) {
        strokes().push(S.cur);
        S.cur = null;
      } else if (!S.erased) {
        S.undo.pop(); // 지우개가 아무것도 못 지웠으면 되돌릴 것도 없다
      }
      save();
      draw();
      renderBar();
    }
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);

    // ── 도구 막대 ──

    const btn = (label, attrs, ...kids) => h('button', Object.assign({ type: 'button', title: label, 'aria-label': label }, attrs), ...kids);

    /** 색 칸 하나. 누르면 그 색으로 바꾸고 펼친 색 목록을 닫는다. */
    function swatch(label, color, disabled) {
      return btn(label, {
        class: 'sk-color', disabled: Boolean(disabled), 'aria-pressed': String(!disabled && S.color === color),
        onclick: () => { S.color = color; S.pal = false; renderBar(); },
      }, h('i', { style: 'background:' + color }));
    }

    /** 펼친 색 목록: 색 16가지, 직접 고르기, 직접 골라 썼던 색 */
    function palette() {
      const custom = !PALETTE.some(([, c]) => c === S.color);
      rgb.value = S.color;
      return h('div', { class: 'sk-pal', role: 'group', 'aria-label': '색 고르기' },
        h('div', { class: 'sk-grid' }, PALETTE.map(([label, color]) => swatch(label, color))),
        h('div', { class: 'sk-pal-row' },
          h('label', { class: 'sk-rgb', title: '원하는 색을 직접 골라요' }, h('i', { class: 'sk-live', style: custom ? 'background:' + S.color : '' }), '직접 고르기', rgb),
          S.recent.length ? h('span', { class: 'sk-sep' }) : null,
          S.recent.map((color) => swatch('직접 고른 색 ' + color, color))));
    }

    function renderBar() {
      const erasing = S.tool === 'eraser';
      if (erasing) S.pal = false;
      const quick = COLORS.some(([, c]) => c === S.color);
      bar.replaceChildren(...[
        ...TOOLS.map(([tool, label]) => btn(label, { 'aria-pressed': String(S.tool === tool), onclick: () => { S.tool = tool; renderBar(); } }, label)),
        h('span', { class: 'sk-sep' }),
        ...COLORS.map(([label, color]) => swatch(label, color, erasing)),
        btn('다른 색 고르기', {
          class: 'sk-color sk-more', disabled: erasing, 'aria-expanded': String(S.pal), 'aria-pressed': String(!erasing && !quick),
          onclick: () => { S.pal = !S.pal; renderBar(); },
        }, h('i', { class: 'sk-live', style: quick ? '' : 'background:' + S.color })),
        h('span', { class: 'sk-sep' }),
        ...SIZES.map(([label, , dot], i) => btn(label, {
          class: 'sk-size', disabled: erasing, 'aria-pressed': String(!erasing && S.size === i),
          onclick: () => { S.size = i; renderBar(); },
        }, h('i', { style: 'width:' + dot + 'px;height:' + dot + 'px' }))),
        h('span', { class: 'sk-sep' }),
        btn('되돌리기 (Ctrl+Z)', { disabled: !S.undo.length, onclick: undo }, '되돌리기'),
        btn('이 쪽의 필기를 모두 지워요', { disabled: !strokes().length, onclick: clearPage }, '이 쪽 지우기'),
        btn('필기 끝내기 (D 키)', { onclick: () => setOn(false) }, icon('x', 16)),
        S.pal ? palette() : null,
      ].filter(Boolean));
    }

    function undo() {
      if (!S.undo.length || S.pointer !== null) return;
      S.pages[S.slide] = S.undo.pop();
      save();
      draw();
      renderBar();
    }

    function clearPage() {
      if (!strokes().length) return;
      pushUndo();
      S.pages[S.slide] = [];
      save();
      draw();
      renderBar();
    }

    function setOn(on) {
      S.on = Boolean(on);
      S.pal = false;
      canvas.classList.toggle('on', S.on);
      bar.hidden = !S.on;
      fab.hidden = S.on;
      if (S.on) {
        renderBar();
        layout();
      }
      if (onChange) onChange(S.on);
    }

    /** 무대에 다른 슬라이드가 그려졌을 때 부른다 */
    function setSlide(no) {
      if (no !== S.slide) {
        S.slide = no;
        S.undo = [];
        S.cur = null;
        S.pointer = null;
      }
      layout();
      if (S.on) renderBar();
    }

    if (window.ResizeObserver) new ResizeObserver(layout).observe(stage);
    else window.addEventListener('resize', layout);
    document.addEventListener('fullscreenchange', () => setTimeout(layout, 60));

    return {
      setSlide,
      layout,
      undo,
      toggle: () => setOn(!S.on),
      isOn: () => S.on,
      hasNotes: (no) => Boolean(S.pages[no] && S.pages[no].length),
    };
  };
})();
