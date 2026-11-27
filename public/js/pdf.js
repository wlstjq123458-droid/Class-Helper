/* PDF 처리 (교수 화면 전용): 글 추출과 발표 모드 표시에 pdf.js 를 사용한다.
   pdf.js 는 필요할 때만 CDN 에서 내려받으므로, 이 기능에는 인터넷 연결이 필요하다. */
(function () {
  'use strict';
  const BASE = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
  const CMAPS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/'; // 한글 등 CJK 글꼴 해석용

  let loading = null;
  function loadPdfjs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = BASE + '/pdf.min.js';
        script.onload = () => {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + '/pdf.worker.min.js';
          resolve(window.pdfjsLib);
        };
        script.onerror = () => {
          loading = null;
          reject(new Error('PDF 처리 도구를 내려받지 못했어요. 인터넷 연결을 확인해 주세요.'));
        };
        document.head.append(script);
      });
    }
    return loading;
  }

  /** source: { data: Uint8Array } 또는 { url: '/files/CODE.pdf' } */
  async function openPdf(source) {
    const pdfjs = await loadPdfjs();
    return pdfjs.getDocument(Object.assign({ cMapUrl: CMAPS, cMapPacked: true }, source)).promise;
  }

  /** PDF 파일 → 쪽별 글. 같은 높이(y)에 있는 조각을 한 줄로 묶는다. */
  async function extractPages(file, onProgress) {
    const doc = await openPdf({ data: new Uint8Array(await file.arrayBuffer()) });
    const pages = [];
    for (let no = 1; no <= doc.numPages; no++) {
      const page = await doc.getPage(no);
      const content = await page.getTextContent();
      const lines = [];
      let line = '';
      let lastY = null;
      for (const item of content.items) {
        if (typeof item.str !== 'string') continue;
        const y = item.transform ? item.transform[5] : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 3 && line.trim()) {
          lines.push(line);
          line = '';
        }
        line += item.str;
        if (item.hasEOL) {
          lines.push(line);
          line = '';
          lastY = null;
        } else if (y !== null) {
          lastY = y;
        }
      }
      if (line.trim()) lines.push(line);
      pages.push({ text: lines.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n') });
      if (onProgress) onProgress(no, doc.numPages);
    }
    return pages;
  }

  /** PDF 한 쪽을 캔버스로 그린다 (발표 모드). 가로 1920px 기준으로 선명하게. */
  async function renderPage(doc, no) {
    const page = await doc.getPage(no);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1920 / natural.width, 3) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas;
  }

  window.CH.pdf = { openPdf, extractPages, renderPage };
})();
