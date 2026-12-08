'use strict';
/**
 * 환경 변수 점검
 *
 * 배포한 곳에서 로그인이 켜지지 않을 때, 서버가 어떤 설정을 받았는지 알려 준다.
 * 이름과 모양만 본다. 값이나 값의 일부, 정확한 글자 수, 잘못 적힌 이름 원문은 내보내지 않는다.
 * (잘못 적힌 이름 안에 값이 같이 들어가 있을 수 있다.)
 */

const NAMES = ['ADMIN_PASSWORD', 'PROFESSOR_ID', 'PROFESSOR_PASSWORD', 'STUDENT_ID', 'STUDENT_PASSWORD'];
const ID_NAMES = new Set(['PROFESSOR_ID', 'STUDENT_ID']);

/**
 * 환경 변수 값을 읽는다. 배포하는 곳의 설정 칸에 손으로 적다가 붙기 쉬운 군더더기는 걸러 낸다.
 *   모든 값   : 앞뒤 공백, 값 전체를 감싼 따옴표
 *   아이디    : 따옴표·쉼표·쌍반점·공백을 모두 뺀다 (아이디에는 원래 쓸 수 없는 글자들이다)
 * 비밀번호는 감싼 따옴표 말고는 손대지 않는다. 쉼표나 공백이 비밀번호의 일부일 수 있다.
 */
function value(name, env = process.env) {
  let text = String(env[name] ?? '').trim();
  const wrapped = text.match(/^(["'`])([\s\S]*)\1$/);
  if (wrapped) text = wrapped[2].trim();
  return ID_NAMES.has(name) ? text.replace(/["'`,;\s]/g, '') : text;
}

/** 두 이름이 몇 글자 다른지 (철자 실수 찾기용) */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** 다른 이름·값 속에 설정 이름이 섞여 들어간 흔적을 찾는다 */
function strayHint(name, env) {
  for (const [key, value] of Object.entries(env)) {
    if (key === name) continue;
    if (key.toUpperCase().replace(/[^A-Z0-9_]/g, '') === name) {
      return key.trim() === name ? '이름 앞뒤에 공백이 있어요' : key.toUpperCase() === name ? '이름을 대문자로 적어 주세요' : '이름에 공백·쉼표 같은 다른 글자가 섞여 있어요';
    }
    if (key.toUpperCase().includes(name)) return '다른 설정과 한 줄에 붙어 있어요. 한 줄에 하나씩 적어 주세요';
    if (new RegExp(`(^|[\\s,;])${name}\\s*[=:]`).test(String(value || ''))) return '다른 설정의 값 안에 들어가 있어요. 한 줄에 하나씩 적어 주세요';
  }
  // 철자가 한두 글자 다른 이름 (다른 설정의 올바른 이름은 빼고 본다)
  for (const key of Object.keys(env)) {
    const tidy = key.toUpperCase().replace(/[^A-Z0-9_]/g, '');
    if (NAMES.includes(tidy) || Math.abs(tidy.length - name.length) > 2) continue;
    if (distance(tidy, name) <= 2) return '철자가 조금 다른 이름이 있어요. 이름을 복사해서 붙여 넣어 주세요';
  }
  return null;
}

/**
 * @param {object} env      process.env
 * @param {object} problems 이름별로 이미 알고 있는 문제 (형식이 맞지 않음 등). 값이 들어 있지 않은 문장이어야 한다.
 * @returns {{name:string, state:'ok'|'missing'|'empty'|'invalid', hint:string|null}[]}
 */
function check(env = process.env, problems = {}) {
  return NAMES.map((name) => {
    const raw = env[name];
    if (raw === undefined) return { name, state: 'missing', hint: strayHint(name, env) || '서버가 이 이름의 설정을 받지 못했어요' };
    if (!value(name, env)) return { name, state: 'empty', hint: '이름만 있고 값이 비어 있어요' };
    if (problems[name]) return { name, state: 'invalid', hint: problems[name] };
    return { name, state: 'ok', hint: null };
  });
}

module.exports = { check, value, NAMES };
