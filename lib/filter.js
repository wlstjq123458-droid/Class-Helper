'use strict';
/**
 * 부적절 글 필터 (규칙 기반, 토큰 0).
 * 익명 질문이라 욕설·도배를 서버에서 먼저 걸러 냅니다.
 * 차단된 글의 내용은 저장하지 않고 "차단 건수"만 셉니다.
 */

const BANNED = [
  '시발', '씨발', '씨바', '씨팔', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '지랄', 'ㅈㄹ', '좆', '존나', 'ㅈㄴ',
  '개새끼', '개새', '꺼져', '닥쳐', '미친놈', '미친년', '썅', '엿먹', '죽어라',
  'fuck', 'shit', 'bitch', 'asshole',
];

// 욕설이 아닌데 위 단어를 포함하는 말 (오탐 방지)
const ALLOWED = ['시발점', '시발역'];

const MAX_LENGTH = 300;
const GARBLED = String.fromCharCode(0xfffd); // 인코딩이 깨졌을 때 나타나는 대체 문자

function checkText(text) {
  const t = String(text || '').trim();
  if (t.length < 2) {
    return { ok: false, reason: 'too_short', message: '질문을 조금 더 자세히 적어 주세요.' };
  }
  if (t.includes(GARBLED)) {
    return { ok: false, reason: 'garbled', message: '글자가 깨져서 전달됐어요. 다시 입력해 주세요.' };
  }
  if (t.length > MAX_LENGTH) {
    return { ok: false, reason: 'too_long', message: `질문은 ${MAX_LENGTH}자 이내로 적어 주세요.` };
  }
  // 띄어쓰기·기호·숫자를 끼워 넣어 피하는 경우까지 잡기 위해 압축해서 검사
  let compact = t.toLowerCase().replace(/[^a-z0-9가-힣ㄱ-ㅎㅏ-ㅣ]/g, '');
  for (const word of ALLOWED) compact = compact.split(word).join('');
  const noDigits = compact.replace(/[0-9]/g, '');
  if (BANNED.some((w) => compact.includes(w) || noDigits.includes(w))) {
    return {
      ok: false,
      reason: 'inappropriate',
      message: '부적절한 표현이 감지되어 등록되지 않았어요. 표현을 바꿔서 다시 질문해 주세요.',
    };
  }
  if (/(.)\1{9,}/.test(compact)) {
    return { ok: false, reason: 'spam', message: '같은 글자를 반복한 글은 등록할 수 없어요.' };
  }
  return { ok: true };
}

module.exports = { checkText, MAX_LENGTH };
