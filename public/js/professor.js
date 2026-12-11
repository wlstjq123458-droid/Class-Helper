/* 교수 화면 ①: 강의(과목·분반) 목록, 강의 추가, 강의자료 여러 개 올리기 */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine, statusPill, modal, confirmBox } = CH;

  const listEl = document.getElementById('list');
  const PDF_LIMIT = 40 * 1024 * 1024;

  const P = {
    courses: [],
    adding: null, // "자료 추가" 창을 열어 둔 강의의 코드
    sel: (() => { try { return sessionStorage.getItem('ch-prof-course'); } catch (e) { return null; } })(), // 지금 보고 있는 강의(분반)의 코드
    last: {}, // 과목마다 마지막으로 본 분반
    // 'dash': 모든 과목을 한눈에 보는 대시보드(처음 화면), 'course': 고른 분반의 자료
    view: (() => { try { return sessionStorage.getItem('ch-prof-view') === 'course' ? 'course' : 'dash'; } catch (e) { return 'dash'; } })(),
    query: '', // 과목 찾기에 적은 글
    secAdd: false, // 분반 추가 칸을 열어 두었는지
    mode: 'pdf',
    busy: false,
    eclass: { enabled: false, host: '' },
    // 접어 둔 주차 ("강의코드|주차"). 새로 고쳐도 남게 탭 저장소에 둔다
    folded: (() => { try { return new Set(JSON.parse(sessionStorage.getItem('ch-prof-folded') || '[]')); } catch (e) { return new Set(); } })(),
  };

  // ───────────────────────── 진도 ─────────────────────────
  // 수업을 끝낼 때 서버가 "몇 쪽까지 넘겼는지"를 남긴다. 강의(분반)마다 자료가 따로 있어서 분반별로 따로 쌓인다.

  const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const dayText = (ms) => {
    const d = new Date(ms);
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일(' + DAYS[d.getDay()] + ')';
  };
  const noProgress = { reached: 0, total: 0, done: false, endedAt: null, classes: 0 };
  const prog = (lec) => lec.progress || noProgress; // 예전 서버는 진도를 주지 않는다

  function progressBar(reached, total, live) {
    const pct = total ? Math.round((reached / total) * 100) : 0;
    return h('span', { class: 'prog' + (live ? ' live' : ''), role: 'img', 'aria-label': '진도 ' + pct + '%' }, h('i', { style: 'width:' + pct + '%' }));
  }

  /** 자료 하나의 진도 한 줄 */
  function fileProgress(lec) {
    const p = prog(lec);
    const live = lec.status === 'live';
    let text;
    if (live) text = '수업 중 · 지금 p.' + lec.currentSlide + (p.reached > lec.currentSlide ? ' (p.' + p.reached + '까지 나감)' : '');
    else if (!p.reached) text = '아직 수업하지 않았어요';
    else {
      text = (p.done ? '끝까지 나갔어요' : 'p.' + p.reached + ' / ' + p.total + '까지 나갔어요')
        + (p.endedAt ? ' · ' + dayText(p.endedAt) + ' 수업 종료' : '')
        + (p.classes > 1 ? ' · 수업 ' + p.classes + '번' : '');
    }
    return h('div', { class: 'prog-line' + (p.done ? ' done' : '') }, progressBar(p.reached, p.total, live), h('span', null, text));
  }

  /** 주차 순서 (주차가 없는 자료는 맨 뒤). 같은 주차는 올린 순서대로 */
  const byWeek = (files) => files.map((f, i) => [f, i]).sort((a, b) => {
    const wa = Number(a[0].week) > 0 ? Number(a[0].week) : Infinity;
    const wb = Number(b[0].week) > 0 ? Number(b[0].week) : Infinity;
    return wa - wb || a[1] - b[1];
  }).map((x) => x[0]);
  /** 다음에 수업할 자료: 수업 중인 자료가 있으면 없음, 아니면 주차 순서로 아직 끝나지 않은 첫 자료 */
  const nextFileOf = (files) => (files.some((f) => f.status === 'live') ? null : byWeek(files).find((f) => !prog(f).done) || null);

  /** 강의(분반) 하나의 진도 요약: 전체 쪽수 중 얼마나 나갔는지, 다음 수업은 어디부터인지 */
  function courseProgress(course) {
    const files = course.files;
    const total = files.reduce((sum, f) => sum + prog(f).total, 0);
    const reached = files.reduce((sum, f) => sum + prog(f).reached, 0);
    const doneCount = files.filter((f) => prog(f).done).length;
    const live = files.find((f) => f.status === 'live');
    const next = byWeek(files).find((f) => !prog(f).done);
    const last = files.reduce((max, f) => Math.max(max, prog(f).endedAt || 0), 0);
    let nextText;
    if (live) nextText = '지금 수업 중: ' + lectureLine(live) + ' p.' + live.currentSlide;
    else if (!reached) nextText = '아직 수업 전';
    else if (!next) nextText = '올린 자료를 모두 끝냈어요';
    else nextText = '다음 수업: ' + lectureLine(next) + (prog(next).reached ? ' p.' + (prog(next).reached + 1) + '부터' : ' 처음부터');
    return { total, reached, doneCount, live: Boolean(live), last, nextText, pct: total ? Math.round((reached / total) * 100) : 0 };
  }

  /** 분반의 요약 한 줄: 입장 코드 · 샘플 · 진도 · 다음 수업 (색 띠 없이 글자로만) */
  function courseMetaLine(course) {
    const c = course.files.length ? courseProgress(course) : null;
    return h('div', { class: 'pv-meta' },
      // 입장 코드(QR)는 수업을 시작할 때마다 새로 만들어진다. 수업 중일 때만 보인다.
      course.pass ? h('span', null, '이번 수업 입장 코드 ', h('b', { class: 'mono' }, course.pass)) : h('span', null, '입장 코드는 수업을 시작하면 만들어져요'),
      course.sample ? h('span', null, '샘플') : null,
      c ? h('span', { class: 'pv-prog' }, '진도 ', h('b', null, c.pct + '%'), progressBar(c.reached, c.total, c.live)) : null,
      c ? h('span', null, c.nextText) : h('span', null, '강의자료를 올리면 수업을 시작할 수 있어요'));
  }

  // ───────────────────────── 과목과 분반 ─────────────────────────
  // 서버의 강의 하나는 "과목 + 분반"이다. 화면에서는 과목명이 같은 강의를 한 과목으로 묶고, 그 안에서 분반을 고른다.

  // #18 첫 분반 색은 메인 색(DSU 레드)과 같게. 보라색이 메인 색과 따로 놀지 않게 한다.
  const SEC_COLORS = ['#a3162e', '#0f9d76', '#d9622b', '#2f7dd1', '#c2417c', '#8a6d1a']; // 분반마다 하나씩, 만든 순서대로
  const tight = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const colorOf = (course) => SEC_COLORS[Math.max(P.courses.indexOf(course), 0) % SEC_COLORS.length];
  const secStyle = (course) => '--sec:' + colorOf(course);
  // 왼쪽 목록에서 과목을 구분하는 테두리 색. 과목 순서대로 하나씩 (채도를 낮춘 색이라 옅게 섞어 쓴다)
  const SUBJ_COLORS = ['#b4475a', '#3f8f7a', '#c98a3b', '#4d7fc4', '#8a68b8', '#5c9a4a', '#c2693f', '#3c96a8'];
  const sectionLabel = (course) => course.section || '분반 없음';

  function subjects() {
    const map = new Map();
    for (const course of P.courses) {
      const key = tight(course.courseName);
      if (!map.has(key)) map.set(key, { key, name: course.courseName, courses: [] });
      map.get(key).courses.push(course);
    }
    return [...map.values()];
  }

  /** 검색어에 맞는 과목만. 과목명이나 분반 이름에 들어 있으면 맞는 것으로 본다. */
  function visibleSubjects() {
    const q = tight(P.query);
    return subjects().filter((s) => !q || tight(s.name + ' ' + s.courses.map((c) => c.section).join(' ')).includes(q));
  }

  /** 지금 보고 있는 과목과 분반. 고른 분반이 목록에 없으면 첫 과목으로 옮긴다. */
  function current(list) {
    let subj = list.find((s) => s.courses.some((c) => c.code === P.sel));
    if (!subj && list.length) {
      subj = list[0];
      P.sel = (subj.courses.find((c) => c.code === P.last[subj.key]) || subj.courses[0]).code;
    }
    return subj ? { subj, course: subj.courses.find((c) => c.code === P.sel) } : null;
  }

  function setView(view) {
    P.view = view;
    try { sessionStorage.setItem('ch-prof-view', view); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
  }

  /** 왼쪽 맨 위의 "대시보드": 모든 과목과 분반을 한 화면에 */
  function showDash() {
    if (!P.busy) { // 올리는 중이면 자료 추가 창을 그대로 둔다
      P.adding = null;
      panel.clearResult();
    }
    P.secAdd = false;
    setView('dash');
    renderSide();
    renderMain();
  }

  function select(code) {
    if (P.sel !== code) {
      P.secAdd = false;
      if (!P.busy) { // 올리는 중이면 자료 추가 창을 그 분반에 그대로 둔다
        P.adding = null;
        panel.clearResult();
      }
    }
    P.sel = code;
    setView('course');
    const subj = subjects().find((s) => s.courses.some((c) => c.code === code));
    if (subj) P.last[subj.key] = code;
    try { sessionStorage.setItem(SEL_KEY, code); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
    renderSide();
    renderMain();
  }

  // ── 왼쪽: 과목 찾기와 과목 목록 ──

  function renderSide() {
    // 과목이 적으면 찾기 칸은 숨긴다 (검색 중이면 그대로 둔다)
    searchInput.hidden = subjects().length < 6 && !P.query;
    const list = visibleSubjects();
    const now = current(list);
    const dash = P.view === 'dash';
    dashButton.classList.toggle('on', dash);
    dashButton.setAttribute('aria-current', dash ? 'page' : 'false');
    const order = subjects().map((s) => s.key); // 찾기로 목록이 줄어도 과목의 색은 그대로 둔다
    clear(subjListEl, list.length ? list.map((subj) => {
      const on = Boolean(!dash && now && now.subj.key === subj.key);
      return h('div', { class: 'pv-subj' + (on ? ' on' : ''), style: '--subj:' + SUBJ_COLORS[Math.max(order.indexOf(subj.key), 0) % SUBJ_COLORS.length] },
        h('button', {
          class: 'name', type: 'button', 'aria-current': on ? 'true' : 'false',
          onclick: () => select((subj.courses.find((c) => c.code === P.last[subj.key]) || subj.courses[0]).code),
        }, h('b', null, subj.name), h('span', null, '분반 ' + subj.courses.length + '개')),
        subj.courses.map((course) => {
          const c = courseProgress(course);
          return h('button', {
            class: 'sec' + (on && now.course === course ? ' on' : ''), type: 'button', style: secStyle(course),
            title: courseLine(course) + ' · ' + (course.files.length ? c.nextText : '강의자료 없음'), onclick: () => select(course.code),
          }, h('span', { class: 'n' }, sectionLabel(course)),
            c.live ? h('span', { class: 'p live-txt' }, '수업 중') : null);
        }));
    }) : h('p', { class: 'small muted', style: 'padding:8px' }, '"' + P.query.trim() + '"에 맞는 과목이 없어요.'));
  }

  // ── 오른쪽: 고른 과목의 분반과 자료 ──

  const fileKey = (lec) => (lec.week || '') + '|' + tight(lec.title);

  /** 같은 과목의 다른 분반은 이 자료를 어디까지 나갔는지 (자료 이름이 같은 것끼리 짝짓는다) */
  function otherSections(lec, subj, course) {
    const key = fileKey(lec);
    const parts = subj.courses.filter((c) => c !== course).map((c) => {
      const f = c.files.find((x) => fileKey(x) === key);
      if (!f) return null;
      const p = prog(f);
      const text = f.status === 'live' ? '수업 중 p.' + f.currentSlide : p.done ? '끝까지' : p.reached ? 'p.' + p.reached + '까지' : '수업 전';
      return h('span', { class: 'oth' + (f.status === 'live' ? ' live' : '') }, sectionLabel(c) + ' (' + text + ')');
    }).filter(Boolean);
    return parts.length ? h('div', { class: 'oth-line' }, h('span', null, '다른 분반:'), parts) : null;
  }

  // ── 자료 줄 끌어다 놓기: 같은 주차 안에서 순서를 바꾸거나 다른 주차 칸·주차 동그라미에 놓아 주차를 옮긴다 ──
  let dragging = null; // 지금 끌고 있는 자료 { code, title }
  const weekNum = (f) => (Number(f.week) > 0 ? Number(f.week) : null);
  const clearDropMarks = () => document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'));

  async function dropFile(week, before) {
    const item = dragging;
    dragging = null;
    clearDropMarks();
    if (!item || item.code === before) return;
    try {
      await api('/api/lectures/' + item.code + '/meta', { method: 'PUT', body: { week, before } });
      await loadList();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /** 주차 칸·주차 동그라미에 놓으면 그 주차의 맨 끝으로 간다 */
  function dropZone(el, week) {
    el.addEventListener('dragover', (e) => {
      if (!dragging) return;
      e.preventDefault();
      if (!el.querySelector('.drop-before, .drop-after')) el.classList.add('drop-into');
    });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop-into'); });
    el.addEventListener('drop', (e) => {
      if (!dragging) return;
      e.preventDefault();
      dropFile(week, null);
    });
    return el;
  }

  function fileRow(lec, subj, course) {
    const row = fileRowBody(lec, subj, course);
    row.draggable = true;
    row.title = '끌어서 순서나 주차를 바꿀 수 있어요';
    row.querySelectorAll('a').forEach((a) => { a.draggable = false; }); // 링크가 아니라 줄 전체가 끌리게
    row.addEventListener('dragstart', (e) => {
      if (P.busy) return e.preventDefault();
      dragging = { code: lec.code, title: lec.title };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', lec.title);
      setTimeout(() => row.classList.add('dragging'), 0);
      return null;
    });
    row.addEventListener('dragend', () => { dragging = null; row.classList.remove('dragging'); clearDropMarks(); });
    const half = (e) => { const r = row.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; };
    row.addEventListener('dragover', (e) => {
      if (!dragging || dragging.code === lec.code) return;
      e.preventDefault();
      e.stopPropagation();
      clearDropMarks();
      row.classList.add(half(e) ? 'drop-before' : 'drop-after');
    });
    row.addEventListener('drop', (e) => {
      if (!dragging || dragging.code === lec.code) return;
      e.preventDefault();
      e.stopPropagation();
      // 위쪽 절반에 놓으면 이 자료 앞, 아래쪽 절반이면 이 주차의 다음 자료 앞(없으면 맨 끝)
      const group = course.files.filter((f) => weekNum(f) === weekNum(lec) && f.code !== dragging.code);
      const next = group[group.findIndex((f) => f.code === lec.code) + 1];
      dropFile(weekNum(lec), half(e) ? lec.code : next ? next.code : null);
    });
    return row;
  }

  // 자료 줄의 ⋮ 메뉴 (편집·삭제). 한 번에 하나만 열리고, 바깥을 누르거나 Esc 를 누르면 닫힌다.
  let openMenu = null;
  const closeMenu = () => { if (openMenu) { openMenu.menu.hidden = true; openMenu.btn.setAttribute('aria-expanded', 'false'); openMenu = null; } };
  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  function rowMenu(lec, course) {
    const item = (ic, label, onclick, danger) => h('button', { class: 'row-menu-item' + (danger ? ' danger' : ''), type: 'button', role: 'menuitem', onclick: () => { closeMenu(); onclick(); } }, icon(ic, 15), label);
    const menu = h('div', { class: 'row-menu', role: 'menu', hidden: true },
      item('edit', '편집', () => openFileEdit(lec, course)),
      item('trash', '삭제', () => removeFile(lec), true));
    const btn = h('button', { class: 'btn sm row-more', type: 'button', 'aria-label': lec.title + ' 더 보기 (편집·삭제)', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: '편집 · 삭제' }, '⋮');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mine = openMenu && openMenu.menu === menu;
      closeMenu();
      if (mine) return;
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      openMenu = { menu, btn };
    });
    return h('div', { class: 'row-more-wrap' }, btn, menu);
  }

  function fileRowBody(lec, subj, course) {
    const p = prog(lec);
    const meta = (ic, text) => h('span', { class: 'm' }, icon(ic, 14), text);
    const others = otherSections(lec, subj, course);
    return h('div', { class: 'file-row' },
      h('div', { class: 'info' },
        // 제목을 눌러도 수업 화면이 열린다
        h('div', { class: 't' }, h('a', { class: 'file-title', href: '/p/' + lec.code, title: '수업 화면 열기' }, lec.title), ' ', statusPill(lec.status)),
        h('div', { class: 'meta' }, meta('file', lec.slideCount + '슬라이드'), meta('users', '입장 ' + lec.joined + '명'), meta('chat', '질문 ' + lec.questions + '건')),
        // 진도는 수업을 한 번이라도 한 자료에만 보인다
        lec.status === 'live' || p.reached ? fileProgress(lec) : null),
      h('a', { class: 'btn sm primary', href: '/p/' + lec.code }, icon('screen', 16), '수업 화면 열기'),
      rowMenu(lec, course),
      others ? h('div', { class: 'row-foot' }, others) : null);
  }

  /** "편집": 올린 자료의 주차를 정하고, 같은 주차 안에서 순서를 위·아래로 옮긴다 */
  function openFileEdit(lec, course) {
    if (P.busy) return toast('강의자료를 올리는 중이에요. 끝난 뒤에 눌러 주세요.', 'error');
    return modal('자료 편집', (box, close) => {
      const weekOf = (f) => (Number(f.week) > 0 ? Number(f.week) : null);
      const siblings = course.files.filter((f) => weekOf(f) === weekOf(lec));
      const at = siblings.findIndex((f) => f.code === lec.code);
      // 주차는 강의 화면 맨 위의 주차 줄과 같은 동그라미를 눌러 고른다 (고른 주차를 다시 누르면 주차 미지정)
      let picked = weekOf(lec);
      const lastWeek = Math.max(WEEKS, ...course.files.map((f) => weekOf(f) || 0));
      const pickedText = h('span', { class: 'tiny muted', 'aria-live': 'polite' });
      const dots = [];
      const paint = () => {
        dots.forEach((d, i) => {
          const on = picked === i + 1;
          d.className = 'wk-dot ' + (on ? 'next' : 'empty');
          d.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        none.className = 'chip' + (picked === null ? ' on' : '');
        none.setAttribute('aria-checked', picked === null ? 'true' : 'false');
        pickedText.textContent = picked === null ? '주차 미지정' : picked + '주차';
      };
      for (let w = 1; w <= lastWeek; w++) {
        dots.push(h('button', { class: 'wk-dot empty', type: 'button', role: 'radio', 'aria-label': w + '주차', onclick: () => { picked = picked === w ? null : w; paint(); } }, String(w).padStart(2, '0')));
      }
      const none = h('button', { class: 'chip', type: 'button', role: 'radio', onclick: () => { picked = null; paint(); } }, '주차 미지정');
      paint();
      const error = h('p', { class: 'notice-bar error', role: 'alert', hidden: true });
      const save = h('button', { class: 'btn primary', type: 'submit' }, '저장');
      const send = async (body, doneText) => {
        error.hidden = true;
        try {
          await api('/api/lectures/' + lec.code + '/meta', { method: 'PUT', body });
          close();
          toast(doneText);
          await loadList();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
        }
      };
      const moveBtn = (dir, label, off) => h('button', { class: 'btn sm', type: 'button', disabled: off, onclick: () => send({ move: dir }, '"' + lec.title + '"의 순서를 옮겼어요.') }, label);
      const form = h('form', { class: 'course-form' },
        h('p', { class: 'small muted' }, '"' + lec.title + '"'),
        h('div', { class: 'field' }, h('span', null, '주차 ', pickedText),
          h('div', { class: 'wk-strip', role: 'radiogroup', 'aria-label': '주차 고르기' }, dots),
          h('div', { style: 'margin-top:8px' }, none)),
        h('div', { class: 'field' }, h('span', null, '순서 (같은 주차 안에서)'),
          siblings.length > 1
            ? h('div', { class: 'row' }, moveBtn('up', '위로', at <= 0), moveBtn('down', '아래로', at >= siblings.length - 1), h('span', { class: 'tiny muted' }, siblings.length + '개 중 ' + (at + 1) + '번째'))
            : h('p', { class: 'tiny muted' }, '이 주차에는 자료가 하나뿐이라 옮길 곳이 없어요.')),
        error,
        h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { class: 'btn', type: 'button', onclick: close }, '취소'), save));
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        send({ week: picked }, picked === null ? '주차 미지정으로 바꿨어요.' : picked + '주차로 옮겼어요.');
      });
      box.append(form);
      setTimeout(() => (dots[(picked || 1) - 1] || save).focus(), 0);
    });
  }

  // ── 화면 크기 조절: 윗줄 오른쪽의 − / + 로 화면 전체를 키운다. 고른 크기는 이 브라우저에 기억한다 (학생 정보가 아닌 화면 설정) ──
  const ZOOMS = [100, 115, 130, 150];
  function setupZoom() {
    const host = document.getElementById('ui-zoom');
    if (!host) return;
    let at = 0;
    try { at = Math.max(0, ZOOMS.indexOf(Number(localStorage.getItem('ch_ui_zoom')))); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
    const pct = h('span', { class: 'pct', 'aria-live': 'polite' });
    const minus = h('button', { class: 'btn sm', type: 'button', 'aria-label': '화면 작게', title: '화면 작게', onclick: () => apply(at - 1) }, '−');
    const plus = h('button', { class: 'btn sm', type: 'button', 'aria-label': '화면 크게', title: '화면 크게', onclick: () => apply(at + 1) }, '+');
    function apply(next) {
      at = Math.min(ZOOMS.length - 1, Math.max(0, next));
      const z = ZOOMS[at] / 100;
      document.documentElement.style.zoom = z === 1 ? '' : String(z);
      document.documentElement.style.setProperty('--ui-zoom', String(z));
      pct.textContent = ZOOMS[at] + '%';
      minus.disabled = at === 0;
      plus.disabled = at === ZOOMS.length - 1;
      try { localStorage.setItem('ch_ui_zoom', String(ZOOMS[at])); } catch (e) { /* 위와 같음 */ }
    }
    host.append(minus, pct, plus);
    apply(at);
  }
  setupZoom();

  // ── 주차별 보기: 맨 위 주차 번호 줄 + 자료가 있는 주차만 묶어서 ──

  const WEEKS = 15; // 한 학기 기본 주차 수. 더 늦은 주차 자료가 있으면 늘어난다.
  const WEEK_STATE_TEXT = { live: '수업 중', next: '다음 수업', taught: '수업함', ready: '수업 전', empty: '자료 없음' };

  /** 주차별로 자료를 묶는다. 주차가 없는 자료는 null 묶음으로 */
  function weekGroups(course) {
    const map = new Map();
    for (const f of course.files) {
      const w = Number(f.week) > 0 ? Number(f.week) : null;
      if (!map.has(w)) map.set(w, []);
      map.get(w).push(f);
    }
    return map;
  }

  /** 주차 하나의 상태: 수업 중 > 다음 수업 > 수업함 > 수업 전 > 자료 없음 */
  function weekState(files, nextFile) {
    if (!files || !files.length) return 'empty';
    if (files.some((f) => f.status === 'live')) return 'live';
    if (nextFile && files.includes(nextFile)) return 'next';
    if (files.some((f) => prog(f).reached > 0)) return 'taught';
    return 'ready';
  }

  const weekId = (course, w) => 'wk-' + course.code + '-' + (w || 'none');
  const foldKey = (course, w) => course.code + '|' + (w || 'none');
  const isFolded = (course, w) => P.folded.has(foldKey(course, w));

  function setFolded(keys, fold) {
    keys.forEach((k) => (fold ? P.folded.add(k) : P.folded.delete(k)));
    try { sessionStorage.setItem('ch-prof-folded', JSON.stringify([...P.folded])); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
    renderMain();
  }

  function jumpToWeek(course, w) {
    const el = document.getElementById(weekId(course, w));
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('flash');
    void el.offsetWidth; // 같은 주차를 다시 눌러도 깜빡이게
    el.classList.add('flash');
  }

  function weekView(course, subj) {
    const groups = weekGroups(course);
    const nextFile = nextFileOf(course.files);
    const maxWeek = Math.max(WEEKS, ...[...groups.keys()].filter(Boolean));
    const picked = P.pickedWeek && P.pickedWeek.course === course.code ? P.pickedWeek.week : null;
    const strip = h('div', { class: 'wk-strip', role: 'list', 'aria-label': '주차' },
      Array.from({ length: maxWeek }, (_, i) => {
        const w = i + 1;
        const state = weekState(groups.get(w), nextFile);
        // 자료 줄을 주차 동그라미에 놓으면 그 주차로 옮겨진다
        return dropZone(h('button', {
          class: 'wk-dot ' + state + (picked === w ? ' picked' : ''), type: 'button', role: 'listitem', 'aria-current': picked === w ? 'true' : null,
          title: w + '주차 · ' + WEEK_STATE_TEXT[state] + '',
          'aria-label': w + '주차, ' + WEEK_STATE_TEXT[state],
          onclick: () => {
            // 누른 주차를 색칠해 둔다 (자료가 있든 없든 누른 것이 기준)
            P.pickedWeek = { course: course.code, week: w };
            if (state !== 'empty') {
              P.folded.delete(foldKey(course, w));
              renderMain();
              return jumpToWeek(course, w);
            }
            // 자료가 없는 주차도 알림 없이 그 주차로 간다: 빈 주차 칸을 목록에 펼쳐 보여 준다
            P.emptyWeek = { course: course.code, week: w };
            renderMain();
            return jumpToWeek(course, w);
          },
        }, String(w).padStart(2, '0')), w);
      }));
    // 눌러서 온 빈 주차는 자료가 없어도 목록에 칸을 둔다
    const shown = P.emptyWeek && P.emptyWeek.course === course.code && !groups.has(P.emptyWeek.week) ? P.emptyWeek.week : null;
    const order = [...groups.keys(), ...(shown ? [shown] : [])].sort((a, b) => (a === null) - (b === null) || a - b);
    const sections = order.map((w) => {
      const files = groups.get(w) || [];
      if (!files.length) {
        return dropZone(h('section', { class: 'wk-sec', id: weekId(course, w) },
          h('div', { class: 'wk-head' }, h('b', null, w + '주차'), h('span', { class: 'st' }, WEEK_STATE_TEXT.empty)),
          h('div', { class: 'wk-empty' },
            h('span', null, '이 주차에는 아직 자료가 없어요. 이미 올린 자료를 여기로 끌어다 놓으면 이 주차로 옮겨져요.'),
            h('button', { class: 'btn sm', type: 'button', onclick: () => { if (P.adding !== course.code) toggleAdd(course.code); } }, icon('upload', 15), '자료 추가'))), w);
      }
      const state = w === null ? null : weekState(files, nextFile);
      const folded = isFolded(course, w);
      return dropZone(h('section', { class: 'wk-sec' + (folded ? ' folded' : ''), id: weekId(course, w) },
        h('button', {
          class: 'wk-head', type: 'button', 'aria-expanded': String(!folded),
          title: folded ? '펼치기' : '접기',
          onclick: () => setFolded([foldKey(course, w)], !folded),
        },
          icon('down', 14),
          h('b', null, w === null ? '주차 미지정' : w + '주차'),
          folded ? null : h('span', null, '(자료 ' + files.length + '개)'),
          // 접혀 있으면 자료 제목을 한 줄로 보여 준다
          folded ? h('span', { class: 'wk-titles' }, files.map((f) => f.title).join(' · ')) : null,
          state && state !== 'next' ? h('span', { class: 'st ' + state }, WEEK_STATE_TEXT[state]) : null), // "다음 수업" 문구는 보여 주지 않는다
        folded ? null : files.map((lec) => fileRow(lec, subj, course))), w);
    });
    const keys = order.map((w) => foldKey(course, w));
    const allFolded = keys.every((k) => P.folded.has(k));
    return h('div', { class: 'wk-view' },
      strip,
      h('div', { class: 'wk-tools' },
      keys.length > 1 ? h('button', { class: 'wk-fold-all', type: 'button', onclick: () => setFolded(keys, !allFolded) }, allFolded ? '모두 펼치기' : '모두 접기') : null),
      h('div', { class: 'wk-list' }, sections));
  }

  /** 분반 고르기: 분반이 많으면 옆으로 넘겨 보고, 오른쪽 끝의 버튼으로 분반을 추가한다 */
  function sectionPicker(subj, course) {
    const strip = h('div', { class: 'sec-scroll', role: 'group', 'aria-label': subj.name + ' 분반 고르기' },
      subj.courses.map((c) => h('button', {
        class: 'sec-chip' + (c === course ? ' on' : ''), type: 'button', style: secStyle(c), 'aria-pressed': String(c === course),
        onclick: () => select(c.code),
      }, sectionLabel(c), c.files.some((f) => f.status === 'live') ? h('span', { class: 'live-txt' }, '수업 중') : null)));
    // 마우스 휠을 굴리면 옆으로 넘어가게 한다 (넘칠 때만)
    strip.addEventListener('wheel', (e) => {
      if (strip.scrollWidth <= strip.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      strip.scrollLeft += e.deltaY;
    }, { passive: false });
    setTimeout(() => {
      const on = strip.querySelector('.on');
      if (on) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2);
    }, 0);
    return h('div', { class: 'sec-pick' },
      strip,
      h('button', {
        class: 'sec-add-btn' + (P.secAdd ? ' on' : ''), type: 'button', 'aria-expanded': String(P.secAdd),
        onclick: () => { P.secAdd = !P.secAdd; renderMain(); if (P.secAdd) secInput.focus(); },
      }, '+ 분반 추가'));
  }

  // 분반 이름을 직접 적어 추가하는 칸. 화면을 다시 그려도 적던 글이 남도록 한 번만 만든다.
  const secInput = h('input', { class: 'input', name: 'section', maxlength: '20', placeholder: 'ex) 101', autocomplete: 'off', 'aria-label': '새 분반 이름' });
  const secSubmit = h('button', { class: 'btn primary sm', type: 'submit' }, '추가');
  const secHint = h('span', { class: 'small muted' });
  const secForm = h('form', { class: 'sec-add' },
    secInput, secSubmit,
    h('button', { class: 'btn sm', type: 'button', onclick: () => { P.secAdd = false; secInput.value = ''; renderMain(); } }, '취소'),
    secHint);
  secForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const now = current(visibleSubjects());
    if (!now) return;
    const section = secInput.value.replace(/\s+/g, ' ').trim();
    if (!section) {
      toast('분반 이름을 적어 주세요.', 'error');
      secInput.focus();
      return;
    }
    if (now.subj.courses.some((c) => tight(c.section) === tight(section))) {
      toast('"' + now.subj.name + '"에 같은 이름의 분반이 이미 있어요.', 'error');
      secInput.select();
      return;
    }
    secSubmit.disabled = true;
    try {
      const { course } = await api('/api/courses', { method: 'POST', body: { courseName: now.subj.name, section } });
      secInput.value = '';
      toast(courseLine(course) + ' 분반을 추가했어요. 이제 강의자료를 올려 주세요.');
      openNewCourse(course.code);
      await loadList();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      secSubmit.disabled = false;
    }
  });

  /** 방금 만든 강의(분반)를 고르고, 바로 자료를 올릴 수 있게 자료 추가 창을 열어 둔다 */
  function openNewCourse(code) {
    P.sel = code;
    P.secAdd = false;
    try { sessionStorage.setItem(SEL_KEY, code); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
    if (!P.busy) {
      P.adding = code;
      panel.clearResult();
    }
  }

  // ── 대시보드: 모든 과목을 카드로 ──

  function dashCard(subj, color) {
    return h('section', { class: 'dash-card', style: '--subj:' + color, 'aria-label': subj.name },
      h('div', { class: 'dash-card-head' }, h('h3', null, subj.name), h('span', null, '분반 ' + subj.courses.length + '개')),
      subj.courses.map((course) => {
        const c = courseProgress(course);
        const live = course.files.find((f) => f.status === 'live');
        const questions = course.files.reduce((sum, f) => sum + (f.questions || 0), 0);
        return h('div', { class: 'dash-sec' + (live ? ' live' : '') },
          h('button', { class: 'dash-sec-main', type: 'button', title: courseLine(course) + ' 열기', onclick: () => select(course.code) },
            h('span', { class: 'n' }, sectionLabel(course), live ? h('span', { class: 'pill live' }, '수업 중') : null, course.sample ? h('span', { class: 'pill' }, '샘플') : null),
            h('span', { class: 's' }, '강의자료 ' + course.files.length + '개 · 질문 ' + questions + '건' + (live ? ' · 지금 ' + (live.joined || 0) + '명 입장' : '')),
            h('span', { class: 's' }, course.files.length ? c.nextText : '강의자료를 올리면 수업을 시작할 수 있어요')),
          live
            ? h('a', { class: 'btn primary sm', href: '/p/' + live.code }, icon('screen', 15), '수업 화면')
            : h('button', { class: 'btn sm', type: 'button', onclick: () => select(course.code) }, '열기'));
      }));
  }

  function renderDash() {
    const list = visibleSubjects();
    const order = subjects().map((s) => s.key);
    const files = P.courses.reduce((sum, c) => sum + c.files.length, 0);
    const liveCount = P.courses.filter((c) => c.files.some((f) => f.status === 'live')).length;
    mainEl.style.removeProperty('--sec');
    clear(mainEl,
      h('div', { class: 'pv-head' },
        h('h2', null, '대시보드'),
        h('div', { class: 'pv-actions' }, h('button', { class: 'btn sm', type: 'button', onclick: () => openCourseModal() }, '+ 과목 추가'))),
      h('div', { class: 'pv-meta' },
        h('span', null, '과목 ', h('b', null, subjects().length + '개')),
        h('span', null, '분반 ', h('b', null, P.courses.length + '개')),
        h('span', null, '강의자료 ', h('b', null, files + '개')),
        h('span', null, liveCount ? h('b', { class: 'live-txt' }, '지금 수업 중 ' + liveCount + '개 분반') : '지금 수업 중인 분반 없음')),
      list.length
        ? h('div', { class: 'dash-grid' }, list.map((subj) => dashCard(subj, SUBJ_COLORS[Math.max(order.indexOf(subj.key), 0) % SUBJ_COLORS.length])))
        : h('p', { class: 'muted', style: 'margin:18px 0' }, '"' + P.query.trim() + '"에 맞는 과목이 없어요.'));
  }

  function renderMain() {
    mainEl.classList.toggle('dash', P.view === 'dash');
    if (P.view === 'dash') {
      renderDash();
      return;
    }
    const now = current(visibleSubjects());
    if (!now) {
      clear(mainEl, h('p', { class: 'muted' }, '찾는 과목이 없어요. 검색어를 지우거나 왼쪽의 "+ 과목 추가"로 과목을 추가해 주세요.'));
      return;
    }
    const { subj, course } = now;
    const open = P.adding === course.code;
    mainEl.style.setProperty('--sec', colorOf(course));
    secHint.textContent = '"' + subj.name + '"에 분반을 하나 더 만들어요.';
    clear(mainEl,
      // 버튼은 제목 줄 오른쪽 한 곳에 모은다 (예전에는 두 줄로 흩어져 있었다)
      h('div', { class: 'pv-head' },
        h('h2', null, subj.name),
        sectionPicker(subj, course),
        h('div', { class: 'pv-actions' },
        // 자료가 있는 다른 분반이 있을 때만: 그 분반의 자료를 이 분반으로 복사해 온다
        P.courses.some((c) => c !== course && c.files.length) ? h('button', { class: 'btn sm', type: 'button', title: '다른 분반에 올린 자료를 이 분반으로 복사해요', onclick: () => openCopyModal(subj, course) }, icon('copy', 16), '다른 분반에서 가져오기') : null,
        h('button', { class: 'btn sm' + (open ? ' on' : ''), 'aria-expanded': open ? 'true' : 'false', onclick: () => toggleAdd(course.code) }, icon('upload', 16), open ? '자료 추가 닫기' : '자료 추가'),
        h('button', { class: 'btn danger sm', 'aria-label': '삭제: 분반만 지울지 강의 전체를 지울지 고르기', title: '삭제', onclick: () => openRemoveModal(subj, course) }, icon('trash', 16)))),
      P.secAdd ? secForm : null,
      courseMetaLine(course),
      course.files.length ? weekView(course, subj) : null,
      open ? panel.el : null,
      // #27 자료가 하나도 없을 때만: 수업 순서를 회색 글씨 한 줄씩 (이미 수업한 분반에는 보이지 않는다)
      !open && !course.files.length ? h('ol', { class: 'pv-steps', 'aria-label': '수업 순서' },
        h('li', null, '"자료 추가"로 강의자료 PDF를 올려요. AI가 쪽마다 글을 읽어 답변 근거로 써요.'),
        h('li', null, '"QR"을 눌러 화면에 띄우면 학생이 휴대폰으로 입장해요.'),
        h('li', null, '"수업 화면 열기" → "수업 시작"을 누르면 질문을 받아요.')) : null);
  }

  // ── 화면 틀: 한 번만 만들고 안쪽만 다시 그린다 (검색 칸에 적던 글과 커서가 남는다) ──

  const SEL_KEY = 'ch-prof-course';
  const searchInput = h('input', { class: 'input', type: 'search', placeholder: '과목 찾기', autocomplete: 'off', 'aria-label': '과목 찾기' });
  const subjListEl = h('div', { class: 'pv-subjects' });
  const mainEl = h('div', { class: 'card pv-main' });
  // 과목 찾기와 과목 목록은 화면 왼쪽 사이드바에 둔다 (좁은 화면에서는 맨 위로 올라간다)
  const dashButton = h('button', { class: 'side-dash', type: 'button', onclick: () => showDash() }, icon('chart', 16), '대시보드');
  document.getElementById('side').append(h('div', { class: 'inner' },
    dashButton,
    h('div', { class: 'side-title' }, '내 과목'),
    searchInput,
    subjListEl,
    h('button', { class: 'side-add', type: 'button', onclick: () => openCourseModal() }, '+ 과목 추가')));
  searchInput.addEventListener('input', () => {
    P.query = searchInput.value;
    renderSide();
    renderMain();
  });

  function renderList() {
    if (!P.courses.length) {
      clear(listEl, h('div', { class: 'card' },
        h('p', { class: 'muted', style: 'margin-bottom:10px' }, '아직 과목이 없어요. 과목을 추가하고 강의자료를 올려 보세요. "+ 과목 추가" 창의 "샘플 데이터 추가"를 누르면 가상 강의(자료구조)가 바로 만들어져요.'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => openCourseModal() }, '+ 과목 추가')));
      clear(subjListEl, h('p', { class: 'small muted', style: 'padding:8px' }, '아직 과목이 없어요.'));
      return;
    }
    if (mainEl.parentNode !== listEl) clear(listEl, mainEl);
    renderSide();
    renderMain();
  }

  async function loadList() {
    try {
      P.courses = (await api('/api/courses')).courses;
      if (P.adding && !P.courses.some((c) => c.code === P.adding)) P.adding = null;
      renderList();
    } catch (err) {
      clear(listEl, h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  async function removeFile(lec) {
    if (P.busy) return;
    if (!confirm('"' + lectureLine(lec) + '" 강의자료와 여기에 달린 질문 기록을 삭제할까요? 되돌릴 수 없어요.')) return;
    try {
      await api('/api/lectures/' + lec.code, { method: 'DELETE' });
      toast('삭제했어요.');
      loadList();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /** 강의(분반) 여러 개를 차례로 지운다. 하나라도 실패하면 거기서 멈추고 알린다. */
  async function removeCourses(courses, doneText) {
    if (P.busy) return;
    let removed = 0;
    try {
      for (const course of courses) {
        await api('/api/courses/' + course.code, { method: 'DELETE' });
        removed++;
      }
      toast(doneText);
    } catch (err) {
      toast((removed ? removed + '개 분반은 삭제했고, 나머지는 삭제하지 못했어요. ' : '') + err.message, 'error');
    }
    loadList();
  }

  /** 다른 분반의 자료를 이 분반으로 복사해 온다. 같은 과목의 분반을 먼저 보여 주고, 이미 있는 자료(주차·제목이 같은 것)는 고를 수 없다. */
  function openCopyModal(subj, course) {
    if (P.busy) return toast('강의자료를 올리는 중이에요. 끝난 뒤에 눌러 주세요.', 'error');
    const sources = [...subj.courses, ...P.courses.filter((c) => !subj.courses.includes(c))].filter((c) => c !== course && c.files.length);
    if (!sources.length) return toast('자료가 있는 다른 분반이 없어요.', 'error');
    const have = new Set(course.files.map(fileKey));
    return modal('다른 분반에서 자료 가져오기', (box, close) => {
      let from = sources[0];
      const list = h('div', { class: 'copy-list' });
      const error = h('p', { class: 'notice-bar error', role: 'alert', hidden: true });
      const go = h('button', { class: 'btn primary', type: 'submit' }, '가져오기');
      const boxes = () => [...list.querySelectorAll('input[type=checkbox]:not(:disabled)')];
      const count = () => { const n = boxes().filter((b) => b.checked).length; go.disabled = n === 0; go.textContent = n ? n + '개 가져오기' : '가져오기'; };
      const paint = () => {
        clear(list, from.files.map((f) => {
          const dup = have.has(fileKey(f));
          const check = h('input', { type: 'checkbox', value: f.code, onchange: count });
          check.checked = !dup;
          check.disabled = dup;
          return h('label', { class: 'copy-item' + (dup ? ' dup' : '') }, check,
            h('span', { class: 't' }, f.title),
            h('span', { class: 's' }, (f.week ? f.week + '주차 · ' : '') + '슬라이드 ' + f.slideCount + '쪽' + (dup ? ' · 이미 있음' : '')));
        }));
        count();
      };
      const select = h('select', { class: 'input', 'aria-label': '가져올 분반', onchange: (e) => { from = sources[Number(e.target.value)]; paint(); } },
        sources.map((c, i) => h('option', { value: String(i) }, c.courseName + ' · ' + sectionLabel(c) + ' (자료 ' + c.files.length + '개)')));
      const form = h('form', { class: 'course-form' },
        h('p', { class: 'small muted' }, '"' + subj.name + ' · ' + sectionLabel(course) + '"로 복사해요. 슬라이드와 PDF만 가져오고 질문·학생 기록은 가져오지 않아요.'),
        h('label', { class: 'field' }, h('span', null, '가져올 분반'), select),
        h('div', { class: 'field' }, h('span', null, '가져올 자료'), list),
        error,
        h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { class: 'btn', type: 'button', onclick: close }, '취소'), go));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const picked = boxes().filter((b) => b.checked).map((b) => b.value);
        if (!picked.length) return;
        go.disabled = true;
        error.hidden = true;
        try {
          const done = await api('/api/courses/' + course.code + '/copy', { method: 'POST', body: { from: from.code, lectures: picked } });
          close();
          toast('자료 ' + done.copied.length + '개를 가져왔어요.' + (done.skipped.length ? ' 이미 있는 ' + done.skipped.length + '개는 건너뛰었어요.' : ''));
          await loadList();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          count();
        }
      });
      box.append(form);
      paint();
    });
  }

  /** 쓰레기통: 이 분반만 지울지, 과목(강의)의 분반을 모두 지울지 고른다. 고른 뒤 한 번 더 확인한다. */
  function openRemoveModal(subj, course) {
    if (P.busy) return;
    const all = subj.courses;
    const fileCount = (list) => list.reduce((sum, c) => sum + c.files.length, 0);
    const liveIn = (list) => list.some((c) => c.files.some((f) => f.status === 'live'));
    modal('무엇을 삭제할까요?', (box, close) => {
      const choose = async (title, message, okLabel, targets, doneText) => {
        close();
        if (await confirmBox(title, message + (liveIn(targets) ? ' 지금 수업 중인 분반이 있어요. 삭제하면 그 수업도 끝나요.' : '') + ' 되돌릴 수 없어요.', okLabel, true)) removeCourses(targets, doneText);
      };
      const choice = (title, desc, onclick) => h('button', { class: 'del-choice', type: 'button', onclick },
        h('span', { class: 'ic' }, icon('trash', 18)), h('span', { class: 'tx' }, h('b', null, title), h('span', null, desc)), icon('right', 16));
      CH.add(box, [
        h('p', { class: 'small muted', style: 'margin-bottom:12px' }, '삭제하면 그 안의 강의자료와 질문 기록도 함께 지워져요.'),
        h('div', { class: 'del-choices' },
          choice('이 분반만 삭제', courseLine(course) + ' · 강의자료 ' + course.files.length + '개',
            () => choose('분반 삭제', '"' + courseLine(course) + '" 분반과 강의자료 ' + course.files.length + '개, 질문 기록을 삭제할까요?', '분반 삭제', [course], '분반을 삭제했어요.')),
          choice('강의 전체 삭제', subj.name + ' · 분반 ' + all.length + '개(' + all.map(sectionLabel).join(', ') + ') · 강의자료 ' + fileCount(all) + '개',
            () => choose('강의 전체 삭제', '"' + subj.name + '" 강의의 분반 ' + all.length + '개(' + all.map(sectionLabel).join(', ') + ')와 강의자료 ' + fileCount(all) + '개, 질문 기록을 모두 삭제할까요?', '강의 전체 삭제', all, '강의를 삭제했어요.'))),
        h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' }, h('button', { class: 'btn', type: 'button', onclick: close }, '취소'))]);
    });
  }

  /** "+ 과목 추가"를 누르면 뜨는 창: 과목명과 첫 분반을 적는다 */
  function openCourseModal() {
    modal('과목 추가', (box, close) => {
      const nameInput = h('input', { class: 'input', name: 'courseName', maxlength: '40', placeholder: 'ex) 자료구조', autocomplete: 'off', required: true });
      const sectionInput = h('input', { class: 'input', name: 'section', maxlength: '20', placeholder: 'ex) 101', autocomplete: 'off' });
      const error = h('p', { class: 'notice-bar error', role: 'alert', hidden: true });
      const submit = h('button', { class: 'btn primary', type: 'submit' }, '과목 추가');
      // 샘플 데이터: 가상 강의 "자료구조 3분반 · 7주차 연결 리스트"를 이 계정의 강의로 만든다 (기본으로 들어 있지 않다)
      const sampleBtn = h('button', { class: 'btn', type: 'button', style: 'margin-right:auto', title: '가상 강의 "자료구조 3분반 · 7주차 연결 리스트"를 만들어요' }, '샘플 데이터 추가');
      sampleBtn.addEventListener('click', async () => {
        error.hidden = true;
        sampleBtn.disabled = true;
        submit.disabled = true;
        try {
          const { course } = await api('/api/sample-course', { method: 'POST', body: {} });
          close();
          toast(courseLine(course) + ' 샘플 강의를 만들었어요. "수업 화면 열기"로 바로 시연해 볼 수 있어요.');
          if (P.query) { // 검색어 때문에 새 과목이 가려지지 않게
            P.query = '';
            searchInput.value = '';
          }
          // 자료가 이미 들어 있으므로 자료 추가 창은 열지 않고, 만든 강의를 바로 보여 준다
          P.sel = course.code;
          P.secAdd = false;
          try { sessionStorage.setItem(SEL_KEY, course.code); } catch (e) { /* 기억하지 못해도 쓸 수 있다 */ }
          setView('course');
          await loadList();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          sampleBtn.disabled = false;
          submit.disabled = false;
        }
      });
      const form = h('form', { class: 'course-form' },
        h('p', { class: 'small muted' }, '새 과목과 첫 분반을 정합니다. 이미 있는 과목의 분반은 분반 고르기 옆의 "+ 분반 추가"로 늘려요.'),
        h('label', { class: 'field' }, h('span', null, '과목명'), nameInput),
        h('label', { class: 'field' }, h('span', null, '분반'), sectionInput),
        error,
        h('p', { class: 'tiny muted' }, '자료가 아직 없다면 "샘플 데이터 추가"로 가상 강의(자료구조 3분반 · 7주차 연결 리스트)를 만들어 바로 시연해 볼 수 있어요.'),
        h('div', { class: 'row', style: 'justify-content:flex-end' },
          sampleBtn,
          h('button', { class: 'btn', type: 'button', onclick: close }, '취소'),
          submit));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        error.hidden = true;
        if (!nameInput.value.trim()) {
          error.textContent = '과목명을 적어 주세요.';
          error.hidden = false;
          nameInput.focus();
          return;
        }
        submit.disabled = true;
        try {
          const { course } = await api('/api/courses', { method: 'POST', body: { courseName: nameInput.value, section: sectionInput.value } });
          close();
          toast(courseLine(course) + ' 과목을 추가했어요. 이제 강의자료를 올려 주세요.');
          if (P.query) { // 검색어 때문에 새 과목이 가려지지 않게
            P.query = '';
            searchInput.value = '';
          }
          openNewCourse(course.code);
          await loadList();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          submit.disabled = false;
        }
      });
      box.append(form);
      setTimeout(() => nameInput.focus(), 0);
    });
  }

  function toggleAdd(code) {
    if (P.busy) return toast('강의자료를 올리는 중이에요. 끝난 뒤에 눌러 주세요.', 'error');
    P.adding = P.adding === code ? null : code;
    panel.clearResult();
    renderMain();
    if (P.adding) panel.onOpen();
    return null;
  }

  // ───────────────────────── 자료 추가 창 ─────────────────────────

  /** 파일 이름 → 자료 제목과 주차. "7주차_연결리스트.pdf" → { week: 7, title: "연결리스트" } */
  function titleFromName(name) {
    let title = String(name || '').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
    let week = null;
    const m = title.match(/(\d{1,2})\s*주\s*차|week\s*0?(\d{1,2})/i);
    if (m) {
      const n = Number(m[1] || m[2]);
      if (n >= 1 && n <= 20) {
        week = n;
        const rest = title.replace(m[0], ' ').replace(/^[\s\-·.,()[\]]+|[\s\-·.,([]+$/g, '').replace(/\s+/g, ' ').trim();
        if (rest.length >= 2) title = rest;
      }
    }
    return { title: title.slice(0, 60) || '제목 없는 강의자료', week };
  }

  const sizeText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');

  /** PDF 한 개를 분석해서 강의자료로 등록한다 */
  async function registerPdf(courseCode, blob, name, step) {
    if (!blob || !blob.size) throw new Error('빈 파일이에요.');
    if (blob.size > PDF_LIMIT) throw new Error('PDF는 40MB 이하만 올릴 수 있어요.');
    step('글을 추출하는 중…');
    let pages;
    try {
      pages = await CH.pdf.extractPages(blob, (done, total) => step('글을 추출하는 중… ' + done + '/' + total + '쪽'));
    } catch (err) {
      throw new Error(/내려받지 못했어요/.test(err.message) ? err.message : 'PDF를 읽지 못했어요. 파일이 손상됐거나 암호가 걸려 있을 수 있어요.');
    }
    step('저장하는 중…');
    const { title, week } = titleFromName(name);
    const send = (force) => api('/api/lectures', { method: 'POST', body: { courseCode, title, week, source: 'pdf', pages, force } });
    let made;
    let forced = false; // 분석에 실패했지만 그래도 등록한 자료
    try {
      made = await send(false);
    } catch (err) {
      // 글을 뽑지 못한 PDF(스캔본 등): 그래도 등록할지 묻는다. 등록하면 발표 화면에는 PDF 가 보이고 AI 는 이 자료로 답하지 못한다.
      if (err.reason !== 'no_text') throw err;
      step('분석에 실패했어요.');
      const ok = await confirmBox('분석에 실패하였습니다', '"' + name + '"에서 글을 거의 읽지 못했어요. 그래도 등록하시겠습니까? 등록하면 수업 화면에는 PDF가 그대로 보이지만, AI는 이 자료를 근거로 답하지 못해요.', '그래도 등록');
      if (!ok) throw new Error('분석에 실패해서 등록하지 않았어요.');
      step('저장하는 중…');
      made = await send(true);
      forced = true;
    }
    let pdfSaved = true;
    try {
      await api('/api/lectures/' + made.lecture.code + '/pdf', { method: 'PUT', raw: blob, contentType: 'application/pdf' });
    } catch (err) {
      pdfSaved = false;
    }
    return { lecture: made.lecture, analysis: made.analysis, pdfSaved, forced };
  }

  const panel = (function buildPanel() {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '올리는 방식' });
    const segBtn = (mode, label) => h('button', { type: 'button', 'data-mode': mode, onclick: () => setMode(mode) }, label);
    const eclassBtn = segBtn('eclass', 'e-Class에서 불러오기');
    eclassBtn.hidden = true;
    seg.append(segBtn('pdf', 'PDF 파일'), segBtn('manual', '직접 입력'), eclassBtn);

    // PDF 파일 (여러 개)
    // #24 파일 고르기: 브라우저 기본 모양 대신 끌어다 놓을 수 있는 영역 (실제 input 은 안에 숨겨 둔다)
    const pdfInput = h('input', { class: 'sr-file', type: 'file', accept: 'application/pdf,.pdf', multiple: true, 'aria-label': 'PDF 파일 (여러 개 선택 가능)' });
    const pdfPicked = h('p', { class: 'small', style: 'margin-top:6px;font-weight:600' });
    const onPicked = () => {
      const files = [...pdfInput.files];
      pdfPicked.textContent = files.length ? files.length + '개 선택: ' + files.map((f) => f.name).join(', ') : '';
      updateSubmit();
    };
    pdfInput.addEventListener('change', onPicked);
    const drop = h('label', { class: 'dropzone' },
      icon('upload', 24),
      h('b', null, 'PDF를 여기에 끌어다 놓거나, 눌러서 고르세요'),
      h('span', { class: 'tiny muted' }, '여러 개 가능 · 파일 하나가 강의자료 하나 · 파일당 최대 40MB'),
      pdfInput);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      const dt = new DataTransfer();
      [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf').forEach((f) => dt.items.add(f));
      if (!dt.files.length) return toast('PDF 파일만 올릴 수 있어요.', 'error');
      pdfInput.files = dt.files;
      onPicked();
      return null;
    });
    const pdfBox = h('div', null,
      drop,
      pdfPicked,
      h('p', { class: 'tiny muted', style: 'margin-top:6px' },
        'PPT는 PDF로 저장해서 올려 주세요. 글이 뽑히지 않는 스캔 PDF는 "직접 입력"을 쓰거나 올린 뒤 "자료 수정"에서 채워요. 시험용 PDF: ',
        h('a', { href: '/samples/week8-stack-queue.pdf', download: true }, '샘플(8주차 스택과 큐)')));

    // 직접 입력
    const manualTitle = h('input', { class: 'input', maxlength: '60', placeholder: '스택과 큐', 'aria-label': '강의자료 제목' });
    const manualHost = h('div');
    const manual = CH.slideEditor(manualHost, { canChangeCount: true });
    const manualBox = h('div', { hidden: true },
      h('label', { class: 'field', style: 'margin-bottom:8px' }, h('span', null, '강의자료 제목'), manualTitle),
      h('p', { class: 'tiny muted', style: 'margin-bottom:8px' }, '슬라이드마다 제목과 내용을 적습니다. 학생이 질문하면 AI는 여기 적힌 내용만 근거로 답하고, 발표 화면에도 이 내용이 표시됩니다.'),
      manualHost);

    // e-Class 에서 불러오기 (토큰은 서버에만 있고, 이 화면은 서버가 읽어 온 목록만 받는다)
    const ec = { loaded: false, loading: false, courses: [], courseId: '', files: [], scope: null, picked: new Set() };
    const ecHost = h('b');
    const ecCourse = h('select', { class: 'input', 'aria-label': 'e-Class 과목' }, h('option', { value: '' }, '과목을 불러오는 중…'));
    const ecFiles = h('div', { style: 'margin-top:10px' });
    const ecBox = h('div', { hidden: true },
      h('p', { class: 'tiny muted', style: 'margin-bottom:8px' }, '서버에 넣어 둔 e-Class 토큰으로 ', ecHost, '의 내 과목과 PDF를 읽어 옵니다. e-Class에는 읽기 요청만 보내고, 이 계정으로 볼 수 있는 자료만 보입니다. 다른 사람이 만든 자료는 허락을 받은 뒤 등록해 주세요.'),
      h('label', { class: 'field' }, h('span', null, 'e-Class 과목'), ecCourse),
      ecFiles);

    function renderEcFiles(message) {
      if (message) return clear(ecFiles, message);
      if (!ec.courseId) return clear(ecFiles);
      const pdfCount = ec.files.filter((f) => f.pdf).length;
      return clear(ecFiles,
        ec.scope === 'shared'
          ? h('p', { class: 'notice-bar info', style: 'margin-bottom:8px' }, '이 계정으로는 과목의 "파일" 메뉴를 볼 수 없어서, 공지사항·과제·강의계획서에 첨부된 파일만 보여요. 주차학습·수업자료실처럼 e-Class에 덧붙은 별도 도구 안의 자료는 여기서 보이지 않아요.')
          : null,
        ec.files.length
          ? h('div', { class: 'pick-list', role: 'group', 'aria-label': '불러올 PDF (여러 개 선택 가능)' }, ec.files.map((f) => h('label', { class: 'pick' + (f.pdf ? '' : ' off') },
            h('input', {
              type: 'checkbox', value: String(f.id), disabled: !f.pdf, checked: ec.picked.has(f.id),
              onchange: (e) => { if (e.target.checked) ec.picked.add(f.id); else ec.picked.delete(f.id); },
            }),
            h('div', null,
              h('div', { class: 'n' }, f.name),
              h('div', { class: 'm' }, [
                f.pdf ? null : 'PDF가 아니라서 불러올 수 없어요',
                sizeText(f.size),
                f.from + (f.fromTitle ? ' "' + f.fromTitle + '"' : ''),
                f.updatedAt ? new Date(f.updatedAt).toLocaleDateString('ko-KR') : null,
              ].filter(Boolean).join(' · '))))))
          : h('p', { class: 'notice-bar warn' }, '이 과목에서 이 계정으로 볼 수 있는 파일이 없어요. PDF를 직접 내려받아 "PDF 파일"로 올려 주세요.'),
        ec.files.length && !pdfCount ? h('p', { class: 'notice-bar warn', style: 'margin-top:8px' }, 'PDF가 없어요. PPT·한글 파일은 PDF로 저장한 뒤 "PDF 파일"로 올려 주세요.') : null);
    }

    async function loadEcFiles() {
      const courseId = ec.courseId;
      ec.files = [];
      ec.scope = null;
      ec.picked.clear();
      if (!courseId) return renderEcFiles();
      renderEcFiles(h('p', { class: 'small muted' }, 'e-Class에서 파일 목록을 읽는 중…'));
      try {
        const data = await api('/api/eclass/courses/' + courseId + '/files');
        if (ec.courseId !== courseId) return null; // 그 사이 다른 과목을 고름
        ec.files = data.files;
        ec.scope = data.scope;
        return renderEcFiles();
      } catch (err) {
        if (ec.courseId === courseId) renderEcFiles(h('p', { class: 'notice-bar error' }, err.message));
        return null;
      }
    }

    /** 지금 자료를 넣으려는 강의와 이름이 같은 e-Class 과목이 있으면 미리 골라 둔다 */
    function guessEcCourse() {
      const target = P.courses.find((c) => c.code === P.adding);
      if (!ec.loaded || !target) return;
      const hit = ec.courses.find((c) => c.name.replace(/\s+/g, '').startsWith(target.courseName.replace(/\s+/g, '')));
      const next = hit ? String(hit.id) : '';
      if (next === ec.courseId) return;
      ec.courseId = next;
      ecCourse.value = next;
      loadEcFiles();
    }

    async function loadEcCourses() {
      if (ec.loaded) return guessEcCourse();
      if (ec.loading) return null;
      ec.loading = true;
      try {
        const data = await api('/api/eclass/courses');
        ec.courses = data.courses;
        ec.loaded = true;
        clear(ecCourse,
          h('option', { value: '' }, data.courses.length ? '과목을 골라 주세요 (' + data.courses.length + '개)' : '이 계정에 과목이 없어요'),
          data.courses.map((c) => h('option', { value: String(c.id) }, c.name + (c.teaching ? ' · 담당' : ''))));
        renderEcFiles();
        guessEcCourse();
      } catch (err) {
        clear(ecCourse, h('option', { value: '' }, '과목을 불러오지 못했어요'));
        renderEcFiles(h('p', { class: 'notice-bar error' }, err.message));
      } finally {
        ec.loading = false;
      }
      return null;
    }

    ecCourse.addEventListener('change', () => {
      ec.courseId = ecCourse.value;
      loadEcFiles();
    });

    async function fetchEclassPdf(fileId) {
      let res;
      try {
        res = await fetch('/api/eclass/courses/' + ec.courseId + '/files/' + fileId + '/pdf');
      } catch (e) {
        throw new Error('서버에 연결하지 못했어요. 네트워크를 확인해 주세요.');
      }
      if (!res.ok) {
        let message = null;
        try { message = (await res.json()).message; } catch (e) { /* JSON 이 아님 */ }
        throw new Error(message || 'e-Class에서 파일을 받지 못했어요 (' + res.status + ')');
      }
      return res.blob();
    }

    // 공통
    const submit = h('button', { class: 'btn primary', type: 'button', onclick: run }, '올리기');
    const progress = h('span', { class: 'small muted', role: 'status' });
    const result = h('div', { style: 'margin-top:12px' });
    const el = h('div', { class: 'add-panel' },
      h('div', { class: 'row', style: 'margin-bottom:8px' }, seg),
      pdfBox, manualBox, ecBox,
      h('div', { class: 'row', style: 'margin-top:12px' }, submit, progress),
      result);

    /** #25 PDF 방식에서는 파일을 고르기 전까지 등록 버튼을 끈다 */
    function updateSubmit() {
      submit.disabled = P.busy || (P.mode === 'pdf' && !pdfInput.files.length);
    }

    function setMode(mode) {
      if (P.busy) return;
      P.mode = mode;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
      pdfBox.hidden = mode !== 'pdf';
      manualBox.hidden = mode !== 'manual';
      ecBox.hidden = mode !== 'eclass';
      submit.textContent = mode === 'pdf' ? '분석하고 등록하기' : mode === 'eclass' ? '불러와서 등록하기' : '등록하기';
      updateSubmit();
      if (mode === 'eclass') loadEcCourses();
    }

    function showResults(rows) {
      const ok = rows.filter((r) => r.ok);
      const emptyPages = ok.some((r) => r.analysis.some((a) => a.chars === 0));
      clear(result,
        rows.length ? h('p', { class: 'notice-bar ' + (ok.length === rows.length ? 'ok' : ok.length ? 'warn' : 'error') },
          rows.length === 1
            ? (ok.length ? '강의자료를 등록했어요. 이제 학생이 질문하면 이 자료를 근거로 답합니다.' : '등록하지 못했어요.')
            : rows.length + '개 중 ' + ok.length + '개를 등록했어요.' + (ok.length < rows.length ? ' 등록하지 못한 파일은 아래에서 이유를 확인해 주세요.' : '')) : null,
        emptyPages ? h('p', { class: 'notice-bar warn', style: 'margin-top:8px' }, '글이 거의 없는 쪽이 있는 자료가 있어요. 그 쪽에 대한 질문에는 답하지 못하니 "자료 수정"에서 내용을 채워 주세요.') : null,
        rows.length ? h('div', { class: 'file-rows', style: 'margin-top:8px' }, rows.map((r) => {
          if (!r.ok) {
            return h('div', { class: 'file-row' },
              h('div', { class: 'info' }, h('div', { class: 't' }, r.name), h('div', { class: 's', style: 'color:var(--danger)' }, r.message)));
          }
          const withText = r.analysis.filter((a) => a.chars > 0 || a.title).length;
          return h('div', { class: 'file-row' },
            h('div', { class: 'info' },
              h('div', { class: 't' }, icon('check', 15), ' ', lectureLine(r.lecture)),
              h('div', { class: 's' }, r.analysis.length + '쪽 · ' + (r.forced ? '분석 실패 · 글 없이 등록했어요' : '글이 있는 쪽 ' + withText + '/' + r.analysis.length) + (r.pdfSaved === false ? ' · PDF 원본 저장은 실패해서 발표 화면에는 글만 표시돼요' : ''))),
            h('a', { class: 'btn primary sm', href: '/p/' + r.lecture.code }, icon('screen', 16), '수업 화면 열기'),
            h('a', { class: 'btn sm', href: '/p/' + r.lecture.code + '/edit' }, icon('edit', 16), '자료 수정'));
        })) : null);
    }

    async function run() {
      if (P.busy || !P.adding) return;
      const courseCode = P.adding;
      const rows = [];
      let jobs = [];
      try {
        if (P.mode === 'pdf') {
          const files = [...pdfInput.files];
          if (!files.length) throw new Error('PDF 파일을 선택해 주세요.');
          jobs = files.map((f) => ({ name: f.name, get: async () => f }));
        } else if (P.mode === 'eclass') {
          if (!ec.courseId) throw new Error('e-Class 과목을 골라 주세요.');
          const picked = ec.files.filter((f) => f.pdf && ec.picked.has(f.id));
          if (!picked.length) throw new Error('불러올 PDF를 골라 주세요.');
          jobs = picked.map((f) => ({ name: f.name, get: () => fetchEclassPdf(f.id) }));
        } else {
          const title = manualTitle.value.replace(/\s+/g, ' ').trim();
          const pages = manual.getSlides();
          if (!title) throw new Error('강의자료 제목을 적어 주세요.');
          if (!pages.length) throw new Error('슬라이드를 한 장 이상 적어 주세요.');
        }
      } catch (err) {
        clear(result, h('p', { class: 'notice-bar error' }, err.message));
        return;
      }

      P.busy = true;
      submit.disabled = true;
      clear(result);
      try {
        if (P.mode === 'manual') {
          progress.textContent = '저장하는 중…';
          const title = manualTitle.value.replace(/\s+/g, ' ').trim();
          try {
            const made = await api('/api/lectures', { method: 'POST', body: { courseCode, title, source: 'manual', pages: manual.getSlides() } });
            rows.push({ ok: true, name: title, lecture: made.lecture, analysis: made.analysis, pdfSaved: null });
            manualTitle.value = '';
            manual.reset();
          } catch (err) {
            rows.push({ ok: false, name: title, message: err.message });
          }
        } else {
          for (let i = 0; i < jobs.length; i++) {
            const job = jobs[i];
            const label = (jobs.length > 1 ? '(' + (i + 1) + '/' + jobs.length + ') ' : '') + job.name + ' · ';
            const step = (text) => { progress.textContent = label + text; };
            try {
              step(P.mode === 'eclass' ? 'e-Class에서 받아 오는 중…' : '여는 중…');
              const blob = await job.get();
              rows.push(Object.assign({ ok: true, name: job.name }, await registerPdf(courseCode, blob, job.name, step)));
            } catch (err) {
              rows.push({ ok: false, name: job.name, message: err.message });
            }
          }
          pdfInput.value = '';
          pdfPicked.textContent = '';
          ec.picked.clear();
          renderEcFiles();
        }
      } finally {
        P.busy = false;
        progress.textContent = '';
        updateSubmit();
      }
      showResults(rows);
      loadList();
    }

    setMode('pdf');
    return {
      el,
      clearResult: () => clear(result),
      onOpen: () => { if (P.mode === 'eclass') loadEcCourses(); },
      enableEclass: (host) => { eclassBtn.hidden = false; ecHost.textContent = host; },
    };
  })();

  // ───────────────────────── 시작 ─────────────────────────

  api('/api/info').then((info) => {
    const e = info.engine;
    document.getElementById('engine').append(CH.engineBadge(e));
    // 교수 로그인이 켜져 있으면 로그아웃 버튼을, 꺼져 있으면 "로그인 없이 열린다"는 안내를 보여 준다
    if (info.professor && info.professor.loginEnabled) {
      document.getElementById('account').append(h('button', {
        class: 'btn sm',
        onclick: async () => {
          try { await api('/api/professor/logout', { method: 'POST', body: {} }); } catch (err) { /* 쿠키가 이미 없어도 로그인 화면으로 간다 */ }
          location.href = '/?role=professor';
        },
      }, '로그아웃'));
    } else {
      document.getElementById('open-warning').hidden = false;
    }
    const guest = Boolean(info.professor && info.professor.guest);
    if (guest) {
      document.getElementById('engine').append(h('span', { class: 'pill' }, '게스트' + (info.professor.name ? ' · ' + info.professor.name : '')));
      listEl.before(h('p', { class: 'notice-bar note', style: 'margin-bottom:16px' }, '게스트로 둘러보는 중이에요. 게스트가 만든 강의만 보여요. "+ 과목 추가"에서 샘플 데이터를 넣거나 강의를 새로 추가해서 자료를 올려 볼 수 있어요.'));
    } else if (info.professor && info.professor.name) {
      // 계정으로 들어왔으면 누구로 들어와 있는지 보여 준다. 강의 목록은 이 계정이 만든 강의다.
      document.getElementById('engine').append(h('span', { class: 'pill', title: '이 계정으로 만든 강의만 보여요' }, info.professor.name + ' 계정'));
    }
    // e-Class 연동은 .env 에 주소와 토큰이 있고, 서버를 켠 PC 에서 열었을 때만 보인다 (게스트에게는 보이지 않는다)
    if (!guest && info.eclass && info.eclass.enabled && info.eclass.local) panel.enableEclass(info.eclass.host);
  }).catch(() => {});

  // 수업 화면에 다녀오면 수업 상태·질문 수가 바뀌어 있으므로 목록을 다시 읽는다
  window.addEventListener('pageshow', (e) => { if (e.persisted) loadList(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !P.busy) loadList(); });
  loadList();
})();
