'use strict';
/**
 * 데이터 저장소
 * 메모리에 두고, 바뀔 때마다 data/store.json 파일로 저장합니다.
 * DATABASE_URL 이 있으면 같은 내용을 전용 DB(lib/db.js)에도 저장하고, 켤 때 DB 의 것을 읽습니다.
 * (배포한 곳은 다시 배포할 때 파일을 지우기 때문입니다. DB 를 쓰지 못하면 파일만 씁니다.)
 *
 * course(강의 = 과목 + 분반) 구조
 *   code(학생이 들어오는 입장 코드), courseName, section, activeCode(지금 수업 중이거나 마지막으로 수업한 강의자료), sample
 *
 * lecture(강의자료 파일 1개) 구조. 질문·학생·통계는 강의자료마다 따로 보관한다.
 *   code, courseCode, courseName, section, week, title, professor, source, slides[], aliases[], hasPdf
 *   session  : { status: 'idle' | 'live' | 'ended', currentSlide, startedAt, endedAt, reached }
 *   progress : 수업 진도. 수업을 끝낼 때 남긴다 { reached, stoppedAt, endedAt, classes } (수업 전이면 null)
 *   students : { [id]: { id, deviceId, nickname, joinedAt, simulated, thread[] } }   ← 학번·이름 없음
 *   clusters : 질문 묶음 목록
 *   stats    : { aiCalls, tokensUsed, blocked, estimated }  (재사용 횟수·절약 토큰은 clusters 에서 계산)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sampleLecture, SAMPLE_CODE } = require('./sample');
const db = require('./db');

// 저장 위치는 DATA_DIR 환경 변수로 바꿀 수 있다 (기본: 프로젝트의 data 폴더)
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
// 관리자가 올린 첫 화면 소개 영상. DB 에는 강의 코드와 겹치지 않는 이름으로 넣는다 (강의 코드는 영문·숫자뿐이다)
const INTRO_FILE = path.join(UPLOAD_DIR, 'intro-video.mp4');
const INTRO_KEY = '@intro-video';

const LEGACY_SAMPLE_COURSE = 'DS03'; // 예전에 항상 넣어 두던 샘플 강의 "자료구조 3분반"의 코드 (자료는 SAMPLE_CODE)
// audit   : 관리자가 작성자를 확인한 기록
// accounts: 관리자 화면에서 추가한 로그인 계정 { role, id, name, salt, hash, createdAt, lastLoginAt } (비밀번호는 해시만)
// secret  : 로그인 쿠키 서명에 쓰는 임의의 값 (처음 필요할 때 만든다)
// settings: 관리자 화면에서 바꾼 설정 (예: 사용할 AI 모델)
// guestLog: 게스트 접속 기록 (접속 주소와 시간). 관리자만 본다.
// usage: 날짜별 AI 호출 합계 (호출 수와 토큰 수만. 질문 내용이나 누가 물었는지는 없다). 동작 기록 파일은 재배포하면 지워지므로 합계는 여기에 둔다.
const state = { lectures: {}, courses: {}, audit: [], accounts: [], secret: null, settings: {}, guestLog: [], usage: {} };

function freshClassroom() {
  return {
    session: { status: 'idle', currentSlide: 1, startedAt: null, endedAt: null },
    progress: null,
    students: {},
    clusters: [],
    quizzes: [], // 교수가 낸 객관식 문제
    stats: { aiCalls: 0, tokensUsed: 0, blocked: 0, estimated: false },
    seq: 0,
  };
}

let saveTimer = null;
/** 잦은 변경을 모아 0.4초 뒤 한 번만 쓴다. */
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(writeNow, 400);
  saveTimer.unref();
}

function writeNow() {
  saveTimer = null;
  let text;
  try {
    text = JSON.stringify(state);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STORE_FILE + '.tmp';
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, STORE_FILE);
  } catch (err) {
    console.error('[저장 실패]', err.message);
  }
  if (text && db.enabled()) pushDb(text);
}

// ── DB 에 쓰기: 한 번에 하나씩, 밀린 것은 가장 최근 내용만 쓴다 ──
let dbNext = null; // 다음에 쓸 내용
let dbBusy = null; // 쓰는 중이면 그 작업
let dbStale = false; // 마지막 쓰기가 실패해서 DB 가 뒤처져 있는지

function pushDb(text) {
  dbNext = text;
  if (!dbBusy) dbBusy = drainDb();
}

async function drainDb() {
  while (dbNext !== null) {
    const text = dbNext;
    dbNext = null;
    try {
      await db.writeDoc(text);
      if (dbStale) console.log('[DB 저장] 다시 저장되고 있어요.');
      dbStale = false;
    } catch (err) {
      if (!dbStale) console.error(`[DB 저장 실패] ${db.reason(err)} · 파일에는 저장했어요. 잠시 뒤 다시 시도해요.`);
      dbStale = true;
      setTimeout(() => {
        if (dbStale && dbNext === null && db.enabled()) pushDb(JSON.stringify(state));
      }, 15000).unref();
    }
  }
  dbBusy = null;
}

/** 아직 쓰지 않은 변경을 지금 쓴다. 서버가 꺼지기 직전에 부른다. */
async function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    writeNow();
  }
  if (db.enabled() && dbStale && dbNext === null) pushDb(JSON.stringify(state));
  if (dbBusy) await dbBusy;
}

/**
 * 서버를 켤 때 한 번 부른다. DB 를 쓸 수 있으면 DB 의 내용으로, 아니면 파일의 내용으로 시작한다.
 * DB 가 비어 있으면(처음 붙였을 때) 파일의 내용을 DB 로 옮긴다.
 */
async function init() {
  let raw = null;
  if (await db.connect()) {
    try {
      const text = await db.readDoc();
      if (text) raw = JSON.parse(text);
    } catch (err) {
      // 읽지 못한 채로 계속 쓰면 DB 에 있던 내용을 빈 내용으로 덮어쓰게 된다. DB 는 건드리지 않고 파일로만 간다.
      console.error(`[DB 읽기 실패] ${err instanceof SyntaxError ? '저장된 내용을 해석하지 못했어요' : db.reason(err)} · DB 는 그대로 두고 파일에 저장해요.`);
      await db.close();
      dbNote = 'DB 에 저장된 내용을 읽지 못했어요';
      raw = null;
    }
  }
  load(raw);
  if (!db.enabled()) return;
  try {
    await syncPdfs();
  } catch (err) {
    console.error(`[DB] PDF 를 맞추지 못했어요 (${db.reason(err)})`);
  }
  save(); // 켤 때의 상태(정리한 내용 포함)를 DB 에 한 번 써 둔다
}

/** 올린 PDF 를 DB 와 맞춘다: 파일이 없으면 DB 에서 꺼내 오고, DB 에 없으면 올려 둔다. */
async function syncPdfs() {
  const inDb = new Set(await db.listFiles());
  for (const lecture of Object.values(state.lectures)) {
    if (!lecture.hasPdf) continue;
    const file = pdfPath(lecture.code);
    const onDisk = fs.existsSync(file);
    if (onDisk && !inDb.has(lecture.code)) {
      await db.writeFile(lecture.code, fs.readFileSync(file));
    } else if (!onDisk) {
      const body = inDb.has(lecture.code) ? await db.readFile(lecture.code) : null;
      if (body) {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(file, body);
      } else {
        lecture.hasPdf = false; // 어디에도 없는 PDF 를 있다고 해 두면 수업 화면이 빈 채로 뜬다
      }
    }
  }
  // 관리자가 올린 소개 영상도 같은 방법으로 맞춘다
  if (state.settings.introVideo) {
    const onDisk = fs.existsSync(INTRO_FILE);
    if (onDisk && !inDb.has(INTRO_KEY)) {
      await db.writeFile(INTRO_KEY, fs.readFileSync(INTRO_FILE));
    } else if (!onDisk) {
      const body = inDb.has(INTRO_KEY) ? await db.readFile(INTRO_KEY) : null;
      if (body) {
        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        fs.writeFileSync(INTRO_FILE, body);
      } else {
        delete state.settings.introVideo; // 어디에도 없으면 기본 영상으로 돌아간다
      }
    }
  }
}

let dbNote = '';
/** 지금 어디에 저장하는지 (화면·시작 안내용. 접속 주소는 넣지 않는다) */
function storageInfo() {
  if (db.enabled()) return { kind: 'db', note: '' };
  return { kind: 'file', note: process.env.DATABASE_URL ? dbNote || db.note() : '' };
}

/** @param {object|null} fromDb DB 에서 읽은 내용. 없으면 파일에서 읽는다. */
function load(fromDb) {
  try {
    const raw = fromDb || JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (raw && raw.lectures) state.lectures = raw.lectures;
    if (raw && raw.courses) state.courses = raw.courses;
    if (raw && Array.isArray(raw.audit)) state.audit = raw.audit;
    if (raw && Array.isArray(raw.accounts)) state.accounts = raw.accounts;
    if (raw && typeof raw.secret === 'string') state.secret = raw.secret;
    if (raw && raw.settings && typeof raw.settings === 'object') state.settings = raw.settings;
    if (raw && Array.isArray(raw.guestLog)) state.guestLog = raw.guestLog;
    if (raw && raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)) state.usage = raw.usage;
  } catch {
    // 첫 실행이거나 파일이 없으면 빈 상태에서 시작
  }
  // 샘플 강의는 이제 기본으로 넣지 않는다. 교수 화면의 "과목 추가 → 샘플 데이터 추가"로 그 계정의 강의로 만든다(createSampleCourse).
  // 예전 버전이 항상 넣어 두던 샘플(주인 표시 없음)은 지운다. 그 강의에 따로 올린 자료가 있으면 자료와 강의는 보통 강의로 남긴다.
  const legacy = state.courses[LEGACY_SAMPLE_COURSE];
  if (legacy && legacy.sample && !legacy.owner) {
    const old = state.lectures[SAMPLE_CODE];
    if (old && old.source === 'sample' && old.courseCode === LEGACY_SAMPLE_COURSE) delete state.lectures[SAMPLE_CODE];
    if (Object.values(state.lectures).some((l) => l.courseCode === LEGACY_SAMPLE_COURSE)) delete legacy.sample;
    else delete state.courses[LEGACY_SAMPLE_COURSE];
  }
  // 강의(과목·분반) 단위가 생기기 전에 올린 강의자료는 과목명·분반이 같은 강의로 묶는다
  for (const lecture of listLectures()) {
    if (lecture.courseCode && state.courses[lecture.courseCode]) continue;
    const same = Object.values(state.courses).find((c) => c.courseName === lecture.courseName && (c.section || '') === (lecture.section || ''));
    lecture.courseCode = (same || createCourse({ courseName: lecture.courseName, section: lecture.section, createdAt: lecture.createdAt })).code;
  }
  for (const course of Object.values(state.courses)) {
    const active = state.lectures[course.activeCode];
    if (!active || active.courseCode !== course.code) course.activeCode = null;
  }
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
    if (!state.lectures[code] && !state.courses[code]) return code; // 강의와 강의자료가 같은 코드 공간을 쓴다
  }
}

function getLecture(code) {
  return state.lectures[String(code || '').toUpperCase()] || null;
}

/** 강의자료를 보이는 순서로. 교수가 순서를 옮기면 sortAt 이 생기고, 없으면 올린 순서(createdAt)다. */
const sortKey = (l) => (Number.isFinite(l.sortAt) ? l.sortAt : l.createdAt || 0);
function listLectures() {
  return Object.values(state.lectures).sort((a, b) => sortKey(a) - sortKey(b) || (a.createdAt || 0) - (b.createdAt || 0));
}

function getCourse(code) {
  return state.courses[String(code || '').toUpperCase()] || null;
}

function listCourses() {
  return Object.values(state.courses).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function createCourse({ courseName, section, createdAt }) {
  const course = { code: newCode(), courseName: courseName || '새 과목', section: section || '', createdAt: createdAt || Date.now(), activeCode: null };
  state.courses[course.code] = course;
  save();
  return course;
}

/** 이 강의에 올라온 강의자료 (올린 순서) */
function lecturesOf(courseCode) {
  return listLectures().filter((l) => l.courseCode === courseCode);
}

/**
 * 샘플 데이터(가상 강의 "자료구조 3분반"과 7주차 자료)를 새 강의로 만든다. 코드는 새로 뽑는다.
 * 만든 사람의 강의가 되고(주인 표시는 server.js 의 setOwner), 다른 강의처럼 지울 수 있다.
 */
function createSampleCourse() {
  const course = createCourse({ courseName: sampleLecture.courseName, section: sampleLecture.section });
  course.sample = true; // 화면의 "샘플" 표시
  const { code, ...meta } = structuredClone(sampleLecture); // 고정 코드는 쓰지 않는다
  const lecture = createLecture({ ...meta, courseCode: course.code });
  return { course, lecture };
}

/** 강의와 그 안의 강의자료·질문 기록을 모두 지운다. */
function deleteCourse(code) {
  const course = state.courses[code];
  if (!course) return false;
  for (const lecture of lecturesOf(code)) deleteLecture(lecture.code);
  delete state.courses[code];
  save();
  return true;
}

function createLecture(meta) {
  const lecture = { ...meta, code: newCode(), createdAt: Date.now(), ...freshClassroom() };
  state.lectures[lecture.code] = lecture;
  save();
  return lecture;
}

function deleteLecture(code) {
  if (!state.lectures[code]) return false;
  const course = state.courses[state.lectures[code].courseCode];
  if (course && course.activeCode === code) course.activeCode = null;
  delete state.lectures[code];
  try {
    fs.unlinkSync(pdfPath(code));
  } catch {
    // PDF 를 올리지 않은 강의
  }
  if (db.enabled()) db.deleteFile(code).catch((err) => console.error(`[DB] PDF 를 지우지 못했어요 (${db.reason(err)})`));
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
  if (db.enabled()) db.writeFile(lecture.code, buffer).catch((err) => console.error(`[DB 저장 실패] PDF (${db.reason(err)}) · 파일에는 저장했어요.`));
  save();
}

/** 관리자가 올린 소개 영상. 없으면 null (그때는 저장소에 든 기본 영상을 보여 준다) */
function introVideo() {
  const v = state.settings.introVideo;
  return v && fs.existsSync(INTRO_FILE) ? { bytes: v.bytes, at: v.at } : null;
}

const introVideoPath = () => INTRO_FILE;

/** @returns {Promise<boolean>} DB 를 쓰는 중인데 DB 에 넣지 못했으면 false (다시 배포하면 사라진다) */
async function saveIntroVideo(buffer) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(INTRO_FILE, buffer);
  state.settings.introVideo = { bytes: buffer.length, at: Date.now() };
  save();
  if (!db.enabled()) {
    await flush(); // 바로 적어 둔다. 올리자마자 서버가 꺼져도 영상이 있다는 표시가 남게
    return true;
  }
  try {
    await db.writeFile(INTRO_KEY, buffer);
    await flush();
    return true;
  } catch (err) {
    console.error(`[DB 저장 실패] 소개 영상 (${db.reason(err)}) · 파일에는 저장했어요.`);
    return false;
  }
}

function deleteIntroVideo() {
  delete state.settings.introVideo;
  try {
    fs.unlinkSync(INTRO_FILE);
  } catch {
    // 올린 영상이 없었음
  }
  if (db.enabled()) db.deleteFile(INTRO_KEY).catch((err) => console.error(`[DB] 소개 영상을 지우지 못했어요 (${db.reason(err)})`));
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

// ── 게스트 접속 기록 ──
// 게스트는 학번·이름 없이 들어오므로, 문제가 생겼을 때 찾을 단서로 접속 주소(IP)와 시간을 남긴다.
// 관리자 화면에서만 본다. 동작 기록(logger)과 학생용·교수용 응답에는 넣지 않는다.
const GUEST_LOG_DAYS = 14;
const GUEST_LOG_MAX = 1000;
const GUEST_LOG_MERGE_MS = 10 * 60 * 1000; // 같은 주소에서 잇달아 들어온 것은 한 줄로 묶어 횟수만 센다

function trimGuestLog() {
  const cutoff = Date.now() - GUEST_LOG_DAYS * 24 * 60 * 60 * 1000;
  if (state.guestLog.length > GUEST_LOG_MAX || state.guestLog.some((e) => e.lastAt < cutoff)) {
    state.guestLog = state.guestLog.filter((e) => e.lastAt >= cutoff).slice(-GUEST_LOG_MAX);
  }
}

/** entry: { kind: 'login' | 'join', role, ip, chain, lecture?, studentId? } */
const USAGE_DAYS = 400; // 날짜별 합계를 두는 기간
const pad2 = (n) => String(n).padStart(2, '0');
/**
 * AI 호출 한 번을 그날의 합계에 더한다. 엔진·모델·종류별로 호출 수와 토큰 수만 센다.
 * @param {number} at 호출한 시각
 * @param {{engine?:string, model?:string, kind?:string, tokens?:{input?:number, output?:number, total?:number}}} call
 */
function addUsage(at, call) {
  const d = new Date(at || Date.now());
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; // 동작 기록 파일과 같은 날짜 기준
  const t = (call && call.tokens) || {};
  const claude = call && call.engine === 'claude';
  const key = claude ? ['claude', String(call.model || '').slice(0, 60), String(call.kind || 'answer').slice(0, 20)].join('|') : 'mock';
  const days = state.usage;
  const bucket = (days[day] || (days[day] = {}))[key] || (days[day][key] = { calls: 0, input: 0, output: 0, total: 0 });
  bucket.calls++;
  bucket.input += Number(t.input) || 0;
  bucket.output += Number(t.output) || 0;
  bucket.total += Number(t.total) || 0;
  const keys = Object.keys(days);
  if (keys.length > USAGE_DAYS) for (const old of keys.sort().slice(0, keys.length - USAGE_DAYS)) delete days[old];
  save();
}
const listUsage = () => state.usage;

function addGuestAccess(entry) {
  const at = Date.now();
  const same = state.guestLog.find((e) => e.kind === entry.kind && e.role === entry.role && e.ip === entry.ip
    && (e.lecture || '') === (entry.lecture || '') && (e.studentId || '') === (entry.studentId || '') && (e.name || '') === (entry.name || '') && at - e.lastAt < GUEST_LOG_MERGE_MS);
  if (same) {
    same.count++;
    same.lastAt = at;
  } else {
    state.guestLog.push({ at, lastAt: at, count: 1, ...entry });
  }
  trimGuestLog();
  save();
}

function listGuestAccess() {
  trimGuestLog();
  return state.guestLog.slice().reverse();
}

// ── 관리자가 추가한 로그인 계정 ──
const listAccounts = () => state.accounts;

function addAccount(account) {
  state.accounts.push({ ...account, createdAt: Date.now(), lastLoginAt: null });
  save();
}

function removeAccount(role, id) {
  const before = state.accounts.length;
  state.accounts = state.accounts.filter((a) => !(a.role === role && a.id === id));
  if (state.accounts.length === before) return false;
  save();
  return true;
}

function touchAccount(role, id) {
  const account = state.accounts.find((a) => a.role === role && a.id === id);
  if (account) {
    account.lastLoginAt = Date.now();
    save();
  }
}

const getSetting = (key) => state.settings[key];

function setSetting(key, value) {
  state.settings[key] = value;
  save();
}

/** 로그인 쿠키 서명 키. 데이터 폴더에 보관하므로 서버를 다시 켜도 로그인은 유지된다. */
function sessionSecret() {
  if (!state.secret) {
    state.secret = crypto.randomBytes(32).toString('hex');
    save();
  }
  return state.secret;
}

module.exports = {
  init,
  flush,
  storageInfo,
  save,
  addAudit,
  listAudit,
  addGuestAccess,
  addUsage,
  listUsage,
  listGuestAccess,
  GUEST_LOG_DAYS,
  listAccounts,
  addAccount,
  removeAccount,
  touchAccount,
  sessionSecret,
  getSetting,
  setSetting,
  introVideo,
  introVideoPath,
  saveIntroVideo,
  deleteIntroVideo,
  getLecture,
  listLectures,
  getCourse,
  listCourses,
  createCourse,
  deleteCourse,
  lecturesOf,
  createLecture,
  deleteLecture,
  resetClassroom,
  pdfPath,
  savePdf,
  createSampleCourse,
};
