/* 관리자 모드: 익명 질문의 작성자를 건별로 확인한다. 확인할 때마다 사유를 적고 기록이 남는다. */
(function () {
  'use strict';
  const { h, clear, icon, toast, courseLine, lectureLine, statusPill, modal, videoModal } = CH;

  const root = document.getElementById('root');
  const topActions = document.getElementById('top-actions');
  const TOKEN_KEY = 'ch_admin_token'; // 탭을 닫으면 사라지는 sessionStorage 에만 둔다

  const A = {
    token: sessionStorage.getItem(TOKEN_KEY) || '',
    lectures: [],
    professors: [], // 교수별로 묶은 강의자료 [{ owner, name, lectures }]
    owner: '', // 고른 교수 ('' 이면 전체 교수)
    profQuery: '',
    lecQuery: '',
    onlyAsked: true, // 질문 있는 자료만 보기
    code: '',
    data: null, // 선택한 강의의 질문 목록
    audit: [],
    openMembers: new Set(), // 참여 학생 목록을 펼친 질문
    logs: null, // 동작 기록 { enabled, keepDays, dates, date, total, entries }
    logDate: '',
    logType: '',
    tab: sessionStorage.getItem('ch_admin_tab') || 'questions',
    accounts: null, // 로그인 계정 목록 (비밀번호는 서버에서도 내려오지 않는다)
    minPassword: 4,
    usage: null, // 토큰 사용량
    video: null, // 첫 화면 소개 영상 { custom, bytes, at, url, limitMb, storage }
  };

  /** 관리자 API 호출. 로그인이 풀렸으면 로그인 화면으로 돌아간다. */
  async function adminApi(path, options) {
    const init = { method: (options && options.method) || 'GET', headers: { 'X-Admin-Token': A.token } };
    if (options && options.raw) {
      init.body = options.raw; // 파일을 그대로 보낸다
      init.headers['Content-Type'] = 'application/octet-stream';
    } else if (options && options.body !== undefined) {
      init.body = JSON.stringify(options.body);
      init.headers['Content-Type'] = 'application/json';
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new Error('서버에 연결하지 못했어요.');
    }
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      // 본문이 JSON 이 아님
    }
    if (res.status === 401 && path !== '/api/admin/login') {
      setToken('');
      renderLogin('로그인이 만료됐어요. 다시 로그인해 주세요.');
      throw new Error('관리자 로그인이 필요해요.');
    }
    if (!res.ok) throw new Error((data && data.message) || '요청이 실패했어요 (' + res.status + ')');
    return data;
  }

  function setToken(token) {
    A.token = token;
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  }

  const timeText = (ms) => new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  // ───────────────────────── 로그인 ─────────────────────────

  async function renderLogin(message) {
    clear(topActions);
    let enabled = true;
    try {
      enabled = (await CH.api('/api/info')).adminEnabled;
    } catch (e) {
      // 정보 조회 실패는 로그인 시도 때 다시 드러난다
    }
    if (!enabled) {
      clear(root, h('div', { class: 'card', style: 'max-width:520px;margin:40px auto' },
        h('h2', null, '관리자 모드가 꺼져 있어요'),
        h('p', { class: 'muted', style: 'margin-top:8px' }, '관리자 비밀번호는 소스코드에 적지 않고 서버의 환경 변수로만 설정해요.'),
        h('ol', { class: 'muted', style: 'margin:10px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:4px' },
          h('li', null, '프로젝트 폴더의 .env 파일을 열어요.'),
          h('li', null, 'ADMIN_PASSWORD= 뒤에 8자 이상의 비밀번호를 적고 저장해요.'),
          h('li', null, '서버를 껐다가 다시 켜요.'))));
      return;
    }
    const input = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', 'aria-label': '관리자 비밀번호', placeholder: '관리자 비밀번호' });
    const error = h('p', { class: 'small', style: 'color:var(--danger);min-height:1.2em', role: 'alert' }, message || '');
    const button = h('button', { class: 'btn primary block', type: 'submit' }, '로그인');
    const form = h('form', { style: 'display:flex;flex-direction:column;gap:10px;margin-top:12px' }, input, error, button);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      button.disabled = true;
      try {
        const data = await adminApi('/api/admin/login', { method: 'POST', body: { password: input.value } });
        setToken(data.token);
        await start();
      } catch (err) {
        error.textContent = err.message;
        input.select();
      } finally {
        button.disabled = false;
      }
    });
    clear(root, h('div', { class: 'card', style: 'max-width:420px;margin:40px auto' },
      h('h2', null, '관리자 로그인'),
      h('p', { class: 'muted small', style: 'margin-top:6px' }, '익명 질문의 작성자는 관리자만 확인할 수 있어요. 확인할 때마다 사유와 함께 기록이 남아요.'),
      form));
    input.focus();
  }

  // ───────────────────────── 작성자 확인 ─────────────────────────

  function openReveal(cluster, member) {
    modal('작성자 확인', (box, close) => {
      const reason = h('input', { class: 'input', maxlength: '100', placeholder: '예: 교수 비방 표현', 'aria-label': '확인 사유' });
      const error = h('p', { class: 'small', style: 'color:var(--danger);min-height:1.2em', role: 'alert' });
      const result = h('div');
      const button = h('button', { class: 'btn primary', type: 'submit' }, '사유를 기록하고 확인');
      const form = h('form', { style: 'display:flex;flex-direction:column;gap:8px' },
        h('label', { class: 'field' }, h('span', null, '확인하는 사유 (열람 기록에 남아요)'), reason),
        error,
        h('div', { class: 'row' }, button, h('button', { class: 'btn', type: 'button', onclick: close }, '취소')));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (reason.value.trim().length < 2) {
          error.textContent = '사유를 2자 이상 적어 주세요.';
          reason.focus();
          return;
        }
        button.disabled = true;
        try {
          const who = await adminApi('/api/admin/lectures/' + A.code + '/reveal', {
            method: 'POST',
            body: { clusterId: cluster.id, studentId: member.studentId, reason: reason.value },
          });
          form.remove();
          clear(result,
            h('table', { class: 't', style: 'margin-top:4px' },
              h('tbody', null,
                h('tr', null, h('th', null, '학번'), h('td', { class: 'mono' }, who.studentNo || '(없음)')),
                h('tr', null, h('th', null, '이름'), h('td', null, who.name || '(없음)')),
                h('tr', null, h('th', null, '닉네임'), h('td', null, who.nickname)),
                // 게스트는 학번·이름이 없다. 대신 입장할 때의 접속 주소와 시간이 나온다.
                (who.guestAccess || []).map((g) => h('tr', null, h('th', null, '접속 주소'),
                  h('td', null, h('span', { class: 'mono' }, g.ip), h('div', { class: 'tiny muted' }, timeText(g.at) + ' 입장' + (g.chain ? ' · 경로 ' + g.chain : ''))))))),
            who.simulated ? h('p', { class: 'notice-bar info', style: 'margin-top:10px' }, '가상 학생이에요. 실제 학생 정보가 아니에요.') : null,
            h('p', { class: 'small muted', style: 'margin-top:10px' }, '이 확인은 열람 기록에 남았어요. 창을 닫으면 화면에서 사라져요.'),
            h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'btn', onclick: close }, '닫기')));
          loadAudit();
        } catch (err) {
          error.textContent = err.message;
          button.disabled = false;
        }
      });
      box.append(
        h('div', { class: 'q-open', style: 'margin:0 0 12px' },
          h('div', { class: 'lbl' }, 'p.' + cluster.slideNo + ' · ' + member.nickname + ' · ' + timeText(member.at)),
          h('div', null, member.text || '("나도 궁금해요"로 참여) ' + cluster.question)),
        form,
        result);
      setTimeout(() => reason.focus(), 0); // 창이 화면에 붙은 뒤에 커서를 둔다
    });
  }

  // ───────────────────────── 동작 기록 ─────────────────────────

  const LOG_TYPES = [['', '전체'], ['question', '질문'], ['ai', 'AI 호출'], ['student', '학생 로그인·입장'], ['professor', '교수 로그인'], ['session', '수업 시작·종료'], ['feedback', '반응'],
    ['lecture', '강의자료'], ['course', '강의'], ['eclass', 'e-Class'], ['admin', '관리자'], ['request', '요청 오류'], ['server', '서버']];
  const LOG_NAMES = {
    question: '질문', 'question.metoo': '나도 궁금해요', 'ai.call': 'AI 호출', 'ai.error': 'AI 오류', 'ai.refresh': '답 새로 만들기', 'student.join': '입장', feedback: '반응',
    'session.start': '수업 시작', 'session.end': '수업 종료', 'session.reset': '초기화', 'simulate.start': '가상 학생',
    'lecture.create': '자료 등록', 'lecture.copy': '분반 자료 복사', 'lecture.pdf': 'PDF 저장', 'lecture.edit': '자료 수정', 'lecture.delete': '자료 삭제',
    'course.create': '강의 추가', 'course.delete': '강의 삭제', 'eclass.files': 'e-Class 목록', 'eclass.download': 'e-Class 받기',
    'answer.professor': '교수 답변', 'cluster.flag': '수업태도 표시', 'admin.guest.delete': '게스트 자료 삭제', 'admin.guest.seed': '게스트 기본 자료 설정', 'course.trial': '체험모드 수업 만들기', 'session.auto_end': '게스트 수업 자동 종료', 'guest.seed': '게스트 기본 자료 복사', 'admin.login': '관리자 로그인', 'admin.guest': '게스트 로그인 설정', 'admin.guestlog': '게스트 접속 기록 열람', 'professor.guest': '교수 게스트 입장', 'student.guest': '학생 게스트 입장', 'admin.reveal': '작성자 확인', 'admin.account.add': '계정 추가', 'admin.account.remove': '계정 삭제', 'admin.model': '모델 변경', 'admin.theme': '화면 스타일 변경',
    'professor.login': '교수 로그인', 'student.login': '학생 로그인', 'request.fail': '요청 오류', 'server.error': '서버 오류', 'server.start': '서버 시작',
  };
  const WHY = { not_started: '수업 전', ended: '수업 종료 후', inappropriate: '부적절 글 필터', spam: '도배', too_fast: '너무 빠름' };
  const two = (n) => String(n).padStart(2, '0');
  const clock = (ms) => { const d = new Date(ms); return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };

  /** 기록 한 줄을 사람이 읽기 쉬운 글로 */
  function logText(e) {
    if (e.type === 'question') {
      const how = { answered: 'AI가 답함', merged: '비슷한 질문에 묶음(답 재사용)', no_source: '자료에서 못 찾음 → 교수에게', blocked: '받지 않음', reset: '처리 중 초기화됨' }[e.result] || e.result;
      const top = e.search && e.search[0];
      return [
        e.text ? '"' + e.text + '"' : '(내용은 기록하지 않음)',
        '→ ' + how + (e.why ? ' (' + (WHY[e.why] || e.why) + ')' : ''),
        top ? '· 검색 1위 p.' + top.p + ' (단어 일치 ' + top.words + ', 범위 ' + Math.round(top.cover * 100) + '%)' : e.result === 'blocked' ? '' : '· 검색 결과 없음',
        e.similarity ? '· 유사도 ' + e.similarity : '',
        e.tokens ? '· 토큰 ' + e.tokens : '',
        e.ms != null ? '· ' + e.ms + 'ms' : '',
        e.simulated ? '· 가상 학생' : '',
      ].filter(Boolean).join(' ');
    }
    if (e.type === 'ai.call') {
      const kind = { answer: '첫 답변', followup: '이전 답변 보충', general: '자료에 없는 질문 답변', detail: '풀어 쓴 설명', note: '복습 안내문', study: '복습 자료(용어·예시)' }[e.kind] || e.kind;
      const t = e.tokens || {};
      return kind + ' · ' + (e.engine === 'claude' ? 'Claude' + (e.model ? ' ' + e.model : '') : '모의 엔진') + ' · 토큰 ' + (t.total || 0) + ' (입력 ' + (t.input || 0) + ' / 출력 ' + (t.output || 0) + (t.estimated ? ', 추정' : '') + ')'
        + (e.found === false ? ' · 자료에 없다고 답함' : '') + (e.fallback ? ' · Claude 실패 후 모의 엔진: ' + e.fallback : '');
    }
    if (e.type === 'student.join') return '학생 ' + e.student + (e.again ? ' 다시 입장' : ' 입장') + ' · 지금 ' + e.joined + '명';
    if (e.type === 'feedback') return '학생 ' + e.student + ' · ' + e.cluster + ' · ' + ({ understood: '이해됐어요', confused: '아직 모르겠어요', still: '그래도 모르겠어요 → 교수에게' }[e.value] || e.value);
    if (e.type.startsWith('session.')) return (e.title || '') + ' · 참여 ' + e.joined + '명 · 질문 ' + e.questions + '건';
    if (e.type === 'lecture.create') return '"' + e.title + '" · ' + e.slides + '쪽' + (e.emptySlides ? ' (글 없는 쪽 ' + e.emptySlides + ')' : '') + ' · ' + (e.source === 'pdf' ? 'PDF' : '직접 입력');
    if (e.type === 'request.fail' || e.type === 'server.error') return [e.method, e.path, e.status, e.message].filter((v) => v != null).join(' · ');
    if (e.type === 'admin.account.add' || e.type === 'admin.account.remove') return ({ professor: '교수', student: '학생' }[e.role] || '') + ' 계정';
    const rest = Object.entries(e).filter(([k, v]) => !['at', 'type', 'lecture'].includes(k) && v != null);
    return rest.map(([k, v]) => k + '=' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(' · ');
  }

  function logSection() {
    const L = A.logs;
    if (!L) return h('div', { class: 'card' }, h('p', { class: 'muted small' }, '불러오는 중…'));
    if (!L.enabled) return h('div', { class: 'card' }, h('p', { class: 'muted small' }, '동작 기록이 꺼져 있어요. (.env 의 LOGS=off 를 지우고 서버를 다시 켜면 켜져요.)'));
    const dates = L.dates.includes(L.date) ? L.dates : [L.date].concat(L.dates);
    const dateSelect = h('select', { class: 'input', style: 'max-width:160px', 'aria-label': '날짜', onchange: (e) => { A.logDate = e.target.value; loadLogs(); } },
      dates.map((d) => { const o = h('option', { value: d }, d); if (d === L.date) o.selected = true; return o; }));
    const typeSelect = h('select', { class: 'input', style: 'max-width:180px', 'aria-label': '종류', onchange: (e) => { A.logType = e.target.value; loadLogs(); } },
      LOG_TYPES.map(([value, label]) => { const o = h('option', { value }, label); if (value === A.logType) o.selected = true; return o; }));
    const bad = (e) => e.type === 'server.error' || e.type === 'ai.error' || e.type === 'request.fail' || (e.type === 'question' && e.result === 'no_source');
    return h('div', { class: 'card' },
      h('div', { class: 'row wrap', style: 'margin-bottom:10px' },
        dateSelect, typeSelect,
        h('span', { class: 'small muted' }, L.total + '건' + (L.total > L.entries.length ? ' 중 최근 ' + L.entries.length + '건' : '')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', onclick: loadLogs }, icon('refresh', 15), '새로 고침')),
      L.entries.length
        ? h('div', { style: 'overflow:auto;max-height:520px' }, h('table', { class: 't' },
            h('thead', null, h('tr', null, h('th', null, '시각'), h('th', null, '종류'), h('th', null, '강의자료'), h('th', null, '내용'))),
            h('tbody', null, L.entries.map((e) => h('tr', null,
              h('td', { class: 'mono', style: 'white-space:nowrap' }, clock(e.at)),
              h('td', { style: 'white-space:nowrap' + (bad(e) ? ';color:var(--danger);font-weight:700' : '') }, LOG_NAMES[e.type] || e.type),
              h('td', { class: 'mono' }, e.lecture || ''),
              h('td', { style: 'word-break:break-word' }, logText(e)))))))
        : h('p', { class: 'muted small' }, '이 날짜·종류의 기록이 없어요.'),
      h('p', { class: 'tiny muted', style: 'margin-top:8px' }, '기록에는 학번·이름·접속 주소·비밀값을 남기지 않아요. 학생은 내부 번호로만 적히고, 필터에 걸린 글은 내용 없이 남아요. 파일은 서버의 data/logs 폴더에 날짜별로 있고 ' + L.keepDays + '일 뒤에 지워져요.'));
  }

  async function loadLogs() {
    try {
      A.logs = await adminApi('/api/admin/logs?limit=300' + (A.logDate ? '&date=' + A.logDate : '') + (A.logType ? '&type=' + A.logType : ''));
      A.logDate = A.logs.date;
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  // ───────────────────────── 화면 ─────────────────────────

  function memberRow(cluster, member, isAuthor) {
    return h('div', { class: 'row wrap', style: 'padding:7px 0;border-top:1px solid var(--line)' },
      h('span', { class: 'small', style: 'font-weight:700;min-width:120px' }, member.nickname),
      member.simulated ? h('span', { class: 'pill' }, '가상') : null,
      isAuthor ? h('span', { class: 'pill warn' }, '처음 질문') : null,
      h('span', { class: 'small', style: 'flex:1;min-width:160px' }, member.text || h('span', { class: 'muted' }, '"나도 궁금해요"로 참여')),
      h('span', { class: 'tiny muted' }, timeText(member.at) + (member.phase === 'live' ? '' : ' · 수업 외')),
      h('button', { class: 'btn sm', onclick: () => openReveal(cluster, member) }, icon('lock', 15), '작성자 확인'));
  }

  function clusterCard(c) {
    const open = A.openMembers.has(c.id);
    const others = c.members.slice(1);
    return h('div', { class: 'card' },
      h('div', { class: 'q-line' },
        h('span', { class: 'page-tag' }, 'p.' + c.slideNo),
        h('span', { class: 'q' }, c.question),
        c.status === 'no_source' ? h('span', { class: 'pill warn' }, '자료에 없음') : null,
        c.flag ? h('span', { class: 'pill danger', title: '교수가 수업 화면에서 붙인 표시예요' }, '! 수업태도 불량') : null,
        h('span', { class: 'count' }, icon('users', 13), c.members.length + '명')),
      c.flag ? h('p', { class: 'small', style: 'margin-top:6px;color:var(--danger)' }, '교수 표시 · ' + timeText(c.flag.at) + (c.flag.note ? ' · 메모: ' + c.flag.note : ' · 메모 없음')) : null,
      h('div', { style: 'margin-top:8px' },
        memberRow(c, c.members[0], true),
        others.length
          ? h('button', { class: 'btn ghost sm', style: 'margin-top:4px', 'aria-expanded': open ? 'true' : 'false', onclick: () => { if (open) A.openMembers.delete(c.id); else A.openMembers.add(c.id); render(); } },
              open ? '같은 묶음의 학생 접기' : '같은 묶음의 학생 ' + others.length + '명 보기')
          : null,
        open ? others.map((m) => memberRow(c, m, false)) : null));
  }

  // ───────────────────────── 계정 ─────────────────────────

  const ROLE_NAME = { professor: '교수', student: '학생' };
  const dayText = (ms) => (ms ? new Date(ms).toLocaleString('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');

  // 계정 추가 칸은 한 번만 만들어 두고 다시 붙인다 (다른 목록이 새로 그려져도 입력하던 글이 지워지지 않게)
  const accountForm = (function () {
    const role = h('select', { class: 'input', 'aria-label': '역할' }, h('option', { value: 'student' }, '학생'), h('option', { value: 'professor' }, '교수'));
    const id = h('input', { class: 'input', maxlength: '20', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': '아이디' });
    const name = h('input', { class: 'input', maxlength: '20', autocomplete: 'off', placeholder: '이름', 'aria-label': '이름' });
    const password = h('input', { class: 'input', type: 'password', maxlength: '100', autocomplete: 'new-password', placeholder: '비밀번호', 'aria-label': '비밀번호' });
    const error = h('p', { class: 'small', style: 'color:var(--danger);min-height:1.2em;margin-top:6px', role: 'alert' });
    const button = h('button', { class: 'btn primary', type: 'submit' }, '계정 추가');
    const hint = () => { id.placeholder = role.value === 'student' ? '학번 (숫자 6~10자리)' : '아이디 (영문·숫자 3~20자)'; id.inputMode = role.value === 'student' ? 'numeric' : 'text'; };
    role.addEventListener('change', hint);
    hint();
    const form = h('form', { novalidate: true },
      h('div', { class: 'form-grid' },
        h('label', { class: 'field' }, h('span', null, '역할'), role),
        h('label', { class: 'field' }, h('span', null, '아이디'), id),
        h('label', { class: 'field' }, h('span', null, '이름'), name),
        h('label', { class: 'field' }, h('span', null, '비밀번호'), password)),
      error,
      h('div', { class: 'row', style: 'margin-top:4px' }, button));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try {
        A.accounts = (await adminApi('/api/admin/accounts', { method: 'POST', body: { role: role.value, id: id.value, name: name.value, password: password.value } })).accounts;
        toast(ROLE_NAME[role.value] + ' 계정을 추가했어요.');
        id.value = '';
        name.value = '';
        password.value = '';
        render();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        button.disabled = false;
      }
    });
    return form;
  })();

  async function removeAccount(account) {
    if (!confirm(ROLE_NAME[account.role] + ' 계정 "' + account.id + '"을(를) 지울까요? 이 계정으로 로그인해 있던 사람은 바로 로그아웃돼요.')) return;
    try {
      A.accounts = (await adminApi('/api/admin/accounts/' + account.role + '/' + encodeURIComponent(account.id), { method: 'DELETE' })).accounts;
      toast('계정을 지웠어요.');
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function setGuest(on) {
    if (A.guestBusy) return;
    A.guestBusy = true;
    render();
    try {
      A.guest = await adminApi('/api/admin/guest', { method: 'PUT', body: { on } });
      toast(on ? '게스트 로그인을 켰어요.' : '게스트 로그인을 껐어요. 들어와 있던 게스트도 로그인이 풀려요.');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      A.guestBusy = false;
      render();
    }
  }

  /** 게스트 접속 기록: 게스트가 들어온 시간과 접속 주소(IP). 문제가 생겼을 때 찾아보는 용도다. */
  /** 게스트 교수가 만든 강의와 올린 자료: 보고 지운다. 계정으로 만든 강의는 여기에 나오지 않는다. */
  function openGuestCourses() {
    modal('게스트가 올린 자료', (box, close) => {
      box.classList.add('guestlog-modal');
      const body = h('div');
      const STATUS = { live: '수업 중', ended: '수업 종료', idle: '수업 전' };
      const show = (courses) => {
        const total = courses.reduce((n, c) => n + c.files.length, 0);
        const del = async (url, title, text) => {
          if (!(await CH.confirmBox(title, text, '삭제'))) return;
          try {
            show((await adminApi(url, { method: 'DELETE' })).courses);
            toast('삭제했어요.');
          } catch (err) {
            toast(err.message, 'error');
          }
        };
        clear(body,
          h('p', { class: 'small muted', style: 'margin-bottom:10px' }, '게스트 교수로 들어온 사람이 만든 강의와 올린 자료예요. 지우면 그 자료의 PDF와 달린 질문도 함께 지워지고 되돌릴 수 없어요. 계정으로 만든 강의는 여기에 나오지 않아요.'),
          courses.length
            ? h('div', { class: 'guestlog-scroll' }, courses.map((c) => h('div', { class: 'card', style: 'margin-bottom:10px' },
              h('div', { class: 'row wrap', style: 'gap:8px' },
                h('b', null, c.courseName + (c.section ? ' · ' + c.section : '')),
                c.trial ? h('span', { class: 'pill' }, '체험모드') : null,
                h('span', { class: 'tiny muted' }, '자료 ' + c.files.length + '개' + (c.createdAt ? ' · ' + timeText(c.createdAt) + ' 만듦' : '')),
                h('span', { class: 'spacer' }),
                h('button', { class: 'btn danger sm', type: 'button', 'aria-label': c.courseName + ' ' + c.section + ' 강의 삭제', onclick: () => del('/api/admin/guest-courses/' + c.code, '강의를 삭제할까요?', '"' + c.courseName + (c.section ? ' · ' + c.section : '') + '"와 자료 ' + c.files.length + '개, 달린 질문이 모두 지워져요. 되돌릴 수 없어요.') }, icon('trash', 15), '강의 삭제')),
              c.files.length
                ? c.files.map((f) => h('div', { class: 'row wrap', style: 'gap:8px;padding:7px 0;border-top:1px solid var(--line);margin-top:7px' },
                  h('span', { class: 'small', style: 'flex:1;min-width:160px' }, (f.week ? f.week + '주차 · ' : '') + f.title),
                  h('span', { class: 'tiny muted' }, f.slideCount + '쪽 · 질문 ' + f.questions + '건 · ' + (STATUS[f.status] || f.status)),
                  h('button', { class: 'btn sm', type: 'button', 'aria-label': f.title + ' 자료 삭제', onclick: () => del('/api/admin/guest-lectures/' + f.code, '자료를 삭제할까요?', '"' + f.title + '"와 달린 질문 ' + f.questions + '건이 지워져요. 되돌릴 수 없어요.') }, icon('trash', 15), '자료 삭제')))
                : h('p', { class: 'tiny muted', style: 'margin-top:6px' }, '올린 자료가 없어요.'))))
            : h('div', { class: 'empty' }, h('b', null, '게스트가 만든 강의가 없어요'), '게스트 교수가 강의를 만들면 여기에 나타나요.'),
          h('div', { class: 'row', style: 'margin-top:12px;justify-content:flex-end' },
            h('span', { class: 'tiny muted', style: 'margin-right:auto' }, '강의 ' + courses.length + '개 · 자료 ' + total + '개'),
            h('button', { class: 'btn', type: 'button', onclick: load }, icon('refresh', 15), '새로 고침'),
            h('button', { class: 'btn', type: 'button', onclick: close }, '닫기')));
      };
      const load = async () => {
        clear(body, h('p', { class: 'muted small' }, '불러오는 중…'));
        try {
          show((await adminApi('/api/admin/guest-courses')).courses);
        } catch (err) {
          clear(body, h('p', { class: 'notice-bar warn' }, err.message));
        }
      };
      box.append(body);
      load();
    });
  }

  function openGuestAccess() {
    modal('게스트 접속 기록', (box, close) => {
      box.classList.add('guestlog-modal');
      const body = h('div');
      const KIND = { 'login:professor': '교수 게스트 로그인', 'login:student': '학생 게스트 로그인', 'join:student': '학생 게스트 수업 입장' };
      const load = async () => {
        clear(body, h('p', { class: 'muted small' }, '불러오는 중…'));
        try {
          const data = await adminApi('/api/admin/guest-access');
          clear(body,
            h('p', { class: 'small muted', style: 'margin-bottom:10px' }, '게스트로 들어온 기록만 최근 ' + data.keepDays + '일치를 남겨요. 학교 와이파이처럼 여러 사람이 같은 주소를 쓰는 곳에서는 주소만으로 한 사람을 가려낼 수 없어요. 어느 질문을 쓴 게스트인지는 "질문·작성자 확인" 탭에서 사유를 적고 봐요.'),
            data.entries.length
              ? h('div', { class: 'guestlog-scroll' }, h('table', { class: 't' },
                h('thead', null, h('tr', null, h('th', null, '시간'), h('th', null, '구분'), h('th', null, '적은 이름'), h('th', null, '접속 주소 (IP)'), h('th', null, '횟수'))),
                h('tbody', null, data.entries.map((e) => h('tr', null,
                  h('td', { style: 'white-space:nowrap' }, timeText(e.at), e.lastAt - e.at > 60000 ? h('div', { class: 'tiny muted' }, '~ ' + timeText(e.lastAt)) : null),
                  h('td', null, (KIND[e.kind + ':' + e.role] || e.kind) + (e.lecture ? ' · ' + e.lecture : '')),
                  h('td', null, e.name || '–'),
                  h('td', null, h('span', { class: 'mono' }, e.ip), e.chain ? h('div', { class: 'tiny muted' }, '경로 ' + e.chain) : null),
                  h('td', null, e.count + '번'))))))
              : h('div', { class: 'empty' }, h('b', null, '기록이 없어요'), '게스트로 들어온 사람이 아직 없어요.'),
            h('div', { class: 'row', style: 'margin-top:12px;justify-content:flex-end' },
              h('button', { class: 'btn', type: 'button', onclick: load }, icon('refresh', 15), '새로 고침'),
              h('button', { class: 'btn', type: 'button', onclick: close }, '닫기')));
        } catch (err) {
          clear(body, h('p', { class: 'notice-bar warn' }, err.message));
        }
      };
      box.append(body);
      load();
    });
  }

  /** 게스트 로그인: 아이디·비밀번호 없이 둘러보게 할지 */
  /** 게스트 교수 기본 자료: 고른 강의의 자료가 게스트 교수가 들어올 때 게스트 강의로 복사된다 */
  function guestSeedRow() {
    const s = A.guestSeed;
    if (!s) return null;
    const select = h('select', { class: 'input', style: 'max-width:420px', 'aria-label': '게스트 교수 기본 자료', onchange: async (e) => {
      const code = e.target.value || null;
      if (code && !(await CH.confirmBox('이 강의를 게스트 기본 자료로 쓸까요?', '게스트 교수로 들어오는 누구나 이 강의의 슬라이드와 PDF를 보게 돼요. 공개해도 되는 자료인지 확인해 주세요. 질문·학생·입장 코드는 복사되지 않아요.', '기본 자료로 쓰기'))) {
        render();
        return;
      }
      try {
        A.guestSeed = await adminApi('/api/admin/guest-seed', { method: 'PUT', body: { code } });
        toast(code ? '게스트 교수가 들어올 때 이 강의의 자료가 들어가요.' : '기본 자료를 껐어요. 이미 복사된 자료는 "게스트가 올린 자료"에서 지울 수 있어요.');
      } catch (err) {
        toast(err.message, 'error');
      }
      render();
    } },
      h('option', { value: '' }, '없음'),
      s.options.map((o) => h('option', { value: o.code }, o.professor + ' · ' + o.courseName + (o.section ? ' ' + o.section : '') + ' (자료 ' + o.files + '개)')));
    select.value = s.code || '';
    return h('div', { style: 'margin-top:14px;padding-top:12px;border-top:1px solid var(--line)' },
      h('label', { class: 'field' }, h('span', null, '게스트 교수 기본 자료'), select),
      h('p', { class: 'muted tiny', style: 'margin-top:6px' }, '고른 강의의 슬라이드·주차·PDF가 게스트 교수가 들어올 때 게스트 강의로 복사돼요. 원래 강의는 그대로이고, 질문·학생·입장 코드와 교수 이름은 복사하지 않아요.'));
  }

  function guestCard() {
    const g = A.guest;
    if (!g) return h('div', { class: 'card' }, h('p', { class: 'muted small' }, '불러오는 중…'));
    const state = (label, on) => h('span', { class: 'pill' + (on ? ' live' : '') }, label + (on ? ' 켜짐' : ' 꺼짐'));
    return h('div', { class: 'card' },
      h('div', { class: 'row wrap', style: 'gap:10px' },
        h('div', { class: 'seg', role: 'group', 'aria-label': '게스트 로그인' },
          h('button', { type: 'button', class: g.on ? 'on' : '', 'aria-pressed': g.on ? 'true' : 'false', disabled: g.locked || A.guestBusy, onclick: () => { if (!g.on) setGuest(true); } }, '켜기'),
          h('button', { type: 'button', class: g.on ? '' : 'on', 'aria-pressed': g.on ? 'false' : 'true', disabled: g.locked || A.guestBusy, onclick: () => { if (g.on) setGuest(false); } }, '끄기')),
        state('교수 게스트', g.professor),
        state('학생 게스트', g.student),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', type: 'button', onclick: openGuestCourses }, icon('file', 15), '게스트가 올린 자료'),
        h('button', { class: 'btn sm', type: 'button', onclick: openGuestAccess }, icon('users', 15), '게스트 접속 기록 보기')),
      h('p', { class: 'muted small', style: 'margin-top:10px' }, '켜 두면 첫 화면에 "게스트로 둘러보기" 버튼이 나와서 아이디·비밀번호 없이 들어올 수 있어요. 게스트 교수는 들어올 때마다 자기만의 공간에서 시작해 자기가 만든 강의만 다룰 수 있고, 계정이나 다른 게스트가 만든 강의는 볼 수 없어요. 게스트 학생의 질문도 AI 답변을 쓰므로 토큰이 들어요. 게스트가 들어온 시간과 접속 주소(IP)는 기록되고, 오른쪽 버튼으로 볼 수 있어요.'),
      guestSeedRow(),
      g.locked ? h('p', { class: 'notice-bar warn', style: 'margin-top:10px' }, '서버의 환경 변수 GUEST_LOGIN=off 로 꺼져 있어요. 여기서는 켤 수 없어요.') : null,
      g.on && !g.locked && !(g.professor && g.student) ? h('p', { class: 'tiny muted', style: 'margin-top:8px' }, '계정이 하나도 없는 역할은 게스트로도 들어올 수 없어요.') : null);
  }

  function accountsSection() {
    const list = A.accounts;
    return [
      h('h2', { style: 'margin-bottom:8px' }, '게스트 로그인'),
      guestCard(),
      h('div', { style: 'height:22px' }),
      h('p', { class: 'notice-bar warn', style: 'margin-bottom:14px' }, '계정은 환경 변수 없이 아래 "계정 추가"에서 만들어요. 교수 계정은 자기가 만든 강의만, 학생 계정은 자기 질문과 복습노트만 봐요. 한 계정을 여럿이 함께 쓰면 한 사람으로 묶이니 사람마다 계정을 만들어 주세요. 학번과 이름은 실제 학생 정보가 아닌 가상 값으로 만들어 주세요. 비밀번호는 되돌릴 수 없는 형태로만 저장해서 여기서도 볼 수 없어요. 잊었다면 계정을 지우고 다시 만들어요.'),
      h('h2', { style: 'margin-bottom:8px' }, '등록된 계정'),
      h('div', { class: 'card' },
        !list ? h('p', { class: 'muted small' }, '불러오는 중…')
          : list.length
            ? h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
                h('thead', null, h('tr', null, h('th', null, '역할'), h('th', null, '아이디'), h('th', null, '이름'), h('th', null, '구분'), h('th', null, '만든 때'), h('th', null, '마지막 로그인'), h('th', null, ''))),
                h('tbody', null, list.map((a) => h('tr', null,
                  h('td', null, h('span', { class: 'pill' + (a.role === 'professor' ? ' ended' : '') }, ROLE_NAME[a.role])),
                  h('td', { class: 'mono' }, a.id),
                  h('td', null, a.name),
                  h('td', { class: 'small' }, a.source === 'env' ? '기본 계정 (.env)' : '추가한 계정'),
                  h('td', { class: 'small', style: 'white-space:nowrap' }, a.source === 'env' ? '–' : dayText(a.createdAt)),
                  h('td', { class: 'small', style: 'white-space:nowrap' }, a.source === 'env' ? '–' : dayText(a.lastLoginAt)),
                  h('td', null, a.source === 'env'
                    ? h('span', { class: 'tiny muted' }, '.env 에서 변경')
                    : h('button', { class: 'btn danger sm', 'aria-label': a.id + ' 계정 삭제', onclick: () => removeAccount(a) }, icon('trash', 15))))))))
            : h('p', { class: 'muted small' }, '등록된 계정이 없어요. 계정이 없는 역할은 로그인 없이 화면이 열려요.')),
      h('h2', { style: 'margin:22px 0 8px' }, '계정 추가'),
      h('div', { class: 'card' },
        h('p', { class: 'muted small', style: 'margin-bottom:10px' }, '학생 아이디는 학번처럼 쓰여서 숫자 6~10자리여야 해요. 비밀번호는 ' + A.minPassword + '자 이상이에요.'),
        accountForm),
    ];
  }

  async function loadAccounts() {
    try {
      const [data, guest, seed] = await Promise.all([adminApi('/api/admin/accounts'), adminApi('/api/admin/guest'), adminApi('/api/admin/guest-seed').catch(() => null)]);
      A.guestSeed = seed;
      A.accounts = data.accounts;
      A.minPassword = data.minPassword || A.minPassword;
      A.guest = guest;
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  // ───────────────────────── 토큰 사용량 ─────────────────────────

  const num = (n) => Math.round(n || 0).toLocaleString('ko-KR');
  const usd = (n) => '$' + (n || 0).toFixed(n >= 1 ? 2 : 4);

  function usageSection() {
    const u = A.usage;
    if (!u) return [h('p', { class: 'muted' }, '불러오는 중…')];
    const r = u.real;
    const kinds = [['answer', '첫 답변'], ['followup', '이전 답변 보충'], ['general', '자료에 없는 질문 답변'], ['detail', '풀어 쓴 설명'], ['note', '복습 안내문'], ['study', '복습 자료(용어·예시)']];
    const stat = (label, value, sub) => h('div', { class: 'card', style: 'flex:1;min-width:170px;margin:0' }, // margin:0 — 카드가 이어질 때 붙는 위 여백(.card + .card) 때문에 첫 카드만 커 보이지 않게
      h('div', { class: 'small muted' }, label),
      h('div', { style: 'font-size:26px;font-weight:800;margin-top:2px' }, value),
      sub ? h('div', { class: 'tiny muted', style: 'margin-top:2px' }, sub) : null);
    const model = u.engine.engine === 'claude' ? u.engine.model : '모의 엔진';
    const clock = (at) => new Date(at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const m = u.model;
    const pick = async (id) => {
      if (id === m.model || A.modelBusy) return;
      A.modelBusy = true;
      render();
      try {
        const data = await adminApi('/api/admin/model', { method: 'PUT', body: { model: id } });
        A.usage.model = data.model;
        A.usage.engine = data.engine;
        toast('이제부터 ' + data.model.choices.find((c) => c.id === data.model.model).name + ' 모델이 답해요. 이미 만든 답변은 그대로 둬요.');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        A.modelBusy = false;
        render();
      }
    };
    return [
      h('h2', { style: 'margin-bottom:8px' }, 'AI 모델'),
      h('div', { class: 'card', style: 'margin-bottom:22px' },
        h('div', { class: 'model-choices', role: 'radiogroup', 'aria-label': '사용할 AI 모델' }, m.choices.map((c) => {
          const on = c.id === m.model;
          return h('button', { type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false', class: 'model-choice' + (on ? ' on' : ''), disabled: A.modelBusy, onclick: () => pick(c.id) },
            h('span', { class: 'n' }, c.name, on ? h('span', { class: 'pill live' }, '사용 중') : null),
            h('span', { class: 'd' }, c.note),
            h('span', { class: 'p' }, '입력 $' + c.price[0] + ' · 출력 $' + c.price[1] + ' (100만 토큰당)'));
        })),
        h('p', { class: 'tiny muted', style: 'margin-top:10px' },
          '고르면 다음 질문부터 바로 적용되고, 서버를 다시 켜도 유지돼요. 같은 수업으로 재 보면 토큰 수는 세 모델이 거의 같고 비용이 달라요.',
          u.engine.engine === 'claude' ? '' : ' 지금은 모의 엔진으로 동작 중이라, 이 선택은 Claude가 켜졌을 때 쓰여요.')),
      h('div', { class: 'row wrap', style: 'margin-bottom:10px' },
        h('span', { class: 'small muted' }, '지금 AI 엔진: ', h('b', null, model), ' · 지금까지의 AI 호출을 날짜별로 더한 값이에요. 다시 배포해도 남아요.'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', onclick: loadUsage }, icon('refresh', 15), '새로 고침')),
      // Claude 가 지금 실제로 답하고 있는지: 서버를 켠 뒤 마지막으로 성공·실패한 호출
      u.engine.engine === 'claude'
        ? h('p', { class: 'notice-bar ' + (u.engine.note ? 'error' : u.engine.okAt ? 'ok' : 'warn'), style: 'margin-bottom:12px' },
            u.engine.note
              ? u.engine.note + (u.engine.failAt ? ' (' + clock(u.engine.failAt) + ')' : '')
              : u.engine.okAt
                ? 'Claude(' + u.engine.model + ')가 정상으로 답하고 있어요. 마지막으로 성공한 호출: ' + clock(u.engine.okAt)
                : '서버를 켠 뒤로 아직 Claude를 부른 적이 없어요. 질문이 하나 들어오면 키가 받아들여지는지 여기에 나와요.')
        : null,
      h('div', { class: 'row wrap', style: 'align-items:stretch;gap:12px' },
        stat('실제 사용 토큰 (Claude)', num(r.total), '입력 ' + num(r.input) + ' · 출력 ' + num(r.output)),
        stat('Claude 호출', num(r.calls) + '회', r.calls ? '호출당 평균 ' + num(r.total / r.calls) + ' 토큰' : '아직 호출이 없어요'),
        stat('예상 비용', r.calls ? usd(r.cost) : '–', r.costKnown ? '공개 가격표 기준 어림값' : '가격표에 없는 모델(' + ((r.unknownModels || []).join(', ') || '이름 없음') + ')의 호출은 비용에서 빠졌어요'),
        stat('모의 엔진 호출', num(u.mock.calls) + '회', '실제 토큰은 쓰지 않아요 (추정 ' + num(u.mock.total) + ')')),
      h('h2', { style: 'margin:22px 0 8px' }, '종류별 (Claude)'),
      h('div', { class: 'card' }, h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, h('th', null, '종류'), h('th', { class: 'num' }, '호출'), h('th', { class: 'num' }, '입력'), h('th', { class: 'num' }, '출력'), h('th', { class: 'num' }, '합계'), h('th', { class: 'num' }, '호출당 평균'), h('th', { class: 'num' }, '비중'))),
        h('tbody', null, kinds.map(([key, label]) => {
          const k = r.byKind[key] || { calls: 0, input: 0, output: 0, total: 0 };
          return h('tr', null, h('td', null, label), h('td', { class: 'num' }, num(k.calls)), h('td', { class: 'num' }, num(k.input)), h('td', { class: 'num' }, num(k.output)), h('td', { class: 'num' }, num(k.total)),
            h('td', { class: 'num' }, k.calls ? num(k.total / k.calls) : '–'), h('td', { class: 'num' }, r.total ? Math.round((k.total / r.total) * 100) + '%' : '–'));
        }))))),
      h('h2', { style: 'margin:22px 0 8px' }, '날짜별'),
      h('div', { class: 'card' }, u.days.length
        ? h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
            h('thead', null, h('tr', null, h('th', null, '날짜'), h('th', { class: 'num' }, 'Claude 호출'), h('th', { class: 'num' }, '입력'), h('th', { class: 'num' }, '출력'), h('th', { class: 'num' }, '합계'), h('th', { class: 'num' }, '예상 비용'), h('th', { class: 'num' }, '모의 엔진 호출'))),
            h('tbody', null, u.days.map((d) => h('tr', null, h('td', { class: 'mono' }, d.date), h('td', { class: 'num' }, num(d.calls)), h('td', { class: 'num' }, num(d.input)), h('td', { class: 'num' }, num(d.output)), h('td', { class: 'num' }, num(d.total)), h('td', { class: 'num' }, d.calls ? usd(d.cost) : '–'), h('td', { class: 'num' }, num(d.mockCalls)))))))
        : h('p', { class: 'muted small' }, '아직 기록된 AI 호출이 없어요.')),
      h('h2', { style: 'margin:22px 0 8px' }, '강의자료별 누적'),
      h('div', { class: 'card' },
        h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
          h('thead', null, h('tr', null, h('th', null, '강의자료'), h('th', { class: 'num' }, '참여'), h('th', { class: 'num' }, '질문'), h('th', { class: 'num' }, '묶음'), h('th', { class: 'num' }, 'AI 호출'), h('th', { class: 'num' }, '토큰'), h('th', { class: 'num' }, '질문당 토큰'))),
          h('tbody', null, u.lectures.map((l) => h('tr', null,
            h('td', null, l.course + ' · ' + l.title, ' ', h('span', { class: 'mono tiny muted' }, l.code)),
            h('td', { class: 'num' }, num(l.joined)), h('td', { class: 'num' }, num(l.questions)), h('td', { class: 'num' }, num(l.clusters)), h('td', { class: 'num' }, num(l.aiCalls)),
            h('td', { class: 'num' }, num(l.tokens) + (l.estimated ? ' *' : '')),
            h('td', { class: 'num' }, l.questions ? num(l.tokens / l.questions) : '–')))))),
        h('p', { class: 'tiny muted', style: 'margin-top:8px' }, '* 모의 엔진의 추정 토큰이 섞인 값이에요. 질문당 토큰이 작을수록 비슷한 질문을 묶어 답을 재사용한 효과가 큰 거예요.')),
    ];
  }

  async function loadUsage() {
    try {
      A.usage = await adminApi('/api/admin/usage');
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  // ───────────────────────── 첫 화면 소개 영상 ─────────────────────────

  // 첫 화면의 "Class Helper란?" 이 여는 소개 영상
  async function uploadVideo(file) {
    const v = A.video;
    if (!v || A.videoBusy) return;
    if (!file) return toast('올릴 mp4 파일을 먼저 골라 주세요.', 'error');
    if (file.size > v.limitMb * 1024 * 1024) return toast('파일이 너무 커요. ' + v.limitMb + 'MB 까지 올릴 수 있어요.', 'error');
    A.videoBusy = true;
    render();
    try {
      A.video = await adminApi('/api/admin/video', { method: 'PUT', raw: file });
      toast(A.video.kept === false ? '영상을 바꿨지만 DB 에 저장하지 못했어요. 다시 배포하면 기본 영상으로 돌아가요.' : '소개 영상을 바꿨어요.', A.video.kept === false ? 'error' : undefined);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      A.videoBusy = false;
      render();
    }
  }

  async function resetVideo() {
    if (A.videoBusy || !window.confirm('올린 영상을 지우고 기본 영상으로 되돌릴까요?')) return;
    A.videoBusy = true;
    render();
    try {
      A.video = await adminApi('/api/admin/video', { method: 'DELETE' });
      toast('기본 영상으로 되돌렸어요.');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      A.videoBusy = false;
      render();
    }
  }

  function videoSection() {
    const v = A.video;
    if (!v) return [];
    const input = h('input', { type: 'file', accept: 'video/mp4,.mp4', class: 'input', style: 'max-width:340px', 'aria-label': '소개 영상 파일 (mp4)', disabled: A.videoBusy });
    return [
      h('h2', { style: 'margin:22px 0 8px' }, '첫 화면 소개 영상'),
      h('div', { class: 'card' },
        h('p', { class: 'small' }, A.videoBusy ? '처리하는 중이에요…'
          : v.custom ? '올린 영상을 쓰고 있어요 · ' + (v.bytes / 1048576).toFixed(1) + 'MB · ' + timeText(v.at)
            : '기본 영상을 쓰고 있어요.'),
        h('div', { class: 'row wrap', style: 'gap:8px;margin-top:10px' },
          input,
          h('button', { type: 'button', class: 'btn primary sm', disabled: A.videoBusy, onclick: () => uploadVideo(input.files[0]) }, '올리기'),
          h('a', { class: 'btn sm', href: v.url, onclick: (e) => { e.preventDefault(); videoModal('첫 화면 소개 영상', v.url + '?' + Date.now()); } }, '지금 영상 보기'),
          v.custom ? h('button', { type: 'button', class: 'btn sm', disabled: A.videoBusy, onclick: resetVideo }, '기본 영상으로 되돌리기') : null),
        v.custom && v.storage !== 'db' ? h('p', { class: 'notice-bar warn', style: 'margin-top:10px' }, '지금은 서버의 파일에만 저장돼요. 다시 배포해서 파일이 지워지면 기본 영상으로 돌아가요.') : null,
        h('p', { class: 'tiny muted', style: 'margin-top:10px' }, '첫 화면 로그인 카드의 "Class Helper란?" 을 누르면 이 영상이 열려요. mp4 파일을 ' + v.limitMb + 'MB 까지 올릴 수 있어요. 로그인하지 않은 사람도 볼 수 있으니 실제 학생 정보나 비밀번호가 보이는 영상은 올리지 마세요.')),
    ];
  }

  function uiSection() {
    return videoSection();
  }

  async function loadUi() {
    try {
      A.video = await adminApi('/api/admin/video');
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  // ───────────────────────── 화면 틀 ─────────────────────────

  const TABS = [['questions', '질문·작성자 확인'], ['accounts', '계정'], ['usage', '토큰 사용량'], ['ui', '소개 영상'], ['logs', '동작 기록']];

  function questionsSection() {
    // 왼쪽에서 교수를 고르고(검색 가능), 오른쪽에서 자료를 검색해 고른다. 교수를 고르지 않으면 모든 교수의 자료에서 찾는다.
    const tight = (t) => String(t || '').replace(/\s+/g, '').toLowerCase();
    const count = (list) => list.reduce((n, l) => n + l.questions, 0);
    const pick = (code) => { if (code === A.code) return; A.code = code; A.data = null; render(); loadQuestions(); };
    const visibleLectures = () => {
      const q = tight(A.lecQuery);
      return A.professors
        .filter((p) => !A.owner || p.owner === A.owner)
        .flatMap((p) => p.lectures.map((l) => ({ l, prof: p })))
        .filter((x) => (!A.onlyAsked || x.l.questions > 0) && (!q || tight(courseLine(x.l) + lectureLine(x.l) + x.prof.name).includes(q)))
        .sort((a, b) => b.l.questions - a.l.questions);
    };
    const profList = h('div', { class: 'pick-list', role: 'listbox', 'aria-label': '교수 목록' });
    const lecList = h('div', { class: 'pick-list', role: 'listbox', 'aria-label': '자료 목록' });
    const profRow = (owner, name, lectures) => h('button', {
      class: 'pick-row' + (A.owner === owner ? ' on' : ''), type: 'button', role: 'option', 'aria-selected': A.owner === owner ? 'true' : 'false',
      onclick: () => {
        A.owner = owner;
        const list = visibleLectures();
        if (!list.some((x) => x.l.code === A.code) && list.length) { A.code = list[0].l.code; A.data = null; render(); loadQuestions(); } else render();
      },
    }, h('span', { class: 'n' }, name), h('span', { class: 'c' }, '자료 ' + lectures.length + ' · 질문 ' + count(lectures)));
    const fillProfs = () => {
      const q = tight(A.profQuery);
      const list = A.professors.filter((p) => !q || tight(p.name).includes(q));
      clear(profList,
        q ? null : profRow('', '전체 교수', A.lectures),
        list.map((p) => profRow(p.owner, p.name, p.lectures)),
        q && !list.length ? h('p', { class: 'tiny muted', style: 'padding:8px' }, '찾는 교수가 없어요.') : null);
    };
    const fillLectures = () => {
      const list = visibleLectures();
      clear(lecList,
        list.map((x) => h('button', {
          class: 'pick-row' + (x.l.code === A.code ? ' on' : '') + (x.l.questions ? '' : ' none'), type: 'button', role: 'option', 'aria-selected': x.l.code === A.code ? 'true' : 'false',
          onclick: () => pick(x.l.code),
        }, h('span', { class: 'n' }, A.owner ? null : h('span', { class: 'who' }, x.prof.name + ' · '), courseLine(x.l) + ' · ' + lectureLine(x.l)), h('span', { class: 'c' }, x.l.questions ? '질문 ' + x.l.questions + '건' : '질문 없음'))),
        list.length ? null : h('p', { class: 'tiny muted', style: 'padding:8px' }, A.onlyAsked && !A.lecQuery ? '질문이 있는 자료가 없어요. "질문 있는 자료만"을 끄면 모든 자료가 보여요.' : '찾는 자료가 없어요.'));
    };
    const search = (label, placeholder, key, refill) => {
      const input = h('input', { class: 'input', type: 'search', placeholder, 'aria-label': label, autocomplete: 'off' });
      input.value = A[key] || '';
      input.addEventListener('input', () => { A[key] = input.value; refill(); });
      return input;
    };
    const asked = h('input', { type: 'checkbox' });
    asked.checked = A.onlyAsked;
    asked.addEventListener('change', () => { A.onlyAsked = asked.checked; fillLectures(); });
    fillProfs();
    fillLectures();
    const picker = h('div', { class: 'pick-grid' },
      h('div', { class: 'pick-col' },
        h('div', { class: 'pick-head' }, '교수'),
        search('교수 검색', '교수 이름·아이디로 찾기', 'profQuery', fillProfs),
        profList),
      h('div', { class: 'pick-col' },
        h('div', { class: 'pick-head' }, '자료', h('label', { class: 'pick-check' }, asked, '질문 있는 자료만')),
        search('자료 검색', '과목·자료 이름으로 찾기', 'lecQuery', fillLectures),
        lecList));
    const current = A.lectures.find((l) => l.code === A.code);
    const d = A.data;
    return [
      h('p', { class: 'notice-bar warn', style: 'margin-bottom:14px' }, '작성자 확인은 욕설·비방 같은 부적절한 질문을 처리할 때만 사용해요. 목록에는 닉네임만 보이고, 학번과 이름은 질문 하나씩 사유를 적어야 볼 수 있어요. 모든 확인은 아래 열람 기록에 남아요.'),
      picker,
      h('div', { class: 'row wrap', style: 'margin-bottom:12px' },
        current ? h('b', null, courseLine(current) + ' · ' + lectureLine(current)) : h('span', { class: 'muted small' }, '자료를 골라 주세요.'),
        d ? statusPill(d.session.status) : null,
        d ? h('span', { class: 'small muted' }, '참여 ' + d.joined + '명') : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', onclick: () => { loadQuestions(); loadAudit(); } }, icon('refresh', 15), '새로 고침')),
      h('h2', { style: 'margin-bottom:8px' }, '질문 목록'),
      !A.code ? h('div', { class: 'card empty' }, h('b', null, '고른 자료가 없어요'), '위 목록에서 자료를 고르면 질문이 여기에 나타나요.')
        : !d ? h('p', { class: 'muted' }, '불러오는 중…')
        : d.clusters.length ? d.clusters.map(clusterCard)
        : h('div', { class: 'card empty' }, h('b', null, '아직 질문이 없어요'), '학생이 질문하면 여기에 최근 순으로 나타나요.'),
      h('h2', { style: 'margin:22px 0 8px' }, '열람 기록'),
      h('div', { class: 'card' },
        A.audit.length
          ? h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
              h('thead', null, h('tr', null, h('th', null, '확인한 시각'), h('th', null, '강의'), h('th', null, '질문'), h('th', null, '닉네임'), h('th', null, '사유'))),
              h('tbody', null, A.audit.map((a) => h('tr', null,
                h('td', { style: 'white-space:nowrap' }, timeText(a.at)),
                h('td', null, a.lectureTitle + ' (' + a.lectureCode + ')'),
                h('td', null, a.question),
                h('td', { style: 'white-space:nowrap' }, a.nickname),
                h('td', null, a.reason))))))
          : h('p', { class: 'muted small' }, '아직 작성자를 확인한 기록이 없어요.')),
    ];
  }

  function openTab(id) {
    A.tab = id;
    sessionStorage.setItem('ch_admin_tab', id);
    render();
    if (id === 'accounts') loadAccounts();
    else if (id === 'usage') loadUsage();
    else if (id === 'ui') loadUi();
    else if (id === 'logs') loadLogs();
  }

  function render() {
    if (!TABS.some(([id]) => id === A.tab)) A.tab = 'questions';
    clear(topActions,
      h('button', { class: 'btn sm', onclick: logout }, '로그아웃'));
    clear(root,
      h('div', { class: 'seg', role: 'tablist', 'aria-label': '관리자 메뉴', style: 'margin-bottom:16px' }, TABS.map(([id, label]) => h('button', {
        type: 'button', role: 'tab', class: A.tab === id ? 'on' : '', 'aria-selected': A.tab === id ? 'true' : 'false', onclick: () => openTab(id),
      }, label))),
      A.tab === 'accounts' ? accountsSection()
        : A.tab === 'usage' ? usageSection()
          : A.tab === 'ui' ? uiSection()
          : A.tab === 'logs' ? [h('h2', { style: 'margin-bottom:8px' }, '동작 기록'), logSection()]
            : questionsSection());
  }

  async function loadQuestions() {
    if (!A.code) return;
    try {
      A.data = await adminApi('/api/admin/lectures/' + A.code + '/questions');
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  async function loadAudit() {
    try {
      A.audit = (await adminApi('/api/admin/audit')).audit;
      render();
    } catch (err) {
      if (A.token) toast(err.message, 'error');
    }
  }

  async function logout() {
    try {
      await adminApi('/api/admin/logout', { method: 'POST', body: {} });
    } catch (e) {
      // 이미 만료된 경우에도 화면은 로그인으로 돌린다
    }
    setToken('');
    renderLogin();
  }

  async function start() {
    if (!A.token) return renderLogin();
    try {
      A.audit = (await adminApi('/api/admin/audit')).audit; // 토큰이 유효한지도 함께 확인된다
      A.professors = (await adminApi('/api/admin/lectures')).professors;
      A.lectures = A.professors.flatMap((p) => p.lectures);
      if (A.owner && !A.professors.some((p) => p.owner === A.owner)) A.owner = '';
      if (!A.lectures.some((l) => l.code === A.code)) {
        // 처음에는 질문이 가장 많은 자료를 연다
        const first = A.lectures.slice().sort((a, b) => b.questions - a.questions)[0];
        A.code = first ? first.code : '';
        if (first && !first.questions) A.onlyAsked = false; // 질문이 하나도 없으면 모든 자료를 보여 준다
      }
      render();
      if (A.tab === 'accounts') loadAccounts();
      else if (A.tab === 'usage') loadUsage();
      else if (A.tab === 'ui') loadUi();
      else if (A.tab === 'logs') loadLogs();
      await loadQuestions();
    } catch (err) {
      if (A.token) clear(root, h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  start();
})();
