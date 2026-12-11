/* 학생 화면: QR 로 들어와 익명으로 질문하고, 수업 후 복습노트를 받는다 */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, copyText, downloadText, courseLine, lectureLine, STATUS_TEXT } = CH;

  const app = document.getElementById('app');
  // 주소의 코드는 강의(과목·분반)의 입장 코드다. 실제로 보여 줄 강의자료는 서버가 골라 주고(init),
  // 교수님이 다른 자료로 수업을 시작하면 그 자료로 넘어간다(switchTo). 질문은 자료마다 따로 보관된다.
  const entryCode = (location.pathname.split('/')[2] || '').toUpperCase();
  let code = entryCode;
  let courseCode = null; // 강의(과목·분반) 코드. 주소의 코드는 수업마다 바뀌는 입장권일 수 있다
  let gated = false; // 입장할 수 없다는 안내 화면을 보여 주는 중
  let base = '/api/lectures/' + code;

  // 기기 식별값. 입장할 때 학번·이름과 함께 한 번 보내고, 그 뒤 질문에는 이 값만 붙는다.
  // 주소 끝에 ?u=2 를 붙이면 같은 브라우저에서 다른 학생인 것처럼 시연할 수 있다.
  //
  // 기억은 두 군데에 한다.
  //   탭(sessionStorage)  : 이 탭에서 입장한 사람. 새로 고쳐도 다시 묻지 않고 그대로 들어간다.
  //   기기(localStorage)  : 이 기기에서 마지막으로 입장한 사람. 새 탭이나 다시 찍은 QR 에서 입장 화면의 칸을 미리 채운다.
  // 새 탭에서는 항상 입장 화면이 나오므로, 한 기기로 두 번째 사람이 들어와도 학번·이름을 적을 수 있다.
  // 다른 학번·이름으로 입장하면 기기 식별값을 새로 만들어, 앞 사람의 질문 기록과 섞이지 않게 한다.
  const guest = (new URLSearchParams(location.search).get('u') || '').replace(/[^A-Za-z0-9]/g, '');
  const suffix = guest ? '_' + guest : '';
  const box = (pick) => ({
    get(key) { try { return pick().getItem(key + suffix); } catch (e) { return null; } },
    set(key, value) { try { pick().setItem(key + suffix, value); } catch (e) { /* 저장소를 못 쓰는 브라우저: 이번 접속 동안만 유지 */ } },
    del(key) { try { pick().removeItem(key + suffix); } catch (e) { /* 위와 같음 */ } },
  });
  const tab = box(() => sessionStorage);
  const device = box(() => localStorage);
  let deviceId = tab.get('ch_device') || device.get('ch_device') || CH.randomId();
  tab.set('ch_device', deviceId);
  if (!device.get('ch_device')) device.set('ch_device', deviceId);

  const readIdentity = (raw) => {
    try {
      const v = JSON.parse(raw || 'null');
      return v && v.studentNo && v.name ? v : null;
    } catch (e) {
      return null;
    }
  };
  let joinedAs = null; // 저장소를 못 쓰는 브라우저에서도 이번 접속 동안은 기억한다
  /** 이 기기에서 마지막으로 입장한 학번·이름. 입장 화면의 칸을 미리 채우는 데만 쓴다. */
  const savedIdentity = () => readIdentity(device.get('ch_identity'));
  /** 이 탭에서 입장한 학번·이름. 새로 고침, 데모 초기화, 자료 전환 때 조용히 다시 입장하는 데 쓴다. */
  // 학생 로그인이 켜져 있으면(ACCOUNT) 학번·이름을 적는 입장 화면 없이, 로그인한 계정으로 바로 입장한다
  let ACCOUNT = false;
  const tabIdentity = () => (ACCOUNT ? { account: true } : joinedAs || readIdentity(tab.get('ch_identity')));
  const sameIdentity = (x, y) => Boolean(x && y && x.studentNo === y.studentNo && x.name === y.name);
  // 첫 화면의 "최근 들어간 수업"은 서버가 계정별로 내려 준다(/api/student/recent). 브라우저에는 적어 두지 않는다.
  try { localStorage.removeItem('ch_recent'); } catch (e) { /* 예전 버전이 남긴 목록 정리 */ }

  function rememberJoin(identity) {
    joinedAs = { studentNo: identity.studentNo, name: identity.name };
    const value = JSON.stringify({ studentNo: identity.studentNo, name: identity.name, deviceId });
    tab.set('ch_identity', value);
    device.set('ch_identity', value);
    device.set('ch_device', deviceId);
  }
  function newDevice() {
    deviceId = CH.randomId();
    tab.set('ch_device', deviceId);
  }

  const S = {
    state: null,
    slides: [],
    joined: false,
    tab: 'ask',
    scope: 'slide', // 모두의 질문 탭: 현재 슬라이드 / 전체
    open: new Set(), // 답변을 펼친 질문
    openSources: new Set(), // 펼친 근거 슬라이드
    peek: false, // 현재 슬라이드 내용 보기
    busy: new Set(), // 처리 중인 버튼
    sending: false,
    pendingText: null, // 보내는 중인 질문 (답을 기다리는 동안 먼저 보여 준다)
    suggestions: [],
    note: null,
    noteError: null,
    noteCode: null, // 복습노트 탭에서 고른 강의자료 (없으면 지금 자료)
    noteSig: '',
    noteDot: false,
    profNew: [], // 교수님이 새로 답한 내 질문 (알림으로 보여 준다)
    flash: null, // 방금 찾아간 질문 (잠깐 강조)
    sig: '',
  };
  const els = {};
  let suggestSeq = 0;
  let suggestTimer = null;

  // ───────────────────────── 데이터 ─────────────────────────

  const clusterById = (id) => S.state.clusters.find((c) => c.id === id);
  const slideByNo = (no) => S.slides.find((s) => s.no === no);
  const isLive = () => S.state.session.status === 'live';

  /** 교수님이 준 답변 글. AI 답변 아래에 따로 붙인 것(c.professor)이거나, AI 답변이 없던 질문에 교수님이 직접 준 답 */
  function profText(c) {
    if (c.professor) return c.professor.text;
    return c.answer && c.answer.engine === 'professor' ? c.answer.text : null;
  }

  function applyState(st) {
    const before = S.state && S.state.session.status;
    // 교수님이 내 질문에 새로 답했는지 본다. 이미 내 질문이던 것만 친다(답이 달린 질문에 방금 참여한 것은 알리지 않는다).
    const profKey = (c) => c.id + '|' + profText(c);
    const byProfessor = (c) => c.joined && Boolean(profText(c));
    if (S.state) {
      const mine = new Set(S.state.clusters.filter((c) => c.joined).map((c) => c.id));
      const seen = new Set(S.state.clusters.filter(byProfessor).map(profKey));
      const fresh = st.clusters.filter((c) => byProfessor(c) && mine.has(c.id) && !seen.has(profKey(c)) && !S.profNew.includes(c.id));
      if (fresh.length) {
        S.profNew.push(...fresh.map((c) => c.id));
        toast('교수님이 내 질문에 답변했어요.');
      }
    }
    S.profNew = S.profNew.filter((id) => st.clusters.some((c) => c.id === id && byProfessor(c)));
    S.state = st;
    if (before === 'idle' && st.session.status === 'live') toast('수업이 시작됐어요. 이제 질문할 수 있어요.');
    if (before === 'live' && st.session.status === 'ended') {
      toast('수업이 끝났어요. 복습노트가 준비됐어요.');
      if (S.tab !== 'note') S.noteDot = true;
    }
    skew = (st.now || Date.now()) - Date.now();
    const quizBefore = S.quizSeen;
    S.quizSeen = st.quiz ? st.quiz.id + ':' + st.quiz.status : null;
    if (st.quiz && st.quiz.status === 'open' && quizBefore !== S.quizSeen) {
      toast('교수님이 문제를 냈어요.');
      if (els.main) els.main.scrollTop = 0;
    }
    const sig = JSON.stringify([st.session, st.joined, st.clusters, st.thread, st.quiz, S.profNew]);
    if (sig === S.sig) return;
    S.sig = sig;
    render();
    if (S.tab === 'note') loadNote();
  }

  let hiddenTicks = 0;
  async function poll() {
    if (S.sending || gated) return;
    // 화면이 가려져 있어도 가끔은 확인한다 (교수 화면의 "입장 인원"에서 빠지지 않도록). 보일 때는 2초마다.
    if (document.hidden && ++hiddenTicks % 4 !== 0) return;
    if (!document.hidden) hiddenTicks = 0;
    try {
      const from = code;
      const st = await api(base + '/state?deviceId=' + deviceId + (document.hidden ? '&hidden=1' : ''));
      if (from !== code) return; // 응답을 기다리는 사이 다른 자료로 넘어감
      if (st.follow && st.follow !== code) {
        await switchTo(st.follow);
        return;
      }
      if (!S.joined) {
        // 입장 전 화면: 입력 중인 학번·이름이 지워지지 않도록 상태 줄만 바꾼다
        S.state = st;
        updateJoinStatus();
      } else if (!st.me) {
        // 교수 화면에서 데모를 초기화한 경우: 기억해 둔 학번·이름으로 조용히 다시 입장
        const identity = tabIdentity();
        if (identity) {
          await join(identity, true);
        } else {
          S.joined = false;
          S.state = st;
          renderJoin();
        }
      } else {
        applyState(st);
      }
    } catch (e) {
      // 잠깐 끊긴 것은 다음 주기에 다시 시도
    }
  }

  /** identity: { studentNo, name }. 성공하면 true */
  async function join(identity, silent) {
    // 이 기기에 기억된 사람과 다른 학번·이름이면 새 기기 식별값으로 입장한다 (앞 사람의 질문 기록을 덮어쓰지 않게)
    const remembered = savedIdentity();
    const known = ACCOUNT ? null : tabIdentity() || (remembered && remembered.deviceId === deviceId ? remembered : null);
    if (known && !sameIdentity(known, identity)) newDevice();
    // pass: 주소(QR)에 들어 있던 이번 수업의 입장권. 서버가 지금 수업의 것인지 확인한다.
    const send = () => api(base + '/join', { method: 'POST', body: { deviceId, studentNo: identity.studentNo, name: identity.name, pass: entryCode } });
    try {
      let st;
      try {
        st = await send();
      } catch (err) {
        if (err.status !== 409) throw err;
        newDevice(); // 서버가 이 기기를 다른 사람으로 기억하고 있음 → 새 식별값으로 한 번 더
        st = await send();
      }
      if (!ACCOUNT) rememberJoin(identity);
      const first = !S.joined;
      S.joined = true;
      if (first) buildMain();
      S.sig = '';
      S.note = null;
      applyState(st);
      if (silent === true) toast('수업이 새로 시작되어 다시 입장했어요.');
      return true;
    } catch (err) {
      // 지난 수업의 QR 이거나 수업 중이 아님: 입장 화면 대신 까닭과 입장 코드 칸을 보여 준다
      if (err.status === 403 && err.reason) renderGate({ reason: err.reason, message: err.message });
      else toast(err.message, 'error');
      return false;
    }
  }

  /** 교수님이 같은 강의의 다른 강의자료로 수업을 시작했을 때: 그 자료로 넘어가고, 앞 자료의 질문은 화면에서 비운다 */
  let switching = false;
  async function switchTo(next) {
    if (switching || S.sending) return;
    switching = true;
    try {
      const nextBase = '/api/lectures/' + next;
      const [st, slideData] = await Promise.all([api(nextBase + '/state?deviceId=' + deviceId), api(nextBase + '/slides')]);
      code = next;
      base = nextBase;
      S.slides = slideData.slides;
      S.state = null;
      S.sig = '';
      S.tab = 'ask';
      S.scope = 'slide';
      S.peek = false;
      S.open.clear();
      S.openSources.clear();
      S.busy.clear();
      S.suggestions = [];
      S.pendingText = null;
      S.note = null;
      S.noteError = null;
      S.noteCode = null;
      S.noteDot = false;
      S.profNew = [];
      S.flash = null;
      if (els.input) els.input.value = '';
      const identity = tabIdentity();
      if (st.me && identity) {
        // 이 자료에 전에 입장한 적이 있음
        if (!S.joined) {
          S.joined = true;
          buildMain();
        }
        applyState(st);
      } else if (S.joined && identity) {
        await join(identity, 'quiet');
      } else {
        S.joined = false;
        S.state = st;
        renderJoin();
      }
      toast('교수님이 다른 강의자료로 수업을 시작해서 "' + st.lecture.title + '" 자료로 넘어왔어요.');
    } catch (e) {
      // 다음 주기에 다시 시도
    } finally {
      switching = false;
    }
  }

  /** 버튼 동작 공통 처리: 중복 클릭 방지, 서버가 준 최신 상태 반영, 오류 안내 */
  async function act(key, request) {
    if (S.busy.has(key)) return null;
    S.busy.add(key);
    render();
    try {
      const data = await request();
      if (data && data.state) applyState(data.state);
      return data;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    } finally {
      S.busy.delete(key);
      render();
    }
  }

  const post = (path, body) => api(base + path, { method: 'POST', body: Object.assign({ deviceId }, body) });

  async function sendQuestion() {
    const text = els.input.value.trim();
    if (!text || S.sending) return;
    S.sending = true;
    S.pendingText = text;
    S.suggestions = [];
    S.tab = 'ask';
    els.input.value = '';
    growInput();
    render();
    scrollToEnd();
    try {
      const data = await post('/questions', { text });
      S.pendingText = null;
      if (data.result === 'blocked') {
        els.input.value = text; // 고쳐서 다시 보낼 수 있게 되돌려 놓는다
        growInput();
        toast(data.message, 'error');
        render();
      } else {
        applyState(data.state);
        if (data.result === 'merged') {
          toast(data.already ? '이미 내 질문에 있는 내용이에요.' : '비슷한 질문이 있어서 같은 묶음에 넣었어요.');
        }
        render();
        scrollToEnd();
      }
    } catch (err) {
      S.pendingText = null;
      els.input.value = text;
      growInput();
      toast(err.message, 'error');
      render();
    } finally {
      S.sending = false;
      updateComposer();
    }
  }

  async function joinCluster(id, fromSuggestion) {
    const data = await act('join:' + id, () => post('/clusters/' + id + '/join'));
    if (!data) return;
    if (fromSuggestion) {
      els.input.value = '';
      growInput();
      S.suggestions = [];
      S.tab = 'ask';
    }
    // 방금 참여한 질문의 답이 바로 보이게 한다
    if (S.tab === 'ask') {
      render();
      scrollToEnd();
    } else {
      S.open.add('all:' + id);
      render();
    }
    const c = clusterById(id);
    if (c && !data.already) toast('나 포함 ' + c.count + '명이 같이 궁금해한 질문이에요.');
  }

  // #5 "아직 모르겠어요"를 누르면 새로 붙는 설명이 화면 아래에 생긴다. 그 답변의 아래쪽(버튼 줄)이 보이게 내려 준다.
  const revealAnswer = (id) => requestAnimationFrame(() => {
    const el = els.main && els.main.querySelector('[data-cid="' + id + '"] .fb');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  const sendFeedback = async (id, value) => {
    const data = await act('fb:' + id, () => post('/clusters/' + id + '/feedback', { value }));
    if (data) revealAnswer(id);
    return data;
  };

  function requestSuggestions() {
    clearTimeout(suggestTimer);
    const text = els.input.value.trim();
    if (text.length < 2) {
      S.suggestions = [];
      renderSuggest();
      return;
    }
    suggestTimer = setTimeout(async () => {
      const seq = ++suggestSeq;
      try {
        const data = await post('/suggest', { text });
        if (seq !== suggestSeq || els.input.value.trim() !== text) return; // 그 사이 글이 바뀜
        S.suggestions = data.suggestions.filter((s) => {
          const c = clusterById(s.id);
          return !c || !c.joined;
        });
        renderSuggest();
      } catch (e) {
        // 추천은 보조 기능이라 실패해도 조용히 넘어간다
      }
    }, 250);
  }

  async function loadNote() {
    const target = S.noteCode || code;
    try {
      const note = await api('/api/lectures/' + target + '/note?deviceId=' + deviceId);
      if (target !== (S.noteCode || code)) return; // 그 사이 다른 자료를 고름
      S.note = note;
      S.noteError = null;
    } catch (err) {
      if (target !== (S.noteCode || code)) return;
      S.noteError = err.message;
    }
    if (S.tab === 'note') render();
  }

  /** 복습노트 탭: 이 강의에서 내가 입장했던 강의자료가 여러 개면 골라 볼 수 있다 */
  function noteFilePicker() {
    const mine = (S.state.files || []).filter((f) => f.mine);
    if (mine.length < 2) return null;
    const current = S.noteCode || code;
    return h('div', { class: 'row wrap', role: 'group', 'aria-label': '복습노트를 볼 강의자료' }, mine.map((f) => h('button', {
      class: 'chip' + (f.code === current ? ' on' : ''),
      onclick: () => {
        if (f.code === current) return;
        S.noteCode = f.code === code ? null : f.code;
        S.note = null;
        S.noteError = null;
        render();
        loadNote();
      },
    }, icon('file', 13), (f.week ? f.week + '주차 · ' : '') + f.title)));
  }

  // ───────────────────────── 화면 조각 ─────────────────────────

  function countText(c) {
    if (c.joined) return c.count > 1 ? '이 질문, 나 포함 ' + c.count + '명이 같이 궁금해했어요' : '내가 처음 한 질문이에요';
    return c.count > 1 ? '이 질문, ' + c.count + '명이 같이 궁금해했어요' : '1명이 질문했어요';
  }

  function sourceChips(c, sources, where) {
    if (!sources || !sources.length) return null;
    const wrap = h('div');
    const chips = h('div', { class: 'sources' });
    for (const no of sources) {
      const slide = slideByNo(no);
      const key = where + ':' + c.id + ':' + no;
      const on = S.openSources.has(key);
      const title = slide ? slide.title : '';
      chips.append(h('button', {
        class: 'chip' + (on ? ' on' : ''),
        'aria-expanded': on ? 'true' : 'false',
        onclick: () => { if (on) S.openSources.delete(key); else S.openSources.add(key); render(); },
      }, icon('file', 13), '근거 p.' + no + (title ? ' · ' + (title.length > 16 ? title.slice(0, 16) + '…' : title) : '')));
      if (on && slide) {
        const body = slide.text || (slide.bullets || []).join('\n');
        wrap.append(h('div', { class: 'excerpt' }, h('b', null, 'p.' + no + ' ' + slide.title), body));
      }
    }
    wrap.prepend(chips);
    return wrap;
  }

  function feedbackRow(c) {
    // 교수님이 직접 준 답변에는 "이해됐어요 / 아직 모르겠어요"를 묻지 않는다
    if (c.answer && c.answer.engine === 'professor') return null;
    const busy = S.busy.has('fb:' + c.id);
    const btn = (label, value, primary) => h('button', { class: 'btn sm' + (primary ? ' primary' : ''), disabled: busy, onclick: () => sendFeedback(c.id, value) }, label);
    // #35 수업이 끝난 뒤(복습 모드)에는 표시 버튼 대신 남긴 표시만 보여 준다
    if (!isLive()) {
      if (c.feedback === 'understood') return h('div', { class: 'fb' }, h('span', { class: 'fb-state ok' }, icon('check', 15), '이해됐어요로 표시했어요'));
      if (c.feedback === 'still') return h('div', { class: 'fb' }, h('span', { class: 'fb-state' }, '교수님께 전달한 질문이에요. 교수님이 답하면 여기에 표시돼요.'));
      return null;
    }
    if (!c.feedback) return h('div', { class: 'fb' }, btn('이해됐어요', 'understood'), btn('아직 모르겠어요', 'confused'));
    if (c.feedback === 'understood') return h('div', { class: 'fb' }, h('span', { class: 'fb-state ok' }, icon('check', 15), '이해됐어요로 표시했어요'));
    if (c.feedback === 'confused') {
      return h('div', { class: 'fb' }, btn('이제 이해됐어요', 'understood', true), btn('그래도 모르겠어요', 'confused'));
    }
    return h('div', { class: 'fb' },
      h('span', { class: 'fb-state' }, '교수님께 전달했어요. 교수님이 답하면 여기에 표시돼요.'),
      btn('이제 이해됐어요', 'understood'));
  }

  /** 질문 묶음의 답변 영역. where 는 같은 답이 여러 곳에 보일 때 펼침 상태를 구분하는 이름 */
  /** 교수님의 답변 알림: 어느 질문에 대한 답인지 찾아가는 버튼 */
  function profNotice() {
    return S.profNew.map((id) => h('section', { class: 'prof-note', 'aria-label': '교수님의 답변 알림' },
      h('b', null, icon('check', 15), '교수님이 답변했어요'),
      h('button', { class: 'btn sm primary', type: 'button', onclick: () => showAnswered(id) }, '어느 질문인지 보기'),
      h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': '알림 닫기', onclick: () => { S.profNew = S.profNew.filter((x) => x !== id); render(); } }, icon('x', 15))));
  }

  /** 교수님이 답한 내 질문으로 간다: 질문하기 탭에서 그 질문을 화면 가운데에 놓고 잠깐 강조한다 */
  function showAnswered(id) {
    S.profNew = S.profNew.filter((x) => x !== id);
    S.tab = 'ask';
    S.open.add('which:' + id);
    S.flash = id;
    render();
    requestAnimationFrame(() => {
      const el = els.main.querySelector('.turn[data-turn="' + id + '"]');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    setTimeout(() => {
      if (S.flash !== id) return;
      S.flash = null;
      for (const el of els.main.querySelectorAll('.turn.flash')) el.classList.remove('flash');
    }, 3000);
  }

  /** 교수님 답변 아래: 어느 질문에 대한 답인지 펼쳐 보는 버튼 */
  function whichQuestion(c, myText) {
    const key = 'which:' + c.id;
    const on = S.open.has(key);
    const slide = slideByNo(c.slideNo);
    return [
      h('div', { class: 'fb' }, h('button', {
        class: 'btn sm' + (on ? ' on' : ''), type: 'button', 'aria-expanded': on ? 'true' : 'false',
        onclick: () => { if (on) S.open.delete(key); else S.open.add(key); render(); },
      }, icon('chat', 14), on ? '질문 접기' : '어느 질문에 대한 답인지 보기')),
      on ? h('div', { class: 'answer-which' },
        h('div', { class: 'lbl' }, '교수님이 답한 질문'),
        h('div', { class: 'q' }, c.question),
        h('div', { class: 'meta' }, 'p.' + c.slideNo + (slide && slide.title ? ' ' + slide.title : '') + ' · ' + countText(c)),
        myText && myText !== c.question ? h('div', { class: 'meta' }, '내가 보낸 글: ' + myText) : null) : null,
    ];
  }

  function answerBlock(c, where, myText) {
    if (c.status === 'pending') {
      return h('div', { class: 'answer waiting' }, h('div', { class: 'answer-text typing' }, '강의자료를 찾아 답변을 만들고 있어요'));
    }
    if (c.status === 'no_source') {
      return h('div', { class: 'answer waiting' },
        h('div', { class: 'answer-head' }, '교수님께 전달됨'),
        h('div', { class: 'answer-text' }, '강의자료에서 답을 찾지 못했어요. 이 질문은 익명으로 교수님께 전달했어요. 교수님이 답하면 여기에 표시돼요.'));
    }
    const a = c.answer;
    const box = h('div', { class: 'answer', 'data-cid': c.id });
    box.append(h('div', { class: 'answer-head' },
      a.engine === 'professor'
        ? h('span', { class: 'prof' }, icon('check', 13), ' 교수님이 확인한 답변')
        : (a.scope === 'followup' ? 'AI 보충 설명 · 앞선 답변에 나온 말' : a.scope === 'general' ? 'AI 답변 · 강의자료에 없는 내용' : 'AI 답변 · 강의자료 기반') + (a.engine === 'mock' ? ' (모의 엔진)' : '')));
    // 강의자료에 없는 말을 앞선 답변을 바탕으로 풀이한 것: 수업 범위 밖일 수 있다고 알린다
    if (a.scope === 'followup' && a.engine !== 'professor') box.append(h('div', { class: 'answer-scope' }, '강의자료에는 없는 말이라, 앞선 답변을 바탕으로 설명했어요.'));
    // 강의자료에 없는 것을 물은 질문: 일반 지식으로 답한 것이고 교수님께도 전달됐다고 알린다
    if (a.scope === 'general' && a.engine !== 'professor') box.append(h('div', { class: 'answer-scope' }, '강의자료에는 없는 내용이라 일반적인 설명이에요. 이 질문은 교수님께도 전달했어요.'));
    // 근거 슬라이드가 없는 답(교수님이 직접 적은 답 등)은 sourceChips 가 null 이라, null 을 건너뛰는 CH.add 로 붙인다
    CH.add(box, [h('div', { class: 'answer-text' }, a.text), sourceChips(c, a.sources, where + ':a')]);
    if (a.engine === 'professor') CH.add(box, whichQuestion(c, myText));

    const struggling = c.feedback === 'confused' || c.feedback === 'still';
    const detailKey = 'detail:' + c.id;
    if (c.detail && (struggling || S.open.has(detailKey))) {
      box.append(h('div', { class: 'detail' },
        h('div', { class: 'answer-head' }, '풀어 쓴 설명'),
        h('div', { class: 'answer-text' }, c.detail.text),
        sourceChips(c, c.detail.sources, where + ':d')));
    } else if (struggling && a.engine !== 'professor') {
      box.append(h('div', { class: 'detail' }, h('div', { class: 'answer-text typing muted' }, '다른 방식의 설명을 만들고 있어요')));
    } else if (c.detail && !c.joined) {
      box.append(h('div', { class: 'fb' }, h('button', { class: 'btn ghost sm', onclick: () => { S.open.add(detailKey); render(); } }, '풀어 쓴 설명도 보기')));
    }
    if (c.joined) CH.add(box, [feedbackRow(c)]);
    // 교수님 답변은 AI 답변을 바꾸지 않고 그 아래에 따로 보여 준다
    if (c.professor) {
      const reply = h('div', { class: 'prof-reply' },
        h('div', { class: 'answer-head' }, h('span', { class: 'prof' }, icon('check', 13), ' 교수님 답변')),
        h('div', { class: 'answer-text' }, c.professor.text));
      CH.add(reply, whichQuestion(c, myText));
      box.append(reply);
    }
    return box;
  }

  /** 다른 학생들의 질문 카드: 답변 보기 / 나도 궁금해요 */
  function questionCard(c, where) {
    const open = S.open.has(where + ':' + c.id);
    const card = h('div', { class: 'faq' + (c.count > 1 ? '' : ' plain') });
    card.append(
      h('div', { class: 'faq-count' }, icon('users', 14), countText(c)),
      h('div', { class: 'faq-q' }, h('span', { class: 'q' }, c.question), h('span', { class: 'page-tag' }, 'p.' + c.slideNo)));
    const actions = h('div', { class: 'faq-actions' });
    actions.append(h('button', {
      class: 'btn sm',
      'aria-expanded': open ? 'true' : 'false',
      onclick: () => { const k = where + ':' + c.id; if (open) S.open.delete(k); else S.open.add(k); render(); },
    }, open ? '답변 접기' : '답변 보기'));
    if (c.joined) actions.append(h('span', { class: 'joined-mark' }, icon('check', 15), '내 질문에 있어요'));
    else actions.append(h('button', { class: 'btn primary sm', disabled: S.busy.has('join:' + c.id) || !isLive(), onclick: () => joinCluster(c.id, false) }, '나도 궁금해요'));
    card.append(actions);
    if (open) card.append(answerBlock(c, where));
    return card;
  }

  function slideStrip() {
    const st = S.state;
    const status = st.session.status;
    if (status !== 'live') {
      return h('div', { class: 'slide-strip', style: 'cursor:default' },
        h('span', { class: 'pill' + (status === 'ended' ? ' ended' : '') }, status === 'ended' ? '복습 모드' : '수업 전'),
        h('span', { class: 'muted' }, status === 'ended' ? '수업이 끝났어요. 복습노트 탭에서 오늘 질문과 답변을 볼 수 있어요.' : '교수님이 수업을 시작하면 질문할 수 있어요. 잠시만 기다려 주세요.'));
    }
    const slide = slideByNo(st.session.currentSlide);
    const strip = h('button', { class: 'slide-strip', 'aria-expanded': S.peek ? 'true' : 'false', onclick: () => { S.peek = !S.peek; render(); } },
      h('span', { class: 'muted' }, '지금'),
      h('b', null, 'p.' + st.session.currentSlide),
      h('span', { style: 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, slide ? slide.title : ''),
      icon(S.peek ? 'x' : 'down', 15));
    if (!S.peek || !slide) return strip;
    const lines = slide.bullets && slide.bullets.length ? slide.bullets : (slide.text || '').split('\n').filter(Boolean).slice(0, 8);
    return [strip, h('div', { class: 'slide-peek' }, h('b', null, slide.title), h('ul', null, lines.map((l) => h('li', null, l))))];
  }

  function renderAsk() {
    const st = S.state;
    const out = [slideStrip()];

    // 아직 내가 참여하지 않은 질문 중 많이 나온 것
    const others = st.clusters.filter((c) => !c.joined);
    const onSlide = isLive() ? others.filter((c) => c.slideNo === st.session.currentSlide) : [];
    const pool = onSlide.length ? onSlide : others;
    const top = pool.slice().sort((a, b) => b.count - a.count || b.createdAt - a.createdAt).slice(0, 3);
    if (top.length) {
      // #7 "많이 한" 은 2명 이상이 같이 궁금해한 질문이 있을 때만 쓴다
      const many = top[0].count > 1;
      out.push(h('div', { class: 'section-label' }, onSlide.length
        ? (many ? '이 슬라이드에서 많이 한 질문' : '이 슬라이드의 다른 학생 질문')
        : (many ? '지금 많이 한 질문' : '다른 학생의 질문')));
      out.push(top.map((c) => questionCard(c, 'faq')));
    }

    out.push(h('div', { class: 'section-label' }, '내 질문'));
    if (!st.thread.length && !S.pendingText) {
      out.push(st.session.status === 'idle'
        ? h('div', { class: 'empty' }, h('b', null, '수업이 시작되기를 기다리고 있어요'), '교수님이 수업을 시작하면 이 화면에서 바로 질문할 수 있어요. 새로 고치지 않아도 돼요.')
        : st.session.status === 'ended'
          ? h('div', { class: 'empty' }, h('b', null, '수업이 끝났어요'), '질문은 수업 중에만 받아요. 다른 학생들의 질문과 답변은 "모두의 질문"과 "복습노트"에서 볼 수 있어요.')
          : h('div', { class: 'empty' }, h('b', null, '궁금한 점을 아래에 적어 보세요'), '비슷한 질문이 이미 있으면 알려 드려요. 다른 학생과 교수님은 누가 질문했는지 알 수 없어요.'));
    }
    for (const entry of st.thread) {
      const c = clusterById(entry.clusterId);
      if (!c) continue;
      const turn = h('div', { class: 'turn' + (S.flash === c.id ? ' flash' : ''), 'data-turn': c.id });
      turn.append(h('div', { class: 'bubble me' }, entry.kind === 'join' ? h('span', { class: 'tag' }, '나도 궁금해요') : null, entry.text));
      // #6 "답변 재사용" 은 내부 용어라 학생에게는 보이지 않는다
      if (c.count > 1) turn.append(h('div', { class: 'sys-note' }, countText(c)));
      turn.append(answerBlock(c, 'me', entry.text));
      out.push(turn);
    }
    if (S.pendingText) {
      out.push(h('div', { class: 'turn' },
        h('div', { class: 'bubble me' }, S.pendingText),
        h('div', { class: 'answer waiting' }, h('div', { class: 'answer-text typing' }, '강의자료를 찾아 답변을 만들고 있어요'))));
    }
    return out;
  }

  const SHARED = 3; // "모두의 질문"에 나오는 기준: 같은 질문으로 묶인 학생 수

  function renderAll() {
    const st = S.state;
    const cur = st.session.currentSlide;
    const scopeBtn = (value, label) => h('button', { class: 'chip' + (S.scope === value ? ' on' : ''), onclick: () => { S.scope = value; render(); } }, label);
    // 질문을 모두 모아 두는 곳이 아니다. 비슷한 질문이 묶여 SHARED 명 이상이 함께 궁금해한 것만 보여 준다.
    const list = st.clusters
      .filter((c) => c.count >= SHARED)
      .filter((c) => S.scope === 'all' || !isLive() || c.slideNo === cur)
      .sort((a, b) => b.count - a.count || b.createdAt - a.createdAt);
    const out = [];
    if (isLive()) out.push(h('div', { class: 'row' }, scopeBtn('slide', '현재 슬라이드 p.' + cur), scopeBtn('all', '전체')));
    if (!list.length) {
      out.push(h('div', { class: 'empty' }, h('b', null, '아직 여러 명이 함께 궁금해한 질문이 없어요'),
        (S.scope === 'slide' && isLive() ? '이 슬라이드에서 ' : '') + '비슷한 질문이 ' + SHARED + '명 이상 모이면 여기에 나타나요.'));
    } else {
      out.push(list.map((c) => questionCard(c, 'all')));
    }
    return out;
  }

  function noteItem(it) {
    const box = h('div', { class: 'note-item' },
      h('div', { class: 'q' }, it.myText),
      h('div', { class: 'meta' }, 'p.' + it.slideNo + ' ' + it.slideTitle + (it.count > 1 ? ' · ' + it.count + '명이 같이 궁금해함' : '')));
    if (it.status === 'answered') {
      const a = h('div', { class: 'answer' },
        h('div', { class: 'answer-head' }, it.answerBy === 'professor' ? h('span', { class: 'prof' }, '교수님이 확인한 답변') : '답변'),
        h('div', { class: 'answer-text' }, it.answer));
      if (it.detail) a.append(h('div', { class: 'detail' }, h('div', { class: 'answer-head' }, '풀어 쓴 설명'), h('div', { class: 'answer-text' }, it.detail)));
      if (it.professor) a.append(h('div', { class: 'prof-reply' }, h('div', { class: 'answer-head' }, h('span', { class: 'prof' }, '교수님 답변')), h('div', { class: 'answer-text' }, it.professor)));
      if (it.sources.length) a.append(h('div', { class: 'tiny muted', style: 'margin-top:6px' }, '근거: ' + it.sources.map((p) => 'p.' + p).join(', ')));
      box.append(a);
      // 복습 자료: 이 질문을 이해하는 데 필요한 용어, 예시, 스스로 확인해 볼 질문
      const s = it.study;
      if (s) {
        box.append(h('div', { class: 'study' },
          s.terms.length ? h('div', { class: 'study-part term' }, h('div', { class: 'lbl' }, '용어'), s.terms.map((t) => h('p', null, h('b', null, t.term), ' ' + t.meaning))) : null,
          s.examples.length ? h('div', { class: 'study-part example' }, h('div', { class: 'lbl' }, '예시'), s.examples.map((x) => h('p', null, x))) : null,
          s.check ? h('div', { class: 'study-part check' }, h('div', { class: 'lbl' }, '스스로 확인'), h('p', null, s.check)) : null));
      }
    } else {
      box.append(h('div', { class: 'meta', style: 'margin-top:6px' }, it.status === 'pending' ? '답변을 만들고 있어요.' : '강의자료에 없는 내용이라 교수님께 전달됐어요.'));
    }
    return box;
  }

  /** 복습노트를 이미지나 PDF 파일로 저장한다 (이 기기 안에서 만든다) */
  async function saveNoteFile(kind) {
    if (S.noteSaving || !S.note) return;
    S.noteSaving = kind;
    render();
    try {
      const done = await (kind === 'pdf' ? CH.noteFile.savePdf(S.note) : CH.noteFile.savePng(S.note));
      if (done === 'saved') toast(kind === 'pdf' ? 'PDF 파일로 저장했어요.' : '이미지로 저장했어요.');
    } catch (err) {
      toast('파일을 만들지 못했어요. 텍스트 복사를 써 주세요.', 'error');
    } finally {
      S.noteSaving = null;
      render();
    }
  }

  function renderNote() {
    const picker = noteFilePicker();
    if (S.noteError) return [picker, h('div', { class: 'notice-bar error' }, S.noteError)];
    if (!S.note) return [picker, h('div', { class: 'empty' }, '복습노트를 만드는 중…')];
    const n = S.note;
    const lec = n.lecture;
    const out = [picker];
    out.push(h('div', { class: 'note-head' },
      h('h2', null, (lec.week ? lec.week + '주차 ' : '') + '나의 복습노트'),
      h('p', { class: 'small', style: 'font-weight:600' }, lec.title),
      h('p', { class: 'small muted' }, n.ready ? '수업이 끝나 복습노트가 완성됐어요.' : '수업이 끝나면 최종본이 돼요. 지금까지의 내용을 미리 볼 수 있어요.')));
    out.push(h('div', { class: 'row wrap note-save' },
      h('button', { class: 'btn sm primary', disabled: Boolean(S.noteSaving), onclick: () => saveNoteFile('pdf') }, icon('download', 15), S.noteSaving === 'pdf' ? '만드는 중…' : 'PDF로 저장'),
      h('button', { class: 'btn sm', disabled: Boolean(S.noteSaving), onclick: () => saveNoteFile('png') }, icon('download', 15), S.noteSaving === 'png' ? '만드는 중…' : '이미지로 저장'),
      h('button', { class: 'btn sm', onclick: async () => toast((await copyText(n.text)) ? '복습노트를 복사했어요.' : '복사하지 못했어요.') }, icon('copy', 15), '텍스트 복사'),
      h('button', { class: 'btn sm', onclick: () => downloadText('복습노트_' + lec.courseName + (lec.week ? '_' + lec.week + '주차' : '') + '.txt', n.text) }, icon('download', 15), '글 파일로 저장')));
    if ([...n.asked, ...n.joined, ...n.classTop].some((i) => i.study)) {
      out.push(h('p', { class: 'tiny muted' }, n.studyBy === 'claude' ? '질문마다 AI가 정리한 용어·예시가 붙어 있어요. PDF나 이미지로 저장해 두고 복습하세요.' : '질문마다 강의자료에서 뽑은 용어·예시가 붙어 있어요. PDF나 이미지로 저장해 두고 복습하세요.'));
    }
    out.push(h('div', { class: 'note-guide' }, h('b', { class: 'tiny', style: 'display:block;margin-bottom:2px' }, n.guide.by === 'claude' ? 'AI 복습 안내' : '복습 안내'), n.guide.text));
    const section = (title, items) => {
      if (!items.length) return;
      out.push(h('div', { class: 'section-label' }, title));
      out.push(items.map(noteItem));
    };
    section('내가 한 질문', n.asked);
    section('같이 궁금해한 질문', n.joined);
    section('우리 반이 많이 한 질문', n.classTop);
    return out;
  }

  // ───────────────────────── 화면 그리기 ─────────────────────────

  function renderSuggest() {
    if (!S.suggestions.length) {
      clear(els.suggest);
      els.suggest.hidden = true;
      return;
    }
    els.suggest.hidden = false;
    clear(els.suggest,
      h('div', { class: 'suggest-title' }, '비슷한 질문이 이미 있어요. 누르면 바로 답을 볼 수 있어요.'),
      S.suggestions.map((s) => h('button', { class: 'suggest-item', onclick: () => joinCluster(s.id, true) },
        h('span', { class: 'count' }, icon('users', 13), s.count + '명'),
        h('span', { class: 'q' }, s.question),
        h('span', { class: 'go' }, '나도 궁금해요'))));
  }

  function updateComposer() {
    // 질문은 수업 중에만 보낼 수 있다: 시작 전과 종료 후에는 잠근다 (서버도 같은 규칙으로 막는다)
    const status = S.state ? S.state.session.status : 'idle';
    const waiting = status !== 'live';
    els.input.disabled = waiting;
    els.input.placeholder = status === 'live' ? '익명으로 질문하기' : status === 'ended' ? '수업이 끝나 질문을 받지 않아요' : '수업이 시작되면 질문할 수 있어요';
    els.send.disabled = waiting || S.sending || !els.input.value.trim();
  }

  function growInput() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 110) + 'px';
    // #33 최대 높이를 넘을 때만 스크롤을 켠다 (평소에는 스크롤바가 보이지 않게)
    els.input.style.overflowY = els.input.scrollHeight > 110 ? 'auto' : 'hidden';
    updateComposer();
  }

  function scrollToEnd() {
    requestAnimationFrame(() => { els.main.scrollTop = els.main.scrollHeight; });
  }

  // ───────────────────────── 교수님이 낸 객관식 문제 ─────────────────────────

  const MARKS = ['①', '②', '③', '④', '⑤'];
  let skew = 0; // 서버 시계와의 차이
  const QUIZ_FOLD_MS = 3 * 60 * 1000; // 문제가 끝나고 이만큼 지나면 결과를 접어 둔다 (눌러서 다시 펼칠 수 있다)
  const quizFold = {}; // 학생이 직접 접거나 펼친 문제: { 문제 id: true(접음) | false(펼침) }
  const quizLeft = (q) => (q.status === 'open' && q.endsAt ? Math.max(0, Math.ceil((q.endsAt - (Date.now() + skew)) / 1000)) : null);
  const leftText = (s) => '남은 시간 ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  // 남은 시간은 화면을 다시 그리지 않고 글자만 바꾼다
  setInterval(() => {
    const el = document.querySelector('.quiz-card [data-left]');
    const q = S.state && S.state.quiz;
    if (!el || !q) return;
    const s = quizLeft(q);
    el.textContent = s == null ? '' : leftText(s);
  }, 500);

  function quizCard() {
    const q = S.state.quiz;
    if (!q) return null;
    if (q.status === 'open') {
      const s = quizLeft(q);
      const busy = S.busy.has('quiz:' + q.id);
      return h('section', { class: 'quiz-card open', 'aria-label': '교수님의 문제' },
        h('div', { class: 'quiz-card-head' }, h('span', { class: 'pill live' }, '교수님의 문제'), h('span', { class: 'left', 'data-left': '' }, s == null ? '' : leftText(s))),
        h('p', { class: 'quiz-q' }, q.text),
        h('div', { class: 'quiz-options' }, q.options.map((o, i) => h('button', {
          class: 'quiz-option' + (q.mine === i ? ' on' : ''), type: 'button', disabled: busy, 'aria-pressed': q.mine === i ? 'true' : 'false',
          onclick: () => act('quiz:' + q.id, async () => ({ state: await post('/quizzes/' + q.id + '/answer', { choice: i }) })),
        }, h('span', { class: 'm' }, MARKS[i]), h('span', { class: 't' }, o)))),
        h('p', { class: 'tiny muted' }, q.mine == null ? '보기를 하나 골라 주세요. 누가 무엇을 골랐는지는 교수님께도 보이지 않아요.' : '답을 보냈어요. 마감 전까지 바꿀 수 있어요.'));
    }
    const total = q.answered;
    // 끝난 지 3분이 지나면 접어 둔다. 학생이 직접 접거나 펼쳤으면 그대로 둔다.
    const folded = q.id in quizFold ? quizFold[q.id] : (q.closedFor || 0) >= QUIZ_FOLD_MS;
    const toggle = () => { quizFold[q.id] = !folded; render(); };
    if (folded) {
      return h('section', { class: 'quiz-card closed folded', 'aria-label': '문제 결과 (접힘)' },
        h('button', { class: 'quiz-fold', type: 'button', 'aria-expanded': 'false', title: '펼치기', onclick: toggle },
          h('span', { class: 'pill ended' }, '문제 결과'), h('span', { class: 'quiz-fold-q' }, q.text), h('span', { class: 'quiz-fold-more' }, '펼치기')));
    }
    return h('section', { class: 'quiz-card closed', 'aria-label': '문제 결과' },
      h('div', { class: 'quiz-card-head' }, h('span', { class: 'pill ended' }, '문제 결과'), h('span', { class: 'left' }, '응답 ' + total + '명'),
        h('button', { class: 'btn ghost sm', type: 'button', 'aria-expanded': 'true', onclick: toggle }, '접기')),
      h('p', { class: 'quiz-q' }, q.text),
      h('div', { class: 'quiz-rows' }, q.options.map((o, i) => {
        const pct = total ? Math.round((q.counts[i] / total) * 100) : 0;
        return h('div', { class: 'quiz-row' + (q.correct === i ? ' correct' : '') + (q.mine === i ? ' mine' : '') },
          h('span', { class: 'm' }, MARKS[i]),
          h('span', { class: 't' }, o, q.correct === i ? h('span', { class: 'ok' }, icon('check', 13), '정답') : null, q.mine === i ? h('span', { class: 'me' }, '내 답') : null),
          h('span', { class: 'n' }, pct + '%'),
          h('span', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' })));
      })),
      h('p', { class: 'tiny muted' }, q.correct == null
        ? (q.mine == null ? '답하지 않은 문제예요.' : '정답은 교수님이 공개하면 여기에 표시돼요.')
        : q.mine == null ? '답하지 않은 문제예요.' : q.mine === q.correct ? '맞혔어요!' : '아쉽지만 정답이 아니에요. 정답은 ' + MARKS[q.correct] + '이에요.'));
  }

  function render() {
    if (!S.joined || !S.state) return;
    const st = S.state;
    const lec = st.lecture;
    const status = st.session.status;
    document.title = lectureLine(lec) + ' · Class Helper';

    clear(els.top,
      h('div', { class: 'title' }, courseLine(lec) + ' · ' + lectureLine(lec)),
      h('div', { class: 'sub' },
        h('span', { class: 'pill ' + (status === 'live' ? 'live' : status === 'ended' ? 'ended' : '') }, STATUS_TEXT[status]),
        h('span', { class: 'nick' }, st.me.nickname),
        status === 'ended' ? null : h('span', null, '· 지금 ' + st.joined + '명 입장'),
        h('button', { class: 'tool-link', type: 'button', onclick: () => CH.tools.calculator() }, icon('calc', 13), '계산기'),
        ACCOUNT
          ? h('button', { class: 'leave', onclick: logout }, '로그아웃')
          : h('button', { class: 'leave', title: '이 기기로 다른 사람이 입장할 때 눌러 주세요', onclick: leave }, '다른 사람으로 입장')));

    const tab = (id, label, ic) => h('button', {
      class: 'tab' + (S.tab === id ? ' on' : ''), role: 'tab', 'aria-selected': S.tab === id ? 'true' : 'false',
      onclick: () => {
        S.tab = id;
        if (id === 'note') { S.noteDot = false; loadNote(); }
        render();
        els.main.scrollTop = 0;
      },
    }, icon(ic, 16), ' ' + label,
    id === 'note' && S.noteDot ? h('span', { class: 'dot', 'aria-label': '새 내용' }) : null,
    // 문제는 질문하기 탭에만 나온다. 다른 탭을 보고 있을 때 문제가 나오면 탭에 점으로 알린다.
    id === 'ask' && S.tab !== 'ask' && st.quiz && st.quiz.status === 'open' && st.quiz.mine == null ? h('span', { class: 'dot', 'aria-label': '교수님의 문제가 있어요' }) : null);
    clear(els.tabs, tab('ask', '질문하기', 'chat'), tab('all', '모두의 질문', 'users'), tab('note', '복습노트', 'note'));

    const keep = els.main.scrollTop;
    // 교수님이 낸 문제는 질문하기 탭에서만 보인다 (끝나고 3분 뒤에는 접힌다)
    clear(els.main, S.tab === 'ask' ? quizCard() : null, profNotice(), S.tab === 'ask' ? renderAsk() : S.tab === 'all' ? renderAll() : renderNote());
    els.main.scrollTop = keep;
    els.composer.hidden = S.tab === 'note';
    renderSuggest();
    updateComposer();
  }

  /** 한 기기를 여러 사람이 쓸 때: 입장 화면으로 돌아가 다른 학번·이름으로 들어올 수 있게 한다 */
  function leave() {
    joinedAs = null;
    tab.del('ch_identity');
    S.joined = false;
    S.sig = '';
    S.note = null;
    S.noteCode = null;
    renderJoin(true);
  }

  async function logout() {
    try {
      await api('/api/student/logout', { method: 'POST', body: {} });
    } catch (err) {
      // 쿠키가 이미 없어도 첫 화면으로 간다
    }
    // #23 다시 로그인하면 보던 수업으로 돌아오게 next 를 붙인다 (첫 화면은 /j/코드 꼴만 받는다)
    location.href = '/?role=student&next=' + encodeURIComponent('/j/' + entryCode);
  }

  function buildMain() {
    els.top = h('header', { class: 's-top' });
    els.tabs = h('nav', { class: 'tabs', role: 'tablist' });
    els.main = h('main', { class: 's-main' });
    els.suggest = h('div', { class: 'suggest', hidden: true });
    els.input = h('textarea', { rows: '1', maxlength: '300', placeholder: '익명으로 질문하기', 'aria-label': '질문 입력' });
    els.send = h('button', { class: 'send', 'aria-label': '질문 보내기', disabled: true, onclick: sendQuestion }, icon('send', 19));
    els.composer = h('footer', { class: 'composer' },
      els.suggest,
      h('div', { class: 'composer-row' }, els.input, els.send),
      h('div', { class: 'composer-hint' }, icon('lock', 12), ' 다른 학생과 교수님께는 닉네임으로만 보여요'));
    els.input.addEventListener('input', () => { growInput(); requestSuggestions(); });
    els.input.addEventListener('keydown', (e) => {
      // 한글 조합 중(isComposing)의 Enter 는 글자 확정이므로 보내지 않는다
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        sendQuestion();
      }
    });
    clear(app, els.top, els.tabs, els.main, els.composer);
  }

  /** 입장 화면의 상태 줄(수업 중 · N명 입장)만 새로 그린다 */
  function updateJoinStatus() {
    if (!els.joinStatus || !S.state) return;
    const status = S.state.session.status;
    clear(els.joinStatus,
      h('span', { class: 'pill ' + (status === 'live' ? 'live' : status === 'ended' ? 'ended' : '') }, STATUS_TEXT[status]),
      h('span', { class: 'small muted', style: 'margin-left:8px' }, '지금 ' + S.state.joined + '명 입장'));
  }

  /** 입장할 수 없을 때: 까닭을 알리고, 교수님 화면에 보이는 이번 수업의 입장 코드를 넣을 수 있게 한다 */
  function renderGate(gate) {
    gated = true;
    S.joined = false;
    const lec = S.state && S.state.lecture;
    const title = gate.reason === 'not_started' ? '아직 수업 전이에요' : gate.reason === 'ended' ? '끝난 수업이에요' : '이번 수업의 QR 코드가 필요해요';
    const input = h('input', { class: 'input mono', maxlength: '8', autocomplete: 'off', autocapitalize: 'characters', 'aria-label': '입장 코드', placeholder: '입장 코드', style: 'text-transform:uppercase;flex:1' });
    const form = h('form', { class: 'row' }, input, h('button', { class: 'btn primary', type: 'submit' }, '입장'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = input.value.trim().toUpperCase();
      if (/^[A-Z0-9]{4,8}$/.test(value)) location.href = '/j/' + value;
      else toast('입장 코드는 영문과 숫자 4~8자예요', 'error');
    });
    document.title = '입장 · Class Helper';
    clear(app, h('div', { class: 'join' },
      h('div', { class: 'brand' }, 'Class Helper'),
      h('div', null,
        h('h1', null, title),
        lec ? h('p', { class: 'muted', style: 'margin-top:4px' }, courseLine(lec) + ' · ' + lectureLine(lec)) : null),
      h('p', { class: 'notice-bar warn' }, gate.message),
      h('div', null,
        h('div', { class: 'section-label', style: 'margin-bottom:6px' }, '교수님 화면에 보이는 입장 코드'),
        form),
      h('div', { class: 'join-points' },
        h('div', null, icon('check', 16), 'QR 코드와 입장 코드는 수업을 시작할 때마다 새로 만들어져요.'),
        h('div', null, icon('check', 16), '수업 중에 입장한 기기에서는 수업이 끝난 뒤에도 복습노트를 볼 수 있어요.')),
      h('a', { class: 'btn block', href: '/' }, '첫 화면으로')));
  }

  /** blank: 다른 사람이 입장하려는 경우라 앞 사람의 학번·이름을 채우지 않는다 */
  function renderJoin(blank) {
    const lec = S.state.lecture;
    const prefill = blank === true ? null : tabIdentity() || savedIdentity();
    const remembered = prefill || { studentNo: '', name: '' };
    document.title = lectureLine(lec) + ' · Class Helper';

    const noInput = h('input', { class: 'input', id: 'join-no', inputmode: 'numeric', autocomplete: 'off', maxlength: '10', placeholder: '20221234', value: remembered.studentNo });
    const nameInput = h('input', { class: 'input', id: 'join-name', autocomplete: 'name', maxlength: '20', placeholder: '홍길동', value: remembered.name });
    const error = h('p', { class: 'small', style: 'color:var(--danger);min-height:1.2em', role: 'alert' });
    const button = h('button', { class: 'btn primary block', type: 'submit', style: 'min-height:48px;font-size:16px' }, '입장하기');
    const form = h('form', { style: 'display:flex;flex-direction:column;gap:10px', novalidate: true },
      h('label', { class: 'field', for: 'join-no' }, h('span', null, '학번'), noInput),
      h('label', { class: 'field', for: 'join-name' }, h('span', null, '이름'), nameInput),
      error,
      button,
      prefill ? h('p', { class: 'tiny muted', style: 'text-align:center' }, '이 기기에서 전에 입장한 학번·이름이에요. 다른 사람이면 고쳐서 입장해 주세요.') : null);
    [noInput, nameInput].forEach((el) => el.addEventListener('input', () => { error.textContent = ''; }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const studentNo = noInput.value.replace(/[^0-9]/g, '');
      const name = nameInput.value.replace(/\s+/g, ' ').trim();
      if (!/^[0-9]{6,10}$/.test(studentNo)) {
        error.textContent = '학번은 숫자 6~10자리로 입력해 주세요.';
        noInput.focus();
        return;
      }
      if (name.length < 2) {
        error.textContent = '이름을 입력해 주세요.';
        nameInput.focus();
        return;
      }
      button.disabled = true;
      const ok = await join({ studentNo, name }, false);
      if (!ok) button.disabled = false;
    });

    els.joinStatus = h('div');
    clear(app, h('div', { class: 'join' },
      h('div', { class: 'brand' }, 'Class Helper'),
      h('div', null,
        h('h1', null, lectureLine(lec)),
        h('p', { class: 'muted', style: 'margin-top:4px' }, courseLine(lec) + (lec.professor ? ' · ' + lec.professor : ''))),
      els.joinStatus,
      form,
      h('div', { class: 'join-points' },
        h('div', null, icon('check', 16), '질문은 "조용한 펭귄 42" 같은 임시 닉네임으로 올라가요. 다른 학생과 교수님은 누가 썼는지 알 수 없어요.'),
        h('div', null, icon('lock', 16), '학번과 이름은 서버에만 보관해요. 욕설·비방 같은 부적절한 글이 올라온 경우에만 관리자가 작성자를 확인할 수 있고, 확인할 때마다 기록이 남아요.'))));
    updateJoinStatus();
  }

  async function init() {
    try {
      // 입장 코드 → 지금 보여 줄 강의자료 (수업 중인 자료, 없으면 마지막으로 수업한 자료)
      const [entered, info] = await Promise.all([api('/api/enter/' + entryCode + '?deviceId=' + deviceId), api('/api/info')]);
      ACCOUNT = Boolean(info.student && info.student.loginEnabled);
      code = entered.lectureCode;
      courseCode = entered.courseCode || null;
      base = '/api/lectures/' + code;
      const [st, slideData] = await Promise.all([api(base + '/state?deviceId=' + deviceId), api(base + '/slides')]);
      S.slides = slideData.slides;
      // 이 탭에서 입장했던 사람이 새로 고친 경우에만 바로 들어간다. 새 탭·다른 사람은 입장 화면부터 본다.
      if (entered.gate && !st.me) {
        // 지난 수업의 QR, 수업 전, 끝난 수업: 학번·이름을 받기 전에 알린다
        S.state = st;
        renderGate(entered.gate);
      } else if (st.me && tabIdentity()) {
        S.joined = true;
        buildMain();
        applyState(st);
      } else if (ACCOUNT) {
        // 로그인한 계정으로 바로 입장 (학번·이름은 서버가 계정에서 가져온다)
        S.state = st;
        if (!(await join({}, 'quiet')) && !gated) throw new Error('입장하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
      } else {
        S.state = st;
        renderJoin();
      }
      setInterval(poll, 2000);
      // 화면이 다시 보이면 바로 새로 읽고, 가려질 때는 "가려진 탭"이라고 한 번 알려 둔다 (입장 인원에서 빠지지 않게)
      document.addEventListener('visibilitychange', () => { hiddenTicks = document.hidden ? 3 : 0; poll(); });
      // 창을 닫거나 다른 주소로 떠날 때 알려서, 교수 화면의 입장 인원에서 바로 빠지게 한다
      window.addEventListener('pagehide', () => {
        if (!S.joined || !navigator.sendBeacon) return;
        navigator.sendBeacon(base + '/leave', JSON.stringify({ deviceId }));
      });
    } catch (err) {
      clear(app, h('div', { class: 'join' },
        h('div', { class: 'brand' }, 'Class Helper'),
        h('h1', null, '입장할 수 없어요'),
        h('p', { class: 'notice-bar error' }, err.message),
        h('a', { class: 'btn block', href: '/' }, '입장 코드 다시 입력하기')));
    }
  }

  init();
})();
