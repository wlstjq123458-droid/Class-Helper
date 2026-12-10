/* Class Helper 수업 도구: 타이머, 계산기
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
    // 여러 창을 열면 왼쪽으로 나란히 놓는다 (좁은 화면에서는 조금씩 비켜 놓는다)
    const side = innerWidth >= 640 ? open.size * 276 : open.size * 20;
    el.style.right = 16 + side + 'px';
    el.style.bottom = 16 + (innerWidth >= 640 ? 0 : open.size * 20) + 'px';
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
    open.set(name, { close });
    // 전체 화면으로 발표 중이면 그 화면 안에 띄워야 보인다
    (document.fullscreenElement || document.body).append(el);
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

  CH.tools = { timer, calculator, evaluate };
})();
