'use strict';
/**
 * Class Helper 데모 서버
 *   실행: node server.js   (Node.js 20 이상, 필수 설치 패키지 없음)
 *
 * 화면
 *   /            시연 안내
 *   /j/<코드>    학생 화면 (QR로 들어오는 곳)
 *   /p           교수: 강의자료 목록·업로드
 *   /p/<코드>    교수: 발표 모드·실시간 질문·리포트
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// .env 파일이 있으면 읽는다 (lib/ai.js 가 환경 변수를 읽기 전에 실행되어야 한다)
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  // .env 없음 → 모의 엔진으로 동작
}

const store = require('./lib/store');
const { sampleLecture } = require('./lib/sample');
const classroom = require('./lib/classroom');
const ai = require('./lib/ai');
const admin = require('./lib/admin');
const { professor, student, guest: guestLogin, MIN_PASSWORD } = require('./lib/auth');
const eclass = require('./lib/eclass');
const logger = require('./lib/logger');
const envcheck = require('./lib/envcheck');

const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || '0.0.0.0'; // 휴대폰에서 접속하려면 모든 네트워크에서 받아야 한다
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, ''); // 학교에서 받은 서비스 주소가 있으면 설정
const PUBLIC_DIR = path.join(__dirname, 'public');
const JSON_LIMIT = 3 * 1024 * 1024;
const PDF_LIMIT = 40 * 1024 * 1024;
const VIDEO_LIMIT_MB = 50;
const INTRO_URL = '/demo/class-helper-demo.mp4'; // 첫 화면의 "Class Helper란?" 이 여는 소개 영상

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
};

// ───────────────────────── 공통 도우미 ─────────────────────────

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return; // 한도를 넘은 뒤의 데이터는 버린다
      size += chunk.length;
      if (size > limit) {
        tooBig = true;
        chunks.length = 0;
        reject(httpError(413, '보낸 내용이 너무 커요.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req, JSON_LIMIT);
  if (!buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw httpError(400, 'JSON 형식이 올바르지 않아요.');
  }
}

function lectureOr404(code) {
  const lecture = store.getLecture(code);
  if (!lecture) throw httpError(404, '강의를 찾을 수 없어요. 입장 코드를 확인해 주세요.');
  return lecture;
}

/**
 * 학생을 가리는 값.
 *   계정으로 로그인한 학생: 계정에서 만든 값. 어느 기기에서 들어와도 같은 학생이라 질문과 복습노트가 계정을 따라가고,
 *                           같은 기기에서 다른 계정으로 들어오면 다른 학생이다.
 *   게스트, 학생 로그인이 없는 서버, 교수의 학생 화면 미리보기: 화면이 보낸 기기 식별값 그대로.
 * 계정에서 만든 값은 서버의 서명 키로 만들고 화면에 내려 주지 않는다. 화면이 같은 꼴(acct_…)의 값을 보내면 받지 않는다.
 */
const ACCOUNT_KEY = /^acct_/;
const DEVICE_ID = /^[A-Za-z0-9_-]{8,80}$/;
function studentKey(req, deviceId) {
  const account = req && student.enabled() ? student.accountOf(req) : null;
  if (!account || account.source === 'guest') return deviceId;
  return 'acct_' + crypto.createHmac('sha256', store.sessionSecret()).update('student-key|' + account.id + '|' + account.name).digest('hex').slice(0, 40);
}

function cleanDeviceId(value, req) {
  const id = String(value || '');
  if (!DEVICE_ID.test(id) || ACCOUNT_KEY.test(id)) throw httpError(400, '기기 식별값이 올바르지 않아요. 페이지를 새로 고쳐 주세요.');
  return studentKey(req, id);
}

/**
 * 이 기기가 지금 이 강의자료에 입장해도 되는지.
 *   이미 들어와 있는 기기(수업 중이면 이번 수업의 입장권으로 들어온 기기): 된다. 새로 고침, 수업 뒤 복습노트 보기.
 *   수업 도중에 강의자료만 바뀐 경우: 앞 자료에 이번 입장권으로 들어와 있던 기기는 된다.
 *   그 밖에는 수업 중이고 이번 수업의 입장권을 가져와야 한다. 교수도 마찬가지다: 학생 화면은 QR 창의
 *   "이 기기에서 학생 화면 열기"(입장권이 든 주소)로 연다. 예외를 두면 지난 QR 이 통하는 길이 생긴다.
 */
function joinGate(lecture, deviceId, pass) {
  if (deviceId) {
    if (classroom.admitted(lecture, classroom.findStudent(lecture, deviceId))) return { ok: true };
    if (classroom.carriedPass(lecture, deviceId)) return { ok: true };
  }
  return classroom.checkPass(lecture, pass);
}

function studentOr401(lecture, deviceId, req) {
  const student = classroom.findStudent(lecture, cleanDeviceId(deviceId, req));
  if (!classroom.hasIdentity(student)) throw httpError(401, '먼저 학번과 이름을 입력하고 수업에 입장해 주세요.');
  if (!classroom.admitted(lecture, student)) throw httpError(401, '새 수업이 시작됐어요. 교수님 화면에 떠 있는 이번 수업의 QR 코드로 다시 입장해 주세요.');
  classroom.markPresent(lecture, student);
  return student;
}

/** 같은 Wi-Fi 의 휴대폰이 접속할 수 있는 주소 후보 (QR 에 넣을 주소) */
function lanUrls() {
  const found = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (/wi-?fi|wlan|wireless|무선/i.test(name)) score += 3;
      if (/ethernet|이더넷/i.test(name)) score += 2;
      if (/virtual|vethernet|vmware|vbox|hyper-v|wsl|docker|loopback|bluetooth|tailscale|zerotier/i.test(name)) score -= 5;
      if (/^192\.168\./.test(a.address)) score += 2;
      else if (/^10\./.test(a.address) || /^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
      found.push({ url: `http://${a.address}:${PORT}`, name, score });
    }
  }
  return found.sort((x, y) => y.score - x.score).map(({ url, name }) => ({ url, name }));
}

// ───────────────────────── API ─────────────────────────

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });
const CODE = '([A-Za-z0-9]{4,8})';
const api = (suffix) => new RegExp(`^/api/lectures/${CODE}${suffix}$`);

// 로그인·관리자 설정을 서버가 받았는지 (이름과 모양만. 값은 넣지 않는다)
const setupCheck = () => envcheck.check(process.env, {
  ADMIN_PASSWORD: admin.enabled() ? null : `${admin.MIN_PASSWORD_LENGTH}자 이상이어야 해요`,
  PROFESSOR_ID: professor.idProblem(),
  STUDENT_ID: student.idProblem(),
});

const professorName = (req) => {
  const account = professor.enabled() ? professor.accountOf(req) : null;
  return account ? account.name : null; // 게스트는 들어올 때 적은 이름
};

route('GET', /^\/api\/info$/, ({ req }) => ({
  setup: setupCheck(),
  publicUrl: PUBLIC_URL || null,
  lanUrls: lanUrls(),
  port: PORT,
  engine: ai.engineInfo(),
  // 저장 위치: 'db'(전용 DB, 다시 배포해도 남음) | 'file'(data 폴더). 접속 주소는 넣지 않는다
  storage: store.storageInfo().kind,
  storageNote: store.storageInfo().note || null, // DB 를 쓰지 못한 이유 (오류 코드까지만)
  adminEnabled: admin.enabled(),
  // open: 교수 계정이 없을 때 이 요청이 로그인 없이 교수 화면을 쓸 수 있는지 (서버를 켠 PC 에서만 그렇다)
  // name: 로그인한 교수 계정의 이름. 그 교수의 화면에 "누구로 들어와 있는지" 보여 주는 데 쓴다 (학생의 학번·이름은 내려 주지 않는다)
  professor: { loginEnabled: professor.enabled(), loggedIn: professor.signedIn(req), open: !professor.enabled() && fromThisPc(req), guestEnabled: professor.guestEnabled(), guest: professor.isGuest(req), name: professorName(req) },
  // loggedIn 은 그 역할로 직접 로그인했는지만 본다. (교수 로그인으로 학생 화면을 열어 볼 수는 있어도, 학생으로 로그인한 것은 아니다)
  student: { loginEnabled: student.enabled(), loggedIn: student.signedIn(req), guestEnabled: student.guestEnabled(), guest: student.isGuest(req) },
  eclass: { ...eclass.status(), local: fromThisPc(req) },
}));

/**
 * 게스트 접속 기록에 남길 접속 주소. 배포한 곳에서는 앞단(프록시)이 X-Forwarded-For 에 실제 주소를 넣어 준다.
 * 그 값의 왼쪽은 보낸 쪽이 꾸밀 수 있으므로, 오른쪽부터 보아 처음 나오는 공인 주소를 대표로 삼고 전체 경로도 함께 남긴다.
 * 이 값은 store.addGuestAccess 로만 보낸다. 동작 기록(logger)이나 응답에는 넣지 않는다.
 */
const PRIVATE_IP = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;
function clientAddress(req) {
  const socket = cleanIp(req.socket.remoteAddress) || '';
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => cleanIp(x.trim()))
    .filter((x) => /^[0-9a-fA-F:.]{3,45}$/.test(x)).slice(-5);
  const chain = forwarded.concat(socket ? [socket] : []);
  const ip = chain.slice().reverse().find((x) => !PRIVATE_IP.test(x)) || forwarded[0] || socket || '(알 수 없음)';
  return { ip, chain: chain.length > 1 ? chain.join(' > ') : null };
}

// e-Class 에서 강의자료 불러오기 (읽기 전용).
// 서버에 넣어 둔 개인 토큰으로 e-Class 를 읽기 때문에, 교수 로그인이 없는 데모에서는 서버를 켠 PC 에서만 쓸 수 있게 막는다.
function fromThisPc(req) {
  const ip = cleanIp(req.socket.remoteAddress);
  if (!ip || req.headers['x-forwarded-for']) return false;
  if (ip === '::1' || ip.startsWith('127.')) return true;
  // 이 PC 에서 자기 네트워크 주소(예: http://192.168.0.5:4100)로 열어도 같은 컴퓨터다
  return Object.values(os.networkInterfaces()).some((addrs) => (addrs || []).some((a) => a.address === ip));
}
function thisPcOr403(req) {
  if (!fromThisPc(req)) throw httpError(403, 'e-Class 불러오기는 서버를 켠 컴퓨터에서만 쓸 수 있어요.');
}

route('GET', /^\/api\/eclass\/courses$/, ({ req }) => {
  thisPcOr403(req);
  return eclass.listCourses();
});

route('GET', /^\/api\/eclass\/courses\/(\d{1,12})\/files$/, ({ req, params }) => {
  thisPcOr403(req);
  return eclass.listFiles(params[0]).then((list) => {
    logger.log('eclass.files', { eclassCourse: params[0], scope: list.scope, files: list.files.length, pdfs: list.files.filter((f) => f.pdf).length });
    return list;
  });
});

route('GET', /^\/api\/eclass\/courses\/(\d{1,12})\/files\/(\d{1,15})\/pdf$/, async ({ req, res, params }) => {
  thisPcOr403(req);
  const file = await eclass.downloadPdf(params[0], params[1]);
  logger.log('eclass.download', { eclassCourse: params[0], file: params[1], bytes: file.buffer.length });
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': file.buffer.length, 'Cache-Control': 'no-store' });
  res.end(file.buffer);
});

// 강의(과목·분반): 학생은 강의의 입장 코드 하나로 들어오고, 그 안에 강의자료 파일을 여러 개 둔다
function courseOr404(code) {
  const course = store.getCourse(code);
  if (!course) throw httpError(404, '강의를 찾을 수 없어요.');
  return course;
}

// 교수 계정에게는 그 계정이 만든 강의만, 게스트에게는 게스트가 만든 강의만 보여 준다
route('GET', /^\/api\/courses$/, ({ guest, viewer }) => ({
  guest: Boolean(guest),
  courses: store.listCourses().filter((c) => canSeeCourse(viewer, c) && !c.trial).map(classroom.courseSummary), // 체험모드의 수업은 강의 목록에 넣지 않는다
}));

route('POST', /^\/api\/courses$/, async ({ req, guest, viewer }) => {
  const body = await readJson(req);
  if (guest && store.listCourses().filter((c) => c.owner === viewer && !c.trial).length >= GUEST_MAX_COURSES) {
    throw httpError(409, `게스트가 만든 강의가 이미 ${GUEST_MAX_COURSES}개예요. 있는 강의를 쓰거나 지운 뒤 다시 만들어 주세요.`);
  }
  const courseName = String(body.courseName || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const section = String(body.section || '').replace(/\s+/g, ' ').trim().slice(0, 20);
  if (!courseName) throw httpError(400, '과목명을 적어 주세요.');
  // 같은 이름은 이 사람에게 보이는 강의 안에서만 막는다 (다른 계정의 강의가 있는지는 알려 주지 않는다)
  if (store.listCourses().some((c) => canSeeCourse(viewer, c) && !c.trial && c.courseName === courseName && (c.section || '') === section)) {
    throw httpError(409, '같은 과목·분반의 강의가 이미 있어요. 그 강의에 자료를 추가해 주세요.');
  }
  const course = store.createCourse({ courseName, section });
  setOwner(course, viewer);
  logger.log('course.create', { course: course.code, courseName, section, guest: Boolean(guest) });
  return { course: classroom.courseSummary(course) };
});

// "과목 추가" 창의 "샘플 데이터 추가": 가상 강의 "자료구조 3분반"과 7주차 자료를 이 사람의 강의로 만든다.
// 샘플은 기본으로 들어 있지 않고, 만든 사람만 보고 다루며 다른 강의처럼 지울 수 있다.
route('POST', /^\/api\/sample-course$/, ({ guest, viewer }) => {
  if (guest && store.listCourses().filter((c) => c.owner === viewer && !c.trial).length >= GUEST_MAX_COURSES) {
    throw httpError(409, `게스트가 만든 강의가 이미 ${GUEST_MAX_COURSES}개예요. 있는 강의를 쓰거나 지운 뒤 다시 만들어 주세요.`);
  }
  if (guest && store.listLectures().filter((l) => l.owner === viewer && !l.trial).length >= GUEST_MAX_FILES) {
    throw httpError(409, `게스트가 올린 강의자료가 이미 ${GUEST_MAX_FILES}개예요. 있는 자료를 쓰거나 지운 뒤 다시 올려 주세요.`);
  }
  const { courseName, section } = sampleLecture;
  if (store.listCourses().some((c) => canSeeCourse(viewer, c) && !c.trial && c.courseName === courseName && (c.section || '') === (section || ''))) {
    throw httpError(409, `"${courseName} ${section}" 강의가 이미 있어요. 샘플을 다시 만들려면 그 강의를 지운 뒤 눌러 주세요.`);
  }
  const made = store.createSampleCourse();
  setOwner(made.course, viewer);
  setOwner(made.lecture, viewer);
  logger.log('course.sample', { course: made.course.code, lecture: made.lecture.code, guest: Boolean(guest) });
  return { course: classroom.courseSummary(made.course) };
});

// 체험모드(/try)의 수업. 게스트 교수의 공간에 "체험모드 수업" 표시(trial)를 붙여 따로 만든다.
// 이 수업은 강의 목록, 첫 화면의 수업 목록, 학생의 "최근 들어간 수업"에 나오지 않고 게스트의 강의 개수에도 세지 않는다.
// 체험모드 화면에서만 열리고, 게스트가 직접 만든 강의와 섞이지 않는다. 공간마다 하나만 둔다(있으면 그것을 돌려준다).
route('POST', /^\/api\/try-course$/, ({ guest, viewer }) => {
  if (!guest) throw httpError(403, '체험모드는 게스트로 들어와서 쓸 수 있어요.');
  let course = store.listCourses().find((c) => c.owner === viewer && c.trial);
  if (!course) {
    const made = store.createSampleCourse();
    for (const item of [made.course, made.lecture]) {
      item.trial = true;
      setOwner(item, viewer);
    }
    course = made.course;
    logger.log('course.trial', { course: course.code, lecture: made.lecture.code });
  }
  return { course: classroom.courseSummary(course) };
});

route('DELETE', new RegExp(`^/api/courses/${CODE}$`), ({ params }) => {
  const course = courseOr404(params[0]);
  for (const lecture of store.lecturesOf(course.code)) classroom.sessionAction(lecture, 'reset'); // 진행 중인 가상 학생 정리
  logger.log('course.delete', { course: course.code, courseName: course.courseName, files: store.lecturesOf(course.code).length });
  store.deleteCourse(course.code);
  return { ok: true };
});

// 학생이 입장 코드(강의 코드 또는 강의자료 코드)로 들어왔을 때 보여 줄 강의자료
route('GET', new RegExp(`^/api/enter/${CODE}$`), ({ req, params, query }) => {
  // deviceId 는 "이 기기가 입장했던 자료"를 고르고, 지금 들어갈 수 있는지 미리 알려 주는 데만 쓴다 (없어도 된다)
  const sent = query.get('deviceId') || '';
  const deviceId = DEVICE_ID.test(sent) && !ACCOUNT_KEY.test(sent) ? studentKey(req, sent) : null;
  const result = classroom.enter(params[0], deviceId);
  if (!result.ok) throw httpError(result.status, result.message);
  const lecture = store.getLecture(result.lectureCode);
  // gate: 이 기기가 지금 입장할 수 없으면 그 까닭. 학생 화면이 학번·이름을 받기 전에 안내한다. (실제 확인은 입장할 때 다시 한다)
  const gate = joinGate(lecture, deviceId, result.usedPass ? params[0] : '');
  // 넣은 코드가 입장권이었는지만 알려 주고, 입장권 자체는 돌려주지 않는다.
  return { lectureCode: result.lectureCode, courseCode: result.courseCode, usedPass: result.usedPass, gate: gate.ok ? null : { reason: gate.reason, message: gate.message } };
});

// 첫 화면의 "최근 들어간 수업": 이 학생(계정으로 로그인했으면 그 계정, 아니면 이 기기)이 입장했던 강의만.
// 브라우저에 적어 두지 않는다. 같은 브라우저로 다른 계정이 로그인하면 앞 사람이 들어간 수업이 보이기 때문이다.
route('GET', /^\/api\/student\/recent$/, ({ req, query }) => {
  if (student.enabled() && !student.accountOf(req)) return { lectures: [] };
  const sent = query.get('deviceId') || '';
  const key = studentKey(req, DEVICE_ID.test(sent) && !ACCOUNT_KEY.test(sent) ? sent : null);
  return { lectures: classroom.recentFor(key) };
});

// 이 강의(과목·분반)의 이번 수업 QR·입장 코드 (교수만). 수업 중이 아니면 pass 가 null 이다.
route('GET', new RegExp(`^/api/courses/${CODE}/pass$`), ({ params, viewer }) => {
  const course = store.getCourse(params[0]);
  if (!course) throw httpError(404, '강의를 찾을 수 없어요.');
  if (!canSeeCourse(viewer, course)) throw ownerDenied(viewer);
  return { pass: classroom.coursePass(course) };
});

// 다른 분반의 강의자료를 이 분반으로 복사한다 (교수만). 두 분반 모두 이 계정이 만든 강의여야 한다.
// 질문·학생·입장 코드는 복사하지 않는다. 주차와 제목이 같은 자료가 이미 있으면 건너뛴다.
route('POST', new RegExp(`^/api/courses/${CODE}/copy$`), async ({ req, params, guest, viewer }) => {
  const target = store.getCourse(params[0]);
  if (!target) throw httpError(404, '강의를 찾을 수 없어요.');
  if (!mine(viewer, target)) throw ownerDenied(viewer);
  const body = await readJson(req);
  const from = store.getCourse(String(body.from || ''));
  if (!from || from.code === target.code) throw httpError(400, '자료를 가져올 분반을 골라 주세요.');
  if (!mine(viewer, from)) throw ownerDenied(viewer);
  const wanted = Array.isArray(body.lectures) ? new Set(body.lectures.map(String)) : null;
  const sources = store.lecturesOf(from.code).filter((l) => mine(viewer, l) && (!wanted || wanted.has(l.code)));
  if (!sources.length) throw httpError(400, '가져올 강의자료가 없어요.');
  if (guest && store.listLectures().filter((l) => l.owner === viewer && !l.trial).length + sources.length > GUEST_MAX_FILES) {
    throw httpError(409, `게스트는 강의자료를 ${GUEST_MAX_FILES}개까지 둘 수 있어요. 있는 자료를 지운 뒤 다시 가져와 주세요.`);
  }
  const result = classroom.copyLectures(target, sources);
  result.made.forEach((lecture) => setOwner(lecture, viewer));
  logger.log('lecture.copy', { course: target.code, from: from.code, copied: result.made.length, skipped: result.skipped.length });
  return { copied: result.made.map(classroom.lectureSummary), skipped: result.skipped };
});

// 강의자료 목록 / 등록 / 삭제
// 첫 화면의 "지금 수업 중인 강의" 목록. 게스트 교수의 강의는 넣지 않는다:
// 체험모드는 게스트마다 같은 이름의 샘플 수업을 열기 때문에, 넣으면 같은 제목이 여러 줄 나온다. (게스트 수업은 QR·입장 코드로 들어간다)
route('GET', /^\/api\/lectures$/, () => ({
  lectures: store.listLectures()
    .filter((l) => !isGuestOwner(l.owner) && !isGuestOwner((store.getCourse(l.courseCode) || {}).owner))
    .map(classroom.lectureSummary),
}));

route('POST', /^\/api\/lectures$/, async ({ req, guest, viewer }) => {
  const body = await readJson(req);
  const course = store.getCourse(body.courseCode);
  if (!course) throw httpError(400, '강의자료를 넣을 강의를 찾을 수 없어요. 화면을 새로 고쳐 주세요.');
  if (!canSeeCourse(viewer, course)) throw ownerDenied(viewer);
  if (guest) {
    if (store.listLectures().filter((l) => l.owner === viewer && !l.trial).length >= GUEST_MAX_FILES) {
      throw httpError(409, `게스트가 올린 강의자료가 이미 ${GUEST_MAX_FILES}개예요. 있는 자료를 쓰거나 지운 뒤 다시 올려 주세요.`);
    }
  }
  const made = classroom.createLectureFromPages(course, body);
  if (!made.ok) {
    const err = httpError(400, made.message);
    err.reason = made.reason; // 'no_text': 글을 뽑지 못한 PDF. 화면이 "그래도 등록할까요?"를 묻는다
    throw err;
  }
  setOwner(made.lecture, viewer);
  logger.log('lecture.create', {
    lecture: made.lecture.code,
    course: course.code,
    title: made.lecture.title,
    source: made.lecture.source,
    slides: made.lecture.slides.length,
    emptySlides: made.analysis.filter((a) => a.chars === 0).length,
  });
  return { lecture: classroom.lectureSummary(made.lecture), analysis: made.analysis };
});

route('PUT', api('/pdf'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const buf = await readBody(req, PDF_LIMIT);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw httpError(400, 'PDF 파일이 아니에요.');
  store.savePdf(lecture, buf);
  logger.log('lecture.pdf', { lecture: lecture.code, bytes: buf.length });
  return { ok: true };
});

route('DELETE', api(''), ({ params }) => {
  const lecture = lectureOr404(params[0]);
  classroom.sessionAction(lecture, 'reset');
  logger.log('lecture.delete', { lecture: lecture.code, title: lecture.title });
  store.deleteLecture(lecture.code);
  return { ok: true };
});

route('GET', api('/slides'), ({ params }) => {
  const lecture = lectureOr404(params[0]);
  return {
    lecture: classroom.lectureMeta(lecture),
    slides: lecture.slides.map((s) => ({ no: s.no, title: s.title, bullets: s.bullets || [], code: s.code || '', text: s.text || '' })),
    analysis: classroom.analyzeSlides(lecture),
    edit: classroom.slideEditInfo(lecture),
  };
});

// 슬라이드 수정 (직접 입력한 자료 고치기, PDF 에서 잘못 뽑힌 글 바로잡기)
route('PUT', api('/slides'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.updateSlides(lecture, body.slides);
  if (!result.ok) throw httpError(400, result.message);
  logger.log('lecture.edit', { lecture: lecture.code, slides: lecture.slides.length });
  return { lecture: classroom.lectureSummary(lecture), analysis: result.analysis };
});

// 강의 관리 화면의 "편집": 자료의 주차 설정, 같은 주차 안에서 순서 옮기기 (자료의 주인만: ownerGuard 의 PUT)
route('PUT', api('/meta'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.updateMeta(lecture, { week: body.week, move: body.move, before: body.before });
  if (!result.ok) throw httpError(400, result.message);
  logger.log('lecture.meta', { lecture: lecture.code, week: lecture.week || null, move: body.move || undefined });
  return { lecture: classroom.lectureSummary(lecture) };
});

// 학생
route('GET', api('/state'), ({ req, params, query }) => {
  const lecture = lectureOr404(params[0]);
  const deviceId = query.get('deviceId') ? cleanDeviceId(query.get('deviceId'), req) : null;
  const student = deviceId ? classroom.findStudent(lecture, deviceId) : null;
  // 학생 화면이 2초마다 여기를 부른다. 그때마다 "지금 들어와 있음"으로 표시해서 입장 인원을 센다.
  // hidden=1 은 화면이 가려진 탭이라는 뜻이다. 그런 탭은 확인이 드물게 오므로 더 오래 기다려 준다.
  if (classroom.admitted(lecture, student)) classroom.markPresent(lecture, student, query.get('hidden') === '1');
  return classroom.studentState(lecture, student, deviceId);
});

// 학생이 창을 닫을 때 학생 화면이 알려 준다 → 입장 인원에서 바로 뺀다
route('POST', api('/leave'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  classroom.markLeft(lecture, classroom.findStudent(lecture, cleanDeviceId(body.deviceId, req)));
  return { ok: true };
});

route('POST', api('/join'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  let who;
  if (student.enabled()) {
    // 학생 로그인이 켜져 있으면 로그인한 계정의 학번·이름으로 입장한다. 화면에서 보낸 학번·이름은 쓰지 않는다.
    if (!studentAllowed(req)) loginRequired('student');
    who = student.identity(req);
  } else {
    who = classroom.validateIdentity(body.studentNo, body.name);
    if (!who.ok) throw httpError(400, who.message);
  }
  const deviceId = cleanDeviceId(body.deviceId, req);
  // 한 번 입장한 기기의 학번·이름은 바꿀 수 없다. 질문을 올린 뒤 이름을 바꿔 작성자 확인을 피하는 것을 막고,
  // 한 기기를 여러 사람이 쓸 때 앞 사람의 기록이 뒤 사람 이름으로 바뀌지 않게 한다. (학생 화면은 새 기기 식별값으로 다시 입장한다)
  const before = classroom.findStudent(lecture, deviceId);
  // 게스트는 다시 들어오며 이름을 다르게 적어도, 이 기기가 처음 입장할 때의 이름이 그대로 남는다 (바뀌지 않는다)
  if (before && !before.simulated && student.isGuest(req) && before.studentNo === who.studentNo) who = { studentNo: before.studentNo, name: before.name };
  if (before && !before.simulated && before.studentNo && (before.studentNo !== who.studentNo || before.name !== who.name)) {
    throw httpError(409, '이 기기는 이미 다른 학번·이름으로 입장했어요. 화면을 새로 고친 뒤 다시 입장해 주세요.');
  }
  // 이번 수업의 입장권(QR·입장 코드)이 있어야 들어온다. 지난 수업의 QR 로는 들어올 수 없다.
  const gate = joinGate(lecture, deviceId, body.pass);
  if (!gate.ok) {
    logger.log('student.join.denied', { lecture: lecture.code, reason: gate.reason });
    const err = httpError(403, gate.message);
    err.reason = gate.reason;
    throw err;
  }
  const joined = classroom.join(lecture, deviceId, { studentNo: who.studentNo, name: who.name, pass: classroom.livePass(lecture) });
  // 기록에는 학번·이름을 남기지 않고 내부 번호만 남긴다
  logger.log('student.join', { lecture: lecture.code, student: joined.id, again: Boolean(before), joined: Object.keys(lecture.students).length });
  // 게스트 학생은 신원이 없으므로, 어느 접속 주소에서 입장했는지를 관리자만 보는 기록에 남긴다 (작성자 확인 때 함께 보인다)
  if (student.enabled() && student.isGuest(req)) store.addGuestAccess({ kind: 'join', role: 'student', lecture: lecture.code, studentId: joined.id, name: joined.name, ...clientAddress(req) });
  return classroom.studentState(lecture, joined);
});

route('POST', api('/suggest'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  return { suggestions: classroom.suggest(lecture, body.text) };
});

route('POST', api('/questions'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId, req);
  const result = await classroom.ask(lecture, student, body.text);
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('POST', api('/clusters/(q\\d+)/join'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId, req);
  const result = classroom.joinCluster(lecture, student, params[1]);
  if (result.result === 'error') throw httpError(404, result.message);
  if (result.result === 'blocked') throw httpError(409, result.message);
  if (!result.already) logger.log('question.metoo', { lecture: lecture.code, student: student.id, cluster: params[1] });
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('POST', api('/clusters/(q\\d+)/feedback'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId, req);
  const result = await classroom.feedback(lecture, student, params[1], body.value);
  if (!result.ok) throw httpError(400, result.message);
  logger.log('feedback', { lecture: lecture.code, student: student.id, cluster: params[1], value: result.state });
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('GET', api('/note'), async ({ req, params, query }) => {
  const lecture = lectureOr404(params[0]);
  const student = studentOr401(lecture, query.get('deviceId'), req);
  return classroom.buildNote(lecture, student);
});

// 교수 (데모에서는 로그인 없이 열려 있습니다. 실제 서비스에서는 학교 계정 로그인이 필요합니다.)
route('GET', api('/dashboard'), ({ params }) => classroom.dashboard(lectureOr404(params[0])));

route('POST', api('/session'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const before = { joined: Object.keys(lecture.students).length, questions: lecture.clusters.reduce((sum, c) => sum + c.members.length, 0) };
  const result = classroom.sessionAction(lecture, body.action, body);
  if (!result.ok) throw httpError(400, result.message);
  // 슬라이드 넘기기는 너무 잦아서 남기지 않는다
  if (body.action !== 'slide') logger.log('session.' + body.action, { lecture: lecture.code, title: lecture.title, ...before });
  return classroom.dashboard(lecture);
});

route('POST', api('/simulate'), ({ params }) => {
  const lecture = lectureOr404(params[0]);
  const result = classroom.simulate(lecture);
  if (!result.ok) throw httpError(409, result.message);
  logger.log('simulate.start', { lecture: lecture.code });
  return result;
});

route('POST', api('/clusters/(q\\d+)/pin'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.pinAnswer(lecture, params[1], body.text);
  if (!result.ok) throw httpError(400, result.message);
  logger.log('answer.professor', { lecture: lecture.code, cluster: params[1] });
  return classroom.dashboard(lecture);
});

// 질문에 "수업태도 불량" 표시와 메모 붙이기·지우기 (교수만). 메모 내용은 동작 기록에 남기지 않는다.
route('POST', api('/clusters/(q\\d+)/flag'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.flagCluster(lecture, params[1], { on: body.on !== false, note: body.note });
  if (!result.ok) throw httpError(400, result.message);
  logger.log('cluster.flag', { lecture: lecture.code, cluster: params[1], on: body.on !== false });
  return classroom.dashboard(lecture);
});

// 객관식 문제: 내기·마감·정답 공개·삭제는 교수, 답하기는 입장한 학생
route('POST', api('/quizzes'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.createQuiz(lecture, body);
  if (!result.ok) throw httpError(400, result.message);
  logger.log('quiz.create', { lecture: lecture.code, quiz: result.quiz.id, options: result.quiz.options.length, seconds: result.quiz.seconds, hasAnswer: result.quiz.correct != null });
  return classroom.dashboard(lecture);
});

route('POST', api('/quizzes/(z\\d+)'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.quizAction(lecture, params[1], body.action);
  if (!result.ok) throw httpError(result.status, result.message);
  logger.log('quiz.' + body.action, { lecture: lecture.code, quiz: params[1], answers: Object.keys(result.quiz.answers).length });
  return classroom.dashboard(lecture);
});

route('POST', api('/quizzes/(z\\d+)/answer'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId, req);
  const result = classroom.answerQuiz(lecture, student, params[1], body.choice);
  if (!result.ok) throw httpError(result.status, result.message);
  return classroom.studentState(lecture, student);
});

// 강의의 주인 (course.owner, lecture.owner)
//   'guest:공간'  : 게스트가 만든 것. 공간 값은 게스트가 들어올 때마다 새로 생겨서, 게스트끼리 서로의 강의를 보지 못한다.
//                   ('guest' 만 적힌 것은 예전 버전의 게스트 강의다. 게스트에게는 보이지 않고 관리자만 지운다.)
//   'acct:아이디' : 관리자가 추가한 교수 계정이 만든 것
//   'env'         : 기본 계정(.env)이 만든 것. 주인 표시가 없는 예전 강의도 기본 계정의 것으로 본다.
// 교수 계정은 자기가 만든 강의만 보고 다룬다. 게스트도 마찬가지다(게스트가 만든 강의). 샘플 데이터로 만든 강의도 만든 사람의 것이다.
//   볼 수 있는 강의    : 자기 강의
//   수업 진행·답변     : 위 강의의 자료
//   자료 고치기·지우기 : 자기가 올린 자료와 자기 강의의 자료만 
//   e-Class 불러오기   : 게스트는 못 한다
// 링크만 아는 사람이나 다른 계정이 들어와 남의 수업을 끝내거나 자료를 지우지 못하게 하려는 것이다.
// 기본 계정이 없는 서버에서는 'env' 강의를 모든 교수 계정이 함께 본다 (강의가 주인 없이 남지 않게).
// 교수 계정이 하나도 없는 서버(교수 화면이 서버를 켠 PC 에서만 열린다)는 viewer 가 null 이고 모든 강의를 다룬다.
const GUEST_MAX_COURSES = 10;
const GUEST_MAX_FILES = 20;
function viewerOf(req) {
  const account = professor.enabled() ? professor.accountOf(req) : null;
  if (!account) return null;
  return account.source === 'guest' ? 'guest:' + account.space : account.source === 'env' ? 'env' : 'acct:' + account.id;
}
/** 게스트의 것인지 (주인 표시나 viewer 값) */
const isGuestOwner = (owner) => owner === 'guest' || String(owner || '').startsWith('guest:');
const hasEnvProfessor = () => professor.list().some((a) => a.source === 'env');
const mine = (viewer, item) => {
  if (!viewer) return true;
  const owner = (item && item.owner) || 'env';
  return owner === viewer || (owner === 'env' && !isGuestOwner(viewer) && !hasEnvProfessor());
};
const canSeeCourse = (viewer, course) => Boolean(course && mine(viewer, course));
const canSeeLecture = (viewer, lecture) => Boolean(lecture && (!viewer || (lecture.owner && mine(viewer, lecture)) || canSeeCourse(viewer, store.getCourse(lecture.courseCode))));
const ownsLecture = (viewer, lecture) => Boolean(lecture && (!viewer || (lecture.owner ? mine(viewer, lecture) : mine(viewer, store.getCourse(lecture.courseCode)))));
const guestDenied = () => httpError(403, '게스트는 자기가 만든 강의만 다룰 수 있어요. 교수 계정으로 로그인해 주세요.');
const ownerDenied = (viewer) => (isGuestOwner(viewer) ? guestDenied() : httpError(403, '이 계정으로 만든 강의만 다룰 수 있어요.'));
function setOwner(item, viewer) {
  if (!viewer) return;
  item.owner = viewer;
  store.save();
}
/** 교수(계정·게스트)의 요청이 허용 범위 안인지 본다. 범위 밖이면 403. (강의 만들기·자료 올리기는 각 처리 함수에서 본다) */
function ownerGuard(viewer, method, pathname) {
  if (!viewer) return;
  if (isGuestOwner(viewer) && pathname.startsWith('/api/eclass/')) throw httpError(403, '게스트는 e-Class 불러오기를 쓸 수 없어요.');
  const course = pathname.match(/^\/api\/courses\/([^/]+)$/);
  if (course && method === 'DELETE') {
    const found = store.getCourse(course[1]);
    if (found && !mine(viewer, found)) throw ownerDenied(viewer);
  }
  const lecture = pathname.match(/^\/api\/lectures\/([^/]+)(\/|$)/);
  if (lecture) {
    const found = store.getLecture(lecture[1]);
    if (!found) return; // 없는 자료는 처리 함수가 404 로 답한다
    const changesFile = method === 'DELETE' || method === 'PUT'; // 자료 지우기, PDF·슬라이드 바꾸기
    if (changesFile ? !ownsLecture(viewer, found) : !canSeeLecture(viewer, found)) throw ownerDenied(viewer);
  }
}

// 로그인 (시연용 계정: 교수 1개, 학생 1개. .env 에 아이디·비밀번호를 설정한 쪽만 켜진다)
// 교수만 쓰는 API. 여기 없는 것은 학생 화면이 쓰는 것(입장, 질문, 상태, 슬라이드 읽기)이거나 관리자 API(따로 인증)다.
const PROFESSOR_ONLY = [
  ['GET', /^\/api\/courses$/],
  ['GET', /^\/api\/courses\/[^/]+\/pass$/],
  ['POST', /^\/api\/courses$/],
  ['POST', /^\/api\/sample-course$/], // 샘플 데이터 추가
  ['POST', /^\/api\/try-course$/], // 체험모드의 수업 (게스트만, 처리 함수에서 확인)
  ['POST', /^\/api\/courses\/[^/]+\/copy$/], // 다른 분반의 자료 복사 (두 분반의 주인은 처리 함수에서 확인)
  ['DELETE', /^\/api\/courses\/[^/]+$/],
  ['POST', /^\/api\/lectures$/],
  ['PUT', /^\/api\/lectures\/[^/]+\/(pdf|slides|meta)$/],
  ['DELETE', /^\/api\/lectures\/[^/]+$/],
  ['GET', /^\/api\/lectures\/[^/]+\/dashboard$/],
  ['POST', /^\/api\/lectures\/[^/]+\/(session|simulate)$/],
  ['POST', /^\/api\/lectures\/[^/]+\/clusters\/[^/]+\/(pin|flag)$/], // 교수 답변, 수업태도 표시
  ['POST', /^\/api\/lectures\/[^/]+\/quizzes(\/[^/]+)?$/], // 문제 내기, 마감·정답 공개·삭제 (답하기 …/answer 는 학생)
  ['GET', /^\/api\/eclass\//],
];
const PROFESSOR_PAGE = /^\/p(\/|$)/; // 교수 화면: /p, /p/코드, /p/코드/edit

const STUDENT_PAGE = new RegExp(`^/j/${CODE}/?$`); // 학생 화면

/**
 * 교수 화면을 써도 되는 요청인지.
 *   교수 계정이 있으면: 교수로 로그인한 요청만
 *   교수 계정이 없으면: 서버를 켠 PC 에서 온 요청만 (내 컴퓨터에서 시연할 때는 로그인 없이 열린다)
 * 계정을 설정하지 않은 채 배포해도 다른 사람이 교수 화면을 열어 강의를 지우거나 수업을 끝낼 수 없게 한다.
 */
const professorAllowed = (req) => (professor.enabled() ? professor.signedIn(req) : fromThisPc(req));
/** 학생 화면에 들어와도 되는 요청인지. 교수로 로그인한 사람도 학생 화면을 열어 볼 수 있다 (QR 창의 "이 기기에서 학생 화면 열기") */
const studentAllowed = (req) => !student.enabled() || student.signedIn(req) || professor.signedIn(req);

function loginRequired(role) {
  const err = httpError(401, role === 'student' ? '학생 로그인이 필요해요.'
    : professor.enabled() ? '교수 로그인이 필요해요.'
      : '교수 계정이 설정되지 않아 교수 화면은 서버를 켠 컴퓨터에서만 열 수 있어요. 서버의 환경 변수 PROFESSOR_ID, PROFESSOR_PASSWORD 를 설정해 주세요.');
  err.login = role; // 화면이 첫 화면(로그인)으로 보내는 신호
  throw err;
}
function professorOr401(req) {
  if (!professorAllowed(req)) loginRequired('professor');
}
const loginPage = (role, pathname) => `/?role=${role}&next=${encodeURIComponent(pathname)}`;

for (const [role, account] of [['professor', professor], ['student', student]]) {
  route('POST', new RegExp(`^/api/${role}/login$`), async ({ req, res }) => {
    const body = await readJson(req);
    const result = account.login(body.id, body.password);
    if (!result.ok) throw httpError(result.status, result.message); // 실패는 요청 오류로 기록된다 (아이디·비밀번호는 남기지 않는다)
    res.setHeader('Set-Cookie', account.cookie(result.token, req.headers['x-forwarded-proto'] === 'https'));
    logger.log(role + '.login', {});
    return { ok: true, expiresAt: result.expiresAt };
  });

  // 게스트로 들어오기: 아이디·비밀번호 없이 둘러본다. 그 역할의 계정이 설정돼 있고 게스트 로그인이 켜져 있을 때만 된다.
  route('POST', new RegExp(`^/api/${role}/guest$`), async ({ req, res }) => {
    const body = await readJson(req);
    const result = account.guestLogin(body.name); // 이름을 적어야 들어온다
    if (!result.ok) throw httpError(result.status, result.message);
    // 게스트 쿠키는 브라우저를 닫으면 지워지게 준다 (공용 PC 에 게스트 로그인이 남지 않게)
    res.setHeader('Set-Cookie', account.cookie(result.token, req.headers['x-forwarded-proto'] === 'https', true));
    store.addGuestAccess({ kind: 'login', role, name: result.name, ...clientAddress(req) }); // 접속 주소는 관리자만 보는 게스트 접속 기록에만 남긴다
    logger.log(role + '.guest', {});
    if (role === 'professor') {
      cleanGuestSpaces(); // 주인이 떠난 지 오래된 게스트 공간의 강의를 지운다
      touchGuestSpace('guest:' + result.space, true);
      seedGuestCourse('guest:' + result.space); // 관리자가 정해 둔 기본 자료가 있으면 이 게스트의 강의로 넣어 둔다
    }
    return { ok: true, expiresAt: result.expiresAt };
  });

  route('POST', new RegExp(`^/api/${role}/logout$`), ({ res }) => {
    res.setHeader('Set-Cookie', account.clearCookie());
    return { ok: true };
  });
}

// 관리자 (ADMIN_PASSWORD 로 로그인한 사람만. 작성자 확인은 건별로 사유를 받고 기록을 남깁니다.)
function adminOr401(req) {
  if (!admin.check(req.headers['x-admin-token'])) throw httpError(401, '관리자 로그인이 필요해요.');
}

route('POST', /^\/api\/admin\/login$/, async ({ req }) => {
  const body = await readJson(req);
  const result = admin.login(body.password);
  if (!result.ok) throw httpError(result.status, result.message); // 실패는 요청 오류로 기록된다 (비밀번호는 남기지 않는다)
  logger.log('admin.login', {});
  return { token: result.token, expiresAt: result.expiresAt };
});

route('POST', /^\/api\/admin\/logout$/, ({ req }) => {
  admin.logout(req.headers['x-admin-token']);
  return { ok: true };
});

route('GET', /^\/api\/admin\/audit$/, ({ req }) => {
  adminOr401(req);
  return { audit: store.listAudit() };
});

// 관리자의 질문 화면: 강의자료를 만든 교수별로 묶어 준다 (교수 → 자료 순서로 고른다).
// 교수 계정의 이름·아이디는 관리자의 계정 목록에 이미 나오는 것이다. 게스트 교수는 "게스트"로만 묶고 적은 이름은 넣지 않는다.
route('GET', /^\/api\/admin\/lectures$/, ({ req }) => {
  adminOr401(req);
  const accounts = professor.list();
  const label = (owner) => {
    if (isGuestOwner(owner)) return '게스트 교수';
    const a = owner === 'env' ? accounts.find((x) => x.source === 'env') : accounts.find((x) => x.source !== 'env' && 'acct:' + x.id === owner);
    if (a) return (a.name || '교수') + ' (' + a.id + ')';
    return owner === 'env' ? '기본 교수 계정' : '삭제된 계정';
  };
  const groups = new Map();
  for (const lecture of store.listLectures()) {
    const course = store.getCourse(lecture.courseCode);
    const made = (course && course.owner) || lecture.owner || 'env'; // 주인 표시가 없는 예전 강의는 기본 계정의 것
    const owner = isGuestOwner(made) ? 'guest' : made; // 게스트는 공간을 나누지 않고 "게스트 교수" 하나로 묶는다 (공간 값은 내려 주지 않는다)
    if (!groups.has(owner)) groups.set(owner, { owner, name: label(owner), lectures: [] });
    groups.get(owner).lectures.push(classroom.lectureSummary(lecture));
  }
  return { professors: [...groups.values()] };
});

route('GET', new RegExp(`^/api/admin/lectures/${CODE}/questions$`), ({ req, params }) => {
  adminOr401(req);
  return classroom.adminQuestions(lectureOr404(params[0]));
});

route('POST', new RegExp(`^/api/admin/lectures/${CODE}/reveal$`), async ({ req, params }) => {
  adminOr401(req);
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.revealIdentity(lecture, String(body.clusterId || ''), String(body.studentId || ''), body.reason);
  if (!result.ok) throw httpError(400, result.message);
  // 누구였는지는 여기에 남기지 않는다. 사유와 함께 남는 열람 기록(store.addAudit)이 따로 있다.
  logger.log('admin.reveal', { lecture: lecture.code, cluster: String(body.clusterId || ''), student: String(body.studentId || '') });
  // 게스트가 쓴 글이면 학번·이름이 없으므로, 그 게스트가 입장한 접속 주소와 시간을 함께 알려 준다
  const access = store.listGuestAccess().filter((e) => e.kind === 'join' && e.lecture === lecture.code && e.studentId === String(body.studentId || ''));
  return access.length ? { ...result.identity, guestAccess: access.map((e) => ({ at: e.at, lastAt: e.lastAt, count: e.count, ip: e.ip, chain: e.chain || null })) } : result.identity;
});

// 로그인 계정 관리 (관리자만). 비밀번호와 해시는 응답에 넣지 않는다.
const accountRole = (role) => ({ professor, student }[role] || null);

route('GET', /^\/api\/admin\/accounts$/, ({ req }) => {
  adminOr401(req);
  return { accounts: [...professor.list(), ...student.list()], minPassword: MIN_PASSWORD };
});

route('POST', /^\/api\/admin\/accounts$/, async ({ req }) => {
  adminOr401(req);
  const body = await readJson(req);
  const account = accountRole(body.role);
  if (!account) throw httpError(400, '교수 계정인지 학생 계정인지 골라 주세요.');
  const result = account.add(body);
  if (!result.ok) throw httpError(400, result.message);
  logger.log('admin.account.add', { role: body.role }); // 아이디(학번)·이름은 기록하지 않는다
  return { accounts: [...professor.list(), ...student.list()] };
});

route('DELETE', /^\/api\/admin\/accounts\/(professor|student)\/([A-Za-z0-9_-]{3,20})$/, ({ req, params }) => {
  adminOr401(req);
  if (!accountRole(params[0]).remove(params[1])) throw httpError(400, '지울 수 없는 계정이에요. 기본 계정은 서버의 .env 파일에서 바꿔요.');
  logger.log('admin.account.remove', { role: params[0] });
  return { accounts: [...professor.list(), ...student.list()] };
});

// 게스트 로그인 켜고 끄기 (관리자만). 끄면 이미 들어와 있던 게스트도 바로 로그인이 풀린다.
const guestStatus = () => ({ on: guestLogin.on(), locked: guestLogin.locked(), professor: professor.guestEnabled(), student: student.guestEnabled() });

route('GET', /^\/api\/admin\/guest$/, ({ req }) => {
  adminOr401(req);
  return guestStatus();
});

// 게스트 접속 기록 보기 (관리자만). 어느 질문을 누가 썼는지는 여기에 붙이지 않는다. 그것은 사유를 적는 작성자 확인에서만 보인다.
route('GET', /^\/api\/admin\/guest-access$/, ({ req }) => {
  adminOr401(req);
  logger.log('admin.guestlog', {});
  return {
    keepDays: store.GUEST_LOG_DAYS,
    entries: store.listGuestAccess().map((e) => ({ at: e.at, lastAt: e.lastAt, count: e.count, kind: e.kind, role: e.role, lecture: e.lecture || null, name: e.name || null, ip: e.ip, chain: e.chain || null })),
  };
});

// 게스트 교수가 만든 강의·자료 보기와 지우기 (관리자만). 계정으로 만든 강의는 여기서 보이지도 지워지지도 않는다.
// 목록에는 강의·자료 이름과 건수만 넣는다 (질문, 닉네임, 학생 번호, 입장 코드, 게스트 이름·접속 주소는 넣지 않는다).
const guestCourses = () => store.listCourses().filter((c) => isGuestOwner(c.owner)).map((c) => ({
  code: c.code,
  courseName: c.courseName,
  section: c.section || '',
  createdAt: c.createdAt || null,
  trial: Boolean(c.trial), // 체험모드가 만든 수업
  files: store.lecturesOf(c.code).map((l) => ({
    code: l.code, title: l.title, week: l.week || null, slideCount: l.slides.length, questions: l.clusters.length, status: l.session.status, createdAt: l.createdAt || null,
  })),
}));

route('GET', /^\/api\/admin\/guest-courses$/, ({ req }) => {
  adminOr401(req);
  return { courses: guestCourses() };
});

route('DELETE', new RegExp(`^/api/admin/guest-courses/${CODE}$`), ({ req, params }) => {
  adminOr401(req);
  const course = store.getCourse(params[0]);
  if (!course || !isGuestOwner(course.owner)) throw httpError(404, '게스트가 만든 강의를 찾을 수 없어요.');
  const files = store.lecturesOf(course.code);
  for (const lecture of files) classroom.sessionAction(lecture, 'reset'); // 진행 중인 가상 학생 정리
  logger.log('admin.guest.delete', { course: course.code, files: files.length });
  store.deleteCourse(course.code);
  return { courses: guestCourses() };
});

route('DELETE', new RegExp(`^/api/admin/guest-lectures/${CODE}$`), ({ req, params }) => {
  adminOr401(req);
  const lecture = store.getLecture(params[0]);
  const course = lecture && store.getCourse(lecture.courseCode);
  if (!lecture || !course || !isGuestOwner(course.owner)) throw httpError(404, '게스트가 올린 자료를 찾을 수 없어요.');
  classroom.sessionAction(lecture, 'reset');
  logger.log('admin.guest.delete', { course: course.code, lecture: lecture.code });
  store.deleteLecture(lecture.code);
  return { courses: guestCourses() };
});

// 게스트 공간: 게스트 교수가 들어올 때마다 새 공간이 생긴다. 마지막으로 쓴 시각을 적어 두고,
// 하루 넘게 쓰지 않은 공간의 강의는 다음 게스트 교수가 들어올 때 지운다. (공간 값은 저장소에만 있고 응답·로그에 넣지 않는다)
const GUEST_SPACE_KEEP_MS = 24 * 60 * 60 * 1000;
const GUEST_SPACE_TOUCH_MS = 10 * 60 * 1000;
function touchGuestSpace(owner, force = false) {
  const spaces = store.getSetting('guestSpaces') || {};
  const at = Date.now();
  if (!force && at - (spaces[owner] || 0) < GUEST_SPACE_TOUCH_MS) return; // 요청마다 저장하지 않는다
  spaces[owner] = at;
  store.setSetting('guestSpaces', spaces);
}
function cleanGuestSpaces() {
  const spaces = store.getSetting('guestSpaces') || {};
  const at = Date.now();
  let removed = 0;
  for (const course of store.listCourses()) {
    // 예전 버전의 게스트 강의('guest')는 여기서 지우지 않는다. 관리자가 "게스트가 올린 자료"에서 지운다.
    if (!String(course.owner || '').startsWith('guest:') || at - (spaces[course.owner] || 0) < GUEST_SPACE_KEEP_MS) continue;
    store.deleteCourse(course.code);
    removed++;
  }
  const live = new Set(store.listCourses().map((c) => c.owner));
  let changed = false;
  for (const owner of Object.keys(spaces)) {
    if (live.has(owner) || at - spaces[owner] < GUEST_SPACE_KEEP_MS) continue;
    delete spaces[owner];
    changed = true;
  }
  if (changed) store.setSetting('guestSpaces', spaces);
  if (removed) logger.log('guest.clean', { courses: removed });
}

// 게스트 수업 자동 종료: 게스트 교수가 "수업 종료"를 누르지 않고 창을 닫으면 수업이 계속 수업 중으로 남는다.
// 게스트 교수의 화면이 서버에 마지막으로 요청한 지 10분이 지나면 그 게스트의 수업을 끝낸다. (교수 화면은 2초마다 상태를 묻는다)
// 계정으로 만든 강의의 수업은 건드리지 않는다. 실제 수업 중에 노트북을 덮어 둘 수 있다.
const GUEST_IDLE_MS = (Number(process.env.GUEST_IDLE_MINUTES) || 10) * 60 * 1000;
const BOOT_AT = Date.now();
const guestSeen = new Map(); // 게스트 공간 → 마지막 요청 시각 (서버를 다시 켜면 켠 시각부터 다시 센다)
function endIdleGuestSessions() {
  const at = Date.now();
  for (const lecture of store.listLectures()) {
    if (lecture.session.status !== 'live') continue;
    const owner = lecture.owner || (store.getCourse(lecture.courseCode) || {}).owner;
    if (!isGuestOwner(owner)) continue;
    const seen = Math.max(guestSeen.get(owner) || 0, lecture.session.startedAt || 0, BOOT_AT);
    if (at - seen < GUEST_IDLE_MS) continue;
    if (classroom.sessionAction(lecture, 'end').ok) logger.log('session.auto_end', { lecture: lecture.code });
  }
  for (const [owner, seen] of guestSeen) if (at - seen > GUEST_SPACE_KEEP_MS) guestSeen.delete(owner);
}
setInterval(() => {
  try { endIdleGuestSessions(); } catch (err) { logger.log('session.auto_end.fail', { reason: err.code || 'error' }); }
}, Math.min(30 * 1000, GUEST_IDLE_MS)).unref();

// 게스트 교수 기본 자료 (관리자만 정한다). 관리자가 고른 강의의 슬라이드·주차·PDF 를 게스트 강의로 복사해 둔다.
// 질문·학생·입장 코드·통계는 복사하지 않고, 원래 강의의 교수 이름도 넣지 않는다. 원래 강의는 건드리지 않는다.
function guestSeedSource() {
  const code = store.getSetting('guestSeed');
  const course = code ? store.getCourse(code) : null;
  return course && !isGuestOwner(course.owner) ? course : null;
}
function seedGuestCourse(owner) {
  try {
    const from = guestSeedSource();
    if (!from || !professor.guestEnabled() || !isGuestOwner(owner) || owner === 'guest') return;
    const sources = store.lecturesOf(from.code);
    if (!sources.length) return;
    let target = store.listCourses().find((c) => c.owner === owner && c.courseName === from.courseName && (c.section || '') === (from.section || ''));
    if (!target) {
      target = store.createCourse({ courseName: from.courseName, section: from.section || '' });
      setOwner(target, owner);
    }
    const result = classroom.copyLectures(target, sources); // 주차와 제목이 같은 자료가 이미 있으면 건너뛴다
    result.made.forEach((lecture) => {
      lecture.professor = '';
      setOwner(lecture, owner);
    });
    if (result.made.length) logger.log('guest.seed', { course: target.code, copied: result.made.length });
  } catch (err) {
    logger.log('guest.seed.fail', {}); // 기본 자료를 넣지 못해도 게스트 로그인은 된다
  }
}
const guestSeedStatus = () => {
  const accounts = professor.list();
  const who = (owner) => {
    const a = !owner || owner === 'env' ? accounts.find((x) => x.source === 'env') : accounts.find((x) => x.source !== 'env' && 'acct:' + x.id === owner);
    return a ? (a.name || '교수') + ' (' + a.id + ')' : !owner || owner === 'env' ? '기본 교수 계정' : '삭제된 계정';
  };
  const source = guestSeedSource();
  return {
    code: source ? source.code : null,
    // 고를 수 있는 강의: 계정으로 만든 강의 가운데 자료가 있는 것 (이름과 자료 수만 넣는다)
    options: store.listCourses().filter((c) => !isGuestOwner(c.owner) && store.lecturesOf(c.code).length)
      .map((c) => ({ code: c.code, courseName: c.courseName, section: c.section || '', professor: who(c.owner), files: store.lecturesOf(c.code).length })),
  };
};
route('GET', /^\/api\/admin\/guest-seed$/, ({ req }) => {
  adminOr401(req);
  return guestSeedStatus();
});
route('PUT', /^\/api\/admin\/guest-seed$/, async ({ req }) => {
  adminOr401(req);
  const body = await readJson(req);
  const code = body.code ? String(body.code) : null;
  if (code) {
    const course = store.getCourse(code);
    if (!course || isGuestOwner(course.owner) || !store.lecturesOf(course.code).length) throw httpError(400, '기본 자료로 쓸 강의를 다시 골라 주세요.');
  }
  store.setSetting('guestSeed', code);
  logger.log('admin.guest.seed', { course: code });
  return guestSeedStatus();
});

route('PUT', /^\/api\/admin\/guest$/, async ({ req }) => {
  adminOr401(req);
  const body = await readJson(req);
  if (guestLogin.locked()) throw httpError(409, '서버의 환경 변수 GUEST_LOGIN=off 로 꺼져 있어서 여기서는 켤 수 없어요.');
  store.setSetting('guest', body.on !== false);
  logger.log('admin.guest', { on: body.on !== false });
  return guestStatus();
});

// 토큰 사용량 (관리자만): 강의자료별 누적과, 동작 기록에 남은 AI 호출의 날짜별·종류별 합계
// 가격은 lib/ai.js 의 모델 목록에 있는 공개 가격표이고 예상 비용을 어림하는 데만 쓴다
const PRICE_PER_MTOK = Object.fromEntries(ai.MODEL_CHOICES.map((m) => [m.id, m.price]));

// 첫 화면의 소개 영상 (관리자만 바꾼다). 올린 영상이 없으면 저장소에 든 기본 영상(public/demo)을 보여 준다.
// 영상은 로그인 없이 누구나 보는 주소로 나간다.
const videoInfo = () => {
  const v = store.introVideo();
  return { custom: Boolean(v), bytes: v ? v.bytes : null, at: v ? v.at : null, url: INTRO_URL, limitMb: VIDEO_LIMIT_MB, storage: store.storageInfo().kind };
};

route('GET', /^\/api\/admin\/video$/, ({ req }) => {
  adminOr401(req);
  return videoInfo();
});

route('PUT', /^\/api\/admin\/video$/, async ({ req }) => {
  adminOr401(req);
  const buf = await readBody(req, VIDEO_LIMIT_MB * 1024 * 1024);
  // mp4 는 앞머리 5~8번째 글자가 ftyp 이다
  if (buf.length < 12 || buf.subarray(4, 8).toString('latin1') !== 'ftyp') throw httpError(400, 'mp4 영상 파일이 아니에요.');
  const kept = await store.saveIntroVideo(buf);
  logger.log('admin.video', { bytes: buf.length });
  return { ...videoInfo(), kept };
});

route('DELETE', /^\/api\/admin\/video$/, ({ req }) => {
  adminOr401(req);
  store.deleteIntroVideo();
  logger.log('admin.video', { bytes: 0 });
  return videoInfo();
});

// 사용할 AI 모델 바꾸기 (관리자만). 다음 질문부터 적용되고, 이미 만든 답변은 그대로 둔다.
route('PUT', /^\/api\/admin\/model$/, async ({ req }) => {
  adminOr401(req);
  const body = await readJson(req);
  const result = ai.setModel(String(body.model || ''));
  if (!result.ok) throw httpError(400, result.message);
  logger.log('admin.model', { model: ai.modelInfo().model });
  return { model: ai.modelInfo(), engine: ai.engineInfo() };
});

route('GET', /^\/api\/admin\/usage$/, ({ req }) => {
  adminOr401(req);
  const lectures = store.listLectures().map((lecture) => {
    const members = lecture.clusters.reduce((sum, c) => sum + c.members.length, 0);
    return {
      code: lecture.code,
      course: [lecture.courseName, lecture.section].filter(Boolean).join(' '),
      title: lecture.title,
      status: lecture.session.status,
      joined: Object.keys(lecture.students).length,
      questions: members,
      clusters: lecture.clusters.length,
      aiCalls: lecture.stats.aiCalls,
      tokens: lecture.stats.tokensUsed,
      estimated: Boolean(lecture.stats.estimated), // 모의 엔진의 추정 토큰이 섞여 있음
    };
  });
  const blank = () => ({ calls: 0, input: 0, output: 0, total: 0, cost: 0 });
  const real = { ...blank(), byKind: { answer: blank(), followup: blank(), general: blank(), detail: blank(), note: blank(), study: blank() }, costKnown: true, unknownModels: [] };
  const mock = blank();
  const days = [];
  // 합계는 저장소(DB 에도 저장됨)의 날짜별 합계에서 읽는다. 동작 기록 파일은 재배포하면 지워지기 때문이다.
  const usage = store.listUsage();
  for (const date of Object.keys(usage).sort()) {
    const day = { date, ...blank(), mockCalls: 0 };
    for (const [key, t] of Object.entries(usage[date])) {
      if (key === 'mock') {
        mock.calls += t.calls;
        mock.total += t.total || 0;
        day.mockCalls += t.calls;
        continue;
      }
      const [, model, kind] = key.split('|');
      const price = PRICE_PER_MTOK[model];
      const cost = price ? ((t.input || 0) * price[0] + (t.output || 0) * price[1]) / 1e6 : 0;
      if (!price) {
        real.costKnown = false; // 가격표(ai.MODEL_CHOICES)에 없는 모델로 한 호출: 토큰은 세지만 비용은 0 으로 들어간다
        const name = String(model || '이름 없는 모델').slice(0, 60);
        if (!real.unknownModels.includes(name) && real.unknownModels.length < 5) real.unknownModels.push(name);
      }
      for (const bucket of [real, day, real.byKind[kind] || (real.byKind[kind] = blank())]) {
        bucket.calls += t.calls;
        bucket.input += t.input || 0;
        bucket.output += t.output || 0;
        bucket.total += t.total || 0;
        bucket.cost += cost;
      }
    }
    if (day.calls || day.mockCalls) days.push(day);
  }
  return { engine: ai.engineInfo(), model: ai.modelInfo(), lectures, real, mock, days: days.reverse(), logs: logger.info(), prices: PRICE_PER_MTOK };
});

// 동작 기록 보기 (관리자만). 기록에는 학번·이름·비밀값이 들어 있지 않다.
route('GET', /^\/api\/admin\/logs$/, ({ req, query }) => {
  adminOr401(req);
  return { ...logger.info(), dates: logger.dates(), ...logger.read({ date: query.get('date'), type: query.get('type'), limit: query.get('limit') }) };
});

// ───────────────────────── 정적 파일 ─────────────────────────

const PAGES = [
  [/^\/$/, 'index.html'],
  [/^\/p\/?$/, 'professor.html'],
  [/^\/admin\/?$/, 'admin.html'],
  [/^\/try\/?$/, 'try.html'], // 체험모드(Easy): 게스트로 들어가 두 화면을 나란히 본다
  [new RegExp(`^/p/${CODE}/?$`), 'console.html'],
  [new RegExp(`^/p/${CODE}/edit/?$`), 'edit.html'],
  [new RegExp(`^/j/${CODE}/?$`), 'student.html'],
];

/**
 * range: 요청의 Range 머리글. 영상은 브라우저가 조각으로 달라고 하므로(아이폰은 이게 없으면 재생하지 않는다)
 * 영상 파일에만 부분 전송(206)을 해 준다.
 */
function sendFile(res, file, headOnly, range) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { message: '없는 주소예요.' });
      return;
    }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const video = type.startsWith('video/');
    const headers = {
      'Content-Type': type,
      'Cache-Control': video ? 'no-cache' : 'no-store', // 시연 중 예전 화면이 캐시에 남지 않게 (영상도 관리자가 바꾸면 바로 바뀌어야 한다)
    };
    if (video) headers['Accept-Ranges'] = 'bytes';
    const part = video ? /^bytes=(\d*)-(\d*)$/.exec(String(range || '').trim()) : null;
    if (part && (part[1] || part[2])) {
      // "bytes=100-" 는 100번째부터 끝까지, "bytes=-500" 은 마지막 500바이트
      const start = part[1] === '' ? Math.max(0, stat.size - Number(part[2])) : Number(part[1]);
      const end = part[1] === '' || part[2] === '' ? stat.size - 1 : Math.min(Number(part[2]), stat.size - 1);
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
      if (headOnly) return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (headOnly) res.end();
    else fs.createReadStream(file).pipe(res);
  });
}

function serveStatic(pathname, req, res) {
  const headOnly = req.method === 'HEAD';
  const page = PAGES.find(([pattern]) => pattern.test(pathname));
  if (page) {
    // 교수 화면과 학생 화면은 로그인한 사람에게만 보여 주고, 아니면 첫 화면(로그인)으로 보낸다
    const role = PROFESSOR_PAGE.test(pathname) && !professorAllowed(req) ? 'professor' : STUDENT_PAGE.test(pathname) && !studentAllowed(req) ? 'student' : null;
    if (role) {
      res.writeHead(302, { Location: loginPage(role, pathname), 'Cache-Control': 'no-store' });
      return res.end();
    }
    return sendFile(res, path.join(PUBLIC_DIR, page[1]), headOnly);
  }

  const pdf = pathname.match(new RegExp(`^/files/${CODE}\\.pdf$`));
  if (pdf) {
    // PDF 원본은 교수의 강의자료라서 교수 화면에서만 내려 준다 (학생 화면은 원본을 쓰지 않는다)
    if (!professorAllowed(req)) return sendJson(res, 401, { message: '교수 화면에서만 열 수 있어요.', login: 'professor' });
    const lecture = store.getLecture(pdf[1]);
    if (!lecture || !lecture.hasPdf) return sendJson(res, 404, { message: 'PDF가 없어요.' });
    const viewer = viewerOf(req);
    if (!canSeeLecture(viewer, lecture)) return sendJson(res, 403, { message: ownerDenied(viewer).message });
    return sendFile(res, store.pdfPath(lecture.code), headOnly);
  }

  // 관리자가 소개 영상을 올렸으면 같은 주소로 그 영상을 내려 준다
  if (pathname === INTRO_URL && store.introVideo()) return sendFile(res, store.introVideoPath(), headOnly, req.headers.range);

  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { message: '접근할 수 없어요.' });
  return sendFile(res, file, headOnly, req.headers.range);
}

// ───────────────────────── 서버 시작 ─────────────────────────

// 다른 기기(휴대폰 등)에서 들어온 접속을 터미널에 남긴다. 휴대폰 접속이 안 될 때 요청이 여기까지 오는지 확인하는 용도
const isLocal = (ip) => !ip || ip === '::1' || ip.startsWith('127.') || ip === '::ffff:127.0.0.1';
const cleanIp = (ip) => String(ip || '').replace('::ffff:', '');
function logRemote(req, pathname) {
  const ip = req.socket.remoteAddress;
  if (isLocal(ip) || pathname.startsWith('/api/')) return; // 2초마다 오는 API 호출은 빼고 화면 요청만 남긴다
  console.log(`[접속] ${new Date().toLocaleTimeString('ko-KR')} ${cleanIp(ip)} ${req.method} ${pathname}`);
}

const server = http.createServer(async (req, res) => {
  let pathname = '';
  try {
    const url = new URL(req.url, 'http://localhost');
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw httpError(400, '주소가 올바르지 않아요.');
    }
    logRemote(req, pathname);
    let viewer = null; // 교수 API 를 부른 사람: 'guest:공간' | 'env' | 'acct:아이디' | null(교수 계정이 없는 서버)
    if (PROFESSOR_ONLY.some(([method, pattern]) => method === req.method && pattern.test(pathname))) {
      professorOr401(req);
      viewer = viewerOf(req);
      ownerGuard(viewer, req.method, pathname);
    }
    const guest = isGuestOwner(viewer);
    if (guest) {
      guestSeen.set(viewer, Date.now());
      touchGuestSpace(viewer);
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = pathname.match(r.pattern);
      if (!m) continue;
      const result = await r.handler({ req, res, params: m.slice(1), query: url.searchParams, guest, viewer });
      if (!res.writableEnded) sendJson(res, 200, result === undefined ? { ok: true } : result);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(pathname, req, res);
    sendJson(res, 404, { message: '없는 주소예요.' });
  } catch (err) {
    if (!err.status) console.error('[서버 오류]', err);
    // 실패한 API 요청을 기록한다. 주소는 물음표 앞까지만 남긴다 (뒤에 기기 식별값이 붙기 때문)
    // 계정 관리 주소 끝에는 아이디(학번)가 붙으므로 가리고 남긴다
    const logPath = pathname.replace(/^(\/api\/admin\/accounts\/(?:professor|student)\/).+$/, '$1(아이디)');
    if (!err.status) logger.log('server.error', { method: req.method, path: logPath, message: err.message });
    else if (pathname.startsWith('/api/') && !err.login) logger.log('request.fail', { method: req.method, path: logPath, status: err.status, message: err.message });
    if (res.headersSent) return;
    if (err.status === 413) {
      // 남은 업로드를 더 받지 않도록 응답을 보낸 뒤 연결을 닫는다
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.destroy());
    }
    sendJson(res, err.status || 500, { message: err.status ? err.message : '서버에서 문제가 생겼어요.', login: err.login, reason: err.reason });
  }
});

// http 포트에 https 로 접속하면 요청을 해석할 수 없다. 휴대폰 브라우저가 주소를 https 로 바꿔 여는 경우를 알아채기 위해 남긴다
server.on('clientError', (err, socket) => {
  const ip = socket.remoteAddress;
  if (!isLocal(ip)) console.log(`[접속] ${new Date().toLocaleTimeString('ko-KR')} ${cleanIp(ip)} 요청을 해석하지 못함 (주소가 https:// 로 열렸을 수 있어요. http:// 로 열어야 해요)`);
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`포트 ${PORT} 를 이미 다른 프로그램이 쓰고 있어요. 다른 포트로 실행해 보세요:  PORT=4200 node server.js`);
    process.exit(1);
  }
  throw err;
});

// 다시 배포되거나 꺼질 때, 아직 쓰지 않은 변경을 저장하고 끝낸다
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  const done = () => process.exit(0);
  setTimeout(done, 5000).unref();
  store.flush().then(done, done);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

store.init().then(() => {
  ai.loadSavedModel();
  logger.prune();
  // 날짜별 AI 사용량 합계를 처음 쓰는 서버: 남아 있는 동작 기록의 AI 호출을 한 번 옮겨 담는다
  if (!store.getSetting('usageFromLogs')) {
    for (const date of logger.dates()) logger.scan(date, 'ai.call', (e) => store.addUsage(e.at, e));
    store.setSetting('usageFromLogs', true);
  }
  for (const lecture of store.listLectures()) {
    const fixed = classroom.repairNumericTitles(lecture);
    if (fixed) console.log(`  [자료 정리] ${lecture.title}: 쪽 번호로 잡혀 있던 슬라이드 제목 ${fixed}개를 본문 첫 줄로 바로잡았어요.`);
  }
  return ai.getClient();
}).then(() => {
  server.listen(PORT, HOST, () => {
    const engine = ai.engineInfo();
    const lan = lanUrls();
    console.log('');
    console.log('  Class Helper 데모 서버가 켜졌어요.');
    console.log('');
    console.log(`  이 PC에서 열기      http://localhost:${PORT}`);
    if (PUBLIC_URL) console.log(`  서비스 주소(QR용)   ${PUBLIC_URL}`);
    else if (lan.length) console.log(`  휴대폰 접속(QR용)   ${lan[0].url}   ← 같은 Wi-Fi 필요`);
    else console.log('  휴대폰 접속(QR용)   네트워크 주소를 찾지 못했어요. Wi-Fi 연결을 확인해 주세요.');
    console.log(`  교수 로그인         ${professor.enabled() ? '켜짐 (계정 ' + professor.list().length + '개)' : '꺼짐 · 교수 화면은 이 PC에서만 로그인 없이 열려요. ' + (professor.problem() || '.env 에 PROFESSOR_ID, PROFESSOR_PASSWORD 를 설정하면 켜져요')}`);
    console.log(`  학생 로그인         ${student.enabled() ? '켜짐 (계정 ' + student.list().length + '개) · 로그인한 계정의 학번으로 입장해요' : '꺼짐 · QR 로 들어와 학번·이름을 적고 입장해요. ' + (student.problem() || '.env 에 STUDENT_ID, STUDENT_PASSWORD 를 설정하면 켜져요')}`);
    console.log(`  관리자 모드         ${admin.enabled() ? '켜짐 (/admin)' : '꺼짐 · .env 에 ADMIN_PASSWORD 를 설정하면 켜져요'}`);
    for (const item of setupCheck()) if (item.state !== 'ok' && item.state !== 'missing') console.log(`    · ${item.name}: ${item.hint}`);
    for (const item of setupCheck()) if (item.state === 'missing' && !/받지 못했어요/.test(item.hint)) console.log(`    · ${item.name}: ${item.hint}`);
    console.log(`  AI 엔진             ${engine.engine === 'claude' ? 'Claude (' + engine.model + ')' : '모의 엔진'}${engine.note ? ' · ' + engine.note : ''}`);
    if (engine.engine === 'claude' && engine.apiUrl) console.log(`  API 주소            ${engine.apiUrl}`);
    const lms = eclass.status();
    console.log(`  e-Class 불러오기    ${lms.enabled ? '켜짐 (' + lms.host + ') · 이 PC에서만' : '꺼짐' + (lms.note ? ' · ' + lms.note : '')}`);
    const storage = store.storageInfo();
    console.log(`  저장 위치           ${storage.kind === 'db' ? '전용 DB (DATABASE_URL) · 다시 배포해도 남아요' : 'data 폴더 (파일)' + (storage.note ? ' · ' + storage.note : '')}`);
    const logs = logger.info();
    console.log(`  동작 기록           ${logs.enabled ? '켜짐 (data/logs 폴더, ' + logs.keepDays + '일 보관' + (admin.enabled() ? ', /admin 에서 보기)' : ')') : '꺼짐 (LOGS=off)'}`);
    logger.log('server.start', { port: PORT, engine: engine.engine, model: engine.model, admin: admin.enabled(), eclass: lms.enabled, lectures: store.listLectures().length, storage: storage.kind });
    console.log('');
  });
});
