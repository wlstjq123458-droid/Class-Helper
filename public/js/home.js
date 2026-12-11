/* 첫 화면: 학생용 / 교수용을 고르고 로그인한다. 아이디·비밀번호는 서버로만 보내고 이 화면에는 저장하지 않는다. */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine } = CH;

  const panel = document.getElementById('panel');
  const tabs = [...document.querySelectorAll('.home-tabs button')];
  const params = new URLSearchParams(location.search);

  // 로그인한 뒤 돌아갈 곳. 우리 화면의 주소 꼴만 받는다 (다른 사이트로 보내는 주소가 들어와도 따르지 않는다)
  const NEXT_OK = {
    student: /^\/j\/[A-Za-z0-9]{4,8}\/?(\?u=[A-Za-z0-9]{1,20})?$/,
    professor: /^\/p(\/[A-Za-z0-9]{4,8}(\/edit)?)?\/?$/,
  };
  const wanted = params.get('next') || '';
  const nextFor = (role) => (NEXT_OK[role].test(wanted) ? wanted : null);

  // 첫 화면은 열 때마다 처음 모습에서 시작한다: 학생용 탭, 로그인 칸. (마지막에 보던 탭을 이어 가지 않는다)
  // 로그인이 필요한 화면에서 넘어온 경우에만 주소의 role 값으로 그 탭을 먼저 보여 준다.
  // 남아 있는 로그인을 끊지는 않는다. 첫 화면을 열 때마다 로그아웃하면, 다른 탭에서 쓰고 있던 교수 화면이
  // 갑자기 로그인 화면으로 튕긴다. (교수 화면의 ← 를 누르거나, 다른 탭에서 학생으로 로그인하려고 첫 화면을 여는 경우)
  let role = ['student', 'professor'].includes(params.get('role')) ? params.get('role') : 'student';
  try { localStorage.removeItem('ch_role'); } catch (e) { /* 예전 버전이 남긴 값 정리 */ }
  let info = null;
  // 이 화면을 연 뒤에 여기서 로그인(또는 게스트 입장)한 역할. 그 전에는 로그인이 남아 있어도 로그인 칸을 보여 준다.
  const entered = { student: false, professor: false };

  // 서버가 계정 정보를 주지 않으면(예전 서버) 로그인이 꺼진 것으로 본다
  const account = (r) => (info && info[r]) || { loginEnabled: false, loggedIn: false };
  const needsLogin = (r) => account(r).loginEnabled && !(account(r).loggedIn && entered[r]);

  function loginForm(r) {
    const student = r === 'student';
    const id = h('input', { class: 'input', name: 'id', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false', maxlength: '40', inputmode: student ? 'numeric' : null, placeholder: student ? '학번' : '교수 아이디', required: true });
    const password = h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', maxlength: '100', placeholder: '비밀번호', required: true });
    // #20 비밀번호 보기: 휴대폰에서 잘못 친 글자를 확인할 수 있게
    const pwToggle = h('button', {
      class: 'pw-toggle', type: 'button', 'aria-label': '비밀번호 보기', 'aria-pressed': 'false',
      onclick: () => {
        const show = password.type === 'password';
        password.type = show ? 'text' : 'password';
        pwToggle.textContent = show ? '숨기기' : '보기';
        pwToggle.setAttribute('aria-pressed', String(show));
        pwToggle.setAttribute('aria-label', show ? '비밀번호 숨기기' : '비밀번호 보기');
      },
    }, '보기');
    const error = h('p', { class: 'small', style: 'color:var(--danger);min-height:1.2em', role: 'alert' });
    const button = h('button', { class: 'btn primary block', type: 'submit' }, student ? '학생으로 로그인' : '교수로 로그인');
    const form = h('form', { class: 'home-form', novalidate: true },
      h('label', { class: 'field' }, h('span', null, student ? '아이디 (학번)' : '아이디'), id),
      h('div', { class: 'field' }, h('label', { for: 'home-pw', style: 'font-size:13px;font-weight:700' }, '비밀번호'), h('div', { class: 'pw-wrap' }, password, pwToggle)),
      error,
      button);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!id.value.trim() || !password.value) {
        error.textContent = '아이디와 비밀번호를 입력해 주세요.';
        return;
      }
      button.disabled = true;
      error.textContent = '';
      try {
        await api('/api/' + r + '/login', { method: 'POST', body: { id: id.value.trim(), password: password.value } });
        await afterLogin(r);
      } catch (err) {
        error.textContent = err.message;
        password.value = '';
        password.focus();
        button.disabled = false;
      }
    });
    password.id = 'home-pw';
    const resume = resumeBanner(r);
    if (!resume) setTimeout(() => id.focus(), 0);
    return [
      resume,
      h('p', { class: 'muted small home-note' }, student
        ? 'QR·입장 코드로 입장 · 질문은 닉네임으로 익명'
        : '강의·자료 관리 · 수업 화면 열기'),
      form,
      guestEntry(r),
    ];
  }

  /**
   * #21 로그인이 아직 남아 있을 때: 로그인 칸 위에 눈에 띄게 "이어서 하기"를 둔다.
   * (공용 시연 계정이라 로그인 칸은 그대로 보여 주되, 이미 들어와 있는 사람이 다시 로그인하지 않아도 되게)
   */
  function resumeBanner(r) {
    if (!account(r).loggedIn) return null;
    const go = () => {
      entered[r] = true;
      const next = nextFor(r) || (r === 'student' ? null : '/p');
      if (next) location.href = next;
      else render();
    };
    return h('div', { class: 'home-resume' },
      h('span', null, account(r).guest ? '게스트로 들어와 있어요' : '이미 로그인되어 있어요'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: go }, r === 'student' ? '이어서 입장하기' : '교수 화면으로 돌아가기'));
  }

  /**
   * #10 최근에 들어간 수업. 서버가 로그인한 계정(게스트·로그인 없는 서버는 이 기기)이 입장했던 강의만 내려 준다.
   * 브라우저에 적어 두면 같은 브라우저로 로그인한 다른 계정에도 보이므로 적어 두지 않는다.
   */
  async function recentLectures() {
    try { localStorage.removeItem('ch_recent'); } catch (e) { /* 예전 버전이 브라우저에 남긴 목록 정리 */ }
    let device = '';
    try { device = sessionStorage.getItem('ch_device') || localStorage.getItem('ch_device') || ''; } catch (e) { /* 저장소를 못 쓰는 브라우저 */ }
    try {
      const { lectures } = await api('/api/student/recent' + (device ? '?deviceId=' + encodeURIComponent(device) : ''));
      return (Array.isArray(lectures) ? lectures : []).filter((x) => x && /^[A-Z0-9]{4,8}$/.test(x.code)).slice(0, 4);
    } catch (e) {
      return [];
    }
  }

  /** 로그인(또는 게스트 입장)에 성공한 뒤: 가려던 화면이 있으면 그곳으로, 학생은 입장 코드를 넣는 화면으로 */
  async function afterLogin(r) {
    entered[r] = true;
    const next = nextFor(r) || (r === 'student' ? null : '/p');
    if (next) {
      location.href = next;
      return;
    }
    await load(); // 학생: 방금 한 로그인을 유지한 채 입장 코드를 넣는 화면으로
  }

  /** 아이디·비밀번호 없이 둘러보는 게스트 입장. 서버에서 게스트 로그인이 켜져 있을 때만 보인다. */
  function guestEntry(r) {
    if (!account(r).guestEnabled) return null;
    const student = r === 'student';
    const button = h('button', { class: 'btn block', type: 'button', style: 'min-height:44px' }, icon('users', 16), student ? '게스트로 학생 화면 둘러보기' : '게스트로 교수 화면 둘러보기');
    // 버튼을 누르면 이름을 적는 칸이 나오고, 이름을 적어야 들어간다
    const name = h('input', { class: 'input', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: '이름 (한글·영문·숫자 2~20자)', 'aria-label': '게스트 이름' });
    const enter = h('button', { class: 'btn primary', type: 'submit', style: 'min-height:44px;flex:none' }, '들어가기');
    const nameForm = h('form', { class: 'home-guest-name', hidden: true, style: 'display:none;gap:8px;margin-top:8px' }, name, enter);
    button.addEventListener('click', () => {
      nameForm.hidden = false;
      nameForm.style.display = 'flex';
      button.setAttribute('aria-expanded', 'true');
      name.focus();
    });
    nameForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const typed = name.value.replace(/\s+/g, ' ').trim();
      if (!/^[가-힣a-zA-Z0-9 ]{2,20}$/.test(typed)) {
        toast('이름을 한글·영문·숫자 2~20자로 적어 주세요.', 'error');
        name.focus();
        return;
      }
      enter.disabled = true;
      try {
        await api('/api/' + r + '/guest', { method: 'POST', body: { name: typed } });
        await afterLogin(r);
      } catch (err) {
        toast(err.message, 'error');
        enter.disabled = false;
      }
    });
    return h('div', { class: 'home-guest' },
      h('div', { class: 'home-or' }, h('span', null, '또는')),
      button,
      nameForm,
      h('p', { class: 'muted tiny', style: 'margin-top:8px' }, student
        ? '계정 없이 들어가요. 질문은 다른 학생과 똑같이 임시 닉네임으로 올라가요.'
        : '계정 없이 들어가요. 게스트가 만든 강의만 다룰 수 있어요.'),
      h('p', { class: 'muted tiny', style: 'margin-top:4px' }, '게스트로 들어오면 적은 이름과 접속 주소(IP)와 시간이 기록돼요.'));
  }

  const logoutLink = (r) => (account(r).loginEnabled ? h('button', {
    class: 'home-logout',
    onclick: async () => {
      // 누른 역할만 로그아웃한다 (다른 역할의 로그인은 그대로 둔다)
      await api('/api/' + r + '/logout', { method: 'POST', body: {} }).catch(() => null);
      entered[r] = false;
      load();
    },
  }, '로그아웃') : null);

  /** 학생: 입장 코드를 넣거나, 지금 수업 중인 강의를 골라 들어간다 */
  async function studentHome() {
    const input = h('input', { class: 'input mono', maxlength: '8', autocomplete: 'off', 'aria-label': '입장 코드', placeholder: '입장 코드', style: 'text-transform:uppercase;flex:1' });
    const form = h('form', { class: 'row' }, input, h('button', { class: 'btn primary', type: 'submit' }, '입장'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = input.value.trim().toUpperCase();
      if (/^[A-Z0-9]{4,8}$/.test(code)) location.href = '/j/' + code;
      else toast('입장 코드는 영문과 숫자 4~8자예요', 'error');
    });
    const live = h('div', { class: 'home-live' });
    const recent = h('div');
    clear(panel,
      h('p', { class: 'muted small home-note' }, (account('student').guest ? '게스트로 들어와 있어요. ' : '') + '교수님 화면의 QR 코드를 찍거나, 화면에 보이는 입장 코드를 넣어 주세요.'),
      form,
      live,
      recent,
      logoutLink('student'));
    setTimeout(() => input.focus(), 0);
    recentLectures().then((list) => {
      if (!list.length) return;
      clear(recent,
        h('div', { class: 'section-label', style: 'margin:16px 0 6px' }, '최근 들어간 수업 · 복습노트 보기'),
        list.map((x) => h('a', { class: 'home-lecture', href: '/j/' + x.code },
          h('span', { class: 't' }, [courseLine(x), lectureLine(x)].filter(Boolean).join(' · ') || x.code),
          icon('right', 16))));
    });
    try {
      const { lectures } = await api('/api/lectures');
      const seen = new Set();
      const now = lectures.filter((l) => l.status === 'live' && !seen.has(l.joinCode) && seen.add(l.joinCode));
      clear(live,
        h('div', { class: 'section-label', style: 'margin:16px 0 6px' }, '지금 수업 중인 강의'),
        now.length
          ? now.map((l) => h('a', { class: 'home-lecture', href: '/j/' + l.joinCode },
              h('span', { class: 'pill live' }, '수업 중'),
              h('span', { class: 't' }, courseLine(l) + ' · ' + lectureLine(l)),
              icon('right', 16)))
          : h('p', { class: 'muted small' }, '지금은 수업 중인 강의가 없어요. 교수님이 수업을 시작하면 여기에 나타나요.'));
    } catch (err) {
      // 목록은 보조 기능이라 실패해도 입장 코드로 들어갈 수 있다
    }
  }

  function professorHome() {
    // 교수 계정이 없는 서버: 서버를 켠 PC 에서만 교수 화면이 열린다. 다른 곳(배포한 주소 등)에서는 이유를 알려 준다.
    if (!account('professor').loginEnabled && !account('professor').open) {
      clear(panel,
        h('p', { class: 'notice-bar warn', style: 'margin-top:16px' }, '교수 계정이 아직 설정되지 않았어요.'),
        h('p', { class: 'muted small', style: 'margin-top:10px' }, '서버의 환경 변수에 PROFESSOR_ID 와 PROFESSOR_PASSWORD 를 넣고 다시 켜면 여기에 로그인 칸이 나와요. 그 전까지 교수 화면은 서버를 켠 컴퓨터에서만 열려요.'));
      return;
    }
    clear(panel,
      h('p', { class: 'muted small home-note' }, account('professor').guest ? '게스트로 들어와 있어요.' : account('professor').loginEnabled ? '교수로 로그인되어 있어요.' : '지금은 교수 화면이 로그인 없이 열려요.'),
      h('a', { class: 'btn primary block', href: '/p', style: 'min-height:46px;font-size:15px' }, icon('screen', 17), '교수 화면 열기'),
      logoutLink('professor'));
  }

  function render() {
    tabs.forEach((b) => {
      const on = b.dataset.role === role;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (!info) return;
    if (needsLogin(role)) clear(panel, loginForm(role));
    else if (role === 'student') studentHome();
    else professorHome();
  }

  /** 화면에 필요한 정보를 읽어 그린다 */
  async function load() {
    try {
      info = await api('/api/info');
      render();
    } catch (err) {
      clear(panel, h('p', { class: 'notice-bar error', style: 'margin-top:16px' }, err.message));
    }
  }

  tabs.forEach((b) => b.addEventListener('click', () => {
    role = b.dataset.role;
    render();
  }));

  // "Class Helper란?": 다른 탭으로 넘어가지 않고 이 화면 위의 창에서 소개 영상을 튼다
  const about = document.querySelector('.home-about a');
  if (about) {
    about.addEventListener('click', (e) => {
      e.preventDefault();
      CH.videoModal('Class Helper란?', about.getAttribute('href'));
    });
  }

  render();
  load();
  // 뒤로 가기로 돌아왔을 때도(브라우저가 예전 화면을 그대로 되살리는 경우) 로그인 칸부터 다시 보여 준다
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    entered.student = false;
    entered.professor = false;
    load();
  });
})();
