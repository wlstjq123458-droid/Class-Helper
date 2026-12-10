/* Class Helper 수업 도구: 타이머, 계산기, 공책(스케치·메모)
 * 화면 위에 떠 있는 작은 창으로 열린다. 서버와 주고받는 것이 없고, 이 화면 안에서만 돈다.
 */
(function () {
  'use strict';
  const { h, clear, icon } = CH;
  const open = new Map(); // 이름 → 떠 있는 창

  /** 화면 위에 떠 있는 창. 제목 줄을 끌어 옮길 수 있고, 같은 도구를 다시 부르면 닫힌다. */
  function floatPanel(name, title, build) {
    if (open.has(name)) {
      open.get(name).close();
      return null;
    }
    const body = h('div', { class: 'tool-body' });
    let onClose = null;
    const close = () => {
      if (onClose) onClose();
      el.remove();
      open.delete(name);
    };
    const head = h('div', { class: 'tool-head' }, h('b', null, title),
      h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': title + ' 닫기', onclick: close }, icon('x', 16)));
    const el = h('section', { class: 'tool-float tool-' + name, role: 'dialog', 'aria-label': title, tabindex: '-1' }, head, body);
    // 끌어서 옮기기
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const x = Math.min(Math.max(e.clientX - drag.dx, 4), innerWidth - el.offsetWidth - 4);
      const y = Math.min(Math.max(e.clientY - drag.dy, 4), innerHeight - el.offsetHeight - 4);
      Object.assign(el.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
    });
    const drop = () => { drag = null; };
    head.addEventListener('pointerup', drop);
    head.addEventListener('pointercancel', drop);
    onClose = build(body, el) || null;
    const others = [...open.values()];
    open.set(name, { close, el });
    // 전체 화면으로 발표 중이면 그 화면 안에 띄워야 보인다
    (document.fullscreenElement || document.body).append(el);
    // 이미 열린 창이 있으면 그 왼쪽에 나란히 놓는다. 자리가 모자라면(좁은 화면) 조금씩 비켜 놓는다.
    const used = others.reduce((sum, o) => sum + o.el.offsetWidth + 12, 0);
    const fits = 16 + used + el.offsetWidth <= innerWidth - 4;
    el.style.right = 16 + (fits ? used : others.length * 20) + 'px';
    el.style.bottom = 16 + (fits ? 0 : others.length * 20) + 'px';
    el.focus({ preventScroll: true });
    return el;
  }

  // ───────────────────────── 타이머 ─────────────────────────

  function beep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      [0, 0.35, 0.7].forEach((at) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
        gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.25);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + at);
        osc.stop(ctx.currentTime + at + 0.3);
      });
      setTimeout(() => ctx.close(), 1500);
    } catch (e) { /* 소리를 못 내는 브라우저에서는 화면 표시만 한다 */ }
  }

  const clock = (seconds) => String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  const TIMER_MAX = 99 * 60;

  function timer() {
    return floatPanel('timer', '타이머', (body, el) => {
      let total = 5 * 60; // 맞춰 둔 시간(초)
      let left = total; // 남은 시간(초)
      let endsAt = null; // 돌아가는 중이면 끝나는 시각
      let ticking = null;
      const display = h('div', { class: 'timer-display', role: 'timer', 'aria-live': 'off' });
      const state = h('div', { class: 'timer-state small muted' });
      const startBtn = h('button', { class: 'btn primary', type: 'button' });
      const draw = () => {
        display.textContent = clock(left);
        el.classList.toggle('done', left === 0);
        el.classList.toggle('running', Boolean(endsAt));
        clear(startBtn, icon(endsAt ? 'stop' : 'play', 16), endsAt ? '일시정지' : left === 0 ? '다시 시작' : left < total ? '계속' : '시작');
        state.textContent = left === 0 ? '시간이 끝났어요' : endsAt ? '남은 시간' : left < total ? '멈춤' : '시간을 맞추고 시작을 눌러요';
      };
      const stop = () => {
        clearInterval(ticking);
        ticking = null;
        endsAt = null;
      };
      const tick = () => {
        left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        if (left === 0) {
          stop();
          beep();
        }
        draw();
      };
      const set = (seconds) => {
        stop();
        total = Math.min(Math.max(seconds, 10), TIMER_MAX);
        left = total;
        draw();
      };
      startBtn.onclick = () => {
        if (endsAt) {
          stop();
        } else {
          if (left === 0) left = total;
          endsAt = Date.now() + left * 1000;
          ticking = setInterval(tick, 250);
        }
        draw();
      };
      const preset = (label, seconds) => h('button', { class: 'btn sm', type: 'button', onclick: () => set(seconds) }, label);
      body.append(
        display,
        state,
        h('div', { class: 'timer-presets' }, preset('30초', 30), preset('1분', 60), preset('3분', 180), preset('5분', 300), preset('10분', 600)),
        h('div', { class: 'timer-adjust' },
          h('button', { class: 'btn sm', type: 'button', 'aria-label': '1분 줄이기', onclick: () => set(total - 60) }, '− 1분'),
          h('button', { class: 'btn sm', type: 'button', 'aria-label': '1분 늘리기', onclick: () => set(total + 60) }, '+ 1분')),
        h('div', { class: 'row' }, startBtn, h('button', { class: 'btn', type: 'button', onclick: () => set(total) }, icon('refresh', 16), '초기화')));
      draw();
      return stop;
    });
  }

  // ───────────────────────── 계산기 ─────────────────────────

  /**
   * 식을 계산한다. eval 을 쓰지 않고 직접 읽는다.
   *   + − × ÷ ^(거듭제곱) √(제곱근) %(백분율) 괄호, 음수
   * 계산할 수 없는 식이면 null 을 돌려준다.
   */
  function evaluate(input) {
    const src = String(input).replace(/\s+/g, '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
    if (!src || src.length > 200) return null;
    let i = 0;
    const peek = () => src[i];
    function primary() {
      if (peek() === '(') {
        i++;
        const v = expr();
        if (peek() !== ')') throw new Error('괄호');
        i++;
        return v;
      }
      const m = /^(\d+\.?\d*|\.\d+)/.exec(src.slice(i));
      if (!m) throw new Error('수');
      i += m[0].length;
      return parseFloat(m[0]);
    }
    function postfix() {
      let v = primary();
      while (peek() === '%') { i++; v /= 100; }
      return v;
    }
    function unary() {
      if (peek() === '-') { i++; return -unary(); }
      if (peek() === '+') { i++; return unary(); }
      if (peek() === '√') { i++; return Math.sqrt(unary()); }
      return postfix();
    }
    function power() {
      const base = unary();
      if (peek() === '^') { i++; return Math.pow(base, power()); }
      return base;
    }
    function term() {
      let v = power();
      while (peek() === '*' || peek() === '/') {
        const op = src[i++];
        const r = power();
        v = op === '*' ? v * r : v / r;
      }
      return v;
    }
    function expr() {
      let v = term();
      while (peek() === '+' || peek() === '-') {
        const op = src[i++];
        const r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    try {
      const v = expr();
      if (i !== src.length || !Number.isFinite(v)) return null;
      return parseFloat(v.toPrecision(12)); // 0.1 + 0.2 = 0.30000000000000004 같은 꼬리를 없앤다
    } catch (e) {
      return null;
    }
  }

  const showNumber = (v) => (Math.abs(v) >= 1e12 || (v !== 0 && Math.abs(v) < 1e-9) ? v.toExponential(6) : String(v));

  function calculator() {
    return floatPanel('calc', '계산기', (body, el) => {
      let text = '';
      let done = false; // 방금 = 을 눌러 결과가 떠 있는지
      const line = h('div', { class: 'calc-expr', 'aria-label': '식' });
      const result = h('div', { class: 'calc-result', role: 'status', 'aria-live': 'polite' });
      const draw = (shown) => {
        line.textContent = text || '0';
        const live = shown !== undefined ? shown : evaluate(text);
        result.textContent = shown === null ? '계산할 수 없어요' : live == null ? '' : '= ' + showNumber(live);
        result.classList.toggle('error', shown === null);
      };
      const press = (key) => {
        if (key === 'C') {
          text = '';
          done = false;
        } else if (key === '⌫') {
          text = done ? '' : text.slice(0, -1);
          done = false;
        } else if (key === '=') {
          const v = evaluate(text);
          if (v == null) return draw(text ? null : undefined);
          text = showNumber(v).replace('-', '−');
          done = true;
          line.textContent = text;
          result.textContent = '';
          return undefined;
        } else {
          // 결과 뒤에 숫자를 누르면 새 식, 연산 기호를 누르면 결과에 이어서 계산한다
          if (done && /[\d.(√]/.test(key)) text = '';
          done = false;
          if (text.length < 60) text += key;
        }
        return draw();
      };
      const keys = ['C', '(', ')', '⌫', '7', '8', '9', '÷', '4', '5', '6', '×', '1', '2', '3', '−', '0', '.', '^', '+', '√', '%', '='];
      const label = { C: '모두 지우기', '⌫': '한 글자 지우기', '÷': '나누기', '×': '곱하기', '−': '빼기', '+': '더하기', '^': '거듭제곱', '√': '제곱근', '%': '퍼센트', '=': '계산' };
      const pad = h('div', { class: 'calc-keys' }, keys.map((k) => h('button', {
        class: 'calc-key' + (/[\d.]/.test(k) ? '' : k === '=' ? ' eq' : ' op'), type: 'button', 'aria-label': label[k] || k, onclick: () => press(k),
      }, k)));
      // 키보드로도 쓸 수 있다 (창에 초점이 있을 때만)
      el.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const map = { '*': '×', x: '×', X: '×', '/': '÷', '-': '−', Enter: '=', Backspace: '⌫', Delete: 'C', c: 'C', r: '√' };
        const key = map[e.key] || e.key;
        if (keys.includes(key)) {
          e.preventDefault();
          e.stopPropagation();
          press(key);
        }
      });
      body.append(h('div', { class: 'calc-screen' }, line, result), pad);
      draw();
    });
  }

  // ───────────────────────── 공책 (스케치 · 메모) ─────────────────────────
  // 수업 중에 따로 그리거나 적어 두는 곳. 이 브라우저에만 저장되고 서버나 학생 화면으로 가지 않는다.

  let book = null; // 열려 있는 공책
  const BOOK_COLORS = [['#1c1d1f', '검정'], ['#d92d20', '빨강'], ['#1d4ed8', '파랑'], ['#15803d', '초록']];
  const BOOK_MEMO_MAX = 5000;
  const BOOK_STROKES_MAX = 600; // 저장해 두는 획 수 (넘으면 오래된 것부터 뺀다)

  /** mode: 'sketch' | 'memo', opts.key: 저장 이름을 구분하는 값(강의자료 코드 등) */
  function notebook(mode, opts) {
    if (book) {
      book.setMode(mode);
      return book.el;
    }
    const storageKey = 'ch-notebook-' + ((opts && opts.key) || 'default');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch (e) { saved = {}; }
    const data = { memo: typeof saved.memo === 'string' ? saved.memo.slice(0, BOOK_MEMO_MAX) : '', strokes: Array.isArray(saved.strokes) ? saved.strokes : [] };
    let saveTimer = null;
    const saveNow = () => {
      clearTimeout(saveTimer);
      saveTimer = null;
      try {
        localStorage.setItem(storageKey, JSON.stringify({ memo: data.memo, strokes: data.strokes.slice(-BOOK_STROKES_MAX) }));
      } catch (e) { /* 저장 공간이 모자라면 이번 창에서만 유지한다 */ }
    };
    const save = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 400); };

    return floatPanel('notebook', '공책', (body, el) => {
      const ui = { mode: mode === 'memo' ? 'memo' : 'sketch', color: BOOK_COLORS[0][0], width: 2.5, eraser: false, history: [] };

      // ── 스케치 ──
      const canvas = h('canvas', { class: 'book-canvas', 'aria-label': '스케치 종이' });
      const ctx = canvas.getContext('2d');
      const strokeStyle = (s, scale) => {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = s.e ? '#ffffff' : s.c;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = (s.e ? 18 : s.w) * scale;
      };
      const drawStroke = (s, from) => {
        const W = canvas.width;
        const H = canvas.height;
        strokeStyle(s, W / 400);
        const p = s.p;
        if (p.length === 2) { // 점 하나
          ctx.beginPath();
          ctx.arc(p[0] * W, p[1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
          return;
        }
        const start = Math.max(0, (from || 0) - 2);
        ctx.beginPath();
        ctx.moveTo(p[start] * W, p[start + 1] * H);
        for (let i = start + 2; i < p.length; i += 2) ctx.lineTo(p[i] * W, p[i + 1] * H);
        ctx.stroke();
      };
      const redraw = () => {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (const s of data.strokes) drawStroke(s);
      };
      /** 종이의 보이는 크기에 맞춰 그림판의 실제 점 수를 맞춘다 (창 크기를 바꿨을 때도) */
      const fit = () => {
        const r = canvas.getBoundingClientRect();
        if (!r.width) return;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(r.width * ratio);
        const hgt = Math.round(r.height * ratio);
        if (canvas.width !== w || canvas.height !== hgt) {
          canvas.width = w;
          canvas.height = hgt;
        }
        redraw();
      };
      let current = null;
      const point = (e) => {
        const r = canvas.getBoundingClientRect();
        const round = (v) => Math.round(Math.min(Math.max(v, 0), 1) * 10000) / 10000;
        return [round((e.clientX - r.left) / r.width), round((e.clientY - r.top) / r.height)];
      };
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        current = { c: ui.color, w: ui.width, p: point(e) };
        if (ui.eraser) current.e = 1;
        drawStroke(current);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!current) return;
        const [x, y] = point(e);
        const p = current.p;
        if (p[p.length - 2] === x && p[p.length - 1] === y) return;
        p.push(x, y);
        drawStroke(current, p.length - 2);
      });
      const finish = () => {
        if (!current) return;
        data.strokes.push(current);
        ui.history.push({ type: 'stroke' });
        current = null;
        redraw(); // 이어 그린 조각들을 한 번에 다시 그려, 되돌리거나 다시 열었을 때와 같은 모양으로 맞춘다
        save();
        drawTools();
      };
      canvas.addEventListener('pointerup', finish);
      canvas.addEventListener('pointercancel', finish);
      const undo = () => {
        const last = ui.history.pop();
        if (last && last.type === 'clear') data.strokes = last.strokes;
        else if (data.strokes.length) data.strokes.pop();
        redraw();
        save();
        drawTools();
      };
      const clearAll = () => {
        if (!data.strokes.length) return;
        ui.history.push({ type: 'clear', strokes: data.strokes });
        data.strokes = [];
        redraw();
        save();
        drawTools();
      };
      const savePng = () => {
        canvas.toBlob((blob) => {
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          const a = h('a', { href: url, download: '공책_스케치.png' });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }, 'image/png');
      };
      const tools = h('div', { class: 'book-tools' });
      const drawTools = () => clear(tools,
        h('div', { class: 'book-colors', role: 'group', 'aria-label': '펜 색' }, BOOK_COLORS.map(([c, name]) => h('button', {
          class: 'book-color' + (!ui.eraser && ui.color === c ? ' on' : ''), type: 'button', style: 'background:' + c, 'aria-label': name + ' 펜', 'aria-pressed': !ui.eraser && ui.color === c ? 'true' : 'false',
          onclick: () => { ui.color = c; ui.eraser = false; drawTools(); },
        }))),
        h('div', { class: 'seg', role: 'group', 'aria-label': '펜 굵기' },
          h('button', { type: 'button', class: ui.width < 4 ? 'on' : '', onclick: () => { ui.width = 2.5; drawTools(); } }, '가늘게'),
          h('button', { type: 'button', class: ui.width < 4 ? '' : 'on', onclick: () => { ui.width = 6; drawTools(); } }, '굵게')),
        h('button', { class: 'btn sm' + (ui.eraser ? ' on' : ''), type: 'button', 'aria-pressed': ui.eraser ? 'true' : 'false', onclick: () => { ui.eraser = !ui.eraser; drawTools(); } }, '지우개'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', type: 'button', disabled: !data.strokes.length && !ui.history.length, onclick: undo }, '되돌리기'),
        h('button', { class: 'btn sm', type: 'button', 'aria-label': '모두 지우기', title: '모두 지우기', disabled: !data.strokes.length, onclick: clearAll }, icon('trash', 15)),
        h('button', { class: 'btn sm', type: 'button', 'aria-label': '이미지로 저장', title: '이미지로 저장', onclick: savePng }, icon('download', 15)));
      const sketchPane = h('div', { class: 'book-pane' }, tools, canvas);

      // ── 메모 ──
      const memo = h('textarea', { class: 'input book-memo', maxlength: String(BOOK_MEMO_MAX), 'aria-label': '메모', placeholder: '수업 중에 떠오른 것을 적어 두세요.' });
      memo.value = data.memo;
      const count = h('span', { class: 'tiny muted' });
      const memoActions = h('div', { class: 'row book-memo-actions' });
      let sure = null; // "모두 지우기"를 한 번 더 눌러야 지운다
      const drawMemoActions = () => {
        count.textContent = memo.value.length + ' / ' + BOOK_MEMO_MAX + '자';
        clear(memoActions, count, h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm', type: 'button', disabled: !memo.value, onclick: async () => { if (await CH.copyText(memo.value)) CH.toast('메모를 복사했어요.'); } }, icon('copy', 15), '복사'),
          h('button', { class: 'btn sm', type: 'button', disabled: !memo.value, onclick: () => CH.downloadText('공책_메모.txt', memo.value) }, icon('download', 15), '글 파일'),
          h('button', {
            class: 'btn sm' + (sure ? ' danger' : ''), type: 'button', disabled: !memo.value,
            onclick: () => {
              if (!sure) {
                sure = setTimeout(() => { sure = null; drawMemoActions(); }, 3000);
              } else {
                clearTimeout(sure);
                sure = null;
                memo.value = '';
                data.memo = '';
                save();
              }
              drawMemoActions();
            },
          }, sure ? '한 번 더 누르면 지워요' : '모두 지우기'));
      };
      memo.addEventListener('input', () => { data.memo = memo.value; save(); drawMemoActions(); });
      const memoPane = h('div', { class: 'book-pane' }, memo, memoActions);

      // ── 공통: 스케치 / 메모 바꾸기, 창 크기 ──
      const switcher = h('div', { class: 'book-switch' });
      const show = () => {
        clear(switcher,
          h('div', { class: 'seg', role: 'tablist', 'aria-label': '공책 종류' },
            h('button', { type: 'button', role: 'tab', class: ui.mode === 'sketch' ? 'on' : '', 'aria-selected': ui.mode === 'sketch' ? 'true' : 'false', onclick: () => setMode('sketch') }, '스케치'),
            h('button', { type: 'button', role: 'tab', class: ui.mode === 'memo' ? 'on' : '', 'aria-selected': ui.mode === 'memo' ? 'true' : 'false', onclick: () => setMode('memo') }, '메모')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { el.classList.toggle('big'); keepInside(); show(); requestAnimationFrame(fit); } }, icon('expand', 14), el.classList.contains('big') ? '작게' : '크게'));
        sketchPane.hidden = ui.mode !== 'sketch';
        memoPane.hidden = ui.mode !== 'memo';
        if (ui.mode === 'sketch') { drawTools(); requestAnimationFrame(fit); } else drawMemoActions();
      };
      /** 창을 키웠을 때 화면 밖으로 나가지 않게 한다 */
      const keepInside = () => requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        if (r.left < 4 || r.top < 4) Object.assign(el.style, { left: Math.max(4, Math.min(r.left, innerWidth - r.width - 4)) + 'px', top: Math.max(4, Math.min(r.top, innerHeight - r.height - 4)) + 'px', right: 'auto', bottom: 'auto' });
      });
      function setMode(next) {
        ui.mode = next === 'memo' ? 'memo' : 'sketch';
        show();
        keepInside();
        if (ui.mode === 'memo') memo.focus({ preventScroll: true });
      }
      el.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z' || e.key === 'ㅋ') && ui.mode === 'sketch') {
          e.preventDefault();
          e.stopPropagation();
          undo();
        } else if (e.target === memo) {
          e.stopPropagation(); // 메모를 적는 동안 수업 화면의 단축키(슬라이드 넘기기 등)가 눌리지 않게 한다
        }
      });
      const onResize = () => { if (ui.mode === 'sketch') fit(); };
      window.addEventListener('resize', onResize);
      body.append(switcher, sketchPane, memoPane,
        h('p', { class: 'tiny muted book-foot' }, '이 브라우저에만 저장돼요. 학생 화면에는 보이지 않아요.'));
      book = { el, setMode: (m) => { setMode(m); el.focus({ preventScroll: true }); } };
      show();
      if (ui.mode === 'memo') setTimeout(() => memo.focus({ preventScroll: true }), 0);
      return () => {
        window.removeEventListener('resize', onResize);
        clearTimeout(sure);
        if (saveTimer) saveNow();
        book = null;
      };
    });
  }

  CH.tools = { timer, calculator, notebook, evaluate };
})();
