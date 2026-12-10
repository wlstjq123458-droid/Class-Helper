/* Class Helper 데모: 모든 화면이 함께 쓰는 도우미 (window.CH) */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    qr: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14h1"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .7 3.2 2.4 3.6 5.2"/>',
    send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    download: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14"/>',
    upload: '<path d="M12 16V5m0 0l-4 4m4-4l4 4M5 19h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    down: '<path d="M5 9l7 7 7-7"/>',
    bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.3"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    note: '<path d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    play: '<path d="M7 4l13 8-13 8z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    edit: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    screen: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
    clock: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2.5h6"/>',
    calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>',
    quiz: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><path d="m3 18 1.2 1.2L6.4 17"/>',
  };

  function icon(name, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const s = size || 18;
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', s);
    svg.setAttribute('height', s);
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('icon');
    svg.innerHTML = ICONS[name] || '';
    return svg;
  }

  /**
   * 요소 만들기: h('div', { class: 'card', onclick: fn }, '글자', 다른요소, ...)
   * 문자열은 항상 "글자"로 들어가므로, 학생이 쓴 질문을 그대로 넣어도 태그로 해석되지 않습니다(XSS 방지).
   */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, value);
    }
    add(el, children);
    return el;
  }

  function add(el, children) {
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function clear(el, ...children) {
    el.replaceChildren();
    return add(el, children);
  }

  /* ── 게스트 로그인: Class Helper 창이 모두 닫히면 로그아웃 ──
   * 게스트 쿠키는 브라우저를 닫으면 지워지게 내려 주지만, "이전 탭 이어서 열기"나 백그라운드 실행처럼
   * 브라우저가 쿠키를 살려 두는 경우가 있고, 다른 창이 남아 있으면 브라우저가 닫힌 것도 아니다.
   * 그래서 열려 있는 Class Helper 창(탭)을 여기서 직접 센다. 창이 하나도 없다가 다시 열렸으면
   * 남아 있는 게스트 로그인을 끊고 시작한다. 계정으로 한 로그인은 건드리지 않는다.
   * 브라우저에 적어 두는 것은 임의의 창 번호와 시각뿐이다.
   */
  const guestGate = (function () {
    const BEAT_MS = 2000; // 열려 있는 창이 "나 있어요" 하고 적는 간격
    const ALIVE_MS = 150000; // 이 안에 적은 창은 열려 있는 것으로 본다 (가려진 탭은 1분에 한 번만 적는다)
    const OWN_MS = 30 * 60000; // 휴대폰이 화면을 내렸다 다시 올린 같은 탭으로 보는 시간
    const QUICK_MS = 30000; // 같은 탭의 새로고침·화면 이동으로 보는 시간
    const GRACE_MS = 4000; // 마지막 창을 닫고 이 안에 다시 열면 이어서 쓰는 것으로 본다
    const KEY = 'ch_tab:';
    let closed = false;
    try {
      const now = Date.now();
      let id = sessionStorage.getItem('ch_tab');
      const sameTab = Boolean(id);
      if (!id) {
        id = randomId(10);
        sessionStorage.setItem('ch_tab', id);
      }
      const stamps = () => {
        const out = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.indexOf(KEY) === 0) out[k.slice(KEY.length)] = Number(localStorage.getItem(k)) || 0;
        }
        return out;
      };
      const tabs = stamps();
      const leftAt = Number(sessionStorage.getItem('ch_leave')) || 0;
      const emptyAt = Number(localStorage.getItem('ch_tabs_empty')) || 0;
      const others = Object.keys(tabs).some((k) => k !== id && now - tabs[k] < ALIVE_MS);
      const mine = Boolean(tabs[id]) && now - tabs[id] < OWN_MS;
      const quick = sameTab && leftAt > 0 && now - leftAt < QUICK_MS;
      if (!others && !mine && !quick) closed = emptyAt ? now - emptyAt > GRACE_MS : true;

      const beat = () => {
        try {
          const t = Date.now();
          const all = stamps();
          for (const k of Object.keys(all)) if (k !== id && t - all[k] > OWN_MS) localStorage.removeItem(KEY + k); // 오래된 흔적 치우기
          localStorage.setItem(KEY + id, String(t));
          localStorage.removeItem('ch_tabs_empty');
        } catch (e) { /* 저장을 막아 둔 브라우저 */ }
      };
      beat();
      setInterval(beat, BEAT_MS);
      window.addEventListener('pageshow', (e) => { if (e.persisted) beat(); });
      window.addEventListener('pagehide', () => {
        try {
          const t = Date.now();
          localStorage.removeItem(KEY + id);
          sessionStorage.setItem('ch_leave', String(t));
          const all = stamps();
          if (!Object.keys(all).some((k) => t - all[k] < ALIVE_MS)) localStorage.setItem('ch_tabs_empty', String(t));
        } catch (e) { /* 저장을 막아 둔 브라우저 */ }
      });
      // 다른 창이 게스트 로그인을 끊었으면, 함께 막 열린 창(이전 탭 이어서 열기)도 다시 그린다
      window.addEventListener('storage', (e) => { if (e.key === 'ch_guest_out' && e.newValue && Date.now() - now < 15000) location.reload(); });
    } catch (e) {
      closed = false; // 저장을 쓸 수 없으면 창을 세지 못한다. 쿠키가 지워지는 것에만 맡긴다.
    }
    const ready = closed ? (async () => {
      try {
        const info = await fetch('/api/info', { cache: 'no-store' }).then((r) => r.json());
        const roles = ['professor', 'student'].filter((r) => info[r] && info[r].guest);
        for (const r of roles) await fetch('/api/' + r + '/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (roles.length) localStorage.setItem('ch_guest_out', String(Date.now()));
      } catch (e) { /* 확인하지 못하면 그대로 둔다 */ }
    })() : Promise.resolve();
    return { ready };
  }());

  /** 서버 API 호출. 실패하면 서버가 준 한국어 메시지로 Error 를 던집니다. */
  async function api(path, options) {
    await guestGate.ready; // 창이 모두 닫혔다 다시 열렸으면, 남은 게스트 로그인을 끊은 뒤에 시작한다
    const { method = 'GET', body, raw, contentType } = options || {};
    const init = { method, headers: {} };
    if (raw) {
      init.body = raw;
      init.headers['Content-Type'] = contentType || 'application/octet-stream';
    } else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['Content-Type'] = 'application/json';
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new Error('서버에 연결하지 못했어요. 네트워크를 확인해 주세요.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      // 본문이 JSON 이 아님
    }
    if (!res.ok) {
      // 교수 로그인이 풀렸으면 로그인 화면으로 보낸다 (로그인한 뒤 보던 화면으로 돌아온다)
      if (res.status === 401 && data && (data.login === 'professor' || data.login === 'student') && location.pathname !== '/') {
        location.href = '/?role=' + data.login + '&next=' + encodeURIComponent(location.pathname + location.search);
      }
      const err = new Error((data && data.message) || '요청이 실패했어요 (' + res.status + ')');
      err.status = res.status;
      err.reason = (data && data.reason) || null; // 입장이 거절된 까닭 (지난 수업의 QR 등)
      throw err;
    }
    return data;
  }

  /** 익명 기기 식별값. crypto.randomUUID 는 http 주소(휴대폰 접속)에서 못 쓰므로 getRandomValues 사용 */
  function randomId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  let toastWrap = null;
  function toast(message, kind) {
    if (!toastWrap) {
      toastWrap = h('div', { class: 'toast-wrap', role: 'status', 'aria-live': 'polite' });
      document.body.append(toastWrap);
    }
    const el = h('div', { class: 'toast' + (kind === 'error' ? ' error' : '') }, message);
    toastWrap.append(el);
    setTimeout(() => el.remove(), kind === 'error' ? 4500 : 2800);
  }

  /** 클립보드 복사. http 주소에서는 navigator.clipboard 가 막혀 있어 예전 방식으로 대신합니다. */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {
      // 아래 방식으로 다시 시도
    }
    const ta = h('textarea', { style: 'position:fixed;left:-999px;top:0;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function downloadText(filename, text) {
    const blob = new Blob(['﻿' + text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /** QR 코드 SVG. /lib/qrcode.js (qrcode-generator, MIT) 가 먼저 로드되어 있어야 합니다. */
  function qrSvg(text) {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const margin = 4; // 인식에 필요한 여백
    const size = n + margin * 2;
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += 'M' + (c + margin) + ' ' + (r + margin) + 'h1v1h-1z';
    }
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'QR 코드: ' + text);
    svg.innerHTML = '<rect width="100%" height="100%" fill="#fff"/><path fill="#111" d="' + d + '"/>';
    return svg;
  }

  function isLocalHost() {
    return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  }

  /** QR 에 넣을 주소 후보: 서비스 주소 → 지금 접속한 주소 → 같은 Wi-Fi 주소 */
  let baseCache = null;
  async function baseUrls() {
    if (baseCache) return baseCache;
    const info = await api('/api/info');
    const list = [];
    if (info.publicUrl) list.push({ url: info.publicUrl, label: '서비스 주소' });
    if (!isLocalHost()) list.push({ url: location.origin, label: '지금 접속한 주소' });
    for (const item of info.lanUrls || []) {
      if (!list.some((x) => x.url === item.url)) list.push({ url: item.url, label: '같은 Wi-Fi · ' + item.name });
    }
    const phoneReady = list.length > 0;
    if (!phoneReady) list.push({ url: location.origin, label: '이 PC에서만' });
    baseCache = { info, list, phoneReady };
    return baseCache;
  }

  function courseLine(lec) {
    return [lec.courseName, lec.section].filter(Boolean).join(' ');
  }
  function lectureLine(lec) {
    return (lec.week ? lec.week + '주차 · ' : '') + lec.title;
  }
  const STATUS_TEXT = { idle: '수업 전', live: '수업 중', ended: '수업 종료' };
  function statusPill(status) {
    return h('span', { class: 'pill ' + (status === 'live' ? 'live' : status === 'ended' ? 'ended' : '') }, STATUS_TEXT[status] || status);
  }

  /**
   * #2 AI 상태 배지. Claude 로 설정돼 있어도 최근 호출이 실패했으면(note 가 있으면) 초록색으로 두지 않는다.
   * 실패한 채 초록색 "AI: Claude" 가 보이면, 학생은 모의 답변을 받는데 교수는 정상인 줄 안다.
   */
  function engineBadge(e) {
    if (!e) return null;
    if (e.engine === 'claude' && !e.note) return h('span', { class: 'pill live', title: 'Claude가 답하고 있어요' }, 'AI: Claude');
    if (e.engine === 'claude') return h('span', { class: 'pill danger', title: e.note }, icon('alert', 13), 'AI: 모의 엔진 (Claude 연결 오류)');
    return h('span', { class: 'pill warn', title: e.note || '' }, 'AI: 모의 엔진');
  }

  /** 되돌리기 어려운 동작 앞의 확인 창. 확인을 누르면 true. */
  function confirmBox(title, message, okLabel, danger) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      const close = modal(title, (box, closeIt) => {
        const ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => { finish(true); closeIt(); } }, okLabel);
        box.append(
          h('p', { class: 'small muted' }, message),
          h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' },
            h('button', { class: 'btn', type: 'button', onclick: () => { finish(false); closeIt(); } }, '취소'),
            ok));
        setTimeout(() => ok.focus(), 0);
      }, () => finish(false));
      return close;
    });
  }

  function modal(title, build, onClose) {
    const back = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    const close = () => {
      back.remove();
      document.removeEventListener('keydown', onKey);
      if (onClose) onClose();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    const box = h('div', { class: 'modal' },
      h('div', { class: 'modal-head' },
        h('h2', null, title),
        h('button', { class: 'btn ghost sm', 'aria-label': '닫기', onclick: close }, icon('x'))));
    build(box, close);
    back.append(box);
    back.addEventListener('click', (e) => {
      if (e.target === back) close();
    });
    document.addEventListener('keydown', onKey);
    // 전체 화면으로 발표 중이면 그 화면 안에 띄워야 보인다
    (document.fullscreenElement || document.body).append(back);
    return close;
  }

  /**
   * 영상을 이 화면 위의 창에서 튼다. (영상 주소로 바로 넘어가면 브라우저나 내려받기 프로그램이 파일로 받아 버리기도 한다)
   * 창을 닫으면 재생을 멈춘다.
   */
  function videoModal(title, src) {
    let video;
    return modal(title, (box) => {
      box.classList.add('video-modal');
      video = h('video', { src, controls: true, autoplay: true, playsinline: true, preload: 'metadata', controlslist: 'nodownload', oncontextmenu: (e) => e.preventDefault() });
      box.append(video);
    }, () => {
      video.pause();
      video.removeAttribute('src'); // 받던 것도 끊는다
      video.load();
    });
  }

  /**
   * 이 강의(과목·분반)의 이번 수업 입장권. QR 과 입장 코드에 들어간다. 수업을 시작할 때마다 새로 만들어진다.
   *   문자열: 지금 수업 중이고 그 수업의 입장권 / null: 수업 중이 아님 / false: 볼 수 없음(교수 화면이 아님)
   * 교수만 읽을 수 있다. (학생 화면에서 불러도 로그인 화면으로 넘기지 않도록 api() 를 쓰지 않는다)
   */
  async function coursePass(courseCode) {
    const res = await fetch('/api/courses/' + encodeURIComponent(courseCode) + '/pass', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401 || res.status === 403) return false;
    if (!res.ok) throw new Error('입장 코드를 읽지 못했어요');
    return (await res.json()).pass || null;
  }

  /** "QR 코드 확인" 창 */
  async function openQrModal(lec) {
    let bases;
    try {
      bases = await baseUrls();
    } catch (e) {
      toast(e.message, 'error');
      return;
    }
    modal('QR 코드로 입장', (box) => {
      const qrBox = h('div', { class: 'qr-box' });
      const urlBox = h('div', { class: 'qr-url' });
      let current = bases.list[0].url;
      const joinCode = lec.joinCode || lec.code; // 강의(과목·분반) 코드. QR 에는 이 코드가 아니라 수업마다 새로 만드는 입장권이 들어간다
      let pass; // 이번 수업의 입장권 (coursePass 의 값). 아직 읽기 전에는 undefined
      const codeText = h('b', null, '–');
      const openLink = h('a', { class: 'btn primary', style: 'flex:1', href: '/j/' + joinCode, target: '_blank', rel: 'noopener' }, '이 기기에서 학생 화면 열기');
      const copyButton = h('button', { class: 'btn', disabled: true, onclick: async () => toast((await copyText(current + '/j/' + pass)) ? '주소를 복사했어요' : '복사하지 못했어요') }, icon('copy'), '주소 복사');
      const draw = () => {
        const ready = typeof pass === 'string';
        qrBox.classList.toggle('wait', !ready);
        copyButton.disabled = !ready;
        codeText.textContent = ready ? pass : '–';
        openLink.href = '/j/' + (ready ? pass : joinCode);
        if (ready) {
          const url = current + '/j/' + pass;
          clear(qrBox, qrSvg(url));
          clear(urlBox, url);
        } else if (pass !== undefined) {
          clear(qrBox, h('div', { class: 'qr-wait' },
            icon('qr', 30),
            h('b', null, pass === false ? 'QR 코드는 교수님 화면에 떠요' : '수업을 시작하면 QR 코드가 만들어져요'),
            h('span', null, '수업마다 새 QR이에요. 지난 수업의 QR로는 들어올 수 없어요.')));
          clear(urlBox, pass === false ? '수업이 시작되면 교수님 화면의 QR 코드를 찍어 주세요.' : '아직 수업 전이에요.');
        }
      };
      // 지금 입장한 학생 수. QR 을 띄워 둔 동안 2초마다 새로 읽어서, 학생이 들어오는 것이 바로 보인다.
      const joinedNum = h('b', null, '–');
      const joinedLine = h('div', { class: 'qr-joined', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), '지금 입장한 학생', joinedNum, '명');
      let lastJoined = null;
      let timer = null;
      const readJoined = async () => {
        if (!box.isConnected) return clearInterval(timer); // 창을 닫으면 멈춘다
        if (document.hidden) return null;
        try {
          // 수업을 시작하거나 다시 시작하면 입장권이 바뀐다: 창을 띄워 둔 채로도 QR 이 따라 바뀐다
          const next = await coursePass(joinCode);
          if (next !== pass) {
            pass = next;
            draw();
          }
        } catch (e) {
          // 다음 주기에 다시 읽는다
        }
        try {
          // 입장 코드가 지금 가리키는 강의자료(수업 중인 자료)의 인원을 센다
          const { lectureCode } = await api('/api/enter/' + joinCode);
          const { joined } = await api('/api/lectures/' + lectureCode + '/state');
          if (joined !== lastJoined) {
            joinedNum.textContent = joined;
            if (lastJoined !== null && joined > lastJoined) {
              joinedNum.classList.remove('bump');
              void joinedNum.offsetWidth; // 같은 애니메이션을 다시 시작하게 한다
              joinedNum.classList.add('bump');
            }
            lastJoined = joined;
          }
        } catch (e) {
          // 아직 강의자료가 없는 강의이거나 잠깐 끊긴 경우: 다음 주기에 다시 읽는다
        }
        return null;
      };
      timer = setInterval(readJoined, 2000);
      setTimeout(readJoined, 0); // 창이 화면에 붙은 뒤에 처음 읽는다
      // #12 한 화면에 들어오게: QR → 입장 코드·인원 → 버튼. 주소 고르기와 문제 해결은 접어 둔다.
      const more = h('details', { class: 'qr-more' }, h('summary', null, '주소 바꾸기 · 휴대폰에서 안 열릴 때'));
      if (bases.list.length > 1) {
        const select = h('select', { class: 'input', 'aria-label': 'QR에 넣을 주소', onchange: (e) => { current = e.target.value; draw(); } },
          bases.list.map((b) => h('option', { value: b.url }, b.label + ' — ' + b.url)));
        more.append(h('label', { class: 'field' }, h('span', null, 'QR에 넣을 주소 (휴대폰이 접속할 주소)'), select));
      }
      more.append(urlBox);
      if (!bases.phoneReady) more.append(h('p', { class: 'notice-bar warn' }, '네트워크 주소를 찾지 못해 이 QR은 이 PC에서만 열려요. Wi-Fi 연결을 확인한 뒤 서버를 다시 켜 주세요.'));
      if (!bases.info.publicUrl) {
        more.append(h('ol', { style: 'padding-left:18px;display:flex;flex-direction:column;gap:3px' },
          h('li', null, '휴대폰이 LTE/5G가 아니라 PC와 같은 Wi-Fi에 연결되어 있는지 확인해요.'),
          h('li', null, 'PC의 Windows 방화벽에서 이 서버의 포트(' + bases.info.port + ')로 들어오는 연결을 허용해요.'),
          h('li', null, '학교 Wi-Fi처럼 기기끼리의 연결을 막는 곳에서는 휴대폰 핫스팟에 PC를 연결한 뒤 이 페이지를 새로 고쳐요.')));
      }
      box.append(
        h('p', { class: 'small muted', style: 'margin-bottom:10px' }, courseLine(lec) + ' · ' + (
          !bases.phoneReady ? '이 QR은 지금 이 PC에서만 열려요.'
            : bases.info.student && bases.info.student.loginEnabled ? '휴대폰 카메라로 찍고 학생 계정으로 로그인하면 바로 입장해요.'
              : '휴대폰 카메라로 찍으면 설치 없이 바로 입장해요.')),
        qrBox,
        h('div', { class: 'qr-meta' }, h('div', { class: 'qr-code-line' }, '입장 코드', codeText), joinedLine),
        h('div', { class: 'row', style: 'margin-top:12px' }, openLink, copyButton),
        more,
      );
    });
  }

  window.CH = { h, add, clear, icon, api, randomId, toast, copyText, downloadText, qrSvg, baseUrls, courseLine, lectureLine, statusPill, STATUS_TEXT, modal, videoModal, openQrModal, coursePass, engineBadge, confirmBox };
})();
