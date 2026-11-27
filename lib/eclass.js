'use strict';
/**
 * e-Class(Canvas LMS) 읽기 전용 연동
 *
 * - 주소와 토큰은 환경 변수(ECLASS_BASE_URL, ECLASS_TOKEN)에서만 읽는다.
 * - e-Class 에는 GET 요청만 보낸다. 글을 쓰거나 고치는 요청은 없다.
 * - 토큰은 e-Class 주소로 가는 요청에만 붙인다. 파일 저장소 등 다른 주소로 넘어갈 때는 붙이지 않는다.
 * - 토큰, 내려받기 주소(일회용 확인값이 들어 있다)는 로그·오류 메시지·응답에 넣지 않는다.
 *
 * 과목의 "파일" 메뉴를 볼 수 있는 계정(교수)은 그 목록을 그대로 쓰고,
 * 볼 수 없는 계정(학생)은 공지사항·과제·강의계획서·주차 목록에 첨부된 파일만 모은다.
 */

const PDF_LIMIT = 40 * 1024 * 1024;
const API_TIMEOUT = 15000;
const DOWNLOAD_TIMEOUT = 60000;
const CACHE_MS = 2 * 60 * 1000; // 같은 목록을 e-Class 에 반복해서 묻지 않는다
const MAX_LOOKUPS = 40; // 본문에 걸린 파일을 하나씩 확인하는 횟수 한도
const MAX_PAGES = 3;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function config() {
  const raw = (process.env.ECLASS_BASE_URL || '').trim();
  const token = (process.env.ECLASS_TOKEN || '').trim();
  if (!raw || !token) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null; // 암호화되지 않은 연결로는 토큰을 보내지 않는다
  return { origin: url.origin, host: url.host, token };
}

/** 화면에 알려 줄 상태 (토큰 값은 넣지 않는다) */
function status() {
  const cfg = config();
  if (cfg) return { enabled: true, host: cfg.host };
  const hasAny = Boolean((process.env.ECLASS_BASE_URL || '').trim() || (process.env.ECLASS_TOKEN || '').trim());
  return { enabled: false, host: null, note: hasAny ? 'ECLASS_BASE_URL(https:// 로 시작하는 주소)과 ECLASS_TOKEN 을 모두 채워야 해요.' : null };
}

function need() {
  const cfg = config();
  if (!cfg) throw fail(503, 'e-Class 연동이 꺼져 있어요. .env 에 ECLASS_BASE_URL 과 ECLASS_TOKEN 을 넣고 서버를 다시 켜 주세요.');
  return cfg;
}

const cache = new Map();
async function cached(key, make) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await make();
  cache.set(key, { at: Date.now(), value });
  return value;
}

function nextLink(header, origin) {
  for (const part of String(header || '').split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (!m) continue;
    try {
      const url = new URL(m[1]);
      if (url.origin === origin) return url; // 다른 주소로 이어지는 목록은 따라가지 않는다
    } catch {
      // 잘못된 주소는 무시
    }
  }
  return null;
}

async function getJson(cfg, target) {
  const url = target instanceof URL ? target : new URL(target, cfg.origin);
  let res;
  let text;
  try {
    res = await fetch(url, {
      headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(API_TIMEOUT),
    });
    text = await res.text();
  } catch {
    throw fail(502, 'e-Class 에 연결하지 못했어요. 인터넷 연결과 ECLASS_BASE_URL 을 확인해 주세요.');
  }
  let json = null;
  try {
    json = JSON.parse(text.replace(/^while\(1\);/, ''));
  } catch {
    // JSON 이 아닌 응답 (로그인 화면 등)
  }
  return { status: res.status, json, next: nextLink(res.headers.get('link'), cfg.origin) };
}

/** 여러 쪽으로 나뉜 목록을 이어서 받는다 */
async function getList(cfg, target) {
  const items = [];
  let url = target;
  let first = null;
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const r = await getJson(cfg, url);
    if (first === null) first = r.status;
    if (r.status !== 200 || !Array.isArray(r.json)) break;
    items.push(...r.json);
    url = r.next;
  }
  return { status: first, items };
}

async function listCourses() {
  const cfg = need();
  return cached('courses', async () => {
    const r = await getList(cfg, '/api/v1/courses?per_page=50&enrollment_state=active');
    if (r.status === 401) throw fail(502, 'e-Class 가 토큰을 받아 주지 않았어요. 토큰이 만료됐거나 삭제됐는지 확인하고 .env 의 ECLASS_TOKEN 을 다시 넣어 주세요.');
    if (r.status !== 200) throw fail(502, 'e-Class 에서 과목 목록을 받지 못했어요 (' + r.status + ').');
    const courses = r.items
      .filter((c) => c && c.id && c.name)
      .map((c) => ({
        id: c.id,
        name: String(c.name),
        teaching: (c.enrollments || []).some((e) => /teacher|ta|designer/i.test(e.type || '')),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    return { host: cfg.host, courses };
  });
}

const isPdf = (f) => /pdf/i.test(f['content-type'] || '') || /\.pdf$/i.test(f.display_name || f.filename || '');
const linkedIds = (html) => [...String(html || '').matchAll(/\/files\/(\d{1,15})/g)].map((m) => Number(m[1]));

function toFile(f, from, fromTitle) {
  return {
    id: f.id,
    name: String(f.display_name || f.filename || '이름 없는 파일'),
    size: Number(f.size) || 0,
    pdf: isPdf(f),
    from,
    fromTitle: fromTitle ? String(fromTitle).slice(0, 60) : '',
    updatedAt: f.updated_at || f.created_at || null,
  };
}

function sortFiles(files) {
  return files.sort((a, b) => Number(b.pdf) - Number(a.pdf) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

/** "파일" 메뉴를 볼 수 없는 계정용: 공지사항·과제·강의계획서·주차 목록에 붙은 파일을 모은다 */
async function sharedFiles(cfg, courseId) {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const base = '/api/v1/courses/' + courseId;
  const [course, anns, assignments, modules] = await Promise.all([
    getJson(cfg, base + '?include[]=syllabus_body'),
    getList(cfg, '/api/v1/announcements?context_codes[]=course_' + courseId + '&per_page=50&start_date=' + day(-365) + '&end_date=' + day(1)),
    getList(cfg, base + '/assignments?per_page=100'),
    getList(cfg, base + '/modules?include[]=items&per_page=50'),
  ]);
  if (course.status === 401 || course.status === 403 || course.status === 404) throw fail(403, '이 계정으로는 이 과목을 볼 수 없어요.');

  const files = new Map(); // 파일 번호 → 정보
  const pending = new Map(); // 정보를 따로 물어봐야 하는 파일 번호 → 출처
  const want = (id, from, title) => {
    if (id && !files.has(id) && !pending.has(id)) pending.set(id, { from, title });
  };

  for (const a of anns.items) {
    for (const att of a.attachments || []) {
      if (att && att.id && !att.locked_for_user) files.set(att.id, toFile(att, '공지사항', a.title));
    }
    for (const id of linkedIds(a.message)) want(id, '공지사항', a.title);
  }
  for (const a of assignments.items) for (const id of linkedIds(a.description)) want(id, '과제', a.name);
  for (const m of modules.items) {
    for (const it of m.items || []) if (it.type === 'File') want(it.content_id, '주차 목록', m.name);
  }
  if (course.json) for (const id of linkedIds(course.json.syllabus_body)) want(id, '강의계획서', '');

  const todo = [...pending].filter(([id]) => !files.has(id)).slice(0, MAX_LOOKUPS);
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async ([id, src]) => {
      const r = await getJson(cfg, base + '/files/' + id).catch(() => null);
      if (r && r.status === 200 && r.json && r.json.id && !r.json.locked_for_user) files.set(id, toFile(r.json, src.from, src.title));
    }));
  }
  return sortFiles([...files.values()]);
}

async function listFiles(courseId) {
  const cfg = need();
  return cached('files:' + courseId, async () => {
    const all = await getList(cfg, '/api/v1/courses/' + courseId + '/files?per_page=100&sort=updated_at&order=desc');
    if (all.status === 200) {
      const files = all.items.filter((f) => f && f.id && !f.locked_for_user).map((f) => toFile(f, '파일', ''));
      return { scope: 'all', files: sortFiles(files) };
    }
    if (all.status !== 401 && all.status !== 403) {
      if (all.status === 404) throw fail(404, 'e-Class 에서 이 과목을 찾지 못했어요.');
      throw fail(502, 'e-Class 에서 파일 목록을 받지 못했어요 (' + all.status + ').');
    }
    return { scope: 'shared', files: await sharedFiles(cfg, courseId) };
  });
}

/** PDF 한 개를 내려받아 돌려준다. 토큰은 e-Class 주소로 가는 요청에만 붙인다. */
async function downloadPdf(courseId, fileId) {
  const cfg = need();
  const info = await getJson(cfg, '/api/v1/courses/' + courseId + '/files/' + fileId);
  if (info.status === 404) throw fail(404, 'e-Class 에서 이 파일을 찾지 못했어요.');
  if (info.status === 401 || info.status === 403) throw fail(403, '이 계정으로는 이 파일을 볼 수 없어요.');
  if (info.status !== 200 || !info.json || !info.json.id) throw fail(502, 'e-Class 에서 파일 정보를 받지 못했어요 (' + info.status + ').');
  const file = info.json;
  if (!isPdf(file)) throw fail(400, 'PDF 파일만 불러올 수 있어요.');
  if (Number(file.size) > PDF_LIMIT) throw fail(413, 'PDF 는 40MB 이하만 불러올 수 있어요.');
  if (!file.url || file.locked_for_user) throw fail(403, '이 파일은 내려받을 수 없게 잠겨 있어요.');

  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
  let buffer;
  try {
    let url = new URL(file.url, cfg.origin);
    let res = null;
    for (let hop = 0; hop < 6; hop++) {
      if (url.protocol !== 'https:') throw fail(502, 'e-Class 가 안전하지 않은 주소로 파일을 안내해서 받지 않았어요.');
      const headers = url.origin === cfg.origin ? { Authorization: 'Bearer ' + cfg.token } : {};
      res = await fetch(url, { headers, redirect: 'manual', signal });
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const location = res.headers.get('location');
      if (res.body) await res.body.cancel().catch(() => {});
      if (!location) throw fail(502, 'e-Class 에서 파일을 받지 못했어요.');
      url = new URL(location, url);
      res = null;
    }
    if (!res || res.status !== 200) throw fail(502, 'e-Class 에서 파일을 받지 못했어요' + (res ? ' (' + res.status + ').' : '.'));
    if (Number(res.headers.get('content-length')) > PDF_LIMIT) {
      if (res.body) await res.body.cancel().catch(() => {});
      throw fail(413, 'PDF 는 40MB 이하만 불러올 수 있어요.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > PDF_LIMIT) throw fail(413, 'PDF 는 40MB 이하만 불러올 수 있어요.');
      chunks.push(chunk);
    }
    buffer = Buffer.concat(chunks);
  } catch (err) {
    if (err.status) throw err;
    throw fail(502, 'e-Class 에서 파일을 받는 중에 연결이 끊겼어요. 잠시 뒤 다시 시도해 주세요.');
  }
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw fail(400, '받은 파일이 PDF 가 아니에요.');
  return { name: String(file.display_name || file.filename || 'file.pdf'), buffer };
}

module.exports = { status, listCourses, listFiles, downloadPdf };
