/* 체험모드(Easy): 게스트 교수·게스트 학생으로 들어가 샘플 강의의 수업을 열고, 두 화면을 한 창에 나란히 보여 준다.
   게스트 로그인의 규칙(이름을 적어야 들어감, 접속 기록 안내, 자기가 만든 강의만 다룸)을 그대로 따른다. */
(function () {
  'use strict';
  const { h, clear, icon, api, toast } = CH;
  const root = document.getElementById('try');

  const STEPS = [
    { title: '학생으로 입장하기', text: '오른쪽 휴대폰이 학생 화면이에요. 입장 버튼이 보이면 눌러 수업에 들어가세요. 실제 수업에서는 교수 화면의 QR 코드를 휴대폰으로 찍어 들어옵니다.' },
    { title: '익명으로 질문하기', text: '학생 화면 아래 칸에 질문을 적어 보내 보세요. 예) "연결 리스트는 배열과 무엇이 다른가요?" AI가 강의자료를 근거로 답하고, 질문은 닉네임으로만 올라가요.' },
    { title: '비슷한 질문 묶기', text: '"학생 40명 질문 보내기"를 누르면 가상 학생 40명이 질문해요. 왼쪽 교수 화면에서 "여러 명이 몰라요"를 눌러 비슷한 질문이 하나로 묶인 것을 확인하세요.', action: 'simulate' },
    { title: '객관식 문제 내기', text: '교수 화면의 "문제 내기"로 문제를 내고, 학생 화면에서 답을 골라 보세요. 교수 화면에는 보기별 인원만 보여요.' },
    { title: '수업 끝내기', text: '교수 화면 오른쪽 위 "수업 종료"를 누르세요. 교수 화면에는 리포트가, 학생 화면에는 복습노트가 만들어져요.' },
    { title: '체험 끝', text: '여기까지가 한 번의 수업이에요. 더 눌러 보셔도 되고, "체험 끝내기"로 첫 화면에 돌아갈 수 있어요.' },
  ];

  const T = { info: null, lecture: null, pass: null, step: 0, view: 'prof', busy: false };

  function fail(message) {
    clear(root, h('div', { class: 'try-start' },
      h('h1', null, '체험모드를 열 수 없어요'),
      h('p', { class: 'notice-bar warn' }, message),
      h('a', { class: 'btn', href: '/' }, '첫 화면으로')));
  }

  /** 시작 화면: 게스트 이름을 한 번 적는다 (게스트 로그인과 같은 규칙) */
  function startScreen() {
    const guestBoth = T.info.professor.guest && T.info.student.guest;
    const name = h('input', { class: 'input', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: '이름 (한글·영문·숫자 2~20자)', 'aria-label': '게스트 이름' });
    const go = h('button', { class: 'btn primary block', type: 'submit', style: 'min-height:46px' }, icon('play', 16), '체험 시작');
    const other = (T.info.professor.loggedIn && !T.info.professor.guest) || (T.info.student.loggedIn && !T.info.student.guest);
    const form = h('form', { class: 'try-start' },
      h('h1', null, '체험모드 (Easy)'),
      h('p', { class: 'muted' }, '교수 화면과 학생 휴대폰 화면을 한 창에 나란히 띄워 드려요. 샘플 강의로 수업을 열어 두니, 위쪽 안내를 따라 눌러 보기만 하면 됩니다.'),
      guestBoth ? h('p', { class: 'small' }, '게스트로 들어와 있어요. 바로 시작할 수 있어요.') : name,
      other ? h('p', { class: 'notice-bar warn small' }, '이 브라우저에 계정 로그인이 남아 있어요. 체험을 시작하면 그 로그인이 게스트로 바뀝니다.') : null,
      go,
      h('p', { class: 'muted tiny' }, '미성숙한 행동을 막기 위해 적은 이름과 접속 주소(IP)와 시간이 기록돼요.'),
      h('a', { class: 'small', href: '/' }, '← 첫 화면으로'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const typed = name.value.replace(/\s+/g, ' ').trim();
      if (!guestBoth && !/^[가-힣a-zA-Z0-9 ]{2,20}$/.test(typed)) {
        toast('이름을 한글·영문·숫자 2~20자로 적어 주세요.', 'error');
        name.focus();
        return;
      }
      go.disabled = true;
      try {
        await prepare(guestBoth ? '' : typed);
        stage();
      } catch (err) {
        toast(err.message, 'error');
        go.disabled = false;
      }
    });
    clear(root, form);
    if (!guestBoth) setTimeout(() => name.focus(), 0);
  }

  /** 게스트 교수·학생으로 들어가고, 샘플 강의를 찾아(없으면 만들어) 수업을 시작한다 */
  async function prepare(name) {
    for (const role of ['professor', 'student']) {
      if (!T.info[role].guest) await api('/api/' + role + '/guest', { method: 'POST', body: { name } });
    }
    // 수업은 이 게스트의 샘플 강의로 연다 (없으면 만들고, 수업 중이 아니면 시작한다). 게스트로 새로 들어오면 공간이 새로 생겨 수업도 새로 열린다.
    const list = (await api('/api/courses')).courses || [];
    let course = list.find((c) => c.sample && c.files && c.files.length);
    if (!course) course = (await api('/api/sample-course', { method: 'POST', body: {} })).course;
    const file = course.files.find((f) => f.code === course.activeCode) || course.files[0];
    if (file.status !== 'live') await api('/api/lectures/' + file.code + '/session', { method: 'POST', body: { action: 'start' } });
    const pass = await CH.coursePass(course.code);
    if (!pass) throw new Error('수업을 시작하지 못했어요. 잠시 뒤 다시 눌러 주세요.');
    T.lecture = file.code;
    T.pass = pass;
    // 학생은 체험을 새로 시작할 때마다(이름을 새로 적을 때마다) 새 학생으로 들어간다.
    // 학생 화면이 이 브라우저의 예전 입장 기록을 이어 쓰지 않게 주소에 임의 값을 붙인다. 같은 창에서 이어 할 때만 그 값을 다시 쓴다.
    let saved = '';
    try { saved = sessionStorage.getItem('ch_try_u') || ''; } catch (e) { /* 저장소를 못 쓰는 브라우저 */ }
    T.u = !name && /^[a-z0-9]{8}$/.test(saved) ? saved : Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    try { sessionStorage.setItem('ch_try_u', T.u); } catch (e) { /* 위와 같음 */ }
  }

  async function simulate(button) {
    button.disabled = true;
    try {
      await api('/api/lectures/' + T.lecture + '/simulate', { method: 'POST', body: {} });
      toast('가상 학생 40명이 질문을 보내고 있어요.');
    } catch (err) {
      toast(err.message, 'error');
    }
    setTimeout(() => { button.disabled = false; }, 4000);
  }

  /** 위쪽 안내 띠 */
  function guideBar(bar) {
    const s = STEPS[T.step];
    const last = T.step === STEPS.length - 1;
    const act = s.action === 'simulate' ? h('button', { class: 'btn sm', type: 'button' }, icon('users', 16), '학생 40명 질문 보내기') : null;
    if (act) act.addEventListener('click', () => simulate(act));
    clear(bar,
      h('a', { class: 'try-logo', href: '/', title: '첫 화면으로' }, 'Class Helper', h('small', null, '체험모드')),
      h('div', { class: 'try-step', role: 'status' },
        h('span', { class: 'n' }, (T.step + 1) + ' / ' + STEPS.length),
        h('div', { class: 'tx' }, h('b', null, s.title), h('span', null, s.text))),
      act,
      h('button', { class: 'btn sm', type: 'button', disabled: T.step === 0, onclick: () => { T.step -= 1; guideBar(bar); } }, '이전'),
      last
        ? h('a', { class: 'btn primary sm', href: '/' }, '체험 끝내기')
        : h('button', { class: 'btn primary sm', type: 'button', onclick: () => { T.step += 1; guideBar(bar); } }, '다음'));
  }

  /** 두 화면을 나란히 띄운다. 좁은 화면에서는 한쪽씩 바꿔 가며 본다 */
  function stage() {
    const bar = h('header', { class: 'try-bar' });
    const prof = h('iframe', { title: '교수 화면', src: '/p/' + T.lecture });
    const stu = h('iframe', { title: '학생 휴대폰 화면', src: '/j/' + T.pass + '?u=' + T.u });
    const body = h('div', { class: 'try-body', 'data-view': T.view },
      h('section', { class: 'try-prof' }, h('div', { class: 'try-tag' }, '교수 화면 (PC)'), prof),
      h('section', { class: 'try-stu' }, h('div', { class: 'try-tag' }, '학생 화면 (휴대폰)'), h('div', { class: 'try-phone' }, stu)));
    const sw = h('div', { class: 'try-switch', role: 'group', 'aria-label': '볼 화면' },
      ['prof', 'stu'].map((v) => h('button', {
        class: 'btn sm' + (T.view === v ? ' on' : ''), type: 'button', 'data-v': v,
        onclick: () => {
          T.view = v;
          body.dataset.view = v;
          sw.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
        },
      }, v === 'prof' ? '교수 화면' : '학생 화면')));
    guideBar(bar);
    clear(root, bar, sw, body);
    document.body.classList.add('try-on');
  }

  (async () => {
    try {
      T.info = await api('/api/info');
    } catch (err) {
      fail(err.message);
      return;
    }
    if (!T.info.professor.guestEnabled || !T.info.student.guestEnabled) {
      fail('이 서버에서는 게스트 로그인이 꺼져 있어 체험모드를 쓸 수 없어요. 계정으로 로그인해 직접 체험해 주세요.');
      return;
    }
    startScreen();
  })();
})();
