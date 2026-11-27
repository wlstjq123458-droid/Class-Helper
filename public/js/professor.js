/* 교수 화면 ①: 강의자료 목록과 업로드 */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine, statusPill, openQrModal } = CH;

  const listEl = document.getElementById('list');
  const form = document.getElementById('upload');
  const progress = document.getElementById('progress');
  const result = document.getElementById('result');
  const submit = document.getElementById('submit');
  let mode = 'pdf';
  const manual = CH.slideEditor(document.getElementById('manual-editor'), { canChangeCount: true });

  async function loadList() {
    try {
      const { lectures } = await api('/api/lectures');
      clear(listEl, lectures.map((lec) => h('div', { class: 'card lec' },
        h('div', { class: 'info' },
          h('div', { class: 't' }, courseLine(lec) + ' · ' + lectureLine(lec), ' ', statusPill(lec.status)),
          h('div', { class: 's' },
            '슬라이드 ' + lec.slideCount + '쪽 · 입장 ' + lec.joined + '명 · 질문 ' + lec.questions + '건 · 입장 코드 ',
            h('b', { class: 'mono' }, lec.code),
            lec.source === 'sample' ? ' · 샘플' : '')),
        h('a', { class: 'btn primary sm', href: '/p/' + lec.code }, icon('screen', 16), '수업 화면 열기'),
        h('button', { class: 'btn sm', onclick: () => openQrModal(lec) }, icon('qr', 16), 'QR'),
        lec.source === 'sample' ? null : h('a', { class: 'btn sm', href: '/p/' + lec.code + '/edit' }, icon('edit', 16), '자료 수정'),
        lec.source === 'sample' ? null : h('button', { class: 'btn danger sm', 'aria-label': '삭제', onclick: () => removeLecture(lec) }, icon('trash', 16)))));
    } catch (err) {
      clear(listEl, h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  async function removeLecture(lec) {
    if (!confirm('"' + lectureLine(lec) + '" 강의자료와 질문 기록을 모두 삭제할까요? 되돌릴 수 없어요.')) return;
    try {
      await api('/api/lectures/' + lec.code, { method: 'DELETE' });
      toast('삭제했어요.');
      loadList();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function setMode(next) {
    mode = next;
    form.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    document.getElementById('mode-pdf').hidden = mode !== 'pdf';
    document.getElementById('mode-manual').hidden = mode !== 'manual';
    document.getElementById('mode-eclass').hidden = mode !== 'eclass';
    submit.textContent = mode === 'pdf' ? '분석하고 등록하기' : mode === 'eclass' ? '불러와서 등록하기' : '등록하기';
    if (mode === 'eclass') loadCourses();
  }
  form.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  // ───────── e-Class 에서 불러오기 (토큰은 서버에만 있고, 이 화면은 서버가 읽어 온 목록만 받는다) ─────────
  const ec = { loaded: false, loading: false, courses: [], courseId: '', files: [], scope: null, fileId: null, filled: {} };
  const ecCourse = document.getElementById('ec-course');
  const ecFiles = document.getElementById('ec-files');
  const sizeText = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');

  /** 비어 있거나 앞서 자동으로 채운 칸만 채운다. 직접 적은 값은 건드리지 않는다. */
  function autoFill(name, value) {
    const input = form.elements[name];
    if (!input || (input.value && input.value !== ec.filled[name])) return;
    input.value = value;
    ec.filled[name] = value;
  }

  function fillFromCourse() {
    const course = ec.courses.find((c) => String(c.id) === ec.courseId);
    if (!course) return;
    const m = course.name.match(/^(.*?)\s*(\d+\s*분반)$/);
    autoFill('courseName', (m ? m[1] : course.name).slice(0, 40));
    autoFill('section', m ? m[2].slice(0, 20) : '');
  }

  function pickFile(file) {
    ec.fileId = file.id;
    autoFill('title', file.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 60));
  }

  function renderFiles(message) {
    if (message) return clear(ecFiles, message);
    if (!ec.courseId) return clear(ecFiles);
    const pdfCount = ec.files.filter((f) => f.pdf).length;
    return clear(ecFiles,
      ec.scope === 'shared'
        ? h('p', { class: 'notice-bar info', style: 'margin-bottom:8px' }, '이 계정으로는 과목의 "파일" 메뉴를 볼 수 없어서, 공지사항·과제·강의계획서에 첨부된 파일만 보여요. 주차학습·수업자료실처럼 e-Class에 덧붙은 별도 도구 안의 자료는 여기서 보이지 않아요.')
        : null,
      ec.files.length
        ? h('div', { class: 'pick-list', role: 'radiogroup', 'aria-label': '불러올 PDF' }, ec.files.map((f) => h('label', { class: 'pick' + (f.pdf ? '' : ' off') },
          h('input', { type: 'radio', name: 'ecFile', value: String(f.id), disabled: !f.pdf, checked: ec.fileId === f.id, onchange: () => pickFile(f) }),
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

  async function loadFiles() {
    const courseId = ec.courseId;
    ec.files = [];
    ec.scope = null;
    ec.fileId = null;
    if (!courseId) return renderFiles();
    renderFiles(h('p', { class: 'small muted' }, 'e-Class에서 파일 목록을 읽는 중…'));
    try {
      const data = await api('/api/eclass/courses/' + courseId + '/files');
      if (ec.courseId !== courseId) return; // 그 사이 다른 과목을 고름
      ec.files = data.files;
      ec.scope = data.scope;
      renderFiles();
    } catch (err) {
      if (ec.courseId === courseId) renderFiles(h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  async function loadCourses() {
    if (ec.loaded || ec.loading) return;
    ec.loading = true;
    try {
      const data = await api('/api/eclass/courses');
      ec.courses = data.courses;
      ec.loaded = true;
      clear(ecCourse,
        h('option', { value: '' }, data.courses.length ? '과목을 골라 주세요 (' + data.courses.length + '개)' : '이 계정에 과목이 없어요'),
        data.courses.map((c) => h('option', { value: String(c.id) }, c.name + (c.teaching ? ' · 담당' : ''))));
      renderFiles();
    } catch (err) {
      clear(ecCourse, h('option', { value: '' }, '과목을 불러오지 못했어요'));
      renderFiles(h('p', { class: 'notice-bar error' }, err.message));
    } finally {
      ec.loading = false;
    }
  }

  ecCourse.addEventListener('change', () => {
    ec.courseId = ecCourse.value;
    fillFromCourse();
    loadFiles();
  });

  /** 고른 PDF 를 서버를 거쳐 받아 온다. 받은 뒤에는 직접 올린 PDF 와 똑같이 처리한다. */
  async function fetchEclassPdf() {
    if (!ec.courseId) throw new Error('e-Class 과목을 골라 주세요.');
    if (!ec.fileId) throw new Error('불러올 PDF를 골라 주세요.');
    let res;
    try {
      res = await fetch('/api/eclass/courses/' + ec.courseId + '/files/' + ec.fileId + '/pdf');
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

  function showAnalysis(lecture, analysis, pdfSaved) {
    const withText = analysis.filter((a) => a.chars > 0 || a.title).length;
    clear(result,
      h('p', { class: 'notice-bar ok' }, analysis.length + '쪽을 분석해서 저장했어요. 이제 학생이 질문하면 이 자료를 근거로 답합니다.' + (pdfSaved === false ? ' (PDF 원본 저장은 실패해서 발표 모드에는 글만 표시돼요.)' : '')),
      analysis.length - withText > 0 || analysis.some((a) => a.chars === 0)
        ? h('p', { class: 'notice-bar warn', style: 'margin-top:8px' }, '글이 거의 없는 쪽이 있어요. 그 쪽에 대한 질문에는 답하지 못하니 "자료 수정"에서 내용을 채워 주세요.')
        : null,
      h('div', { class: 'row wrap', style: 'margin:10px 0' },
        h('a', { class: 'btn primary', href: '/p/' + lecture.code }, icon('screen', 16), '수업 화면 열기'),
        h('a', { class: 'btn', href: '/p/' + lecture.code + '/edit' }, icon('edit', 16), '자료 수정'),
        h('button', { class: 'btn', onclick: () => openQrModal(lecture) }, icon('qr', 16), 'QR 코드 확인'),
        h('span', { class: 'small muted' }, '입장 코드 ', h('b', { class: 'mono' }, lecture.code), ' · 글이 있는 쪽 ' + withText + '/' + analysis.length)),
      h('div', { style: 'max-height:320px;overflow:auto;border:1px solid var(--line);border-radius:8px' },
        h('table', { class: 't' },
          h('thead', null, h('tr', null, h('th', null, '쪽'), h('th', null, '제목'), h('th', null, '검색용 핵심어 (자동 추출)'), h('th', { class: 'num' }, '글자 수'))),
          h('tbody', null, analysis.map((a) => h('tr', null,
            h('td', null, 'p.' + a.no),
            h('td', null, a.title),
            h('td', null, a.keywords.length ? a.keywords.map((k) => h('span', { class: 'kw' }, k)) : h('span', { class: 'muted tiny' }, '없음')),
            h('td', { class: 'num' }, a.chars)))))));
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const meta = {
      courseName: data.get('courseName'),
      section: data.get('section'),
      week: data.get('week'),
      title: data.get('title'),
      professor: data.get('professor'),
      source: mode === 'manual' ? 'manual' : 'pdf',
    };
    const hasPdf = mode !== 'manual';
    let file = data.get('file');
    submit.disabled = true;
    clear(result);
    try {
      let pages;
      if (hasPdf) {
        if (mode === 'eclass') {
          progress.textContent = 'e-Class에서 PDF를 받아 오는 중…';
          file = await fetchEclassPdf();
        }
        if (!file || !file.size) throw new Error('PDF 파일을 선택해 주세요.');
        if (file.size > 40 * 1024 * 1024) throw new Error('PDF는 40MB 이하만 올릴 수 있어요.');
        progress.textContent = 'PDF에서 글을 추출하는 중…';
        pages = await CH.pdf.extractPages(file, (done, total) => { progress.textContent = 'PDF에서 글을 추출하는 중… ' + done + '/' + total + '쪽'; });
      } else {
        pages = manual.getSlides();
        if (!pages.length) throw new Error('슬라이드를 한 장 이상 적어 주세요.');
        // 제목 없이 내용만 적은 장은 서버가 첫 줄을 제목으로 쓴다
      }
      progress.textContent = '검색할 수 있는 형태로 저장하는 중…';
      const made = await api('/api/lectures', { method: 'POST', body: Object.assign(meta, { pages }) });
      let pdfSaved = null;
      if (hasPdf) {
        progress.textContent = 'PDF 원본을 저장하는 중…';
        try {
          await api('/api/lectures/' + made.lecture.code + '/pdf', { method: 'PUT', raw: file, contentType: 'application/pdf' });
          pdfSaved = true;
        } catch (err) {
          pdfSaved = false;
        }
      }
      progress.textContent = '';
      showAnalysis(made.lecture, made.analysis, pdfSaved);
      form.reset();
      manual.reset();
      ec.filled = {};
      ec.fileId = null;
      if (ec.loaded) {
        // 같은 과목에서 다음 자료를 이어서 불러올 수 있게 과목 선택은 남긴다
        ecCourse.value = ec.courseId;
        if (mode === 'eclass') fillFromCourse();
        renderFiles();
      }
      setMode(mode);
      loadList();
    } catch (err) {
      progress.textContent = '';
      clear(result, h('p', { class: 'notice-bar error' }, err.message));
    } finally {
      submit.disabled = false;
    }
  });

  api('/api/info').then((info) => {
    const e = info.engine;
    document.getElementById('engine').append(h('span', { class: 'pill' + (e.engine === 'claude' ? ' live' : ''), title: e.note || '' }, e.engine === 'claude' ? 'AI: Claude' : 'AI: 모의 엔진'));
    // e-Class 연동은 .env 에 주소와 토큰이 있고, 서버를 켠 PC 에서 열었을 때만 보인다
    if (info.eclass && info.eclass.enabled && info.eclass.local) {
      document.getElementById('seg-eclass').hidden = false;
      document.getElementById('ec-host').textContent = info.eclass.host;
    }
  }).catch(() => {});
  loadList();
})();
