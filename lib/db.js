'use strict';
/**
 * 전용 DB(PostgreSQL) 연결
 *
 * 배포한 곳은 다시 배포할 때 컨테이너 안의 파일을 지운다. 그래서 그곳이 넣어 주는
 * DATABASE_URL 이 있으면 data 폴더의 내용을 DB 에도 둔다.
 *   class_helper_store : store.json 과 같은 내용을 글자 그대로 한 줄에 (id = 'main')
 *   class_helper_files : 올린 PDF (강의자료 코드별)
 *
 * DATABASE_URL 이 없거나, pg 모듈이 없거나, 연결하지 못하면 꺼진 채로 두고 파일 저장만 쓴다.
 * 접속 주소에는 비밀번호가 들어 있으므로, 주소와 DB 가 돌려준 오류 문장은 어디에도 내보내지 않는다.
 * (오류는 코드만 남긴다. 문장에는 주소·사용자 이름이 들어갈 수 있다.)
 */

const DOC_ID = 'main';
let pool = null;
let note = 'DATABASE_URL 이 없어요';

/** 오류에서 밖으로 내보내도 되는 것: 짧은 코드뿐 */
function reason(err) {
  const code = err && typeof err.code === 'string' && /^[A-Za-z0-9_]{2,24}$/.test(err.code) ? err.code : '';
  return code || '알 수 없는 오류';
}

async function connect() {
  if (pool) return true;
  const url = String(process.env.DATABASE_URL || '').trim();
  if (!url) return false;
  let pg;
  try {
    pg = require('pg');
  } catch {
    note = 'pg 모듈이 없어요 (npm install 이 필요해요)';
    return false;
  }
  let candidate;
  try {
    candidate = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000 });
    candidate.on('error', () => {}); // 쉬고 있던 연결이 끊겨도 서버가 죽지 않게
    await candidate.query('CREATE TABLE IF NOT EXISTS class_helper_store (id text PRIMARY KEY, body text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
    await candidate.query('CREATE TABLE IF NOT EXISTS class_helper_files (code text PRIMARY KEY, body bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())');
  } catch (err) {
    note = `DB 에 연결하지 못했어요 (${reason(err)})`;
    if (candidate) candidate.end().catch(() => {});
    return false;
  }
  pool = candidate;
  note = '';
  return true;
}

const enabled = () => Boolean(pool);

/** 저장된 내용(JSON 글자). 아직 없으면 null */
async function readDoc() {
  const { rows } = await pool.query('SELECT body FROM class_helper_store WHERE id = $1', [DOC_ID]);
  return rows.length ? rows[0].body : null;
}

async function writeDoc(text) {
  await pool.query(
    'INSERT INTO class_helper_store (id, body, updated_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, updated_at = now()',
    [DOC_ID, text]);
}

async function listFiles() {
  const { rows } = await pool.query('SELECT code FROM class_helper_files');
  return rows.map((r) => r.code);
}

async function readFile(code) {
  const { rows } = await pool.query('SELECT body FROM class_helper_files WHERE code = $1', [code]);
  return rows.length ? rows[0].body : null;
}

async function writeFile(code, buffer) {
  await pool.query(
    'INSERT INTO class_helper_files (code, body, updated_at) VALUES ($1, $2, now()) ON CONFLICT (code) DO UPDATE SET body = EXCLUDED.body, updated_at = now()',
    [code, buffer]);
}

async function deleteFile(code) {
  await pool.query('DELETE FROM class_helper_files WHERE code = $1', [code]);
}

async function close() {
  const p = pool;
  pool = null;
  if (p) await p.end().catch(() => {});
}

module.exports = { connect, enabled, reason, readDoc, writeDoc, listFiles, readFile, writeFile, deleteFile, close, note: () => note };
