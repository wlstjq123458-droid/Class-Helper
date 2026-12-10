/* 복습노트를 이미지(PNG)나 PDF 파일로 저장한다.
 * 글꼴을 파일에 넣지 않아도 한글이 깨지지 않도록, 브라우저가 그린 그림을 그대로 저장한다.
 * (PDF 는 쪽마다 그림 한 장이 들어간다. 글자를 긁어 가려면 "텍스트 복사"를 쓴다.)
 * 서버에는 아무것도 보내지 않고 이 기기 안에서만 만든다.
 */
(function () {
  'use strict';

  const W = 1240; // A4 를 150dpi 로 그린 크기
  const PAGE_H = 1754;
  const M = 84; // 바깥 여백
  const INNER = W - M * 2;
  const LONG_MAX = 14000; // 긴 이미지 한 장의 최대 높이 (휴대폰 브라우저의 캔버스 한도 안쪽)

  const cssVar = (name, fallback) => (getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim() || fallback;

  /** 복습노트를 "한 줄씩 그리는 일"의 목록으로 바꾼다. 줄 단위라서 쪽이 바뀌는 곳에서 깔끔하게 나뉜다. */
  function layout(note) {
    const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const C = {
      text: '#1d2025', sub: '#5d636b', faint: '#8b9097', line: '#e3e5e8',
      primary: cssVar('--primary', '#3d5af1'), tint: '#f3f5f8', term: '#fbf6ea', example: '#eef6f1', check: '#f1effa',
    };
    const measure = document.createElement('canvas').getContext('2d');
    const font = (size, weight) => (weight || 400) + ' ' + size + 'px ' + family;
    const ops = [];
    const gap = (h) => ops.push({ h, draw() {} });

    /** 글을 너비에 맞춰 줄로 나눈다. 낱말 단위로 끊고, 낱말 하나가 줄보다 길면 글자 단위로 끊는다. */
    function wrap(text, f, width) {
      measure.font = f;
      const lines = [];
      for (const para of String(text == null ? '' : text).split(/\r?\n/)) {
        let line = '';
        for (const word of para.split(/(\s+)/)) {
          if (!word) continue;
          if (measure.measureText(line + word).width <= width) { line += word; continue; }
          if (line.trim()) lines.push(line.replace(/\s+$/, ''));
          line = '';
          if (/^\s+$/.test(word)) continue;
          let rest = word;
          while (measure.measureText(rest).width > width) {
            let n = rest.length - 1;
            while (n > 1 && measure.measureText(rest.slice(0, n)).width > width) n--;
            lines.push(rest.slice(0, n));
            rest = rest.slice(n);
          }
          line = rest;
        }
        lines.push(line.replace(/\s+$/, ''));
      }
      return lines;
    }

    /**
     * 글 한 덩어리. o: size, weight, color, indent(왼쪽 들여쓰기), bg(바탕색), bar(왼쪽 세로선 색), lh(줄 높이 배수),
     *   prefix(첫 줄 앞에 굵게 붙는 말), pad(바탕이 있을 때 위아래 여백), keep(다음 줄과 떨어지지 않게)
     */
    function block(text, o) {
      o = o || {};
      const size = o.size || 26;
      const f = font(size, o.weight);
      const lh = Math.round(size * (o.lh || 1.62));
      const boxX = M + (o.indent || 0);
      const padX = o.bg || o.bar ? 22 : 0;
      const textX = boxX + padX;
      const width = W - M - padX - textX;
      const pf = o.prefix ? font(size, 700) : null;
      let prefixW = 0;
      if (o.prefix) {
        measure.font = pf;
        prefixW = measure.measureText(o.prefix + '  ').width;
      }
      // 첫 줄은 앞에 붙는 말만큼 좁다. 나머지 줄은 그 뒤에 맞춰 들여 쓴다.
      const lines = wrap(text, f, width - prefixW);
      const pad = o.bg ? (o.pad == null ? 12 : o.pad) : 0;
      lines.forEach((line, i) => {
        const first = i === 0;
        const last = i === lines.length - 1;
        const h = lh + (first ? pad : 0) + (last ? pad : 0);
        ops.push({
          h,
          keep: o.keep && last,
          draw(ctx, y) {
            if (o.bg) { ctx.fillStyle = o.bg; ctx.fillRect(boxX, y, W - M - boxX, h + 1); }
            if (o.bar) { ctx.fillStyle = o.bar; ctx.fillRect(boxX, y, 5, h + 1); }
            const base = y + (first ? pad : 0) + lh / 2;
            ctx.textBaseline = 'middle';
            if (first && o.prefix) { ctx.font = pf; ctx.fillStyle = o.prefixColor || o.color || C.text; ctx.fillText(o.prefix, textX, base); }
            ctx.font = f;
            ctx.fillStyle = o.color || C.text;
            ctx.fillText(line, textX + prefixW, base);
          },
        });
      });
    }
    const rule = (color, h) => ops.push({ h: h || 2, draw(ctx, y) { ctx.fillStyle = color; ctx.fillRect(M, y, INNER, h || 2); } });

    const lec = note.lecture;
    block('Class Helper 복습 자료', { size: 22, weight: 700, color: C.primary });
    gap(6);
    block((lec.courseName || '') + (lec.section ? ' ' + lec.section : ''), { size: 24, color: C.sub });
    block((lec.week ? lec.week + '주차 · ' : '') + lec.title, { size: 42, weight: 800, lh: 1.4 });
    gap(4);
    block(note.nickname + ' (익명) · ' + new Date().toLocaleDateString('ko-KR') + (note.ready ? '' : ' · 수업 중에 저장한 미리보기'), { size: 22, color: C.faint });
    gap(18);
    rule(C.primary, 4);
    gap(26);

    block(note.guide.by === 'claude' ? 'AI 복습 안내' : '복습 안내', { size: 22, weight: 700, color: C.primary, bg: C.tint, pad: 14, keep: true });
    block(note.guide.text, { size: 25, bg: C.tint, pad: 14 });

    let count = 0;
    const section = (title, items) => {
      if (!items.length) return;
      gap(40);
      block(title, { size: 30, weight: 800, keep: true });
      gap(8);
      rule(C.line);
      items.forEach((it) => {
        count++;
        gap(26);
        block(it.myText, { size: 29, weight: 700, lh: 1.5, prefix: 'Q' + count + '.', prefixColor: C.primary, keep: true });
        block('p.' + it.slideNo + ' ' + it.slideTitle + (it.count > 1 ? ' · ' + it.count + '명이 같이 궁금해함' : ''), { size: 21, color: C.faint, keep: it.status === 'answered' });
        gap(10);
        if (it.status !== 'answered') {
          block(it.status === 'pending' ? '답변을 만들고 있어요.' : '강의자료에 없는 내용이라 교수님께 전달됐어요.', { size: 24, color: C.sub, bg: C.tint });
          return;
        }
        block(it.answer, { size: 25, bg: C.tint, bar: C.primary, prefix: it.answerBy === 'professor' ? '교수님 답변' : '답변', prefixColor: C.primary });
        if (it.detail) block(it.detail, { size: 24, bg: C.tint, bar: C.primary, prefix: '풀어 쓴 설명', prefixColor: C.primary, color: C.sub });
        if (it.professor) block(it.professor, { size: 25, bg: C.tint, bar: C.primary, prefix: '교수님 답변', prefixColor: C.primary });
        if (it.sources && it.sources.length) block('근거: ' + it.sources.map((p) => 'p.' + p).join(', '), { size: 20, color: C.faint, bg: C.tint, bar: C.primary, pad: 8 });
        const s = it.study;
        if (!s) return;
        if (s.terms.length) {
          gap(8);
          block('용어', { size: 20, weight: 700, color: '#8a5a00', bg: C.term, pad: 8, keep: true });
          s.terms.forEach((t) => block(t.meaning, { size: 24, bg: C.term, pad: 7, prefix: t.term, prefixColor: '#8a5a00' }));
        }
        if (s.examples.length) {
          gap(8);
          block('예시', { size: 20, weight: 700, color: '#1d7a52', bg: C.example, pad: 8, keep: true });
          s.examples.forEach((x) => block(x, { size: 24, bg: C.example, pad: 7, prefix: '·', prefixColor: '#1d7a52' }));
        }
        if (s.check) {
          gap(8);
          block(s.check, { size: 24, bg: C.check, prefix: '스스로 확인', prefixColor: '#5a46a8' });
        }
      });
    };
    section('내가 한 질문', note.asked);
    section('같이 궁금해한 질문', note.joined);
    section('우리 반이 많이 한 질문', note.classTop);
    if (!count) {
      gap(40);
      block('아직 남긴 질문이 없어요. 수업 중에 질문하거나 "나도 궁금해요"를 누르면 여기에 정리돼요.', { size: 25, color: C.sub });
    }
    return { ops, family };
  }

  /** 줄 목록을 쪽으로 나눈다. limit 은 한 쪽에 담는 높이. */
  function paginate(ops, limit) {
    const pages = [[]];
    let y = 0;
    ops.forEach((op, i) => {
      // keep 이 붙은 줄(제목, 질문)은 다음 줄과 같은 쪽에 둔다
      let need = op.h;
      for (let j = i; ops[j] && ops[j].keep && ops[j + 1]; j++) need += ops[j + 1].h;
      const page = pages[pages.length - 1];
      if (page.length && y + need > limit) {
        pages.push([]);
        y = 0;
        if (!op.draw || op.draw.length === 0) return; // 쪽 맨 위에 오는 빈 간격은 버린다
      }
      pages[pages.length - 1].push(op);
      y += op.h;
    });
    return pages;
  }

  function drawPage(ops, height, family, footer) {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, height);
    let y = M;
    for (const op of ops) {
      op.draw(ctx, y);
      y += op.h;
    }
    ctx.font = '400 19px ' + family;
    ctx.fillStyle = '#9aa0a6';
    ctx.textBaseline = 'middle';
    ctx.fillText('Class Helper · 수업 질문 도우미', M, height - M / 2);
    if (footer) {
      const w = ctx.measureText(footer).width;
      ctx.fillText(footer, W - M - w, height - M / 2);
    }
    return canvas;
  }

  const toBlob = (canvas, type, quality) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('이 브라우저에서는 그림을 만들지 못했어요.'))), type, quality));

  /** 긴 이미지 (보통 한 장. 아주 길면 여러 장으로 나눈다) */
  async function pngBlobs(note) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const { ops, family } = layout(note);
    const pages = paginate(ops, LONG_MAX - M * 2);
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      const height = pages[i].reduce((sum, op) => sum + op.h, 0) + M * 2;
      out.push(await toBlob(drawPage(pages[i], height, family, pages.length > 1 ? i + 1 + ' / ' + pages.length : ''), 'image/png'));
    }
    return out;
  }

  /** A4 쪽마다 JPEG 한 장을 넣은 PDF. JPEG 은 PDF 에 그대로 들어가므로 따로 압축하거나 글꼴을 넣을 필요가 없다. */
  async function pdfBlob(note) {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const { ops, family } = layout(note);
    const pages = paginate(ops, PAGE_H - M * 2);
    const images = [];
    for (let i = 0; i < pages.length; i++) {
      const blob = await toBlob(drawPage(pages[i], PAGE_H, family, i + 1 + ' / ' + pages.length), 'image/jpeg', 0.9);
      images.push(new Uint8Array(await blob.arrayBuffer()));
    }
    const enc = new TextEncoder();
    const parts = [];
    const offsets = [];
    let pos = 0;
    const push = (data) => {
      const bytes = typeof data === 'string' ? enc.encode(data) : data;
      parts.push(bytes);
      pos += bytes.length;
    };
    const obj = (no, dict, stream) => {
      offsets[no] = pos;
      push(no + ' 0 obj\n' + dict + '\n');
      if (stream) {
        push('stream\n');
        push(stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    };
    const PW = 595.28;
    const PH = 841.89; // A4 (포인트)
    push('%PDF-1.4\n%âãÏÓ\n');
    // 1: 문서, 2: 쪽 목록, 그 뒤로 쪽마다 (쪽, 그리는 명령, 그림) 세 개씩
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Count ' + images.length + ' /Kids [' + images.map((_, i) => 3 + i * 3 + ' 0 R').join(' ') + '] >>');
    images.forEach((jpeg, i) => {
      const page = 3 + i * 3;
      const content = enc.encode('q ' + PW + ' 0 0 ' + PH + ' 0 0 cm /Im0 Do Q');
      obj(page, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /XObject << /Im0 ' + (page + 2) + ' 0 R >> >> /Contents ' + (page + 1) + ' 0 R >>');
      obj(page + 1, '<< /Length ' + content.length + ' >>', content);
      obj(page + 2, '<< /Type /XObject /Subtype /Image /Width ' + W + ' /Height ' + PAGE_H + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>', jpeg);
    });
    const total = 2 + images.length * 3;
    const xref = pos;
    push('xref\n0 ' + (total + 1) + '\n0000000000 65535 f \n');
    for (let no = 1; no <= total; no++) push(String(offsets[no]).padStart(10, '0') + ' 00000 n \n');
    push('trailer\n<< /Size ' + (total + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return { blob: new Blob(parts, { type: 'application/pdf' }), pages: images.length };
  }

  /** 파일을 이 기기에 저장한다. 휴대폰에서는 공유 창(사진에 저장, 파일에 저장)을 먼저 써 본다. */
  async function saveFiles(files) {
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files })) {
      try {
        await navigator.share({ files });
        return 'shared';
      } catch (e) {
        if (e && e.name === 'AbortError') return 'cancelled';
        // 공유를 쓰지 못하면 아래의 내려받기로 간다
      }
    }
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    return 'saved';
  }

  const baseName = (note) => ('복습자료_' + note.lecture.courseName + (note.lecture.week ? '_' + note.lecture.week + '주차' : '')).replace(/[\\/:*?"<>|\s]+/g, '_');

  async function savePng(note) {
    const blobs = await pngBlobs(note);
    return saveFiles(blobs.map((b, i) => new File([b], baseName(note) + (blobs.length > 1 ? '_' + (i + 1) : '') + '.png', { type: 'image/png' })));
  }

  async function savePdf(note) {
    const { blob } = await pdfBlob(note);
    return saveFiles([new File([blob], baseName(note) + '.pdf', { type: 'application/pdf' })]);
  }

  window.CH = window.CH || {};
  window.CH.noteFile = { savePng, savePdf, pngBlobs, pdfBlob };
})();
