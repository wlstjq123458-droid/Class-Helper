/* 교수 화면 ①: 강의(과목·분반) 목록, 강의 추가, 강의자료 여러 개 올리기 */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine, statusPill, openQrModal } = CH;

  const listEl = document.getElementById('list');
  const newCourseForm = document.getElementById('new-course');
  const PDF_LIMIT = 40 * 1024 * 1024;

  const P = {
    courses: [],
    adding: null, // "자료 추가" 창을 열어 둔 강의의 코드
    mode: 'pdf',
    busy: false,
    eclass: { enabled: false, host: '' },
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

  /** 강의(분반) 하나의 진도 요약: 전체 쪽수 중 얼마나 나갔는지, 다음 수업은 어디부터인지 */
  function courseProgress(course) {
    const files = course.files;
    const total = files.reduce((sum, f) => sum + prog(f).total, 0);
    const reached = files.reduce((sum, f) => sum + prog(f).reached, 0);
    const doneCount = files.filter((f) => prog(f).done).length;
    const live = files.find((f) => f.status === 'live');
    const next = files.find((f) => !prog(f).done);
    const last = files.reduce((max, f) => Math.max(max, prog(f).endedAt || 0), 0);
    let nextText;
    if (live) nextText = '지금 수업 중: ' + lectureLine(live) + ' p.' + live.currentSlide;
    else if (!reached) nextText = '아직 수업 전';
    else if (!next) nextText = '올린 자료를 모두 끝냈어요';
    else nextText = '다음 수업: ' + lectureLine(next) + (prog(next).reached ? ' p.' + (prog(next).reached + 1) + '부터' : ' 처음부터');
    return { total, reached, doneCount, live: Boolean(live), last, nextText, pct: total ? Math.round((reached / total) * 100) : 0 };
  }

  function courseProgressLine(course) {
    if (!course.files.length) return null;
    const c = courseProgress(course);
    return h('div', { class: 'course-prog' },
      h('b', null, '진도 ' + c.pct + '%'),
      progressBar(c.reached, c.total, c.live),
      h('span', null, '자료 ' + course.files.length + '개 중 ' + c.doneCount + '개 완료 · ' + c.nextText));
  }

  /** 강의가 둘 이상이면 맨 위에 분반별 진도를 한 줄씩 나란히 보여 준다 */
  function progressOverview() {
    const rows = P.courses.filter((c) => c.files.length);
    if (rows.length < 2) return null;
    return h('div', { class: 'card prog-over' },
      h('div', { class: 'prog-over-head' }, h('b', null, '분반별 진도'), h('span', { class: 'small muted' }, '수업을 종료할 때마다 어디까지 나갔는지 기록돼요.')),
      rows.map((course) => {
        const c = courseProgress(course);
        return h('a', { class: 'prog-over-row', href: '#course-' + course.code },
          h('span', { class: 'n' }, courseLine(course)),
          progressBar(c.reached, c.total, c.live),
          h('span', { class: 'p' }, c.pct + '%'),
          h('span', { class: 'x' }, c.nextText + (c.last && !c.live ? ' · 마지막 수업 ' + dayText(c.last) : '')));
      }));
  }

  // ───────────────────────── 강의 목록 ─────────────────────────

  function fileRow(lec) {
    const sample = lec.source === 'sample';
    return h('div', { class: 'file-row' },
      h('div', { class: 'info' },
        h('div', { class: 't' }, lectureLine(lec), ' ', statusPill(lec.status)),
        h('div', { class: 's' }, '슬라이드 ' + lec.slideCount + '쪽 · 입장 ' + lec.joined + '명 · 질문 ' + lec.questions + '건' + (sample ? ' · 샘플' : '')),
        fileProgress(lec)),
      h('a', { class: 'btn primary sm', href: '/p/' + lec.code }, icon('screen', 16), '수업 화면 열기'),
      sample ? null : h('a', { class: 'btn sm', href: '/p/' + lec.code + '/edit' }, icon('edit', 16), '자료 수정'),
      sample ? null : h('button', { class: 'btn danger sm', 'aria-label': lec.title + ' 삭제', onclick: () => removeFile(lec) }, icon('trash', 16)));
  }

  function courseCard(course) {
    const open = P.adding === course.code;
    const card = h('div', { class: 'card', id: 'course-' + course.code },
      h('div', { class: 'lec' },
        h('div', { class: 'info' },
          h('div', { class: 't' }, courseLine(course), course.sample ? h('span', { class: 'pill', style: 'margin-left:6px' }, '샘플') : null),
          h('div', { class: 's' }, '강의자료 ' + course.files.length + '개 · 입장 코드 ', h('b', { class: 'mono' }, course.code))),
        h('button', {
          class: 'btn sm', disabled: !course.files.length, title: course.files.length ? '' : '강의자료를 먼저 올려 주세요',
          onclick: () => openQrModal({ joinCode: course.code, courseName: course.courseName, section: course.section }),
        }, icon('qr', 16), 'QR'),
        h('button', { class: 'btn sm' + (open ? ' on' : ''), 'aria-expanded': open ? 'true' : 'false', onclick: () => toggleAdd(course.code) }, icon('upload', 16), open ? '자료 추가 닫기' : '자료 추가'),
        course.sample ? null : h('button', { class: 'btn danger sm', 'aria-label': courseLine(course) + ' 강의 삭제', onclick: () => removeCourse(course) }, icon('trash', 16))),
      courseProgressLine(course),
      course.files.length
        ? h('div', { class: 'file-rows' }, course.files.map(fileRow))
        : h('p', { class: 'small muted', style: 'margin-top:10px' }, '아직 강의자료가 없어요. "자료 추가"를 눌러 PDF를 올려 주세요. 여러 개를 한꺼번에 올릴 수 있어요.'));
    if (open) card.append(panel.el);
    return card;
  }

  function renderList() {
    clear(listEl, P.courses.length
      ? [progressOverview(), ...P.courses.map(courseCard)]
      : h('p', { class: 'muted' }, '아직 강의가 없어요. 아래에서 강의를 추가해 주세요.'));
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

  async function removeCourse(course) {
    if (P.busy) return;
    const n = course.files.length;
    if (!confirm('"' + courseLine(course) + '" 강의' + (n ? '와 그 안의 강의자료 ' + n + '개, 질문 기록을 모두' : '를') + ' 삭제할까요? 되돌릴 수 없어요.')) return;
    try {
      await api('/api/courses/' + course.code, { method: 'DELETE' });
      toast('삭제했어요.');
      loadList();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  newCourseForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(newCourseForm);
    const button = newCourseForm.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const { course } = await api('/api/courses', { method: 'POST', body: { courseName: data.get('courseName'), section: data.get('section') } });
      newCourseForm.reset();
      toast('강의를 추가했어요. 이제 강의자료를 올려 주세요.');
      if (!P.busy) {
        P.adding = course.code; // 바로 자료를 올릴 수 있게 열어 둔다
        panel.clearResult();
      }
      await loadList();
      const card = document.getElementById('course-' + course.code);
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  function toggleAdd(code) {
    if (P.busy) return toast('강의자료를 올리는 중이에요. 끝난 뒤에 눌러 주세요.', 'error');
    P.adding = P.adding === code ? null : code;
    panel.clearResult();
    renderList();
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
    const made = await api('/api/lectures', { method: 'POST', body: { courseCode, title, week, source: 'pdf', pages } });
    let pdfSaved = true;
    try {
      await api('/api/lectures/' + made.lecture.code + '/pdf', { method: 'PUT', raw: blob, contentType: 'application/pdf' });
    } catch (err) {
      pdfSaved = false;
    }
    return { lecture: made.lecture, analysis: made.analysis, pdfSaved };
  }

  const panel = (function buildPanel() {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '올리는 방식' });
    const segBtn = (mode, label) => h('button', { type: 'button', 'data-mode': mode, onclick: () => setMode(mode) }, label);
    const eclassBtn = segBtn('eclass', 'e-Class에서 불러오기');
    eclassBtn.hidden = true;
    seg.append(segBtn('pdf', 'PDF 파일'), segBtn('manual', '직접 입력'), eclassBtn);

    // PDF 파일 (여러 개)
    const pdfInput = h('input', { class: 'input', type: 'file', accept: 'application/pdf,.pdf', multiple: true, 'aria-label': 'PDF 파일 (여러 개 선택 가능)' });
    const pdfPicked = h('p', { class: 'tiny muted', style: 'margin-top:4px' });
    pdfInput.addEventListener('change', () => {
      const files = [...pdfInput.files];
      pdfPicked.textContent = files.length ? files.length + '개 선택: ' + files.map((f) => f.name).join(', ') : '';
    });
    const pdfBox = h('div', null,
      pdfInput,
      pdfPicked,
      h('p', { class: 'tiny muted', style: 'margin-top:4px' },
        'PDF를 여러 개 한꺼번에 고를 수 있어요. 파일 하나가 강의자료 하나가 되고, 파일 이름이 자료 제목이 돼요. PPT는 PowerPoint에서 PDF로 저장한 뒤 올려 주세요. 스캔한 이미지 PDF처럼 글이 뽑히지 않는 자료는 "직접 입력"을 쓰거나, 올린 뒤 "자료 수정"에서 채울 수 있어요. (파일당 최대 40MB) 시험해 볼 PDF가 없다면 ',
        h('a', { href: '/samples/week8-stack-queue.pdf', download: true }, '샘플 PDF(8주차 스택과 큐)'), '를 내려받아 올려 보세요.'));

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

    function setMode(mode) {
      if (P.busy) return;
      P.mode = mode;
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
      pdfBox.hidden = mode !== 'pdf';
      manualBox.hidden = mode !== 'manual';
      ecBox.hidden = mode !== 'eclass';
      submit.textContent = mode === 'pdf' ? '분석하고 등록하기' : mode === 'eclass' ? '불러와서 등록하기' : '등록하기';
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
              h('div', { class: 's' }, r.analysis.length + '쪽 · 글이 있는 쪽 ' + withText + '/' + r.analysis.length + (r.pdfSaved === false ? ' · PDF 원본 저장은 실패해서 발표 화면에는 글만 표시돼요' : ''))),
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
        submit.disabled = false;
        progress.textContent = '';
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
    document.getElementById('engine').append(h('span', { class: 'pill' + (e.engine === 'claude' ? ' live' : ''), title: e.note || '' }, e.engine === 'claude' ? 'AI: Claude' : 'AI: 모의 엔진'));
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
      document.getElementById('account').prepend(h('span', { class: 'pill warn', style: 'margin-right:6px' }, '게스트'));
      listEl.before(h('p', { class: 'notice-bar info', style: 'margin-bottom:12px' }, '게스트로 둘러보는 중이에요. 샘플 강의와 게스트가 만든 강의만 보이고, 샘플 자료는 고치거나 지울 수 없어요. 강의를 새로 추가해서 자료를 올려 볼 수 있어요.'));
    }
    // e-Class 연동은 .env 에 주소와 토큰이 있고, 서버를 켠 PC 에서 열었을 때만 보인다 (게스트에게는 보이지 않는다)
    if (!guest && info.eclass && info.eclass.enabled && info.eclass.local) panel.enableEclass(info.eclass.host);
  }).catch(() => {});

  // 수업 화면에 다녀오면 수업 상태·질문 수가 바뀌어 있으므로 목록을 다시 읽는다
  window.addEventListener('pageshow', (e) => { if (e.persisted) loadList(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !P.busy) loadList(); });
  loadList();
})();
