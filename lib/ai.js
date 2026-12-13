'use strict';
/**
 * AI 답변 엔진
 *
 *   mock   : 외부 호출 없이, 검색된 슬라이드에서 알맞은 문장을 골라 답하는 모의 엔진.
 *            API 키 없이도 데모가 돌아가게 하는 기본값입니다. (토큰 수는 추정치)
 *   claude : Anthropic 공식 SDK(@anthropic-ai/sdk)로 Claude 를 호출합니다.
 *            `npm install` 후 ANTHROPIC_API_KEY 를 설정하면 자동으로 켜집니다.
 *
 * 환경 변수
 *   AI_ENGINE    auto(기본) | mock | claude
 *   CLAUDE_MODEL 기본 claude-opus-5-5. 비용을 줄이려면 claude-haiku-5-5 등으로 바꿀 수 있습니다.
 *
 * 토큰 절감 설계: 강의자료 전체가 아니라 "검색된 슬라이드 1~2장"만 모델에 보냅니다.
 */
const { analyze, features, tokenize } = require('./text');
const logger = require('./logger');
const store = require('./store');

const MODE = (process.env.AI_ENGINE || 'auto').toLowerCase();

// 관리자 화면에서 고를 수 있는 모델. 가격은 공개 가격표(100만 토큰당 달러: 입력, 출력. 2026-11 확인)이고 예상 비용을 어림하는 데만 쓴다.
const MODEL_CHOICES = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', note: '가장 꼼꼼해요. 비용이 가장 커요.', price: [4, 20] },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', note: '성능과 비용의 중간이에요.', price: [2, 10] },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', note: '가장 저렴하고 빨라요.', price: [0.1, 0.5] },
];
const ENV_MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
// 사용할 모델: 관리자 화면에서 고른 것(저장됨) → 환경 변수 CLAUDE_MODEL → 기본값 순서로 정한다
let MODEL = ENV_MODEL;

// 답은 2~5문장으로 짧지만, 모델의 생각(thinking) 토큰도 이 한도에 포함되므로 여유를 둔다.
const MAX_TOKENS = 4000;
const REQUEST_TIMEOUT_MS = 30_000; // 수업 중이라 오래 기다릴 수 없다. 넘으면 모의 엔진으로 대신 답한다.
const SLIDE_CHAR_LIMIT = 1500; // 슬라이드 한 장에서 모델에 보내는 최대 글자 수 (비용 상한)

// 정책상 거절(refusal)이 났을 때 서버가 다른 모델로 이어서 답하게 하는 옵션을 지원하는 모델
const SERVER_FALLBACK_MODELS = new Set([
  'claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5',
]);

const NO_SOURCE_MARK = '[자료없음]';

const SYSTEM_ANSWER = `너는 대학 강의 시간에 학생들의 익명 질문에 답하는 수업 도우미 "Class Helper"야.
학생은 수업을 듣는 도중에 휴대폰으로 답을 읽어. 그래서 답은 짧고, 한 번 읽으면 이해되어야 해.

사용자 메시지에는 이번 강의자료 중 질문과 관련 있어 보이는 슬라이드 발췌와 학생의 질문이 들어 있어.
- 반드시 발췌에 있는 내용만 근거로 답해. 교수님이 가르친 범위 밖의 내용을 덧붙이면 학생이 수업 범위를 오해할 수 있어.
- 발췌만으로는 답할 수 없는 질문(수업 운영, 시험 일정, 자료에 없는 개념 등)이면 다른 말 없이 ${NO_SOURCE_MARK} 한 줄만 출력해. 그러면 질문이 교수님께 전달돼.

답변 형식
- 한국어 해요체, 2~3문장. 목록·마크다운·이모지 없이 평문으로.
- 이 내용을 처음 배우는 학생도 알아듣게 쉬운 말로 써. 슬라이드의 딱딱한 문장을 그대로 옮기지 말고 풀어서 말해.
- 전공 용어는 꼭 필요한 것만 쓰고, 쓸 때는 바로 옆에 뜻을 한마디로 풀어 줘.
- 마지막 줄에 "근거: p.6" 또는 "근거: p.6, p.7"처럼 실제로 근거로 쓴 슬라이드 번호만 적어.`;

const SYSTEM_FOLLOWUP = `너는 대학 강의 시간에 학생들의 익명 질문에 답하는 수업 도우미 "Class Helper"야.
학생이 앞에서 받은 "이전 답변"에 나온 낱말이나 표현을 다시 물었어. 그 낱말은 강의자료에 없을 수도 있어.

사용자 메시지에는 이전 답변의 근거가 된 슬라이드 발췌, 이전 질문과 이전 답변, 학생의 새 질문이 들어 있어.
- 학생이 묻는 낱말이 이전 답변에서 어떤 뜻으로 쓰였는지 설명해. 강의자료에 없는 낱말이면 일반적인 뜻을 짧게 풀이해도 돼.
- 풀이는 이전 답변과 슬라이드 내용을 이해하는 데 필요한 만큼만 해. 수업 범위를 넘는 새 개념을 이어서 소개하지 마.
- 새 질문이 이전 답변에 나온 낱말에 관한 것이 아니면(수업 운영, 시험 일정, 전혀 다른 주제 등) 다른 말 없이 ${NO_SOURCE_MARK} 한 줄만 출력해. 그러면 질문이 교수님께 전달돼.

답변 형식
- 한국어 해요체, 2~3문장. 목록·마크다운·이모지 없이 평문으로.
- 이 내용을 처음 배우는 학생도 알아듣게 쉬운 말로 써. 슬라이드의 딱딱한 문장을 그대로 옮기지 말고 풀어서 말해.
- 전공 용어는 꼭 필요한 것만 쓰고, 쓸 때는 바로 옆에 뜻을 한마디로 풀어 줘.
- 마지막 줄에 "근거: p.6"처럼 이전 답변의 근거 슬라이드 번호를 적어. 슬라이드 발췌가 없으면 이 줄은 쓰지 마.`;

const SYSTEM_GENERAL = `너는 대학 강의 시간에 학생들의 익명 질문에 답하는 수업 도우미 "Class Helper"야.
학생이 이번 강의자료에 나오지 않는 것을 물었어. 강의자료에서는 근거를 찾지 못했고, 이 질문은 교수님께도 전달돼.

사용자 메시지에는 과목 이름, 이번 수업 제목, 학생의 질문이 들어 있어.
- 전공 용어나 개념처럼 일반 지식으로 설명할 수 있는 질문이면, 그 과목을 듣는 학생이 알아들을 수 있게 일반적인 뜻을 짧게 설명해.
- 수업 운영(시험 일정·범위, 과제, 출석, 성적)처럼 교수님만 답할 수 있는 질문, 수업과 관계없는 질문, 확실하지 않은 내용이면 다른 말 없이 ${NO_SOURCE_MARK} 한 줄만 출력해.

답변 형식
- 한국어 해요체, 2~3문장. 목록·마크다운·이모지 없이 평문으로.
- 이 내용을 처음 배우는 학생도 알아듣게 쉬운 말로 써. 슬라이드의 딱딱한 문장을 그대로 옮기지 말고 풀어서 말해.
- 전공 용어는 꼭 필요한 것만 쓰고, 쓸 때는 바로 옆에 뜻을 한마디로 풀어 줘.
- "근거:" 줄은 쓰지 마. 강의자료에 있는 내용인 것처럼 말하지 마.`;

const FOLLOWUP_PREVIOUS_LIMIT = 700; // 이전 답변에서 모델에 보내는 최대 글자 수 (비용 상한)

const SYSTEM_DETAIL = `너는 대학 강의 시간에 학생들의 익명 질문에 답하는 수업 도우미 "Class Helper"야.
학생이 아래 "첫 답변"을 읽고도 이해하지 못했다고 표시했어. 같은 설명을 되풀이하면 도움이 안 되니까, 다른 각도에서 다시 설명해 줘.

- 일상적인 비유나 아주 작은 예시를 하나 들어서 설명해.
- 내용 자체는 반드시 슬라이드 발췌에 있는 것만 근거로 해. 발췌만으로 더 설명할 수 없으면 다른 말 없이 ${NO_SOURCE_MARK} 한 줄만 출력해.

답변 형식
- 한국어 해요체, 4~5문장. 목록·마크다운·이모지 없이 평문으로.
- 마지막 줄에 "근거: p.6"처럼 실제로 근거로 쓴 슬라이드 번호만 적어.`;

const SYSTEM_NOTE = `너는 대학생의 복습을 돕는 수업 도우미 "Class Helper"야.
사용자 메시지에는 한 학생이 오늘 수업에서 궁금해했던 질문과 그때 받은 답변이 들어 있어.
이 학생이 오늘 밤 10분 안에 복습할 수 있도록 안내문을 써 줘.

- 첫 문장: 오늘 이 학생이 어떤 개념에서 막혔는지 한 문장으로.
- 이어서: 어떤 순서로 다시 보면 좋은지, 스스로 확인해 볼 질문 한 가지.
- 주어진 질문·답변에 없는 새로운 지식은 덧붙이지 마.
- 한국어 해요체, 3~4문장, 목록·마크다운·이모지 없이 평문으로.`;

const SYSTEM_STUDY = `너는 대학생의 복습을 돕는 수업 도우미 "Class Helper"야.
사용자 메시지에는 오늘 수업의 슬라이드 발췌와, 학생들이 한 질문과 그때 받은 답변이 번호와 함께 들어 있어.
수업이 끝난 뒤 학생이 저장해 두고 보는 복습 자료에 넣을 내용을 질문마다 만들어 줘.

- 용어: 그 질문과 답변을 이해하는 데 꼭 필요한 용어 1~3개. 각각 한 문장으로 쉽게 풀이해.
- 예시: 답변 내용을 손에 잡히게 하는 아주 작은 예시나 일상적인 비유 1~2개. 각각 한두 문장.
- 확인: 학생이 스스로 이해했는지 확인해 볼 질문 한 가지.
- 설명하는 개념은 반드시 슬라이드 발췌와 답변에 있는 것만. 교수님이 가르친 범위 밖의 지식은 덧붙이지 마.
- 한국어 해요체, 마크다운·이모지 없이.

출력 형식 (아래 형식만 출력하고 다른 말은 쓰지 마. 질문 번호는 사용자 메시지의 번호 그대로.)
#1
용어: 용어 이름 | 풀이
예시: 예시 문장
확인: 확인 질문
#2
용어: 용어 이름 | 풀이
예시: 예시 문장
확인: 확인 질문`;

const STUDY_MAX_TOKENS = 8000; // 질문 여러 개를 한 번에 정리하므로 답변 한 건보다 넉넉히 둔다
const STUDY_TIMEOUT_MS = 60_000; // 수업이 끝난 뒤라 조금 더 기다릴 수 있다
const STUDY_SLIDE_LIMIT = 8; // 한 번에 보내는 슬라이드 수 (근거로 쓰인 것만 보낸다)

// ───────────────────────── Claude 클라이언트 ─────────────────────────

let Anthropic = null;
let clientPromise = null;
let status = { engine: 'mock', model: null, note: 'API 키가 없어 모의 엔진으로 동작해요.' };

function wantsClaude() {
  if (MODE === 'mock') return false;
  if (MODE === 'claude') return true;
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** 서버를 켤 때: 관리자 화면에서 골라 저장해 둔 모델이 있으면 그것을 쓴다 */
function loadSavedModel() {
  const saved = store.getSetting('model');
  if (MODEL_CHOICES.some((m) => m.id === saved)) MODEL = saved;
}

/** 관리자 화면에서 모델 바꾸기. 다음 호출부터 바로 적용되고, 서버를 다시 켜도 유지된다. */
function setModel(id) {
  const choice = MODEL_CHOICES.find((m) => m.id === id);
  if (!choice) return { ok: false, message: '고를 수 없는 모델이에요.' };
  MODEL = choice.id;
  store.setSetting('model', choice.id);
  if (status.engine === 'claude') status.model = choice.id;
  return { ok: true };
}

/** 지금 쓰는 모델과 고를 수 있는 모델 목록 */
function modelInfo() {
  return {
    model: MODEL,
    source: store.getSetting('model') === MODEL ? 'admin' : process.env.CLAUDE_MODEL ? 'env' : 'default',
    choices: MODEL_CHOICES,
  };
}

/** SDK 클라이언트를 한 번만 만든다. 쓸 수 없으면 null (→ 모의 엔진). */
function getClient() {
  if (!wantsClaude()) {
    if (MODE === 'mock') status.note = 'AI_ENGINE=mock 설정으로 모의 엔진을 사용해요.';
    return Promise.resolve(null);
  }
  if (!clientPromise) {
    clientPromise = import('@anthropic-ai/sdk')
      .then((mod) => {
        Anthropic = mod.default;
        const client = new Anthropic(); // ANTHROPIC_API_KEY 등 환경에서 인증 정보를 읽는다
        // apiUrl: 요청이 실제로 가는 주소. ANTHROPIC_BASE_URL 환경 변수가 있으면 그 주소가 쓰이므로 화면에 보여 준다
        status = { engine: 'claude', model: MODEL, note: null, apiUrl: client.baseURL || null };
        return client;
      })
      .catch((err) => {
        const missing = err && err.code === 'ERR_MODULE_NOT_FOUND';
        status = {
          engine: 'mock',
          model: null,
          note: missing
            ? 'Claude SDK가 설치되지 않아 모의 엔진으로 동작해요. (npm install 실행 필요)'
            : `Claude 클라이언트를 만들지 못해 모의 엔진으로 동작해요: ${err.message}`,
        };
        console.warn('[AI] ' + status.note);
        return null;
      });
  }
  return clientPromise;
}

function engineInfo() {
  return { ...status };
}

// Claude 호출이 마지막으로 성공·실패한 시각. (서버를 켠 뒤의 것만. 관리자 화면에서 "지금 되는지"를 본다)
function markOk() {
  status.note = null; // 호출이 성공했으니 이전 실패 안내는 지운다
  status.okAt = Date.now();
}

function markFail(reason) {
  status.note = `최근 Claude 호출이 실패해 모의 엔진이 대신 답했어요: ${reason}`;
  status.failAt = Date.now();
}

/** 오류 종류별로 사람이 읽을 메시지를 만든다 (가장 구체적인 클래스부터 검사). */
function describeError(err) {
  if (Anthropic) {
    if (err instanceof Anthropic.AuthenticationError) return 'API 키가 올바르지 않아요.';
    if (err instanceof Anthropic.RateLimitError) return '요청 한도를 넘었어요. 잠시 뒤 다시 시도돼요.';
    if (err instanceof Anthropic.BadRequestError) return `요청이 거부됐어요: ${err.message}`;
    if (Anthropic.APIConnectionError && err instanceof Anthropic.APIConnectionError) return 'Claude API에 연결하지 못했어요.';
    if (err instanceof Anthropic.APIError) return `Claude API 오류(${err.status}): ${err.message}`;
  }
  return err && err.message ? err.message : String(err);
}

/** Claude 한 번 호출. 실패하면 예외를 던진다. */
async function callClaude(client, system, user, { maxTokens = MAX_TOKENS, timeout = REQUEST_TIMEOUT_MS } = {}) {
  const params = {
    model: MODEL,
    max_tokens: maxTokens,
    output_config: { effort: 'low' }, // 짧은 질의응답이라 낮은 강도로 충분 (토큰·지연 절감)
    system,
    messages: [{ role: 'user', content: user }],
  };
  const options = { timeout };
  let response;
  if (SERVER_FALLBACK_MODELS.has(MODEL)) {
    try {
      response = await client.beta.messages.create(
        { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
        options,
      );
    } catch (err) {
      if (!(err instanceof Anthropic.BadRequestError)) throw err;
      // 계정이나 플랫폼이 fallbacks 옵션을 받지 않는 경우: 옵션 없이 한 번만 다시 시도
      console.warn('[AI] fallbacks 옵션 없이 다시 요청해요: ' + err.message);
      response = await client.messages.create(params, options);
    }
  } else {
    response = await client.messages.create(params, options);
  }

  const usage = response.usage || {};
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const output = usage.output_tokens || 0;
  const tokens = { input, output, total: input + output, estimated: false };

  // 내용을 읽기 전에 항상 중단 사유부터 확인한다
  if (response.stop_reason === 'refusal') return { refused: true, text: '', tokens };
  const text = (response.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
  return { refused: false, truncated: response.stop_reason === 'max_tokens', text, tokens };
}

// ───────────────────────── 공통 도우미 ─────────────────────────

/** 토큰 수 추정 (모의 엔진용). 실제 값은 Claude 응답의 usage 를 사용한다. */
function estimateTokens(text) {
  const s = String(text || '');
  const hangul = (s.match(/[가-힣]/g) || []).length;
  return Math.ceil(hangul * 0.9 + (s.length - hangul) / 3.5);
}

function slideOf(lecture, no) {
  return lecture.slides.find((s) => s.no === no);
}

/** 모델에 보낼 슬라이드 범위: 1등은 항상, 2등은 점수가 충분히 가까울 때만 */
function contextHits(hits) {
  return hits.filter((h, i) => i === 0 || (i === 1 && h.score >= hits[0].score * 0.5));
}

/** all: 고른 슬라이드를 모두 넣는다 (기본은 검색 1~2등만) */
function buildContext(lecture, hits, all = false) {
  return (all ? hits : contextHits(hits))
    .map((h) => {
      const s = slideOf(lecture, h.no);
      const parts = [`[슬라이드 p.${s.no}] ${s.title}`];
      if (s.bullets && s.bullets.length) parts.push(s.bullets.map((b) => `- ${b}`).join('\n'));
      if (s.code) parts.push(s.code);
      if (s.text) parts.push(s.text);
      let body = parts.join('\n');
      if (body.length > SLIDE_CHAR_LIMIT) body = body.slice(0, SLIDE_CHAR_LIMIT) + ' …(이하 생략)';
      return body;
    })
    .join('\n\n');
}

function buildUserMessage(lecture, hits, question, previous) {
  const lines = [
    `[강의] ${lecture.courseName} ${lecture.week ? lecture.week + '주차 · ' : ''}${lecture.title}`,
    '',
    '<슬라이드 발췌>',
    buildContext(lecture, hits),
    '</슬라이드 발췌>',
    '',
    `학생 질문: ${question}`,
  ];
  if (previous) lines.push('', `첫 답변: ${previous}`);
  return lines.join('\n');
}

/** 모델 출력에서 "근거: p.6, p.7" 줄을 떼어 내고 본문과 쪽 번호를 분리한다. */
function parseModelAnswer(text, allowedPages) {
  if (!text || text.replace(/\s/g, '').startsWith(NO_SOURCE_MARK)) return { found: false };
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  let sources = [];
  const last = lines[lines.length - 1] || '';
  const m = last.match(/^근거\s*[:：]\s*(.+)$/);
  if (m) {
    sources = [...m[1].matchAll(/\d+/g)].map((x) => Number(x[0])).filter((n) => allowedPages.includes(n));
    lines.pop();
  }
  const body = lines.join(' ').replace(NO_SOURCE_MARK, '').trim();
  if (!body) return { found: false };
  return { found: true, text: body, sources: [...new Set(sources)] };
}

// ───────────────────────── 모의 엔진 ─────────────────────────

// 질문 의도에 맞는 문장을 조금 더 우선한다
const INTENT_HINTS = {
  why: /때문|없어서|없으니까|니까|위해|야 해|하려고|필요/,
  effect: /않으면|빼먹|생겨|생기|발생|누수|끊어|비정상|부족|잃/,
  how: /먼저|그다음|다음에|순서|한 뒤|뒤에/,
  diff: /반면|반대로|이지만|대신|유리|비교|다르/,
  when: /때는|경우|이면|되면/,
};
const HINT_BONUS = 0.6;

function splitSentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6);
}

function sentencesOf(slide) {
  const fromText = splitSentences(slide.text);
  return fromText.length ? fromText : (slide.bullets || []).filter((b) => b.length >= 6);
}

/**
 * 슬라이드 한 장에서 질문에 가장 잘 맞는 문장을 고른다.
 *   1) 질문과 단어가 가장 많이 겹치는 문장 하나
 *   2) 거기에 의도("왜", "차이" 등)에 맞거나 비슷하게 겹치는 문장을 더한다
 *   3) 더할 문장이 없고 고른 문장이 짧으면 바로 다음 문장으로 맥락을 보탠다
 * 마침표 없이 항목만 나열된 슬라이드(PDF 에서 뽑은 글)는 항목이 짧으므로 하나 더 고른다.
 * 반환: { sentences, bulletLike }
 */
function pickSentences({ lecture, rt, question, slideNo, skip = '', maxChars = 230 }) {
  const q = analyze(question, rt.aliasMap, rt.index);
  const hint = INTENT_HINTS[q.intent];
  const every = sentencesOf(slideOf(lecture, slideNo));
  const bulletLike = every.length > 0 && every.every((sent) => !/[.!?]$/.test(sent));
  const maxCount = bulletLike ? 3 : 2;
  const ratio = bulletLike ? 0.3 : 0.5;
  const all = every.map((sent, order) => ({ sent, order })).filter((c) => !skip.includes(c.sent));
  if (!all.length) return { sentences: [], bulletLike };
  for (const c of all) {
    const f = features(c.sent, rt.aliasMap);
    c.overlap = 0;
    for (const [key, w] of q.feats) if (f.has(key)) c.overlap += w * (rt.index.idf.get(key) || 0);
    c.hinted = Boolean(hint && hint.test(c.sent));
    c.total = c.overlap + (c.hinted ? HINT_BONUS : 0);
  }
  const matched = all.filter((c) => c.overlap > 0).sort((a, b) => b.total - a.total);
  const primary = matched[0] || all[0];
  const chosen = [primary];
  let chars = primary.sent.length;
  const rest = all
    .filter((c) => c !== primary && (c.hinted || (c.overlap > 0 && c.overlap >= primary.overlap * ratio)))
    .sort((a, b) => b.total - a.total);
  for (const c of rest) {
    if (chosen.length >= maxCount) break;
    if (chars + c.sent.length > maxChars) continue;
    chosen.push(c);
    chars += c.sent.length;
  }
  if (chosen.length === 1 && primary.sent.length < 60) {
    const next = all.find((c) => c.order === primary.order + 1);
    if (next && chars + next.sent.length <= maxChars) chosen.push(next);
  }
  return { sentences: chosen.sort((a, b) => a.order - b.order).map((c) => c.sent), bulletLike };
}

const asBullets = (sentences) => sentences.map((sent) => '· ' + sent).join('\n');

function mockAnswer({ lecture, rt, question, hits, level, previous }) {
  const topSlide = slideOf(lecture, hits[0].no);
  let text;
  if (level === 1) {
    const picked = pickSentences({ lecture, rt, question, slideNo: topSlide.no });
    if (!picked.sentences.length) return { found: false };
    text = picked.bulletLike
      ? `강의자료 p.${topSlide.no} "${topSlide.title}"에 이렇게 정리되어 있어요.\n${asBullets(picked.sentences)}`
      : picked.sentences.join(' ');
  } else {
    // 풀어 쓴 설명: 비유·예시(note) + 첫 답변에 쓰지 않은 문장
    const picked = pickSentences({ lecture, rt, question, slideNo: topSlide.no, skip: previous || '', maxChars: 200 });
    if (!topSlide.note && !picked.sentences.length) return { found: false };
    if (picked.bulletLike) {
      text = [topSlide.note, picked.sentences.length ? `같은 슬라이드의 다른 항목도 함께 보세요.\n${asBullets(picked.sentences)}` : null]
        .filter(Boolean)
        .join('\n');
    } else {
      text = '조금 다르게 설명해 볼게요. ' + [topSlide.note, ...picked.sentences].filter(Boolean).join(' ');
    }
  }
  // 같은 요청을 실제 모델에 보냈을 때 들었을 토큰을 추정해서 기록한다
  const system = level === 1 ? SYSTEM_ANSWER : SYSTEM_DETAIL;
  const input = estimateTokens(system) + estimateTokens(buildUserMessage(lecture, hits, question, previous));
  const output = estimateTokens(text);
  return {
    found: true,
    text,
    sources: [topSlide.no],
    engine: 'mock',
    model: null,
    tokens: { input, output, total: input + output, estimated: true },
  };
}

// ───────────────────────── 이전 답변에 나온 말을 다시 묻는 질문 ─────────────────────────

/** 이전 답변의 근거 슬라이드 가운데 첫 장만 보낸다 (이전 답변 자체가 이미 그 슬라이드를 요약한 것이다) */
function followUpPages(lecture, previous) {
  return (previous.sources || []).filter((no) => slideOf(lecture, no)).slice(0, 1);
}

function buildFollowUpMessage(lecture, previous, question) {
  const pages = followUpPages(lecture, previous);
  const lines = [`[강의] ${lecture.courseName} ${lecture.week ? lecture.week + '주차 · ' : ''}${lecture.title}`, ''];
  if (pages.length) lines.push('<슬라이드 발췌>', buildContext(lecture, pages.map((no) => ({ no })), true), '</슬라이드 발췌>', '');
  lines.push(`이전 질문: ${previous.question}`, `이전 답변: ${String(previous.text).slice(0, FOLLOWUP_PREVIOUS_LIMIT)}`, '', `학생 질문: ${question}`);
  return lines.join('\n');
}

/** 모의 엔진: 낱말의 뜻을 새로 풀이할 수는 없으므로, 이전 답변에서 그 말이 나온 문장을 다시 보여 준다 */
function mockFollowUp({ lecture, rt, question, previous, words }) {
  const sentences = splitSentences(previous.text)
    .filter((s) => {
      const have = new Set(tokenize(s, rt.aliasMap));
      return words.some((w) => have.has(w));
    })
    .slice(0, 2);
  if (!sentences.length) return { found: false };
  const pages = followUpPages(lecture, previous);
  const slide = pages.length ? slideOf(lecture, pages[0]) : null;
  const asked = previous.question.length > 30 ? previous.question.slice(0, 30) + '…' : previous.question;
  let text = `앞선 질문 "${asked}"의 답변에 나온 말이에요. ${sentences.join(' ')}`;
  if (slide) text += ` 이 말은 강의자료 p.${slide.no} "${slide.title}"의 내용을 설명하면서 쓴 표현이에요.`;
  const input = estimateTokens(SYSTEM_FOLLOWUP) + estimateTokens(buildFollowUpMessage(lecture, previous, question));
  const output = estimateTokens(text);
  return { found: true, text, sources: pages, scope: 'followup', engine: 'mock', model: null, tokens: { input, output, total: input + output, estimated: true } };
}

/**
 * 강의자료에는 없지만 이전 AI 답변에 나온 말을 다시 물었을 때의 답.
 *   previous: { question, text, sources } 그 말이 나온 이전 질문·답변
 *   words: 질문과 이전 답변에 함께 나온 낱말
 * 반환 모양은 generateAnswer 와 같고, scope: 'followup' 이 붙는다.
 */
async function generateFollowUp({ lecture, rt, question, previous, words }) {
  const client = await getClient();
  if (client) {
    try {
      const result = await callClaude(client, SYSTEM_FOLLOWUP, buildFollowUpMessage(lecture, previous, question));
      markOk();
      const pages = followUpPages(lecture, previous);
      const parsed = result.refused ? { found: false } : parseModelAnswer(result.text, pages);
      if (!parsed.found) return { found: false, engine: 'claude', model: MODEL, tokens: result.tokens };
      return { found: true, text: parsed.text, sources: parsed.sources.length ? parsed.sources : pages, scope: 'followup', engine: 'claude', model: MODEL, tokens: result.tokens };
    } catch (err) {
      const reason = describeError(err);
      console.warn('[AI] Claude 호출 실패 → 모의 엔진으로 대신 답해요: ' + reason);
      logger.log('ai.error', { lecture: lecture.code, kind: 'followup', message: reason });
      markFail(reason);
      return { ...mockFollowUp({ lecture, rt, question, previous, words }), warning: reason };
    }
  }
  return mockFollowUp({ lecture, rt, question, previous, words });
}

/**
 * 강의자료에 없는 것을 물었을 때의 답. 슬라이드를 보내지 않고 과목 이름과 수업 제목만 보낸다 (토큰이 적게 든다).
 * 일반 지식으로 설명할 수 있으면 { found: true, scope: 'general', sources: [] }, 아니면 found=false (교수님께만 전달).
 * 모의 엔진은 일반 지식이 없으므로 답하지 않는다 (토큰도 쓰지 않는다).
 */
async function generateGeneral({ lecture, question }) {
  const client = await getClient();
  if (!client) return { found: false, engine: 'mock' };
  try {
    const user = `과목: ${[lecture.courseName, lecture.section].filter(Boolean).join(' ')}\n이번 수업: ${lecture.title}\n\n학생의 질문: ${question}`;
    const result = await callClaude(client, SYSTEM_GENERAL, user);
    markOk();
    const parsed = result.refused ? { found: false } : parseModelAnswer(result.text, []);
    if (!parsed.found) return { found: false, engine: 'claude', model: MODEL, tokens: result.tokens };
    return { found: true, text: parsed.text, sources: [], scope: 'general', engine: 'claude', model: MODEL, tokens: result.tokens };
  } catch (err) {
    const reason = describeError(err);
    console.warn('[AI] Claude 호출 실패 → 이 질문은 교수님께만 전달해요: ' + reason);
    logger.log('ai.error', { lecture: lecture.code, kind: 'general', message: reason });
    markFail(reason);
    return { found: false, engine: 'mock' };
  }
}

// ───────────────────────── 외부에 제공하는 함수 ─────────────────────────

/**
 * 질문 하나에 대한 답을 만든다.
 *   level 1 : 짧은 답 (2~3문장)
 *   level 2 : "아직 모르겠어요"를 눌렀을 때의 풀어 쓴 설명. previous 에 첫 답변을 넘긴다.
 * 반환: { found, text, sources, engine, model, tokens, warning? }
 *   found=false 이면 "강의자료에서 답을 찾지 못함" → 교수님께 전달
 */
async function generateAnswer({ lecture, rt, question, hits, level = 1, previous = null }) {
  const client = await getClient();
  if (client) {
    try {
      const system = level === 1 ? SYSTEM_ANSWER : SYSTEM_DETAIL;
      const result = await callClaude(client, system, buildUserMessage(lecture, hits, question, previous));
      markOk();
      const pages = contextHits(hits).map((h) => h.no);
      const parsed = result.refused ? { found: false } : parseModelAnswer(result.text, pages);
      if (!parsed.found) return { found: false, engine: 'claude', model: MODEL, tokens: result.tokens };
      return {
        found: true,
        text: parsed.text,
        sources: parsed.sources.length ? parsed.sources : [pages[0]],
        engine: 'claude',
        model: MODEL,
        tokens: result.tokens,
      };
    } catch (err) {
      const reason = describeError(err);
      console.warn('[AI] Claude 호출 실패 → 모의 엔진으로 대신 답해요: ' + reason);
      logger.log('ai.error', { lecture: lecture.code, kind: level === 1 ? 'answer' : 'detail', message: reason });
      markFail(reason);
      return { ...mockAnswer({ lecture, rt, question, hits, level, previous }), warning: reason };
    }
  }
  return mockAnswer({ lecture, rt, question, hits, level, previous });
}

/**
 * 복습노트 맨 위에 넣을 안내문. Claude 가 켜져 있을 때만 호출하고, 아니면 null 을 돌려준다.
 * items: [{ question, answer, slideNo }]
 */
async function generateNoteGuide({ lecture, items }) {
  const client = await getClient();
  if (!client || !items.length) return null;
  const user = [
    `[강의] ${lecture.courseName} ${lecture.week ? lecture.week + '주차 · ' : ''}${lecture.title}`,
    '',
    ...items.map((it, i) => `${i + 1}. (p.${it.slideNo}) 질문: ${it.question}\n   답변: ${it.answer}`),
  ].join('\n');
  try {
    const result = await callClaude(client, SYSTEM_NOTE, user);
    if (result.refused || !result.text) return null;
    return { text: result.text.replace(/\s*\n+\s*/g, ' '), engine: 'claude', tokens: result.tokens };
  } catch (err) {
    console.warn('[AI] 복습 안내문 생성 실패: ' + describeError(err));
    logger.log('ai.error', { lecture: lecture.code, kind: 'note', message: describeError(err) });
    return null;
  }
}

/** 모델이 쓴 복습 자료 글을 질문 번호별로 나눈다. 형식에 맞지 않는 줄은 버린다. */
function parseStudy(text, count) {
  const out = new Map();
  let cur = null;
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    const head = line.match(/^#\s*(\d{1,2})\b/);
    if (head) {
      const no = Number(head[1]);
      cur = no >= 1 && no <= count ? { terms: [], examples: [], check: '' } : null;
      if (cur) out.set(no, cur);
      continue;
    }
    if (!cur) continue;
    const m = line.match(/^(용어|예시|확인)\s*[:：]\s*(.+)$/);
    if (!m) continue;
    if (m[1] === '용어') {
      const cut = m[2].split(/\s*[|｜]\s*/);
      if (cut.length >= 2 && cut[0] && cur.terms.length < 3) cur.terms.push({ term: clip(cut[0], 40), meaning: clip(cut.slice(1).join(' '), 240) });
    } else if (m[1] === '예시') {
      if (cur.examples.length < 2) cur.examples.push(clip(m[2], 320));
    } else if (!cur.check) {
      cur.check = clip(m[2], 200);
    }
  }
  for (const [no, s] of out) if (!s.terms.length && !s.examples.length) out.delete(no);
  return out;
}

/**
 * 복습 자료에 넣을 용어 풀이·예시·확인 질문을 질문 묶음 여러 개에 대해 한 번에 만든다.
 * Claude 가 켜져 있을 때만 호출하고, 아니면 null 을 돌려준다. (그때는 강의자료에서 규칙으로 뽑는다)
 * 모델에는 답변의 근거로 쓰인 슬라이드만 보낸다.
 * items: [{ question, answer, sources: [쪽 번호] }]
 * 반환: { studies: [{ terms: [{ term, meaning }], examples: [글], check } | null], engine, model, tokens }
 */
async function generateStudy({ lecture, items }) {
  const client = await getClient();
  if (!client || !items.length) return null;
  const pages = [...new Set(items.flatMap((it) => it.sources))].filter((no) => slideOf(lecture, no)).slice(0, STUDY_SLIDE_LIMIT);
  const user = [
    `[강의] ${lecture.courseName} ${lecture.week ? lecture.week + '주차 · ' : ''}${lecture.title}`,
    '',
    '<슬라이드 발췌>',
    buildContext(lecture, pages.map((no) => ({ no })), true),
    '</슬라이드 발췌>',
    '',
    ...items.map((it, i) => `#${i + 1} (p.${it.sources.join(', p.')}) 질문: ${it.question}\n   답변: ${it.answer}`),
  ].join('\n');
  try {
    const result = await callClaude(client, SYSTEM_STUDY, user, { maxTokens: STUDY_MAX_TOKENS, timeout: STUDY_TIMEOUT_MS });
    if (result.refused || !result.text) return null;
    const parsed = parseStudy(result.text, items.length);
    return { studies: items.map((_, i) => parsed.get(i + 1) || null), engine: 'claude', model: MODEL, found: parsed.size > 0, tokens: result.tokens };
  } catch (err) {
    console.warn('[AI] 복습 자료 생성 실패: ' + describeError(err));
    logger.log('ai.error', { lecture: lecture.code, kind: 'study', message: describeError(err) });
    return null;
  }
}

module.exports = { generateStudy, parseStudy, generateFollowUp, generateGeneral, generateAnswer, generateNoteGuide, engineInfo, getClient, estimateTokens, loadSavedModel, setModel, modelInfo, MODEL_CHOICES };
