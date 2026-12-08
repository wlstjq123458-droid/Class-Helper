'use strict';
/**
 * 관리자 모드 인증
 *
 * 관리자만 "익명 질문을 누가 썼는지" 확인할 수 있습니다.
 * 비밀번호는 소스코드에 적지 않고 환경 변수 ADMIN_PASSWORD(.env)로만 받습니다.
 * 설정하지 않으면 관리자 모드는 꺼져 있습니다.
 */
const crypto = require('crypto');

const PASSWORD = require('./envcheck').value('ADMIN_PASSWORD');
const MIN_PASSWORD_LENGTH = 8;
const SESSION_MS = 2 * 60 * 60 * 1000; // 로그인 유지 2시간
const MAX_FAILURES = 5;
const LOCK_MS = 60 * 1000;

const sessions = new Map(); // 토큰 → 만료 시각 (서버를 다시 켜면 모두 로그아웃)
let failures = 0;
let lockedUntil = 0;

const enabled = () => PASSWORD.length >= MIN_PASSWORD_LENGTH;

/** 글자 수나 일치 위치가 응답 시간으로 새지 않도록 해시끼리 비교한다 */
function sameText(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function login(password) {
  if (!enabled()) {
    return {
      ok: false,
      status: 503,
      message: `관리자 모드가 꺼져 있어요. 서버의 .env 파일에 ADMIN_PASSWORD(${MIN_PASSWORD_LENGTH}자 이상)를 설정하고 서버를 다시 켜 주세요.`,
    };
  }
  if (Date.now() < lockedUntil) {
    return { ok: false, status: 429, message: '비밀번호를 여러 번 틀렸어요. 1분 뒤에 다시 시도해 주세요.' };
  }
  if (!sameText(password || '', PASSWORD)) {
    failures++;
    if (failures >= MAX_FAILURES) {
      failures = 0;
      lockedUntil = Date.now() + LOCK_MS;
    }
    return { ok: false, status: 401, message: '비밀번호가 맞지 않아요.' };
  }
  failures = 0;
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = Date.now() + SESSION_MS;
  sessions.set(token, expiresAt);
  return { ok: true, token, expiresAt };
}

function check(token) {
  const key = String(token || '');
  const expiresAt = sessions.get(key);
  if (!expiresAt) return false;
  if (expiresAt < Date.now()) {
    sessions.delete(key);
    return false;
  }
  return true;
}

function logout(token) {
  sessions.delete(String(token || ''));
}

module.exports = { enabled, login, check, logout, MIN_PASSWORD_LENGTH };
