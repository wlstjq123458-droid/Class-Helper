'use strict';
/**
 * 환경 변수 점검
 *
 * 배포한 곳에서 로그인이 켜지지 않을 때, 서버가 어떤 설정을 받았는지 알려 준다.
 * 이름과 모양만 본다. 값이나 값의 일부, 정확한 글자 수, 잘못 적힌 이름 원문은 내보내지 않는다.
 * (잘못 적힌 이름 안에 값이 같이 들어가 있을 수 있다.)
 */

const NAMES = ['ADMIN_PASSWORD', 'PROFESSOR_ID', 'PROFESSOR_PASSWORD', 'STUDENT_ID', 'STUDENT_PASSWORD'];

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
    if (!String(raw).trim()) return { name, state: 'empty', hint: '이름만 있고 값이 비어 있어요' };
    if (problems[name]) return { name, state: 'invalid', hint: problems[name] };
    return { name, state: 'ok', hint: null };
  });
}

module.exports = { check, NAMES };
