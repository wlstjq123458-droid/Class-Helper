/* e-Class 시연용 화면
   학교 e-Class(LMS)의 화면 배치를 참고한 가상 화면이다. 실제 e-Class 와 연결되어 있지 않고,
   과목·강의자료는 Class Helper 에 등록된 것을, 공지는 가상 글을 보여 준다.
   보여 주려는 것: e-Class 안의 "QR 코드 확인" 버튼 → QR → Class Helper 학생 화면 */
(function () {
  'use strict';
  const { h, clear, icon, api, statusPill, openQrModal, qrSvg, baseUrls, coursePass } = CH;

  const globalEl = document.getElementById('global');
  const trayEl = document.getElementById('tray');
  const mainEl = document.getElementById('main');
  const TERM = '2026학년도 2학기';
  const COLORS = ['#b8860b', '#3a97d4', '#7d9a2e', '#8e5bb5', '#d2691e', '#2f8f83'];

  let role = (() => { try { return localStorage.getItem('ch_eclass_role') === 'professor' ? 'professor' : 'student'; } catch (e) { return 'student'; } })();
  let courses = []; // [{ code, name, files: [강의자료], color }]
  let sig = '';
  let viewer = { code: null, slides: [], no: 1 }; // 수업자료실에서 연 자료

  // ───────────────────────── 데이터 ─────────────────────────

  const courseName = (lec) => [lec.courseName, lec.section].filter(Boolean).join(' ');
  const fileTitle = (lec) => (lec.week ? lec.week + '주차 · ' : '') + lec.title;
  const liveOf = (course) => course.files.find((f) => f.status === 'live');
  const qrTarget = (course) => ({ joinCode: course.code, courseName: course.files[0].courseName, section: course.files[0].section });

  function group(lectures) {
    const map = new Map();
    for (const lec of lectures) {
      const code = lec.joinCode || lec.code;
      if (!map.has(code)) map.set(code, { code, name: courseName(lec), files: [] });
      map.get(code).files.push(lec);
    }
    return [...map.values()].map((c, i) => Object.assign(c, { color: COLORS[i % COLORS.length] }));
  }

  // 가상 공지 (실제 공지가 아니다). 날짜는 오늘을 기준으로 며칠 전으로 만든다.
  function notices(course) {
    const ago = (days, hour) => {
      const d = new Date(Date.now() - days * 86400000);
      d.setHours(hour, 10, 0, 0);
      return d;
    };
    return [
      { title: '[안내] 수업 중 질문은 Class Helper로 받습니다', body: '수업 화면이나 이 강의실의 "QR 코드 확인" 버튼으로 들어오면 손을 들지 않고 질문할 수 있습니다. 질문은 임시 닉네임으로만 보입니다.', at: ago(2, 10), unread: true },
      { title: '[안내] 수업이 끝나면 복습노트를 확인하세요', body: 'Class Helper의 복습노트 탭에 그날 나온 질문과 답변이 정리됩니다. 많이 나온 질문은 다음 시간에 다시 설명합니다.', at: ago(9, 14), unread: false },
      { title: '[공지] 강의자료 안내', body: course.name + ' 강의자료는 수업자료실에 올립니다. 수업 전에 한 번 읽어 오면 좋습니다.', at: ago(23, 16), unread: false },
    ];
  }
  const dateText = (d) => d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + (d.getHours() < 12 ? '오전 ' : '오후 ') + ((d.getHours() + 11) % 12 + 1) + ':' + String(d.getMinutes()).padStart(2, '0');

  // ───────────────────────── 주소 ─────────────────────────

  function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    if (parts[0] !== 'c') return { page: 'dashboard' };
    return { page: 'course', code: (parts[1] || '').toUpperCase(), tab: parts[2] || 'home', item: (parts[3] || '').toUpperCase() };
  }
  const go = (hash) => { location.hash = hash; };

  // ───────────────────────── 왼쪽 전체 메뉴 ─────────────────────────

  function renderGlobal() {
    const r = route();
    const item = (label, ic, opts) => h(opts && opts.onclick ? 'button' : 'div', {
      class: 'ec-g-item' + (opts && opts.on ? ' on' : '') + (opts && opts.onclick ? '' : ' idle'),
      title: opts && opts.onclick ? null : '이 화면에서는 동작하지 않는 메뉴예요',
      onclick: opts && opts.onclick,
    }, icon(ic, 26), h('span', null, label));
    clear(globalEl,
      h('div', { class: 'ec-mark', 'aria-hidden': 'true' }, h('b', null, 'DEMO'), h('span', null, 'e-Class')),
      item('계정', 'users'),
      item('대시보드', 'chart', { on: r.page === 'dashboard' && trayEl.hidden, onclick: () => { trayEl.hidden = true; go('#/'); render(); } }),
      item('과목', 'note', { on: r.page === 'course' || !trayEl.hidden, onclick: () => { trayEl.hidden = !trayEl.hidden; render(); } }),
      item('그룹', 'users'),
      item('캘린더', 'file'),
      item('메시지함', 'chat'),
      item('마이페이지', 'screen'),
      item('전체게시물', 'copy'),
      item('이용안내', 'bulb'));
  }

  function renderTray() {
    if (trayEl.hidden) return;
    clear(trayEl,
      h('div', { class: 'ec-tray-head' }, h('h2', null, '과목'), h('button', { class: 'ec-x', 'aria-label': '닫기', onclick: () => { trayEl.hidden = true; render(); } }, icon('x', 18))),
      courses.length
        ? courses.map((c) => h('a', { class: 'ec-tray-item', href: '#/c/' + c.code, onclick: () => { trayEl.hidden = true; } }, h('div', { class: 'n' }, c.name), h('div', { class: 's' }, TERM)))
        : h('p', { class: 'muted small' }, '등록된 과목이 없어요.'),
      h('p', { class: 'ec-tray-foot' }, '과목은 Class Helper 교수 화면의 "강의 추가"로 만든 것이 그대로 보여요.'));
  }

  // ───────────────────────── 대시보드 ─────────────────────────

  function qrButton(course, small) {
    return h('button', { class: 'ec-btn primary' + (small ? ' sm' : ''), onclick: () => openQrModal(qrTarget(course)) }, icon('qr', small ? 15 : 17), 'QR 코드 확인');
  }

  function dashboard() {
    const today = new Date();
    const dayName = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'][today.getDay()];
    const rows = courses.map((c) => {
      const live = liveOf(c);
      const latest = live || c.files[c.files.length - 1];
      return h('div', { class: 'ec-plan', style: '--c:' + c.color },
        h('a', { class: 'ec-plan-course', href: '#/c/' + c.code }, h('span', null, c.name)),
        h('div', { class: 'ec-plan-item' },
          icon(live ? 'chat' : 'file', 18),
          h('div', { class: 'ec-plan-text' },
            h('div', { class: 'k' }, c.name + (live ? ' · Class Helper' : ' 수업자료')),
            h('a', { class: 't', href: '#/c/' + c.code + (live ? '/helper' : '/files') }, live ? '지금 수업 중이에요 · ' + fileTitle(live) : fileTitle(latest))),
          live ? h('span', { class: 'pill live' }, '수업 중') : statusPill(latest.status),
          qrButton(c, true)));
    });
    return [
      h('header', { class: 'ec-dash-head' }, h('h1', null, '대시보드'), h('span', { class: 'spacer' }), h('span', { class: 'ec-chip' }, '오늘')),
      h('div', { class: 'ec-dash' },
        h('div', { class: 'ec-day' }, h('div', { class: 'd1' }, '오늘'), h('div', { class: 'd2' }, dayName + ', ' + (today.getMonth() + 1) + '월 ' + today.getDate())),
        rows.length ? rows : h('p', { class: 'ec-nothing' }, '등록된 과목이 없어요. Class Helper 교수 화면에서 강의를 추가하면 여기에 나타나요.'),
        h('div', { class: 'ec-day', style: 'margin-top:26px' }, h('div', { class: 'd1' }, '내일')),
        h('p', { class: 'ec-nothing' }, '예정된 일이 없어요')),
    ];
  }

  // ───────────────────────── 과목 화면 ─────────────────────────

  const COURSE_TABS = [
    ['home', '홈', 'screen'], ['syllabus', '수업계획서', 'note'], ['notice', '공지', 'send'], ['board', '게시판', 'copy'],
    ['weeks', '주차학습', 'file'], ['files', '수업자료실', 'file'], ['attend', '출결현황', 'check'], ['people', '사용자 및 그룹', 'users'],
    ['grades', '성적', 'chart'], ['helper', 'Class Helper', 'chat'],
  ];
  const READY = new Set(['home', 'notice', 'weeks', 'files', 'helper']);

  function noticeList(course, limit) {
    return h('div', { class: 'ec-notices' }, notices(course).slice(0, limit).map((n) => h('div', { class: 'ec-notice' },
      h('span', { class: 'ec-dot' + (n.unread ? ' on' : '') }),
      h('span', { class: 'ec-avatar' }, '교'),
      h('div', { class: 'ec-notice-text' }, h('div', { class: 't' }, n.title), h('div', { class: 'b' }, n.body)),
      h('div', { class: 'ec-notice-date' }, h('b', null, '게시일시:'), h('span', null, dateText(n.at))))));
  }

  function helperCard(course) {
    const live = liveOf(course);
    return h('div', { class: 'ec-helper-card' },
      h('div', { class: 'row' }, icon('chat', 18), h('b', null, 'Class Helper'), live ? h('span', { class: 'pill live' }, '수업 중') : null),
      h('p', null, '수업 중에 익명으로 질문하고, 수업 후에 복습노트를 받아요.'),
      qrButton(course),
      role === 'professor' ? h('a', { class: 'ec-btn', href: '/p/' + (live || course.files[course.files.length - 1]).code }, icon('screen', 16), '수업 화면 열기') : null);
  }

  function courseHome(course) {
    return h('div', { class: 'ec-cols' },
      h('div', null,
        h('h2', { class: 'ec-h2' }, '최근 공지사항'),
        noticeList(course, 3),
        h('h2', { class: 'ec-h2', style: 'margin-top:28px' }, course.name + '의 최근 활동'),
        h('div', { class: 'ec-activity' }, icon('send', 20), h('span', null, '공지 사항 ', h('b', null, '3'), '개')),
        h('div', { class: 'ec-activity' }, icon('file', 20), h('span', null, '수업자료 ', h('b', null, String(course.files.length)), '개'))),
      h('aside', { class: 'ec-right' },
        helperCard(course),
        h('div', { class: 'ec-side-btn' }, icon('file', 16), '과목 캘린더 보기'),
        h('div', { class: 'ec-side-btn' }, icon('bulb', 16), '과목 알림보기'),
        h('h3', null, '할 일'),
        h('p', { class: 'small muted' }, liveOf(course) ? '지금 수업 중이에요. QR 코드로 입장해 보세요.' : '현재 없음')));
  }

  function fileRows(course) {
    return [
      h('div', { class: 'ec-count' }, '총 ' + course.files.length + ' 개'),
      course.files.slice().reverse().map((f) => h('a', { class: 'ec-file', href: '#/c/' + course.code + '/files/' + f.code },
        h('div', { class: 'ec-thumb' }, h('span', null, f.title)),
        h('div', { class: 'ec-file-text' },
          h('div', { class: 't' }, fileTitle(f)),
          h('div', { class: 'k' }, h('span', { class: 'ec-pdf' }, f.source === 'manual' ? 'TXT' : 'PDF'), f.slideCount + '쪽')),
        f.status === 'live' ? h('span', { class: 'pill live' }, '수업 중') : h('span', { class: 'ec-done' }, icon('check', 14), '완료'))),
    ];
  }

  /** 수업자료실에서 자료 하나를 연 화면. 슬라이드의 글을 보여 준다 (PDF 원본은 교수 화면에서만 열린다). */
  function fileViewer(course, lec) {
    const files = course.files;
    const at = files.indexOf(lec);
    const slide = viewer.slides.find((s) => s.no === viewer.no);
    const move = (n) => { viewer.no = Math.min(Math.max(n, 1), viewer.slides.length || 1); render(); };
    const lines = slide ? (slide.bullets && slide.bullets.length ? slide.bullets : String(slide.text || '').split('\n').filter(Boolean)).slice(0, 9) : [];
    return [
      h('div', { class: 'row', style: 'justify-content:flex-end;margin-bottom:10px' }, h('a', { class: 'ec-btn dark sm', href: '#/c/' + course.code + '/files' }, '목록으로 이동')),
      h('div', { class: 'ec-pager' },
        at > 0 ? h('a', { href: '#/c/' + course.code + '/files/' + files[at - 1].code }, '‹ 이전') : h('span', { class: 'off' }, '‹ 이전'),
        at < files.length - 1 ? h('a', { href: '#/c/' + course.code + '/files/' + files[at + 1].code }, '다음 ›') : h('span', { class: 'off' }, '다음 ›')),
      h('h2', { class: 'ec-view-title' }, h('span', { class: 'ec-pdf' }, lec.source === 'manual' ? 'TXT' : 'PDF'), fileTitle(lec)),
      h('div', { class: 'ec-viewer' },
        h('div', { class: 'ec-viewer-bar' },
          h('span', { class: 'n' }, lec.title),
          h('span', { class: 'spacer' }),
          h('button', { 'aria-label': '이전 쪽', disabled: viewer.no <= 1, onclick: () => move(viewer.no - 1) }, '◀'),
          h('b', null, viewer.no + ' / ' + (viewer.slides.length || lec.slideCount)),
          h('button', { 'aria-label': '다음 쪽', disabled: viewer.no >= viewer.slides.length, onclick: () => move(viewer.no + 1) }, '▶'),
          h('span', { class: 'spacer' })),
        h('div', { class: 'ec-slide' },
          slide
            ? [h('div', { class: 'no' }, 'p.' + slide.no), h('h3', null, slide.title), h('div', { class: 'bar' }), lines.length ? h('ul', null, lines.map((l) => h('li', null, l))) : null]
            : h('p', null, '자료를 불러오는 중…'))),
    ];
  }

  function weeks(course) {
    const byWeek = new Map();
    for (const f of course.files) {
      const w = f.week || 0;
      if (!byWeek.has(w)) byWeek.set(w, []);
      byWeek.get(w).push(f);
    }
    const order = [...byWeek.keys()].sort((a, b) => (a || 99) - (b || 99));
    return [
      h('div', { class: 'ec-weeks' }, Array.from({ length: 16 }, (_, i) => i + 1).map((n) => h('span', { class: 'ec-week-no' + (byWeek.has(n) ? ' on' : '') }, String(n).padStart(2, '0')))),
      order.map((w) => h('section', { class: 'ec-week' },
        h('div', { class: 'ec-week-head' }, h('b', null, w ? w + '주차' : '주차 미지정'), h('span', { class: 'spacer' }), h('span', { class: 'n' }, byWeek.get(w).length + '/' + byWeek.get(w).length), h('span', { class: 'ec-progress' })),
        byWeek.get(w).map((f) => [
          h('a', { class: 'ec-week-item', href: '#/c/' + course.code + '/files/' + f.code },
            icon('file', 17),
            h('div', { class: 'grow' }, h('div', { class: 't' }, f.title), h('div', { class: 'k' }, '강의자료 · ' + f.slideCount + '쪽')),
            f.status === 'live' ? h('span', { class: 'pill live' }, '수업 중') : h('span', { class: 'ec-done blue' }, '완료 ', icon('check', 13))),
          h('div', { class: 'ec-week-item helper' },
            icon('chat', 17),
            h('div', { class: 'grow' }, h('div', { class: 't' }, 'Class Helper'), h('div', { class: 'k' }, '수업 중 익명 질문 · 수업 후 복습노트')),
            qrButton(course, true),
            role === 'professor' ? h('a', { class: 'ec-btn sm', href: '/p/' + f.code }, icon('screen', 15), '수업 화면') : null),
        ]))),
    ];
  }

  function helperPage(course) {
    const live = liveOf(course);
    const qrBox = h('div', { class: 'ec-qr' });
    const urlBox = h('div', { class: 'ec-qr-url' });
    const joined = h('b', null, '–');
    // QR 과 입장 코드는 수업을 시작할 때마다 새로 만들어진다. 교수만 볼 수 있고, 수업 중이 아니면 없다.
    const codeText = h('b', null, '–');
    const waiting = (text) => clear(qrBox, h('p', { class: 'ec-qr-wait' }, text));
    Promise.all([baseUrls(), coursePass(course.code)]).then(([b, pass]) => {
      if (typeof pass !== 'string') {
        waiting(pass === false ? '수업이 시작되면 교수님 화면에 QR 코드가 떠요.' : '수업을 시작하면 이번 수업의 QR 코드가 만들어져요.');
        urlBox.textContent = '수업마다 새 QR이에요. 지난 수업의 QR로는 들어올 수 없어요.';
        return;
      }
      const url = b.list[0].url + '/j/' + pass;
      clear(qrBox, qrSvg(url));
      codeText.textContent = pass;
      urlBox.textContent = url;
    }).catch(() => waiting('QR 코드를 읽지 못했어요. 화면을 새로 고쳐 주세요.'));
    api('/api/enter/' + course.code).then((e) => api('/api/lectures/' + e.lectureCode + '/state')).then((st) => { joined.textContent = st.joined; }).catch(() => {});
    return h('div', { class: 'ec-helper' },
      h('div', { class: 'ec-helper-qr' }, qrBox, h('div', { class: 'ec-code' }, '입장 코드 ', codeText), urlBox),
      h('div', { class: 'ec-helper-text' },
        h('h2', null, 'Class Helper', live ? h('span', { class: 'pill live', style: 'margin-left:8px' }, '수업 중') : null),
        h('p', null, '손을 들지 않고도 질문할 수 있는 수업 도우미예요. 휴대폰으로 QR 코드를 찍고 들어오면 됩니다.'),
        h('ul', null,
          h('li', null, '질문은 임시 닉네임으로 올라가서 누가 썼는지 보이지 않아요.'),
          h('li', null, 'AI가 강의자료를 근거로 짧게 답하고, 근거가 된 쪽 번호를 함께 보여 줘요.'),
          h('li', null, '비슷한 질문은 하나로 묶여 "N명이 같이 궁금해했어요"로 보여요.'),
          h('li', null, '수업이 끝나면 복습노트가 만들어져요.')),
        h('p', { class: 'ec-joined' }, '지금 입장한 학생 ', joined, '명'),
        h('div', { class: 'row wrap' },
          h('button', { class: 'ec-btn primary', onclick: () => openQrModal(qrTarget(course)) }, icon('qr', 17), 'QR 코드 크게 보기'),
          h('a', { class: 'ec-btn', href: '/j/' + course.code, target: '_blank', rel: 'noopener' }, '이 기기에서 학생 화면 열기'),
          role === 'professor' ? h('a', { class: 'ec-btn', href: '/p' }, icon('upload', 16), '강의자료 관리') : null)));
  }

  function coursePage(r) {
    const course = courses.find((c) => c.code === r.code);
    if (!course) return [h('p', { class: 'ec-nothing' }, '과목을 찾을 수 없어요. 왼쪽의 "과목"에서 다시 골라 주세요.')];
    const lec = r.tab === 'files' && r.item ? course.files.find((f) => f.code === r.item) : null;
    let body;
    if (r.tab === 'home') body = courseHome(course);
    else if (r.tab === 'notice') body = [h('h2', { class: 'ec-h2' }, '공지'), noticeList(course, 99)];
    else if (r.tab === 'files') body = lec ? fileViewer(course, lec) : fileRows(course);
    else if (r.tab === 'weeks') body = weeks(course);
    else if (r.tab === 'helper') body = helperPage(course);
    else body = h('p', { class: 'ec-nothing' }, '이 화면에서는 준비되지 않은 메뉴예요. 홈, 공지, 주차학습, 수업자료실, Class Helper를 눌러 보세요.');
    const label = (COURSE_TABS.find((t) => t[0] === r.tab) || [])[1];
    return [
      h('header', { class: 'ec-crumb' },
        h('span', { class: 'ec-burger', 'aria-hidden': 'true' }, '☰'),
        h('a', { href: '#/c/' + course.code }, course.name),
        r.tab !== 'home' ? [h('span', { class: 'sep' }, '›'), h('span', null, label || '')] : null,
        h('span', { class: 'spacer' }),
        qrButton(course, true)),
      h('div', { class: 'ec-course' },
        h('nav', { class: 'ec-cnav', 'aria-label': '과목 메뉴' },
          h('div', { class: 'term' }, TERM),
          COURSE_TABS.map(([id, text, ic]) => h('a', { class: (r.tab === id ? 'on' : '') + (READY.has(id) ? '' : ' idle') + (id === 'helper' ? ' helper' : ''), href: '#/c/' + course.code + (id === 'home' ? '' : '/' + id) }, icon(ic, 16), text, id === 'helper' ? h('i', null, 'NEW') : null))),
        h('div', { class: 'ec-content' }, body)),
    ];
  }

  // ───────────────────────── 그리기 ─────────────────────────

  function render() {
    document.querySelectorAll('.ec-demo .seg button').forEach((b) => b.classList.toggle('on', b.dataset.role === role));
    const r = route();
    renderGlobal();
    renderTray();
    // 수업자료실에서 자료를 열면 슬라이드 글을 읽어 온다 (학생 화면이 쓰는 공개 API)
    if (r.page === 'course' && r.tab === 'files' && r.item && viewer.code !== r.item) {
      viewer = { code: r.item, slides: [], no: 1 };
      api('/api/lectures/' + r.item + '/slides').then((d) => { if (viewer.code === r.item) { viewer.slides = d.slides; render(); } }).catch(() => {});
    }
    clear(mainEl, r.page === 'course' ? coursePage(r) : dashboard());
  }

  async function load() {
    try {
      const { lectures } = await api('/api/lectures');
      const next = JSON.stringify(lectures.map((l) => [l.code, l.joinCode, l.status, l.title, l.week, l.slideCount]));
      if (next === sig) return;
      sig = next;
      courses = group(lectures);
      render();
    } catch (err) {
      if (!sig) clear(mainEl, h('p', { class: 'notice-bar error', style: 'margin:24px' }, err.message));
    }
  }

  document.querySelectorAll('.ec-demo .seg button').forEach((b) => b.addEventListener('click', () => {
    role = b.dataset.role;
    try { localStorage.setItem('ch_eclass_role', role); } catch (e) { /* 기억하지 못해도 지장 없다 */ }
    render();
  }));
  window.addEventListener('hashchange', () => { mainEl.scrollTop = 0; window.scrollTo(0, 0); render(); });

  renderGlobal();
  load();
  setInterval(() => { if (!document.hidden) load(); }, 5000);
})();
