/* 슬라이드 편집기: 강의자료를 한 장씩 직접 적거나 고친다. (새 자료 등록 화면과 자료 수정 화면이 함께 쓴다)
   사용: const editor = CH.slideEditor(container, { slides: [{ title, text }], canChangeCount: true });
         editor.getSlides() → [{ title, text }] */
(function () {
  'use strict';
  const { h, clear, icon, toast, modal } = CH;

  /** "---" 만 있는 줄로 나눈 글 → 슬라이드 목록. 각 덩어리의 첫 줄이 제목이 된다. */
  function parsePasted(text) {
    return String(text || '')
      .split(/\n\s*-{3,}\s*(?:\n|$)/)
      .map((chunk) => chunk.replace(/\r/g, '').trim())
      .filter(Boolean)
      .map((chunk) => {
        const lines = chunk.split('\n');
        return { title: lines[0].trim(), text: lines.slice(1).join('\n').trim() };
      });
  }

  function slideEditor(container, options) {
    const canChangeCount = !options || options.canChangeCount !== false;
    const onChange = (options && options.onChange) || function () {};
    let slides = ((options && options.slides) || []).map((s) => ({ title: s.title || '', text: s.text || '' }));
    if (!slides.length) slides = [{ title: '', text: '' }];

    const grow = (ta) => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(Math.max(ta.scrollHeight + 2, 96), 420) + 'px';
    };

    function move(from, to) {
      if (to < 0 || to >= slides.length) return;
      const [item] = slides.splice(from, 1);
      slides.splice(to, 0, item);
      render();
      onChange();
    }

    function card(slide, i) {
      const title = h('input', { class: 'input', maxlength: '100', placeholder: '슬라이드 제목 (예: 스택이란?)', 'aria-label': (i + 1) + '쪽 제목', value: slide.title });
      const text = h('textarea', { class: 'input', rows: '4', maxlength: '20000', placeholder: '이 슬라이드의 내용이나 설명을 적어요. AI는 여기 적힌 내용만 근거로 답해요.', 'aria-label': (i + 1) + '쪽 내용' });
      text.value = slide.text;
      const count = h('span', { class: 'tiny muted' });
      const sync = () => {
        slide.title = title.value;
        slide.text = text.value;
        count.textContent = text.value.length + '자';
      };
      title.addEventListener('input', () => { sync(); onChange(); });
      // 제목에서 Enter 를 누르면 (등록 폼이 제출되지 않고) 내용 칸으로 넘어간다
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          text.focus();
        }
      });
      text.addEventListener('input', () => { sync(); grow(text); onChange(); });
      sync();
      setTimeout(() => grow(text), 0);

      const tools = canChangeCount
        ? [
            h('button', { class: 'btn ghost sm', type: 'button', disabled: i === 0, 'aria-label': (i + 1) + '쪽을 위로', onclick: () => move(i, i - 1) }, '위로'),
            h('button', { class: 'btn ghost sm', type: 'button', disabled: i === slides.length - 1, 'aria-label': (i + 1) + '쪽을 아래로', onclick: () => move(i, i + 1) }, '아래로'),
            h('button', {
              class: 'btn ghost sm', type: 'button', disabled: slides.length === 1, 'aria-label': (i + 1) + '쪽 삭제', style: 'color:var(--danger)',
              onclick: () => {
                if ((slide.title || slide.text) && !confirm((i + 1) + '쪽을 삭제할까요?')) return;
                slides.splice(i, 1);
                render();
                onChange();
              },
            }, icon('trash', 15), '삭제'),
          ]
        : null;

      return h('div', { class: 'slide-card' },
        h('div', { class: 'row', style: 'margin-bottom:6px' }, h('span', { class: 'page-tag' }, 'p.' + (i + 1)), count, h('span', { class: 'spacer' }), tools),
        title,
        h('div', { style: 'height:6px' }),
        text);
    }

    function openPaste() {
      modal('여러 장 한꺼번에 붙여넣기', (box, close) => {
        const ta = h('textarea', { class: 'input', rows: '12', placeholder: '슬라이드 1 제목\n슬라이드 1 내용\n---\n슬라이드 2 제목\n슬라이드 2 내용', 'aria-label': '붙여넣을 내용' });
        const hasContent = slides.some((s) => s.title.trim() || s.text.trim());
        const apply = (replace) => {
          const parsed = parsePasted(ta.value);
          if (!parsed.length) {
            toast('붙여 넣은 내용이 없어요.', 'error');
            return;
          }
          const kept = replace ? [] : slides.filter((s) => s.title.trim() || s.text.trim());
          slides = kept.concat(parsed).slice(0, 300);
          render();
          onChange();
          close();
          toast(parsed.length + '장을 넣었어요.');
        };
        box.append(
          h('p', { class: 'small muted', style: 'margin-bottom:8px' }, '슬라이드 사이에 --- 만 있는 줄을 넣어 구분해요. 각 슬라이드의 첫 줄이 제목이 돼요.'),
          ta,
          h('div', { class: 'row wrap', style: 'margin-top:10px' },
            h('button', { class: 'btn primary', type: 'button', onclick: () => apply(false) }, hasContent ? '뒤에 이어 붙이기' : '넣기'),
            hasContent ? h('button', { class: 'btn', type: 'button', onclick: () => apply(true) }, '지금 내용을 지우고 넣기') : null,
            h('button', { class: 'btn ghost', type: 'button', onclick: close }, '취소')));
        setTimeout(() => ta.focus(), 0);
      });
    }

    function render() {
      clear(container,
        slides.map(card),
        canChangeCount
          ? h('div', { class: 'row wrap', style: 'margin-top:10px' },
              h('button', {
                class: 'btn', type: 'button', disabled: slides.length >= 300,
                onclick: () => {
                  slides.push({ title: '', text: '' });
                  render();
                  onChange();
                  const inputs = container.querySelectorAll('.slide-card input');
                  if (inputs.length) inputs[inputs.length - 1].focus();
                },
              }, '+ 슬라이드 추가'),
              h('button', { class: 'btn ghost', type: 'button', onclick: openPaste }, icon('copy', 15), '여러 장 한꺼번에 붙여넣기'),
              h('span', { class: 'small muted' }, '지금 ' + slides.length + '장'))
          : null);
    }

    render();
    return {
      /** 제목과 내용이 모두 빈 장은 뺀다 (쪽 수를 바꿀 수 없는 자료는 그대로 둔다) */
      getSlides() {
        const list = slides.map((s) => ({ title: s.title.trim(), text: s.text.trim() }));
        return canChangeCount ? list.filter((s) => s.title || s.text) : list;
      },
      reset() {
        slides = [{ title: '', text: '' }];
        render();
      },
    };
  }

  window.CH.slideEditor = slideEditor;
})();
