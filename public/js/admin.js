/* 관리자 모드: 익명 질문의 작성자를 건별로 확인한다. 확인할 때마다 사유를 적고 기록이 남는다. */
(function () {
  'use strict';
  const { h, clear, icon, toast, courseLine, lectureLine, statusPill, modal } = CH;

  const root = document.getElementById('root');
  const topActions = document.getElementById('top-actions');
  const TOKEN_KEY = 'ch_admin_token'; // 탭을 닫으면 사라지는 sessionStorage 에만 둔다

  const A = {
    token: sessionStorage.getItem(TOKEN_KEY) || '',
    lectures: [],
    code: '',
    data: null, // 선택한 강의의 질문 목록
    audit: [],
    openMembers: new Set(), // 참여 학생 목록을 펼친 질문
  };

  /** 관리자 API 호출. 로그인이 풀렸으면 로그인 화면으로 돌아간다. */
  async function adminApi(path, options) {
    const init = { method: (options && options.method) || 'GET', headers: { 'X-Admin-Token': A.token } };
    if (options && options.body !== undefined) {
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
                h('tr', null, h('th', null, '닉네임'), h('td', null, who.nickname)))),
            who.simulated ? h('p', { class: 'notice-bar info', style: 'margin-top:10px' }, '시연용 가상 학생이에요. 실제 학생 정보가 아니에요.') : null,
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
        h('span', { class: 'count' }, icon('users', 13), c.members.length + '명')),
      h('div', { style: 'margin-top:8px' },
        memberRow(c, c.members[0], true),
        others.length
          ? h('button', { class: 'btn ghost sm', style: 'margin-top:4px', 'aria-expanded': open ? 'true' : 'false', onclick: () => { if (open) A.openMembers.delete(c.id); else A.openMembers.add(c.id); render(); } },
              open ? '같은 묶음의 학생 접기' : '같은 묶음의 학생 ' + others.length + '명 보기')
          : null,
        open ? others.map((m) => memberRow(c, m, false)) : null));
  }

  function render() {
    clear(topActions, h('button', { class: 'btn sm', onclick: logout }, '로그아웃'));
    const select = h('select', { class: 'input', style: 'max-width:420px', 'aria-label': '강의 선택', onchange: (e) => { A.code = e.target.value; A.data = null; render(); loadQuestions(); } },
      A.lectures.map((l) => {
        const o = h('option', { value: l.code }, courseLine(l) + ' · ' + lectureLine(l) + ' (질문 ' + l.questions + '건)');
        if (l.code === A.code) o.selected = true;
        return o;
      }));
    const d = A.data;
    clear(root,
      h('p', { class: 'notice-bar warn', style: 'margin-bottom:14px' }, '작성자 확인은 욕설·비방 같은 부적절한 질문을 처리할 때만 사용해요. 목록에는 닉네임만 보이고, 학번과 이름은 질문 하나씩 사유를 적어야 볼 수 있어요. 모든 확인은 아래 열람 기록에 남아요.'),
      h('div', { class: 'row wrap', style: 'margin-bottom:12px' },
        select,
        d ? statusPill(d.session.status) : null,
        d ? h('span', { class: 'small muted' }, '입장 ' + d.joined + '명') : null,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', onclick: () => { loadQuestions(); loadAudit(); } }, icon('refresh', 15), '새로 고침')),
      h('h2', { style: 'margin-bottom:8px' }, '질문 목록'),
      !d ? h('p', { class: 'muted' }, '불러오는 중…')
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
          : h('p', { class: 'muted small' }, '아직 작성자를 확인한 기록이 없어요.')));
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
      A.lectures = (await CH.api('/api/lectures')).lectures;
      if (!A.lectures.some((l) => l.code === A.code)) A.code = A.lectures.length ? A.lectures[0].code : '';
      render();
      await loadQuestions();
    } catch (err) {
      if (A.token) clear(root, h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  start();
})();
