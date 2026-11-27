'use strict';
/**
 * 데이터 저장소 (데모용)
 * 메모리에 두고, 바뀔 때마다 data/store.json 파일로 저장합니다.
 * 실제 서비스에서는 이 파일만 교내 전용 DB(PostgreSQL 등) 연동으로 바꾸면 됩니다.
 *
 * lecture(강의자료 1개 = 수업 1회) 구조
 *   code, courseName, section, week, title, professor, source, slides[], aliases[], hasPdf
 *   session  : { status: 'idle' | 'live' | 'ended', currentSlide, startedAt, endedAt }
 *   students : { [id]: { id, deviceId, nickname, joinedAt, simulated, thread[] } }   ← 학번·이름 없음
 *   clusters : 질문 묶음 목록
 *   stats    : { aiCalls, tokensUsed, blocked, estimated }  (재사용 횟수·절약 토큰은 clusters 에서 계산)
 */
const fs = require('fs');
const path = require('path');
const { sampleLecture, SAMPLE_CODE } = require('./sample');

// 저장 위치는 DATA_DIR 환경 변수로 바꿀 수 있다 (기본: 프로젝트의 data 폴더)
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const state = { lectures: {}, audit: [] }; // audit: 관리자가 작성자를 확인한 기록

function freshClassroom() {
  return {
    session: { status: 'idle', currentSlide: 1, startedAt: null, endedAt: null },
    students: {},
    clusters: [],
    stats: { aiCalls: 0, tokensUsed: 0, blocked: 0, estimated: false },
    seq: 0,
  };
}

let saveTimer = null;
/** 잦은 변경을 모아 0.4초 뒤 한 번만 파일에 쓴다. */
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = STORE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, STORE_FILE);
    } catch (err) {
      console.error('[저장 실패]', err.message);
    }
  }, 400);
  saveTimer.unref();
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (raw && raw.lectures) state.lectures = raw.lectures;
    if (raw && Array.isArray(raw.audit)) state.audit = raw.audit;
  } catch {
    // 첫 실행이거나 파일이 없으면 빈 상태에서 시작
  }
  // 샘플 강의는 항상 있고, 슬라이드 내용은 코드(lib/sample.js)의 최신본을 따른다
  const existing = state.lectures[SAMPLE_CODE];
  state.lectures[SAMPLE_CODE] = {
    ...freshClassroom(),
    ...(existing || {}),
    ...structuredClone(sampleLecture),
    createdAt: (existing && existing.createdAt) || 0,
  };
  // 서버가 꺼질 때 처리 중이던 임시 상태 정리
  for (const lecture of Object.values(state.lectures)) {
    for (const c of lecture.clusters || []) {
      delete c.detailPending;
      if (c.status === 'pending') c.status = c.answer ? 'answered' : 'no_source';
    }
  }
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I 제외
function newCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!state.lectures[code]) return code;
  }
}

function getLecture(code) {
  return state.lectures[String(code || '').toUpperCase()] || null;
}

function listLectures() {
  return Object.values(state.lectures).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function createLecture(meta) {
  const lecture = { ...meta, code: newCode(), createdAt: Date.now(), ...freshClassroom() };
  state.lectures[lecture.code] = lecture;
  save();
  return lecture;
}

function deleteLecture(code) {
  if (code === SAMPLE_CODE || !state.lectures[code]) return false;
  delete state.lectures[code];
  try {
    fs.unlinkSync(pdfPath(code));
  } catch {
    // PDF 를 올리지 않은 강의
  }
  save();
  return true;
}

/** 질문·학생·통계를 지우고 수업 시작 전 상태로 되돌린다 (강의자료는 유지). */
function resetClassroom(lecture) {
  Object.assign(lecture, freshClassroom());
  save();
}

function pdfPath(code) {
  return path.join(UPLOAD_DIR, `${code}.pdf`);
}

function savePdf(lecture, buffer) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(pdfPath(lecture.code), buffer);
  lecture.hasPdf = true;
  save();
}

/** 관리자의 작성자 확인 기록을 남긴다. 지우는 기능은 일부러 두지 않았다. */
function addAudit(entry) {
  state.audit.push({ at: Date.now(), ...entry });
  save();
}

function listAudit(limit = 200) {
  return state.audit.slice(-limit).reverse();
}

module.exports = {
  load,
  save,
  addAudit,
  listAudit,
  getLecture,
  listLectures,
  createLecture,
  deleteLecture,
  resetClassroom,
  pdfPath,
  savePdf,
  SAMPLE_CODE,
};
