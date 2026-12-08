'use strict';
/**
 * 동작 기록(로그) 수집
 *
 * 서버에서 일어난 일을 한 줄에 하나씩 data/logs/날짜.jsonl 파일에 남긴다. 기본으로 켜져 있다.
 *   - 무엇이 남는가: 서버 시작, 강의·강의자료 등록과 삭제, 수업 시작과 종료, 입장, 질문이 처리된 경로
 *     (필터 → 묶기 → 검색 → AI), AI 호출의 토큰 수, 반응, 관리자 로그인과 작성자 확인, 요청 오류
 *   - 무엇이 남지 않는가: 학번·이름, 기기 식별값, 접속 주소(IP), 비밀번호, API 키와 토큰,
 *     부적절 글 필터에 걸린 글의 내용. 학생은 내부 번호(s3 같은)로만 적힌다.
 *
 * 환경 변수
 *   LOGS=off          기록을 끈다
 *   LOG_KEEP_DAYS=14  이 날수보다 오래된 기록 파일은 서버를 켤 때 지운다
 *
 * 기록은 관리자 모드(/admin)의 "동작 기록"에서 볼 수 있다.
 */
const fs = require('fs');
const path = require('path');
const { value: envValue } = require('./envcheck');

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const ENABLED = !/^(off|0|false|no)$/i.test((process.env.LOGS || '').trim());
const KEEP_DAYS = Math.min(Math.max(Math.round(Number(process.env.LOG_KEEP_DAYS)) || 14, 1), 365);
const MAX_TEXT = 300;
const MAX_READ = 1000;

// 실수로 넘어와도 기록하지 않는 항목 이름 (신원, 비밀값)
const FORBIDDEN_KEYS = new Set(['studentno', 'name', 'password', 'token', 'deviceid', 'authorization', 'secret', 'apikey', 'api_key', 'cookie', 'ip', 'reason_identity']);

// 글 속에 비밀값이 섞여 들어오면 가린다 (오류 메시지에 키가 찍히는 경우 대비)
const secretValues = () => ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ADMIN_PASSWORD', 'PROFESSOR_PASSWORD', 'STUDENT_PASSWORD', 'ECLASS_TOKEN']
  .flatMap((k) => [(process.env[k] || '').trim(), envValue(k)]) // 적힌 그대로와, 감싼 따옴표를 뺀 것 둘 다 가린다
  .filter((v) => v.length >= 6);

function scrub(text) {
  let out = String(text);
  for (const secret of secretValues()) out = out.split(secret).join('[가림]');
  out = out.replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, '[가림]').replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [가림]');
  return out.length > MAX_TEXT ? out.slice(0, MAX_TEXT) + '…' : out;
}

function clean(value, depth = 0) {
  if (value == null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null;
  if (typeof value === 'string') return scrub(value);
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => clean(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) continue;
      const c = clean(v, depth + 1);
      if (c !== undefined) out[key] = c;
    }
    return out;
  }
  return undefined;
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const fileOf = (day) => path.join(LOG_DIR, `${day}.jsonl`);

let warned = false;
let dirReady = false;

/** 기록 한 줄을 남긴다. type 은 "question", "session.start" 처럼 점으로 나눈 이름. */
function log(type, fields) {
  if (!ENABLED) return;
  const at = Date.now();
  try {
    const entry = { at, type: String(type), ...clean(fields || {}) };
    if (!dirReady) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      dirReady = true;
    }
    fs.appendFileSync(fileOf(dayOf(at)), JSON.stringify(entry) + '\n');
  } catch (err) {
    dirReady = false;
    if (!warned) {
      warned = true;
      console.error('[기록 실패] 동작 기록을 파일에 쓰지 못했어요:', err.message);
    }
  }
}

/** 기록이 있는 날짜 목록 (최근 순) */
function dates() {
  try {
    return fs.readdirSync(LOG_DIR)
      .map((f) => (f.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/) || [])[1])
      .filter(Boolean)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** 하루치 기록을 최근 순으로 읽는다. type 은 앞부분이 같은 것만 고른다 ("session" → session.start, session.end) */
function read({ date, type, limit } = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : dayOf(Date.now());
  const max = Math.min(Math.max(Math.round(Number(limit)) || 200, 1), MAX_READ);
  const prefix = String(type || '').replace(/[^a-z.]/gi, '');
  let lines;
  try {
    lines = fs.readFileSync(fileOf(day), 'utf8').split('\n');
  } catch {
    return { date: day, total: 0, entries: [] };
  }
  const entries = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]) continue;
    let entry;
    try {
      entry = JSON.parse(lines[i]);
    } catch {
      continue; // 쓰다 끊긴 줄
    }
    if (prefix && entry.type !== prefix && !String(entry.type).startsWith(prefix + '.')) continue;
    total++;
    if (entries.length < max) entries.push(entry);
  }
  return { date: day, total, entries };
}

/** 하루치 기록을 처음부터 끝까지 훑는다 (집계용). type 은 앞부분이 같은 것만 고른다. */
function scan(day, type, visit) {
  let lines;
  try {
    lines = fs.readFileSync(fileOf(day), 'utf8').split('\n');
  } catch {
    return;
  }
  for (const line of lines) {
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type === type || String(entry.type).startsWith(type + '.')) visit(entry);
  }
}

/** 보관 기간이 지난 기록 파일을 지운다 (서버를 켤 때 한 번) */
function prune() {
  if (!ENABLED) return 0;
  const cutoff = dayOf(Date.now() - KEEP_DAYS * 86400000);
  let removed = 0;
  for (const day of dates()) {
    if (day >= cutoff) continue;
    try {
      fs.unlinkSync(fileOf(day));
      removed++;
    } catch {
      // 지우지 못한 파일은 다음에 다시 시도
    }
  }
  return removed;
}

const info = () => ({ enabled: ENABLED, keepDays: KEEP_DAYS });

module.exports = { log, read, scan, dates, prune, info };
