/* 교수 화면 ②: 발표 모드 + 실시간 질문 + 수업 후 리포트 */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine, statusPill, openQrModal, qrSvg, baseUrls, modal } = CH;

  const code = (location.pathname.split('/')[2] || '').toUpperCase();
  const base = '/api/lectures/' + code;
  const $ = (id) => document.getElementById(id);
  const els = {
    top: $('top'), tabs: $('tabs'), present: $('present'), report: $('report'), stage: $('stage'),
    slideHost: $('slide-host'), overlays: $('overlays'), ctrl: $('ctrl'),
    panelHead: $('panel-head'), panelBody: $('panel-body'),
  };

  const P = {
    dash: null,
    slides: [],
    tab: 'present',
    openQ: null, // 펼친 질문
    filter: 'all', // 실시간 질문에 보일 범위: all(전체, 처음 값) | noanswer(AI가 답변 못한 질문) | confused(이해가 잘 안돼요) | many(여러 명이 몰라요)
    overlay: false, // QR·질문 수를 슬라이드 위에 겹쳐 보일지
    editing: null, // 답변을 고치고 있는 질문
    editText: '',
    busy: new Set(),
    sig: '',
    joinUrl: null, // QR 에 넣는 주소
    pdfDoc: null,
    shownSlide: 0, // 지금 무대에 그려진 슬라이드 번호
  };

  // 슬라이드 위 필기. 그린 내용은 이 브라우저에만 남고 학생 화면으로 가지 않는다.
  const sketch = CH.sketch({ stage: els.stage, storageKey: 'ch-sketch-' + code, onChange: () => { if (P.dash) render(); } });

  // ───────────────────────── 데이터 ─────────────────────────

  function applyDash(dash) {
    P.skew = (dash.now || Date.now()) - Date.now(); // 서버 시계와의 차이 (문제의 남은 시간 계산용)
    dash = Object.assign({}, dash, { now: 0 }); // 시각만 바뀐 것으로는 화면을 다시 그리지 않는다
    P.dash = dash;
    // QR 에는 이번 수업의 입장권이 들어간다. 수업을 시작할 때마다 바뀌고, 수업 중이 아니면 QR 이 없다.
    P.joinUrl = dash.pass ? (P.joinBase || location.origin) + '/j/' + dash.pass : null;
    const sig = JSON.stringify(dash);
    if (sig === P.sig) return;
    P.sig = sig;
    render();
    if (quizUi && quizUi.draw) quizUi.draw();
  }

  async function poll() {
    if (document.hidden) return;
    try {
      applyDash(await api(base + '/dashboard'));
    } catch (e) {
      // 다음 주기에 다시 시도
    }
  }

  async function act(key, request, okMessage) {
    if (P.busy.has(key)) return null;
    P.busy.add(key);
    render();
    try {
      const data = await request();
      if (data && data.session) applyDash(data);
      if (okMessage) toast(okMessage);
      return data;
    } catch (err) {
      toast(err.message, 'error');
      return null;
    } finally {
      P.busy.delete(key);
      render();
    }
  }

  const session = (action, extra, okMessage) =>
    act('session:' + action, () => api(base + '/session', { method: 'POST', body: Object.assign({ action }, extra) }), okMessage);

  function moveSlide(next) {
    P.dash.session.currentSlide = next; // 화면은 먼저 넘기고 서버에 알린다
    P.sig = '';
    render();
    api(base + '/session', { method: 'POST', body: { action: 'slide', slideNo: next } }).then(applyDash).catch((err) => toast(err.message, 'error'));
  }

  function goSlide(no) {
    const total = P.slides.length;
    const next = Math.min(Math.max(no, 1), total);
    if (!P.dash || next === P.dash.session.currentSlide) return;
    // 수업 시작을 누르지 않고 슬라이드를 넘기면 알려 준다 (시작 전에는 학생이 질문할 수 없다)
    if (P.dash.session.status === 'idle' && !P.previewOnly) {
      openStartReminder(next);
      return;
    }
    moveSlide(next);
  }

  function openStartReminder(next) {
    if (document.querySelector('.modal-back')) return; // 이미 떠 있으면 또 띄우지 않는다
    CH.modal('아직 수업을 시작하지 않았어요', (box, close) => {
      const startBtn = h('button', { class: 'btn primary', type: 'button' }, icon('play', 16), '수업 시작하고 넘기기');
      startBtn.addEventListener('click', async () => {
        startBtn.disabled = true;
        const data = await session('start', null, '수업을 시작했어요. 이제 학생들이 질문할 수 있어요.');
        close();
        if (data) moveSlide(next);
      });
      box.append(
        h('p', null, '수업 시작을 누르면 이번 수업의 QR 코드가 만들어지고, 그때부터 학생이 입장해서 질문할 수 있어요.'),
        h('p', { class: 'small muted', style: 'margin-top:6px' }, '수업 전에 자료를 미리 넘겨 보는 중이라면 시작하지 않고 넘길 수 있어요. 이 경우 이 알림은 화면을 새로 고칠 때까지 다시 뜨지 않아요.'),
        h('div', { class: 'row wrap', style: 'margin-top:14px' },
          startBtn,
          h('button', { class: 'btn', type: 'button', onclick: () => { P.previewOnly = true; close(); moveSlide(next); } }, '시작하지 않고 넘기기'),
          h('button', { class: 'btn ghost', type: 'button', onclick: close }, '취소')));
      setTimeout(() => startBtn.focus(), 0);
    });
  }

  // ───────────────────────── 발표 모드 ─────────────────────────

  function slideDom(slide) {
    if (!slide) return h('div', { class: 'slide' }, h('div', { class: 'slide-title' }, '슬라이드가 없어요'));
    const lines = slide.bullets && slide.bullets.length ? slide.bullets : (slide.text || '').split('\n').filter(Boolean);
    const cover = slide.no === 1 && lines.length <= 2;
    return h('div', { class: 'slide' + (cover ? ' cover' : '') },
      h('div', { class: 'slide-title' }, slide.title),
      lines.length ? h('ul', { class: 'slide-bullets' }, lines.map((l) => h('li', null, l))) : null,
      slide.code ? h('pre', { class: 'slide-code' }, slide.code) : null);
  }

  /**
   * 글로 된 슬라이드가 무대보다 길면 글자 크기(--fit)를 줄여 한 화면에 맞춘다.
   * 가장 작게 줄여도 넘치면 잘라 내지 않고 스크롤할 수 있게 한다.
   */
  function fitSlide() {
    const el = els.slideHost.querySelector('.slide');
    if (!el) return;
    let fit = 1;
    el.style.overflowY = 'hidden';
    el.style.setProperty('--fit', '1');
    while (el.scrollHeight > el.clientHeight + 1 && fit > 0.45) {
      fit -= 0.05;
      el.style.setProperty('--fit', fit.toFixed(2));
    }
    el.style.overflowY = el.scrollHeight > el.clientHeight + 1 ? 'auto' : 'hidden';
  }

  function showTextSlide(slide) {
    els.stage.style.removeProperty('--ratio');
    clear(els.slideHost, slideDom(slide));
    fitSlide();
    sketch.setSlide(P.shownSlide);
  }

  async function drawSlide(no) {
    if (P.shownSlide === no) return;
    P.shownSlide = no;
    const slide = P.slides.find((s) => s.no === no);
    if (!P.pdfDoc) {
      showTextSlide(slide);
      return;
    }
    try {
      const canvas = await CH.pdf.renderPage(P.pdfDoc, no);
      if (P.shownSlide !== no) return;
      // 무대 비율을 PDF 쪽 비율에 맞춘다 (4:3 자료가 16:9 무대에서 위아래가 잘리던 문제)
      const ratio = Math.min(Math.max(canvas.width / canvas.height, 1), 2.4);
      els.stage.style.setProperty('--ratio', String(ratio));
      clear(els.slideHost, h('div', { class: 'slide-pdf' }, canvas));
      sketch.setSlide(no);
    } catch (e) {
      if (P.shownSlide === no) showTextSlide(slide); // PDF 를 못 그리면 글로 대신 보여 준다
    }
  }

  function renderStage() {
    const d = P.dash;
    const no = d.session.currentSlide;
    drawSlide(no);

    const total = d.stats.questionEvents;
    const needs = d.clusters.filter((c) => c.needsProfessor).length;
    // #15 "몰림" 은 한 쪽에 질문이 확실히 모였을 때만: 3건 이상이면서 전체의 40% 이상
    const hot = d.hot && d.hot.questions >= 3 && d.hot.questions / Math.max(total, 1) >= 0.4 ? d.hot : null;
    const questionText = total > 0
      ? '질문 ' + total + '건' + (hot ? ' · p.' + hot.no + '에 몰림' : '') + (needs ? ' · 확인 필요 ' + needs : '')
      : '';

    // QR 과 질문 수를 슬라이드 위에 겹치면 내용을 가린다. 기본은 끄고, 필요할 때만 켠다 (전체 화면에서는 Q 키)
    const overlays = [];
    if (P.overlay) {
      if (P.joinUrl) {
        overlays.push(h('button', { class: 'ov ov-qr', title: 'QR 크게 보기', 'aria-label': 'QR 코드 크게 보기', onclick: () => openQrModal(d.lecture) },
          qrSvg(P.joinUrl), h('span', null, d.pass), h('span', { class: 'n' }, d.joined + '명 입장')));
      }
      if (questionText) overlays.push(h('div', { class: 'ov ov-badge' }, questionText));
    }
    clear(els.overlays, overlays);

    clear(els.ctrl,
      h('button', { class: 'btn', disabled: no <= 1, onclick: () => goSlide(no - 1) }, icon('left', 16), '이전'),
      h('span', { class: 'pos' }, 'p.' + no + ' / ' + P.slides.length),
      h('button', { class: 'btn', disabled: no >= P.slides.length, onclick: () => goSlide(no + 1) }, '다음', icon('right', 16)),
      h('button', { class: 'btn', onclick: toggleFullscreen }, icon('expand', 16), '전체 화면'),
      h('button', {
        class: 'btn' + (P.overlay ? ' on' : ''), 'aria-pressed': P.overlay ? 'true' : 'false', title: '슬라이드 위에 QR과 질문 수를 겹쳐 보여요 (Q 키)',
        onclick: toggleOverlay,
      }, icon('qr', 16), P.overlay ? 'QR 겹쳐 보기 끄기' : 'QR 겹쳐 보기'),
      h('span', { class: 'spacer' }),
      // #30 QR 겹쳐 보기를 켜면 같은 질문 수가 슬라이드 위에 보이므로 아래에는 한 번만
      questionText && !P.overlay ? h('span', { class: 'count' }, questionText) : h('span', { class: 'small muted' }, '← → 키로 슬라이드를 넘겨요.'),
      d.session.status === 'idle'
        ? h('p', { class: 'notice-bar warn', style: 'flex-basis:100%;margin-top:4px' }, '수업 시작 전이에요. 오른쪽 위의 "수업 시작"을 누르면 이번 수업의 QR 코드가 만들어지고, 학생이 입장해서 질문할 수 있어요.')
        : null,
      lastClassNote(d, no));
  }

  /** 수업이 끝나 있을 때: 지난 수업에서 어디까지 나갔는지, 그리고 이어서 할 쪽으로 가는 버튼 */
  function lastClassNote(d, no) {
    const p = d.progress;
    if (!p || !p.reached || d.session.status === 'live') return null;
    const next = Math.min(p.reached + 1, P.slides.length);
    return h('p', { class: 'notice-bar info', style: 'flex-basis:100%;margin-top:4px;display:flex;align-items:center;gap:10px;flex-wrap:wrap' },
      h('span', null, p.done ? '지난 수업에서 이 자료를 끝까지 나갔어요.' : '지난 수업은 p.' + p.reached + ' / ' + p.total + '까지 나갔어요.'),
      !p.done && no !== next ? h('button', { class: 'btn sm', type: 'button', onclick: () => moveSlide(next) }, 'p.' + next + '부터 이어서 보기') : null);
  }

  function toggleOverlay() {
    P.overlay = !P.overlay;
    render();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (els.stage.requestFullscreen) els.stage.requestFullscreen().catch(() => toast('전체 화면을 열지 못했어요.', 'error'));
  }

  // ───────────────────────── 실시간 질문 ─────────────────────────

  /** 질문 옆의 작은 느낌표: "수업태도 불량" 표시와 메모. 학생에게는 보이지 않고, 누구인지는 관리자가 작성자 확인으로 본다. */
  function flagButton(c) {
    const on = Boolean(c.flag);
    return h('button', {
      class: 'q-flag' + (on ? ' on' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
      'aria-label': on ? '수업태도 불량 표시됨 (눌러서 메모 보기·지우기)' : '수업태도 불량으로 표시',
      title: on ? '수업태도 불량 표시됨' + (c.flag.note ? ' · ' + c.flag.note : '') : '수업태도 불량으로 표시',
      onclick: (e) => { e.stopPropagation(); openFlag(c); },
    }, '!');
  }

  function openFlag(c) {
    modal('수업태도 불량 표시', (box, close) => {
      const note = h('textarea', { class: 'input', rows: '3', maxlength: '200', placeholder: '메모 (선택) 예: 수업과 관계없는 장난 질문', 'aria-label': '메모' });
      note.value = c.flag ? c.flag.note : '';
      const send = async (body, done) => {
        const data = await act('flag:' + c.id, () => api(base + '/clusters/' + c.id + '/flag', { method: 'POST', body }), done);
        if (data) close();
      };
      const form = h('form', { class: 'course-form' },
        h('p', { class: 'small' }, '"' + c.question + '"'),
        h('p', { class: 'tiny muted' }, '이 표시와 메모는 교수 화면과 관리자 화면에만 보여요. 학생에게는 보이지 않고, 누가 쓴 질문인지는 관리자가 작성자 확인으로 볼 수 있어요.'),
        h('label', { class: 'field' }, h('span', null, '메모'), note),
        h('div', { class: 'row', style: 'justify-content:flex-end' },
          c.flag ? h('button', { class: 'btn danger', type: 'button', style: 'margin-right:auto', onclick: () => send({ on: false }, '표시를 지웠어요.') }, '표시 지우기') : null,
          h('button', { class: 'btn', type: 'button', onclick: close }, '취소'),
          h('button', { class: 'btn primary', type: 'submit' }, c.flag ? '메모 저장' : '표시하기')));
      form.addEventListener('submit', (e) => { e.preventDefault(); send({ on: true, note: note.value }, '수업태도 불량으로 표시했어요.'); });
      box.append(form);
      setTimeout(() => note.focus(), 0);
    });
  }

  function clusterTags(c) {
    const tags = [];
    if (c.flag) tags.push(h('span', { class: 'pill danger', title: c.flag.note || '메모 없음' }, '! 수업태도 불량'));
    if (c.pinned) tags.push(h('span', { class: 'pill live' }, '교수 답변 고정'));
    else if (c.status === 'no_source') tags.push(h('span', { class: 'pill warn' }, '자료에 없음'));
    else if (c.offSlide) tags.push(h('span', { class: 'pill warn', title: '강의자료에 없는 내용이라 AI가 일반 지식으로 답했어요' }, '자료에 없음 · AI 답변'));
    else if (c.status === 'pending') tags.push(h('span', { class: 'pill' }, '답변 생성 중'));
    if (c.needsProfessor) tags.push(h('span', { class: 'pill danger' }, '교수 확인 필요'));
    if (c.understood) tags.push(h('span', { class: 'tiny muted' }, '이해 ' + c.understood));
    if (c.confused + c.still) tags.push(h('span', { class: 'tiny', style: 'color:var(--danger);font-weight:700' }, '아직 모름 ' + (c.confused + c.still)));
    if (c.outsideCount) tags.push(h('span', { class: 'tiny muted' }, '수업 외 ' + c.outsideCount));
    return tags;
  }

  function clusterDetail(c) {
    const box = h('div', { class: 'q-open', onclick: (e) => e.stopPropagation() });
    // AI 가 만든 답(있으면)과 교수가 적은 답. 교수 답변은 AI 답변을 고치지 않고 따로 붙는다.
    const aiAnswer = c.answer && c.answer.engine !== 'professor' ? c.answer : null;
    const profText = c.professor ? c.professor.text : c.answer && c.answer.engine === 'professor' ? c.answer.text : '';
    if (P.editing === c.id) {
      const ta = h('textarea', { class: 'input', rows: '4', maxlength: '1000', 'aria-label': '교수 답변' });
      ta.value = P.editText;
      ta.addEventListener('input', () => { P.editText = ta.value; });
      // #13 Esc 로 편집 취소 (입력 중에는 Q·D 같은 단축키가 동작하지 않는다)
      ta.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        P.editing = null;
        render();
      });
      // AI 답변은 고치지 않는다: 읽기만 하게 보여 주고, 교수 답변은 그 아래에 따로 적는다
      if (aiAnswer) {
        box.append(
          h('div', { class: 'lbl' }, (aiAnswer.scope === 'followup' ? 'AI 보충 설명' : aiAnswer.scope === 'general' ? 'AI 답변(강의자료에 없는 내용)' : 'AI 답변') + ' (그대로 둬요)'),
          h('div', { class: 'ai-keep' }, aiAnswer.text));
      }
      box.append(
        h('div', { class: 'lbl', style: aiAnswer ? 'margin-top:10px' : '' }, aiAnswer ? '교수 답변 (AI 답변은 그대로 두고, 그 아래에 교수님 답변으로 따로 보여요)' : '교수 답변 (학생 화면에 교수님 답변으로 보여요)'),
        ta,
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', {
            class: 'btn primary sm',
            onclick: async () => {
              const data = await act('pin:' + c.id, () => api(base + '/clusters/' + c.id + '/pin', { method: 'POST', body: { text: P.editText } }), '교수 답변을 올렸어요.');
              if (data) { P.editing = null; render(); }
            },
          }, '교수 답변 올리기'),
          h('button', { class: 'btn sm', onclick: () => { P.editing = null; render(); } }, '취소')));
      setTimeout(() => ta.focus(), 0);
      return box;
    }
    box.append(h('div', { class: 'lbl' }, c.answer ? (c.answer.engine === 'professor' ? '교수 답변' : (c.answer.scope === 'followup' ? 'AI 보충 설명(앞선 답변에 나온 말)' : c.answer.scope === 'general' ? 'AI 답변(강의자료에 없는 내용 · 일반 지식)' : 'AI 답변') + (c.answer.sources.length ? ' · 근거 ' + c.answer.sources.map((p) => 'p.' + p).join(', ') : '')) : '답변'));
    box.append(h('div', null, c.answer ? c.answer.text : c.status === 'pending' ? '답변을 만들고 있어요.' : '강의자료에서 답을 찾지 못해 AI가 답하지 않았어요. 직접 답변을 적어 고정할 수 있어요.'));
    if (c.detail) box.append(h('div', { class: 'lbl', style: 'margin-top:8px' }, '풀어 쓴 설명 ("아직 모르겠어요"를 누른 학생에게 보임)'), h('div', null, c.detail.text));
    if (c.professor) box.append(h('div', { class: 'lbl', style: 'margin-top:8px' }, '교수 답변 (AI 답변 아래에 따로 보임)'), h('div', null, c.professor.text));
    if (c.variants.length) {
      box.append(h('div', { class: 'lbl', style: 'margin-top:8px' }, '같은 묶음에 들어온 다른 표현'), h('ul', { class: 'variants' }, c.variants.map((v) => h('li', null, v))));
    }
    box.append(h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { class: 'btn sm', onclick: () => { P.editing = c.id; P.editText = profText; render(); } }, icon('edit', 15), profText ? '교수 답변 고치기' : aiAnswer ? '교수 답변 달기' : '직접 답변하기')));
    return box;
  }

  // 실시간 질문은 처음에 "전체"를 보여 주고, 교수가 챙겨야 할 질문만 골라 보는 세 가지 범위를 옆에 둔다.
  const MANY = 3; // "여러 명": 같은 질문으로 묶인 학생 수 (학생 화면의 "모두의 질문"과 같은 기준)
  const FILTERS = {
    all: {
      label: '전체',
      test: () => true,
      sort: (a, b) => b.createdAt - a.createdAt, // 새로 올라온 질문이 위로
      empty: ['아직 질문이 없어요', '학생이 질문하면 여기에 바로 나타나요.'],
    },
    noanswer: {
      label: '강의자료에 없는 질문',
      // 자료에서 근거를 찾지 못한 질문(AI 가 일반 지식으로 답한 것도, 답하지 못한 것도). 그 밖에 "교수 확인 필요"로 남은 질문(Claude 가 자료에 없다고 본 질문 등)도 여기에 넣는다.
      test: (c) => c.status === 'no_source' || (c.needsProfessor && c.confused + c.still === 0),
      sort: (a, b) => b.count - a.count || b.createdAt - a.createdAt,
      empty: ['강의자료에 없는 질문이 없어요', '강의자료에서 근거를 찾지 못한 질문이 여기에 모여요. AI가 일반 지식으로 답했더라도 여기에 보이고, 교수님이 직접 답할 수 있어요.'],
    },
    confused: {
      label: '이해가 잘 안돼요',
      test: (c) => c.confused + c.still > 0,
      sort: (a, b) => b.confused + b.still - (a.confused + a.still) || b.count - a.count || b.createdAt - a.createdAt,
      empty: ['"아직 모르겠어요"를 누른 질문이 없어요', '학생이 AI 답변을 보고도 이해하지 못했다고 표시하면 여기에 나타나요.'],
    },
    many: {
      label: '여러 명이 몰라요',
      test: (c) => c.count >= MANY,
      sort: (a, b) => b.count - a.count || b.confused + b.still - (a.confused + a.still) || b.createdAt - a.createdAt,
      empty: ['여러 명이 함께 물은 질문이 없어요', '비슷한 질문이 ' + MANY + '명 이상 모이면 여기에 나타나요.'],
    },
  };
  /** 이 질문이 걸리는 필터 (리포트에서 실시간 질문으로 넘어올 때 그 질문이 보이는 범위를 고른다) */
  const filterFor = (c) => Object.keys(FILTERS).find((key) => FILTERS[key].test(c)) || null;

  function renderPanel() {
    const d = P.dash;
    const counts = {};
    for (const key of Object.keys(FILTERS)) counts[key] = d.clusters.filter(FILTERS[key].test).length;
    clear(els.panelHead,
      h('div', { style: 'flex:1;min-width:0' },
        // #14 아래 필터의 숫자는 "질문 묶음" 수다. 머리글도 같은 단위(가지)로 적는다.
        h('div', { class: 'row' }, h('h3', null, '실시간 질문'), h('span', { class: 'small muted' }, d.stats.clusters + '가지 (질문 ' + d.stats.questionEvents + '건)')),
        h('div', { class: 'row wrap', style: 'margin-top:8px;gap:6px', role: 'group', 'aria-label': '보일 질문 범위' },
          Object.keys(FILTERS).map((key) => h('button', {
            class: 'chip' + (P.filter === key ? ' on' : ''), 'aria-pressed': P.filter === key ? 'true' : 'false',
            onclick: () => { P.filter = key; P.editing = null; render(); },
          }, FILTERS[key].label + ' ' + counts[key] + '가지')))));
    // 답변을 적는 동안에는 목록을 다시 그리지 않는다 (입력 중인 글과 커서가 사라지지 않게)
    if (P.editing && P.editorShownFor === P.editing) return;
    P.editorShownFor = P.editing;
    const filter = FILTERS[P.filter];
    const list = d.clusters.slice().sort(filter.sort).filter(filter.test);
    if (!list.length) {
      clear(els.panelBody, h('div', { class: 'empty' }, h('b', null, filter.empty[0]), filter.empty[1]));
      return;
    }
    const keep = els.panelBody.scrollTop;
    clear(els.panelBody, list.map((c) => h('div', {
      class: 'q-row' + (c.needsProfessor ? ' alert' : ''),
      onclick: () => { P.openQ = P.openQ === c.id ? null : c.id; render(); },
    },
      h('div', { class: 'q-line' },
        h('span', { class: 'page-tag' }, 'p.' + c.slideNo),
        h('span', { class: 'q' }, c.question),
        h('span', { class: 'count' }, icon('users', 13), c.count + '명'),
        flagButton(c)),
      h('div', { class: 'q-meta' }, clusterTags(c)),
      P.openQ === c.id ? clusterDetail(c) : null)));
    els.panelBody.scrollTop = keep;
  }

  // ───────────────────────── 리포트 ─────────────────────────

  const fmt = (n) => Number(n || 0).toLocaleString('ko-KR');

  function metric(label, value, hint) {
    return h('div', { class: 'metric' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value), hint ? h('div', { class: 'd' }, hint) : null);
  }

  function renderReport() {
    const d = P.dash;
    const s = d.stats;
    // Claude 가 켜져 있으면 실제로 쓴 토큰만 보여 준다. 모의 엔진으로만 동작하면 전부 추정치다.
    const claudeOn = Boolean(d.engine && d.engine.engine === 'claude');
    const est = !claudeOn && s.estimated ? ' (추정)' : '';
    const mockCalls = s.mockCalls || 0;
    const usedTokens = claudeOn ? s.tokensReal : s.tokensUsed;
    const avgTokens = claudeOn ? s.avgRealPerQuestion : s.avgTokensPerQuestion;
    const aiNotice = !claudeOn
      ? (s.estimated ? h('p', { class: 'notice-bar warn', style: 'margin-bottom:10px' }, '지금은 모의 엔진으로 동작하고 있어서 토큰 수는 "같은 요청을 실제 모델에 보냈다면" 기준의 추정치예요. API 키를 설정하면 실제 사용량으로 집계돼요.') : null)
      : mockCalls
        ? h('p', { class: 'notice-bar warn', style: 'margin-bottom:10px' },
            'AI 호출 ' + fmt(s.aiCalls) + '회 가운데 ' + fmt(mockCalls) + '회는 Claude를 부르지 못해 모의 엔진이 대신 답했어요. 그 ' + fmt(mockCalls) + '회는 토큰을 쓰지 않아서 아래 사용 토큰에 넣지 않았어요. 같은 질문이 다시 들어오면 Claude로 답을 새로 만들어요.',
            d.engine.note ? h('span', null, ' ' + d.engine.note) : null)
        : null;
    const maxQ = Math.max(1, ...d.perSlide.map((p) => p.questions));
    const hotNos = d.perSlide.slice().sort((a, b) => b.questions - a.questions).filter((p) => p.questions > 0).slice(0, 2).map((p) => p.no);
    const answered = d.clusters.slice().sort((a, b) => b.count - a.count || a.slideNo - b.slideNo);
    const unresolved = answered.filter((c) => c.needsProfessor);
    const outside = answered.filter((c) => c.outsideCount > 0);

    // #16 교수에게 먼저 필요한 숫자(참여·질문·막힌 곳)를 위에, AI 효율(토큰 등)은 아래 묶음으로 따로 둔다
    const stuck = d.clusters.reduce((n, c) => n + c.confused + c.still, 0);
    const hotSlide = d.perSlide.filter((p) => p.questions > 0).sort((a, b) => b.questions - a.questions)[0];
    clear(els.report,
      d.session.status === 'live' ? h('p', { class: 'notice-bar info', style: 'margin-bottom:12px' }, '수업이 진행 중이에요. 리포트는 실시간으로 갱신되고, 수업을 종료하면 최종본이 돼요.') : null,
      h('div', { class: 'metrics' },
        metric('참여 인원', fmt(d.participants) + '명', d.joinedSimulated ? '가상 학생 ' + d.joinedSimulated + '명 포함' : '익명 기기 기준'),
        metric('전체 질문', fmt(s.questionEvents) + '건', '비슷한 질문끼리 ' + fmt(s.clusters) + '가지로 묶음'),
        metric('설명 뒤에도 어려워함', fmt(stuck) + '명', '"아직 모르겠어요"를 누른 수'),
        metric('질문이 가장 많은 쪽', hotSlide ? 'p.' + hotSlide.no : '-', hotSlide ? hotSlide.title + ' · ' + hotSlide.questions + '건' : '아직 질문이 없어요'),
        metric('교수 확인 필요', fmt(unresolved.length) + '건', unresolved.length ? '아래 목록에서 바로 답할 수 있어요' : '없어요')),
      h('div', { class: 'report-grid' },
        h('div', null,
          h('div', { class: 'card' },
            h('h3', null, '슬라이드별 질문 수'),
            h('p', { class: 'small muted', style: 'margin-bottom:8px' }, '어느 슬라이드에서 학생들이 막혔는지 보여 줘요.'),
            h('div', { class: 'bars', role: 'img', 'aria-label': '슬라이드별 질문 수 막대그래프' },
              d.perSlide.map((p) => h('div', { class: 'bar-col' + (hotNos.includes(p.no) ? ' hot' : ''), title: 'p.' + p.no + ' ' + p.title + ' · ' + p.questions + '건' },
                p.questions ? h('span', { class: 'n' }, p.questions) : null,
                h('div', { class: 'b', style: 'height:' + Math.round((p.questions / maxQ) * 82) + '%' })))),
            h('div', { class: 'bar-labels' }, d.perSlide.map((p) => h('span', { class: hotNos.includes(p.no) ? 'hot' : '' }, d.perSlide.length > 24 && p.no % 5 !== 0 && !hotNos.includes(p.no) ? '' : p.no)))),
          h('div', { class: 'card' },
            h('h3', { style: 'margin-bottom:6px' }, '많이 나온 질문'),
            answered.length
              ? h('div', { style: 'overflow-x:auto' }, h('table', { class: 't' },
                  h('thead', null, h('tr', null, h('th', null, '쪽'), h('th', null, '질문'), h('th', { class: 'num' }, '학생 수'), h('th', { class: 'num' }, '이해 / 아직 모름'), h('th', null, '답변'))),
                  h('tbody', null, answered.map((c) => h('tr', null,
                    h('td', null, h('span', { class: 'page-tag' }, 'p.' + c.slideNo)),
                    h('td', null, c.question),
                    h('td', { class: 'num' }, c.count + '명'),
                    h('td', { class: 'num' }, c.understood + ' / ' + (c.confused + c.still)),
                    h('td', null, c.pinned ? '교수' : c.status === 'no_source' ? '자료에 없음' : c.status === 'pending' ? '생성 중' : 'AI'))))))
              : h('p', { class: 'muted small' }, '아직 질문이 없어요.'))),
        h('div', null,
          h('div', { class: 'card' },
            h('h3', { style: 'margin-bottom:2px' }, '자동 분석'),
            h('p', { class: 'tiny muted' }, '질문 기록을 규칙으로 요약한 것으로, 토큰을 쓰지 않아요.'),
            d.insights.map((t) => h('div', { class: 'insight' }, icon('bulb', 17), h('span', null, t)))),
          h('div', { class: 'card' },
            h('h3', { style: 'margin-bottom:6px' }, '교수 확인이 필요한 질문'),
            // #31 누르면 발표 모드의 실시간 질문에서 그 질문을 펼치고, 바로 답변을 적을 수 있게 한다
            unresolved.length
              ? unresolved.map((c) => h('button', {
                  class: 'insight linkish', type: 'button', style: 'width:100%', title: '눌러서 답변 적기',
                  onclick: () => {
                    P.tab = 'present';
                    P.filter = filterFor(c) || P.filter;
                    P.openQ = c.id;
                    P.editing = c.id;
                    P.editText = c.answer ? c.answer.text : '';
                    render();
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  },
                }, icon('alert', 17),
                  h('span', { style: 'flex:1' }, h('b', null, 'p.' + c.slideNo + ' '), h('span', { class: 'q-text' }, c.question), h('span', { class: 'muted tiny' }, c.status === 'no_source' ? ' · 자료에 없음' : ' · 설명 뒤에도 어려워함')),
                  h('span', { class: 'small', style: 'color:var(--primary);font-weight:700;white-space:nowrap' }, '답변 적기 →')))
              : h('p', { class: 'muted small' }, '없어요.')),
          // 질문은 이제 수업 중에만 받는다. 그 전에 쌓인 수업 외 질문 기록이 있을 때만 보여 준다.
          outside.length
            ? h('div', { class: 'card' },
                h('h3', { style: 'margin-bottom:2px' }, '수업 외 질문'),
                h('p', { class: 'tiny muted', style: 'margin-bottom:4px' }, '수업 중에만 질문을 받도록 바꾸기 전에 들어온 기록이에요.'),
                outside.map((c) => h('div', { class: 'insight' }, icon('chat', 17), h('span', null, h('b', null, 'p.' + c.slideNo + ' '), c.question, h('span', { class: 'muted tiny' }, ' · ' + c.outsideCount + '명')))))
            : null)),
      // AI 효율: 결선 심사의 토큰 측정에 쓰는 숫자. 교수용 숫자와 섞지 않고 따로 묶는다.
      h('section', { class: 'report-section' },
        h('h3', null, 'AI 효율'),
        aiNotice,
        h('div', { class: 'metrics sub' },
          metric('AI 호출', fmt(s.aiCalls) + '회', '답변 재사용 ' + fmt(s.reuses) + '회' + (claudeOn && mockCalls ? ' · 모의 엔진 ' + fmt(mockCalls) + '회' : '')),
          metric('재사용률', Math.round(s.reuseRate * 100) + '%', 'AI를 다시 부르지 않은 질문 비율'),
          metric('사용 토큰' + est, fmt(usedTokens), '질문 1건당 평균 ' + fmt(avgTokens)),
          metric('절약 토큰' + (est || (s.savedEstimated ? ' (추정)' : '')), fmt(s.tokensSaved), '묶기와 재사용으로 아낀 양'),
          metric('차단한 글', fmt(s.blocked) + '건', '부적절 표현 필터'))));
  }

  // ───────────────────────── 화면 그리기 ─────────────────────────

  function renderTop() {
    const d = P.dash;
    const status = d.session.status;
    const e = d.engine;
    const startBtn = status === 'live'
      ? h('button', { class: 'btn danger', disabled: P.busy.has('session:end'), onclick: confirmEnd }, icon('stop', 16), '수업 종료')
      : h('button', { class: 'btn primary', disabled: P.busy.has('session:start'), onclick: () => { P.filter = 'all'; session('start', null, '수업을 시작했어요.'); } }, icon('play', 16), status === 'ended' ? '수업 다시 시작' : '수업 시작');
    clear(els.top,
      h('a', { class: 'btn ghost sm', href: '/p', 'aria-label': '강의자료 목록으로' }, '←'),
      h('div', { class: 'names' },
        h('div', { class: 't' }, lectureLine(d.lecture)),
        h('div', { class: 's' }, courseLine(d.lecture) + (d.lecture.professor ? ' · ' + d.lecture.professor : ''))),
      h('span', { class: 'spacer' }),
      CH.engineBadge(e),
      statusPill(status),
      h('span', { class: 'small', style: 'font-weight:700' }, icon('users', 16), ' 입장 ' + d.joined + '명'),
      status === 'ended' && d.clusters.length ? h('button', { class: 'btn', onclick: openTopQuestions }, icon('chart', 16), '많이 나온 질문') : null,
      d.files.length > 1 ? h('button', { class: 'btn', onclick: openFileSwitcher }, icon('file', 16), '다른 자료 (' + d.files.length + ')') : null,
      h('button', { class: 'btn', onclick: () => openQrModal(d.lecture) }, icon('qr', 16), 'QR 코드'),
      startBtn);
    const tab = (id, label, ic) => h('button', {
      class: 'tab' + (P.tab === id ? ' on' : ''), role: 'tab', 'aria-selected': P.tab === id ? 'true' : 'false',
      onclick: () => { P.tab = id; render(); },
    }, icon(ic, 16), ' ' + label);
    // 수업 도구: 문제 내기, 필기, 공책, 타이머, 계산기
    const bookItem = (mode, ic, label, hint) => h('button', {
      class: 'tool-menu-item', type: 'button', role: 'menuitem',
      onclick: () => { P.bookMenu = false; render(); CH.tools.notebook(mode, { key: code }); },
    }, icon(ic, 17), h('span', null, h('b', null, label), h('small', null, hint)));
    const openQuizNow = (d.quizzes || []).some((q) => q.status === 'open');
    clear(els.tabs, tab('present', '발표 모드', 'screen'), tab('report', '리포트', 'chart'),
      h('span', { class: 'spacer' }),
      h('div', { class: 'p-tools', role: 'group', 'aria-label': '수업 도구' },
        h('button', { class: 'btn sm' + (openQuizNow ? ' on' : ''), type: 'button', onclick: openQuiz }, icon('quiz', 16), openQuizNow ? '문제 받는 중' : '문제 내기'),
        // 필기: 슬라이드 위에 바로 적는다 (발표 모드에서만)
        h('button', {
          class: 'btn sm' + (sketch.isOn() ? ' on' : ''), type: 'button', 'aria-pressed': sketch.isOn() ? 'true' : 'false', disabled: P.tab !== 'present',
          title: P.tab === 'present' ? '슬라이드 위에 펜으로 적어요. 학생 화면에는 보이지 않아요. (D 키)' : '발표 모드에서 쓸 수 있어요',
          onclick: sketch.toggle,
        }, icon('edit', 16), sketch.isOn() ? '필기 끄기' : '필기'),
        // 공책: 스케치나 메모를 골라, 옮길 수 있는 작은 창으로 연다
        h('div', { class: 'tool-menu-wrap' },
          h('button', { class: 'btn sm', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': P.bookMenu ? 'true' : 'false', onclick: () => { P.bookMenu = !P.bookMenu; render(); } }, icon('note', 16), '공책', icon('down', 13)),
          P.bookMenu ? h('div', { class: 'tool-menu', role: 'menu' },
            bookItem('sketch', 'edit', '스케치', '펜으로 그림이나 도식을 그려요'),
            bookItem('memo', 'note', '메모', '글로 적어 둬요')) : null),
        h('button', { class: 'btn sm', type: 'button', onclick: () => CH.tools.timer() }, icon('clock', 16), '타이머'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => CH.tools.calculator() }, icon('calc', 16), '계산기')));
  }

  // ───────────────────────── 객관식 문제 ─────────────────────────
  // 교수가 문제를 내면 학생 화면에 바로 뜬다. 여기에는 보기별 인원만 보이고, 누가 골랐는지는 보이지 않는다.

  const MARKS = ['①', '②', '③', '④', '⑤'];
  const clockText = (seconds) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  /** 받는 중인 문제의 남은 시간(초). 제한 시간이 없거나 마감됐으면 null */
  const quizLeft = (q) => (q.status === 'open' && q.endsAt ? Math.max(0, Math.ceil((q.endsAt - (Date.now() + (P.skew || 0))) / 1000)) : null);
  let quizUi = null; // 열려 있는 문제 창

  async function quizPost(path, body) {
    try {
      applyDash(await api(base + path, { method: 'POST', body }));
      return true;
    } catch (err) {
      toast(err.message, 'error');
      return false;
    }
  }

  function openQuiz() {
    if (quizUi) return;
    const ui = { mode: 'view', sel: null, tick: null, draw: null };
    const ticker = setInterval(() => { if (ui.tick) ui.tick(); }, 500);
    CH.modal('객관식 문제', (box) => {
      box.classList.add('quiz-modal');
      const body = h('div', { class: 'quiz-body' });
      box.append(body);

      const drawForm = () => {
        ui.mode = 'form';
        ui.tick = null;
        const live = P.dash.session.status === 'live';
        const text = h('textarea', { class: 'input', rows: '2', maxlength: '200', 'aria-label': '문제', placeholder: '예) 가장 나중에 넣은 자료가 먼저 나오는 구조는?' });
        const rows = h('div', { class: 'quiz-form-rows' });
        const options = [];
        const addButton = h('button', { class: 'btn ghost sm', type: 'button' }, '+ 보기 추가');
        const addRow = () => {
          const i = options.length;
          const input = h('input', { class: 'input', maxlength: '80', 'aria-label': '보기 ' + (i + 1), placeholder: '보기 ' + (i + 1) });
          const radio = h('input', { type: 'radio', name: 'quiz-correct', value: String(i), 'aria-label': '보기 ' + (i + 1) + '을 정답으로' });
          options.push({ input, radio });
          rows.append(h('div', { class: 'quiz-form-row' }, h('span', { class: 'm' }, MARKS[i]), input, h('label', { class: 'pick', title: '정답으로 표시' }, radio, '정답')));
          addButton.hidden = options.length >= 5;
        };
        for (let i = 0; i < 4; i++) addRow();
        addButton.onclick = () => { addRow(); options[options.length - 1].input.focus(); };
        const none = h('input', { type: 'radio', name: 'quiz-correct', value: '', checked: true });
        const seconds = h('select', { class: 'input', 'aria-label': '제한 시간' },
          [[0, '제한 시간 없음'], [30, '30초'], [60, '1분'], [120, '2분'], [180, '3분'], [300, '5분']].map(([v, t]) => h('option', { value: String(v) }, t)));
        const submit = h('button', { class: 'btn primary', type: 'submit', disabled: !live }, icon('send', 16), '학생에게 문제 내기');
        const form = h('form', { class: 'quiz-form', novalidate: true },
          live ? null : h('p', { class: 'notice-bar warn' }, '수업을 시작한 뒤에 문제를 낼 수 있어요.'),
          h('label', { class: 'field' }, h('span', null, '문제'), text),
          h('div', { class: 'field' }, h('span', null, '보기 (2~5개 · 비워 둔 칸은 빠져요)'), rows, addButton),
          h('label', { class: 'quiz-none' }, none, '정답 없음 (의견을 묻는 설문)'),
          h('label', { class: 'field' }, h('span', null, '제한 시간'), seconds),
          h('p', { class: 'tiny muted' }, '받는 동안 학생에게는 다른 학생의 선택과 정답이 보이지 않아요. 누가 무엇을 골랐는지는 교수 화면에도 나오지 않아요.'),
          h('div', { class: 'row', style: 'justify-content:flex-end' },
            (P.dash.quizzes || []).length ? h('button', { class: 'btn', type: 'button', onclick: () => drawView() }, '낸 문제 보기') : null,
            submit));
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const picked = options.findIndex((o) => o.radio.checked);
          submit.disabled = true;
          const ok = await quizPost('/quizzes', { text: text.value, options: options.map((o) => o.input.value), correct: picked >= 0 ? picked : null, seconds: Number(seconds.value) });
          if (ok) {
            ui.sel = null;
            toast('학생 화면에 문제를 냈어요.');
            drawView();
          } else {
            submit.disabled = false;
          }
        });
        clear(body, form);
        setTimeout(() => text.focus(), 0);
      };

      const drawView = () => {
        const list = P.dash.quizzes || [];
        if (!list.length) return drawForm();
        ui.mode = 'view';
        const q = list.find((x) => x.id === ui.sel) || list.find((x) => x.status === 'open') || list[list.length - 1];
        const total = q.answered;
        const leftEl = h('b', { class: 'quiz-left' });
        ui.tick = () => {
          const s = quizLeft(q);
          leftEl.textContent = s == null ? '' : '남은 시간 ' + clockText(s);
        };
        ui.tick();
        const act = async (action) => { await quizPost('/quizzes/' + q.id, { action }); };
        clear(body,
          h('div', { class: 'quiz-status' },
            q.status === 'open' ? h('span', { class: 'pill live' }, '받는 중') : h('span', { class: 'pill ended' }, '마감'),
            h('span', null, '응답 ', h('b', null, total + '명'), ' / 입장 ' + P.dash.joined + '명'),
            leftEl),
          h('p', { class: 'quiz-q' }, q.text),
          h('div', { class: 'quiz-rows' }, q.options.map((o, i) => {
            const pct = total ? Math.round((q.counts[i] / total) * 100) : 0;
            return h('div', { class: 'quiz-row' + (q.correct === i ? ' correct' : '') },
              h('span', { class: 'm' }, MARKS[i]),
              h('span', { class: 't' }, o, q.correct === i ? h('span', { class: 'ok' }, icon('check', 13), '정답') : null),
              h('span', { class: 'n' }, q.counts[i] + '명 · ' + pct + '%'),
              h('span', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' })));
          })),
          h('p', { class: 'small muted' }, q.correct == null ? '정답이 없는 문제(설문)예요.' : q.revealed ? '정답을 학생 화면에 공개했어요.' : '정답은 아직 학생에게 보이지 않아요. "정답 공개"를 누르면 마감되고 학생 화면에 정답이 보여요.'),
          h('div', { class: 'row wrap quiz-actions' },
            q.status === 'open' ? h('button', { class: 'btn danger', type: 'button', onclick: () => act('close') }, icon('stop', 16), '마감하기') : null,
            q.correct != null && !q.revealed ? h('button', { class: 'btn', type: 'button', onclick: () => act('reveal') }, icon('check', 16), '정답 공개') : null,
            h('span', { class: 'spacer' }),
            h('button', {
              class: 'btn ghost', type: 'button',
              onclick: async () => {
                if (await CH.confirmBox('문제 삭제', '이 문제와 응답 결과를 삭제할까요? 되돌릴 수 없어요.', '삭제', true)) {
                  ui.sel = null;
                  act('delete');
                }
              },
            }, icon('trash', 16), '삭제'),
            h('button', { class: 'btn primary', type: 'button', onclick: () => drawForm() }, '새 문제 내기')),
          list.length > 1 ? h('div', { class: 'quiz-history' },
            h('div', { class: 'section-label' }, '이 자료에서 낸 문제 ' + list.length + '개'),
            list.slice().reverse().map((x) => h('button', {
              class: 'quiz-hist' + (x.id === q.id ? ' on' : ''), type: 'button', onclick: () => { ui.sel = x.id; drawView(); },
            }, h('span', { class: 't' }, x.text), h('span', { class: 'n' }, (x.status === 'open' ? '받는 중 · ' : '') + '응답 ' + x.answered + '명')))) : null);
        return null;
      };

      // 새 응답이 들어오면(2초마다 읽는 데이터가 바뀌면) 결과를 다시 그린다. 문제를 적는 중에는 건드리지 않는다.
      ui.draw = () => { if (ui.mode === 'view') drawView(); };
      drawView();
    }, () => {
      clearInterval(ticker);
      quizUi = null;
    });
    quizUi = ui;
  }

  /** #29 수업 종료 전에 한 번 묻는다 (잘못 누르면 학생의 질문 입력이 바로 잠긴다) */
  async function confirmEnd() {
    const ok = await CH.confirmBox('수업을 종료할까요?', '종료하면 학생 화면의 질문 입력이 잠기고, 학생 복습노트와 수업 리포트가 만들어져요. 필요하면 "수업 다시 시작"으로 다시 열 수 있어요.', '수업 종료', true);
    if (ok) endClass();
  }

  /** 수업 종료: 끝내자마자 이번 수업에서 가장 많이 나온 질문을 순서대로 보여 준다 */
  async function endClass() {
    const data = await session('end', null, null);
    if (!data) return;
    const p = data.progress;
    toast('수업을 종료했어요. 학생들의 복습노트가 완성됐어요.' + (p && p.reached ? ' 진도는 p.' + p.reached + '까지로 기록했어요.' : ''));
    openTopQuestions();
  }

  /**
   * 수업이 끝난 뒤 보는 "많이 나온 질문" 창. 화면 가운데에 화면의 60%쯤 크기로 뜬다.
   * 상위 4개는 질문과 답변을 한 번에 보여 주고, 나머지는 오른쪽 목록으로 둔다 (누르면 답변이 펼쳐진다).
   * 순서: 같이 궁금해한 학생 수 → 아직 모르는 학생 수 → 먼저 나온 순
   */
  function openTopQuestions() {
    const d = P.dash;
    const ranked = d.clusters.slice().sort((x, y) => y.count - x.count || (y.confused + y.still) - (x.confused + x.still) || x.createdAt - y.createdAt);
    const TOP = 4;
    const top = ranked.slice(0, TOP);
    const rest = ranked.slice(TOP);
    const total = ranked.reduce((sum, c) => sum + c.count, 0);
    const openRest = new Set();

    const state = (c) => {
      if (c.status === 'no_source') return h('span', { class: 'pill warn' }, '자료에 없음');
      if (c.confused + c.still > 0) return h('span', { class: 'pill danger' }, '아직 모름 ' + (c.confused + c.still) + '명');
      if (c.professor || (c.answer && c.answer.engine === 'professor')) return h('span', { class: 'pill' }, '교수 답변');
      return h('span', { class: 'pill' }, 'AI 답변');
    };
    const answerOf = (c) => {
      if (!c.answer) {
        return h('div', { class: 'rv-answer none' }, c.status === 'pending' ? '답변을 만들고 있어요.' : '강의자료에서 답을 찾지 못해 AI가 답하지 않았어요. 수업 화면에서 직접 답변을 적어 줄 수 있어요.');
      }
      return h('div', { class: 'rv-answer' },
        h('div', { class: 'lbl' }, (c.answer.engine === 'professor' ? '교수 답변' : c.answer.scope === 'followup' ? 'AI 보충 설명(앞선 답변에 나온 말)' : c.answer.scope === 'general' ? 'AI 답변(강의자료에 없는 내용 · 일반 지식)' : 'AI 답변') + (c.answer.sources.length ? ' · 근거 ' + c.answer.sources.map((no) => 'p.' + no).join(', ') : '')),
        h('div', { class: 'txt' }, c.answer.text),
        c.professor ? h('div', { class: 'lbl', style: 'margin-top:10px' }, '교수 답변') : null,
        c.professor ? h('div', { class: 'txt' }, c.professor.text) : null);
    };

    const back = h('div', { class: 'rv-back', role: 'dialog', 'aria-modal': 'true', 'aria-label': '이번 수업에서 많이 나온 질문' });
    const close = () => {
      back.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    // 창 바깥(어두운 곳)을 눌러도 닫힌다
    back.addEventListener('click', (e) => {
      if (e.target === back) close();
    });
    // 질문이 한두 가지뿐이면 창 높이를 내용에 맞춘다 (빈 곳이 크게 남지 않게)
    const win = h('div', { class: 'rv-win' + (top.length <= 2 && !rest.length ? ' fit' : '') });
    back.append(win);

    const restList = h('div', { class: 'rv-list' });
    const drawRest = () => clear(restList, rest.map((c, i) => {
      const open = openRest.has(c.id);
      return h('div', { class: 'rv-item' + (open ? ' open' : '') },
        h('button', {
          class: 'rv-item-head', 'aria-expanded': open ? 'true' : 'false',
          onclick: () => { if (open) openRest.delete(c.id); else openRest.add(c.id); drawRest(); },
        },
          h('span', { class: 'rv-no' }, String(TOP + i + 1)),
          h('span', { class: 'q' }, c.question),
          h('span', { class: 'rv-count' }, c.count + '명')),
        open ? h('div', { class: 'rv-item-body' }, h('div', { class: 'row wrap', style: 'margin-bottom:6px' }, h('span', { class: 'page-tag' }, 'p.' + c.slideNo), state(c)), answerOf(c)) : null);
    }));

    CH.add(win, [
      h('header', { class: 'rv-head' },
        h('div', null,
          h('h2', null, '이번 수업에서 많이 나온 질문'),
          h('p', { class: 'muted small' }, lectureLine(d.lecture) + ' · 참여 ' + d.participants + '명 · 질문 ' + total + '건 (비슷한 질문끼리 묶어 ' + ranked.length + '가지)'
            + (ranked.some((c) => c.confused + c.still > 0) ? ' · 아직 모름 ' + ranked.reduce((n, c) => n + c.confused + c.still, 0) + '명' : ''))),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: () => { P.tab = 'report'; render(); close(); } }, icon('chart', 16), '리포트 전체 보기'),
        h('button', { class: 'btn primary', onclick: close }, icon('x', 16), '닫기')),
      ranked.length
        // #4 질문 수만큼만 카드를 둔다. 빈 카드와 빈 "그 밖의 질문" 칸은 만들지 않는다 (수업이 끝난 뒤라 더 나올 질문이 없다)
        ? h('div', { class: 'rv-body' + (rest.length ? '' : ' solo') },
            h('div', { class: 'rv-top n' + top.length }, top.map((c, i) => {
              return h('article', { class: 'rv-card' },
                h('div', { class: 'rv-card-head' },
                  h('span', { class: 'rv-rank' }, String(i + 1)),
                  h('span', { class: 'rv-count' }, icon('users', 15), c.count + '명이 궁금해함'),
                  h('span', { class: 'spacer' }),
                  h('span', { class: 'page-tag' }, 'p.' + c.slideNo),
                  state(c)),
                h('h3', { class: 'rv-q' }, c.question),
                answerOf(c));
            })),
            rest.length
              ? h('aside', { class: 'rv-rest' },
                  h('div', { class: 'rv-rest-title' }, '그 밖의 질문 ' + rest.length + '가지', h('span', { class: 'tiny muted' }, ' · 누르면 답변이 보여요')),
                  restList)
              : null)
        : h('div', { class: 'rv-empty' }, '이번 수업에는 질문이 없었어요.'),
    ]);
    drawRest();
    document.addEventListener('keydown', onKey);
    // 전체 화면으로 발표 중이면 그 화면 안에 띄워야 보인다
    (document.fullscreenElement || document.body).append(back);
  }

  /** 같은 강의의 다른 강의자료로 옮겨 가기. 질문은 자료마다 따로 보관되므로 옮겨 가면 그 자료의 질문만 보인다. */
  function openFileSwitcher() {
    const d = P.dash;
    CH.modal('강의자료 바꾸기', (box) => {
      box.append(
        h('p', { class: 'small muted', style: 'margin-bottom:10px' }, courseLine(d.lecture) + ' 강의에 올라온 자료예요. 다른 자료를 열고 "수업 시작"을 누르면 지금 자료의 수업은 끝나고, 학생 화면이 새 자료로 넘어가요. 질문은 자료마다 따로 보관돼요.'),
        h('div', { class: 'file-rows' }, d.files.map((f) => h('div', { class: 'file-row' },
          h('div', { class: 'info' }, h('div', { class: 't' }, lectureLine(f), ' ', statusPill(f.status))),
          f.code === d.lecture.code
            ? h('span', { class: 'small muted' }, '지금 보는 자료')
            : h('a', { class: 'btn primary sm', href: '/p/' + f.code }, icon('screen', 16), '열기')))));
    });
  }

  function render() {
    if (!P.dash) return;
    document.title = lectureLine(P.dash.lecture) + ' · 수업 화면';
    renderTop();
    els.present.hidden = P.tab !== 'present';
    els.report.hidden = P.tab !== 'report';
    if (P.tab === 'present') {
      renderStage();
      renderPanel();
    } else {
      renderReport();
    }
  }

  // 공책 메뉴: 바깥을 누르거나 Esc 를 누르면 닫는다
  const closeBookMenu = () => { if (P.bookMenu) { P.bookMenu = false; render(); } };
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.tool-menu-wrap')) closeBookMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeBookMenu(); });

  document.addEventListener('keydown', (e) => {
    if (!P.dash || P.tab !== 'present') return;
    // 입력 중이거나 창(QR, 많이 나온 질문 등)이 떠 있는 동안에는 슬라이드를 넘기지 않는다
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || document.querySelector('.modal-back, .rv-back')) return;
    const no = P.dash.session.currentSlide;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); goSlide(no + 1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); goSlide(no - 1); }
    else if ((e.key === 'q' || e.key === 'Q' || e.key === 'ㅂ') && !e.ctrlKey && !e.metaKey && !e.altKey) toggleOverlay(); // 한글 입력 상태의 Q 는 ㅂ
    else if ((e.key === 'd' || e.key === 'D' || e.key === 'ㅇ') && !e.ctrlKey && !e.metaKey && !e.altKey) sketch.toggle(); // 필기 켜고 끄기 (한글 입력 상태의 D 는 ㅇ)
    else if ((e.key === 'z' || e.key === 'Z' || e.key === 'ㅋ') && (e.ctrlKey || e.metaKey) && sketch.isOn()) { e.preventDefault(); sketch.undo(); }
  });

  // 창 크기가 바뀌거나 전체 화면을 오가면 글 슬라이드의 글자 크기를 다시 맞춘다
  let refitTimer = null;
  const refit = () => {
    clearTimeout(refitTimer);
    refitTimer = setTimeout(fitSlide, 80);
  };
  window.addEventListener('resize', refit);
  document.addEventListener('fullscreenchange', refit);

  async function init() {
    try {
      const [dash, slideData] = await Promise.all([api(base + '/dashboard'), api(base + '/slides')]);
      P.slides = slideData.slides;
      try {
        const bases = await baseUrls();
        P.joinBase = bases.list[0].url;
      } catch (e) {
        P.joinBase = location.origin;
      }
      applyDash(dash);
      setInterval(poll, 2000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
      if (dash.lecture.hasPdf) {
        // 올린 PDF 가 있으면 원본 그대로 발표한다. 불러오지 못하면 글로 표시된 화면을 그대로 둔다.
        CH.pdf.openPdf({ url: '/files/' + code + '.pdf' }).then((doc) => {
          P.pdfDoc = doc;
          P.shownSlide = 0;
          render();
        }).catch(() => toast('PDF 원본을 불러오지 못해 글만 표시해요.', 'error'));
      }
    } catch (err) {
      clear(els.top, h('a', { class: 'btn ghost sm', href: '/p' }, '←'), h('div', { class: 'names' }, h('div', { class: 't' }, '수업 화면을 열 수 없어요')));
      clear(els.present, h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  init();
})();
