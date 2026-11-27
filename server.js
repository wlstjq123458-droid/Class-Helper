'use strict';
/**
 * Class Helper 데모 서버
 *   실행: node server.js   (Node.js 20 이상, 필수 설치 패키지 없음)
 *
 * 화면
 *   /            시연 안내
 *   /eclass      가상 e-Class 화면 (QR 코드 확인 버튼)
 *   /j/<코드>    학생 화면 (QR로 들어오는 곳)
 *   /p           교수: 강의자료 목록·업로드
 *   /p/<코드>    교수: 발표 모드·실시간 질문·리포트
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// .env 파일이 있으면 읽는다 (lib/ai.js 가 환경 변수를 읽기 전에 실행되어야 한다)
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  // .env 없음 → 모의 엔진으로 동작
}

const store = require('./lib/store');
const classroom = require('./lib/classroom');
const ai = require('./lib/ai');
const admin = require('./lib/admin');
const eclass = require('./lib/eclass');

const PORT = Number(process.env.PORT) || 4100;
const HOST = process.env.HOST || '0.0.0.0'; // 휴대폰에서 접속하려면 모든 네트워크에서 받아야 한다
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, ''); // 학교에서 받은 서비스 주소가 있으면 설정
const PUBLIC_DIR = path.join(__dirname, 'public');
const JSON_LIMIT = 3 * 1024 * 1024;
const PDF_LIMIT = 40 * 1024 * 1024;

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

function cleanDeviceId(value) {
  const id = String(value || '');
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) throw httpError(400, '기기 식별값이 올바르지 않아요. 페이지를 새로 고쳐 주세요.');
  return id;
}

function studentOr401(lecture, deviceId) {
  const student = classroom.findStudent(lecture, cleanDeviceId(deviceId));
  if (!classroom.hasIdentity(student)) throw httpError(401, '먼저 학번과 이름을 입력하고 수업에 입장해 주세요.');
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

route('GET', /^\/api\/info$/, ({ req }) => ({
  publicUrl: PUBLIC_URL || null,
  lanUrls: lanUrls(),
  port: PORT,
  engine: ai.engineInfo(),
  sampleCode: store.SAMPLE_CODE,
  adminEnabled: admin.enabled(),
  eclass: { ...eclass.status(), local: fromThisPc(req) },
}));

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
  return eclass.listFiles(params[0]);
});

route('GET', /^\/api\/eclass\/courses\/(\d{1,12})\/files\/(\d{1,15})\/pdf$/, async ({ req, res, params }) => {
  thisPcOr403(req);
  const file = await eclass.downloadPdf(params[0], params[1]);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': file.buffer.length, 'Cache-Control': 'no-store' });
  res.end(file.buffer);
});

// 강의자료 목록 / 등록 / 삭제
route('GET', /^\/api\/lectures$/, () => ({ lectures: store.listLectures().map(classroom.lectureSummary) }));

route('POST', /^\/api\/lectures$/, async ({ req }) => {
  const body = await readJson(req);
  const made = classroom.createLectureFromPages(body);
  if (!made.ok) throw httpError(400, made.message);
  return { lecture: classroom.lectureSummary(made.lecture), analysis: made.analysis };
});

route('PUT', api('/pdf'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const buf = await readBody(req, PDF_LIMIT);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw httpError(400, 'PDF 파일이 아니에요.');
  store.savePdf(lecture, buf);
  return { ok: true };
});

route('DELETE', api(''), ({ params }) => {
  const lecture = lectureOr404(params[0]);
  if (lecture.code === store.SAMPLE_CODE) throw httpError(400, '샘플 강의는 삭제할 수 없어요.');
  classroom.sessionAction(lecture, 'reset');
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
  return { lecture: classroom.lectureSummary(lecture), analysis: result.analysis };
});

// 학생
route('GET', api('/state'), ({ params, query }) => {
  const lecture = lectureOr404(params[0]);
  const deviceId = query.get('deviceId');
  const student = deviceId ? classroom.findStudent(lecture, cleanDeviceId(deviceId)) : null;
  return classroom.studentState(lecture, student);
});

route('POST', api('/join'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const who = classroom.validateIdentity(body.studentNo, body.name);
  if (!who.ok) throw httpError(400, who.message);
  const student = classroom.join(lecture, cleanDeviceId(body.deviceId), { studentNo: who.studentNo, name: who.name });
  return classroom.studentState(lecture, student);
});

route('POST', api('/suggest'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  return { suggestions: classroom.suggest(lecture, body.text) };
});

route('POST', api('/questions'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId);
  const result = await classroom.ask(lecture, student, body.text);
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('POST', api('/clusters/(q\\d+)/join'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId);
  const result = classroom.joinCluster(lecture, student, params[1]);
  if (result.result === 'error') throw httpError(404, result.message);
  if (result.result === 'blocked') throw httpError(409, result.message);
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('POST', api('/clusters/(q\\d+)/feedback'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const student = studentOr401(lecture, body.deviceId);
  const result = await classroom.feedback(lecture, student, params[1], body.value);
  if (!result.ok) throw httpError(400, result.message);
  return { ...result, state: classroom.studentState(lecture, student) };
});

route('GET', api('/note'), async ({ params, query }) => {
  const lecture = lectureOr404(params[0]);
  const student = studentOr401(lecture, query.get('deviceId'));
  return classroom.buildNote(lecture, student);
});

// 교수 (데모에서는 로그인 없이 열려 있습니다. 실제 서비스에서는 학교 계정 로그인이 필요합니다.)
route('GET', api('/dashboard'), ({ params }) => classroom.dashboard(lectureOr404(params[0])));

route('POST', api('/session'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.sessionAction(lecture, body.action, body);
  if (!result.ok) throw httpError(400, result.message);
  return classroom.dashboard(lecture);
});

route('POST', api('/simulate'), ({ params }) => {
  const lecture = lectureOr404(params[0]);
  const result = classroom.simulate(lecture);
  if (!result.ok) throw httpError(409, result.message);
  return result;
});

route('POST', api('/clusters/(q\\d+)/pin'), async ({ req, params }) => {
  const lecture = lectureOr404(params[0]);
  const body = await readJson(req);
  const result = classroom.pinAnswer(lecture, params[1], body.text);
  if (!result.ok) throw httpError(400, result.message);
  return classroom.dashboard(lecture);
});

// 관리자 (ADMIN_PASSWORD 로 로그인한 사람만. 작성자 확인은 건별로 사유를 받고 기록을 남깁니다.)
function adminOr401(req) {
  if (!admin.check(req.headers['x-admin-token'])) throw httpError(401, '관리자 로그인이 필요해요.');
}

route('POST', /^\/api\/admin\/login$/, async ({ req }) => {
  const body = await readJson(req);
  const result = admin.login(body.password);
  if (!result.ok) throw httpError(result.status, result.message);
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
  return result.identity;
});

// ───────────────────────── 정적 파일 ─────────────────────────

const PAGES = [
  [/^\/$/, 'index.html'],
  [/^\/eclass\/?$/, 'eclass.html'],
  [/^\/p\/?$/, 'professor.html'],
  [/^\/admin\/?$/, 'admin.html'],
  [new RegExp(`^/p/${CODE}/?$`), 'console.html'],
  [new RegExp(`^/p/${CODE}/edit/?$`), 'edit.html'],
  [new RegExp(`^/j/${CODE}/?$`), 'student.html'],
];

function sendFile(res, file, headOnly) {
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { message: '없는 주소예요.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store', // 시연 중 예전 화면이 캐시에 남지 않게
    });
    if (headOnly) res.end();
    else fs.createReadStream(file).pipe(res);
  });
}

function serveStatic(pathname, req, res) {
  const headOnly = req.method === 'HEAD';
  const page = PAGES.find(([pattern]) => pattern.test(pathname));
  if (page) return sendFile(res, path.join(PUBLIC_DIR, page[1]), headOnly);

  const pdf = pathname.match(new RegExp(`^/files/${CODE}\\.pdf$`));
  if (pdf) {
    const lecture = store.getLecture(pdf[1]);
    if (!lecture || !lecture.hasPdf) return sendJson(res, 404, { message: 'PDF가 없어요.' });
    return sendFile(res, store.pdfPath(lecture.code), headOnly);
  }

  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { message: '접근할 수 없어요.' });
  return sendFile(res, file, headOnly);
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
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw httpError(400, '주소가 올바르지 않아요.');
    }
    logRemote(req, pathname);
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = pathname.match(r.pattern);
      if (!m) continue;
      const result = await r.handler({ req, res, params: m.slice(1), query: url.searchParams });
      if (!res.writableEnded) sendJson(res, 200, result === undefined ? { ok: true } : result);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(pathname, req, res);
    sendJson(res, 404, { message: '없는 주소예요.' });
  } catch (err) {
    if (!err.status) console.error('[서버 오류]', err);
    if (res.headersSent) return;
    if (err.status === 413) {
      // 남은 업로드를 더 받지 않도록 응답을 보낸 뒤 연결을 닫는다
      res.setHeader('Connection', 'close');
      res.once('finish', () => req.destroy());
    }
    sendJson(res, err.status || 500, { message: err.status ? err.message : '서버에서 문제가 생겼어요.' });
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

store.load();
ai.getClient().then(() => {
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
    console.log(`  관리자 모드         ${admin.enabled() ? '켜짐 (/admin)' : '꺼짐 · .env 에 ADMIN_PASSWORD 를 설정하면 켜져요'}`);
    console.log(`  AI 엔진             ${engine.engine === 'claude' ? 'Claude (' + engine.model + ')' : '모의 엔진'}${engine.note ? ' · ' + engine.note : ''}`);
    if (engine.engine === 'claude' && engine.apiUrl) console.log(`  API 주소            ${engine.apiUrl}`);
    const lms = eclass.status();
    console.log(`  e-Class 불러오기    ${lms.enabled ? '켜짐 (' + lms.host + ') · 이 PC에서만' : '꺼짐' + (lms.note ? ' · ' + lms.note : '')}`);
    console.log('');
  });
});
