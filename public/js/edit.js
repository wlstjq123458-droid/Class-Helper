/* 교수 화면 ③: 강의자료 수정. 직접 입력한 자료를 고치거나, PDF 에서 잘못 뽑힌 글을 바로잡는다. */
(function () {
  'use strict';
  const { h, clear, icon, api, toast, courseLine, lectureLine } = CH;

  const code = (location.pathname.split('/')[2] || '').toUpperCase();
  const base = '/api/lectures/' + code;
  const $ = (id) => document.getElementById(id);
  const saveBtn = $('save');
  let editor = null;
  let dirty = false;

  function setDirty(value) {
    dirty = value;
    saveBtn.disabled = !value;
    $('dirty').textContent = value ? '저장하지 않은 변경이 있어요' : '';
  }

  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });

  async function save() {
    saveBtn.disabled = true;
    try {
      const data = await api(base + '/slides', { method: 'PUT', body: { slides: editor.getSlides() } });
      setDirty(false);
      toast('저장했어요. 다음 질문부터 고친 내용으로 답해요.');
      clear($('result'),
        h('p', { class: 'notice-bar ok' }, data.analysis.length + '쪽을 저장했어요.'),
        h('div', { class: 'row wrap', style: 'margin-top:10px' },
          h('a', { class: 'btn primary', href: '/p/' + code }, icon('screen', 16), '수업 화면 열기'),
          h('a', { class: 'btn', href: '/p' }, '강의자료 목록')));
    } catch (err) {
      toast(err.message, 'error');
      saveBtn.disabled = !dirty;
    }
  }

  async function init() {
    try {
      const data = await api(base + '/slides');
      const lec = data.lecture;
      const edit = data.edit;
      document.title = lectureLine(lec) + ' · 강의자료 수정';
      $('title').textContent = '강의자료 수정 · ' + lectureLine(lec);
      // #3 학생에게 보이는 입장 코드는 강의(분반) 코드 하나다. 자료 코드(lec.code)는 주소에만 쓴다
      $('subtitle').textContent = courseLine(lec) + (lec.joinCode ? ' · 학생 입장 코드 ' + lec.joinCode : '');

      if (!edit.canEdit) {
        clear($('notices'), h('p', { class: 'notice-bar warn' }, '샘플 강의는 화면에서 수정할 수 없어요. 새 강의자료를 "직접 입력"으로 등록하면 자유롭게 고칠 수 있어요.'));
        clear($('editor'), h('a', { class: 'btn', href: '/p' }, '강의자료 목록으로'));
        return;
      }
      const notices = [];
      if (edit.hasPdf) {
        notices.push(h('p', { class: 'notice-bar info', style: 'margin-bottom:10px' }, 'PDF로 올린 자료예요. 여기서 고치는 것은 AI가 답할 때 근거로 삼는 글이에요. 발표 화면에는 PDF 원본이 그대로 나오고, 쪽 수는 바꿀 수 없어요. 글이 비어 있거나 잘못 뽑힌 쪽을 채워 주세요.'));
      } else if (edit.hasQuestions) {
        notices.push(h('p', { class: 'notice-bar info', style: 'margin-bottom:10px' }, '이미 질문이 달린 자료라서 슬라이드를 추가하거나 지울 수는 없고, 글만 고칠 수 있어요. 이미 만들어진 답변은 바뀌지 않아요.'));
      }
      clear($('notices'), notices);
      editor = CH.slideEditor($('editor'), { slides: data.slides, canChangeCount: edit.canChangeCount, onChange: () => setDirty(true) });
      saveBtn.addEventListener('click', save);
    } catch (err) {
      clear($('editor'), h('p', { class: 'notice-bar error' }, err.message));
    }
  }

  init();
})();
