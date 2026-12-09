'use strict';
/**
 * 수업 로직: 익명 입장, 질문 처리(필터 → 묶기 → 답변), 반응, 복습노트, 교수 리포트
 *
 * 질문 한 건의 처리 순서 (비용이 낮은 것부터)
 *   0. 부적절 글 필터                     (규칙 기반, 토큰 0)
 *   1. 비슷한 질문이 있으면 묶고 답 재사용   (유사도 계산, 토큰 0)
 *   2. 강의자료에서 관련 슬라이드 검색       (BM25, 토큰 0)
 *   3. 검색된 슬라이드만 근거로 AI 답변 생성  (여기서만 토큰 사용)
 */
const { analyze, buildAliasMap, buildIndex, search, similarity, topKeywords } = require('./text');
const { checkText } = require('./filter');
const ai = require('./ai');
const store = require('./store');
const logger = require('./logger');
const { sampleScenario, SAMPLE_CODE } = require('./sample');

// ── 조정 가능한 기준값 (tools/try-similarity.js 로 점검) ──
const T_MERGE = 0.66; // 이 이상 비슷하면 같은 질문으로 자동 묶기
const T_MERGE_SAME_SLIDE = 0.45; // 같은 슬라이드 + 같은 의도의 질문이면 이 정도로도 묶기
const T_SUGGEST = 0.25; // 입력 중 "비슷한 질문이 있어요" 추천 기준
const MIN_COVERAGE = 0.15; // 질문의 핵심어가 슬라이드에 이만큼은 나와야 "자료에 있음"
const ASK_INTERVAL_MS = 1500; // 한 학생의 연속 질문 최소 간격 (도배 방지)

const now = () => Date.now();
const phaseOf = (lecture) => (lecture.session.status === 'live' ? 'live' : 'outside');

// ───────────────────────── 검색 색인 (저장하지 않는 파생 데이터) ─────────────────────────

const runtimes = new Map();

function runtime(lecture) {
  let rt = runtimes.get(lecture.code);
  if (!rt || rt.slides !== lecture.slides) {
    const aliasMap = buildAliasMap(lecture.aliases);
    rt = { slides: lecture.slides, aliasMap, index: buildIndex(lecture.slides, aliasMap), analyses: new Map() };
    runtimes.set(lecture.code, rt);
  }
  return rt;
}

function analysisOf(rt, text) {
  let a = rt.analyses.get(text);
  if (!a) {
    a = analyze(text, rt.aliasMap, rt.index);
    rt.analyses.set(text, a);
  }
  return a;
}

function retrieve(rt, q) {
  const hits = search(rt.index, q.feats, 3, q.intent);
  const found = hits.length > 0 && hits[0].wordHits >= 1 && hits[0].coverage >= MIN_COVERAGE;
  return { hits, found };
}

function slideTitle(lecture, no) {
  const s = lecture.slides.find((x) => x.no === no);
  return s ? s.title : '';
}

// ───────────────────────── 익명 입장 ─────────────────────────

const ADJECTIVES = ['조용한', '용감한', '느긋한', '반짝이는', '씩씩한', '다정한', '똑똑한', '졸린', '배고픈', '신나는', '차분한', '엉뚱한', '성실한', '든든한', '산뜻한', '포근한'];
const ANIMALS = ['펭귄', '수달', '고양이', '다람쥐', '여우', '판다', '코알라', '돌고래', '부엉이', '토끼', '고슴도치', '너구리', '햄스터', '거북이', '참새', '알파카'];

function makeNickname(lecture) {
  const used = new Set(Object.values(lecture.students).map((s) => s.nickname));
  for (let tries = 0; tries < 50; tries++) {
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const name = `${pick(ADJECTIVES)} ${pick(ANIMALS)} ${10 + Math.floor(Math.random() * 90)}`;
    if (!used.has(name)) return name;
  }
  return `익명 ${lecture.seq + 1}`;
}

function findStudent(lecture, deviceId) {
  if (!deviceId) return null;
  for (const s of Object.values(lecture.students)) if (s.deviceId === deviceId) return s;
  return null;
}

/** 입장할 때 받는 학번·이름 검사. 학교 명단과 대조하지는 않는다 (실제 서비스에서는 학교 로그인으로 대체). */
function validateIdentity(rawNo, rawName) {
  const studentNo = String(rawNo || '').replace(/[^0-9]/g, '');
  const name = String(rawName || '').replace(/[ ]+/g, ' ').trim();
  if (!/^[0-9]{6,10}$/.test(studentNo)) return { ok: false, message: '학번은 숫자 6~10자리로 입력해 주세요.' };
  if (name.length < 2 || name.length > 20 || !/^[가-힣a-zA-Z ]+$/.test(name)) {
    return { ok: false, message: '이름은 한글이나 영문 2~20자로 입력해 주세요.' };
  }
  return { ok: true, studentNo, name };
}

/** 학번·이름을 낸 학생(또는 가상 학생)만 입장한 것으로 본다 */
const hasIdentity = (student) => Boolean(student && (student.simulated || (student.studentNo && student.name)));

/**
 * 입장. 학번·이름은 서버에만 저장하고, 다른 학생과 교수에게는 임시 닉네임만 보인다.
 * 실제 신원은 관리자 모드의 "작성자 확인"으로만 볼 수 있고, 볼 때마다 기록이 남는다.
 */
function join(lecture, deviceId, { simulated = false, studentNo = null, name = null } = {}) {
  let student = findStudent(lecture, deviceId);
  if (!student) {
    const id = 's' + ++lecture.seq;
    student = { id, deviceId, nickname: makeNickname(lecture), joinedAt: now(), simulated, thread: [], lastAskAt: 0 };
    lecture.students[id] = student;
  }
  if (studentNo && name) {
    student.studentNo = studentNo;
    student.name = name;
  }
  markPresent(lecture, student);
  store.save();
  return student;
}

// ───────────────────────── 지금 들어와 있는 학생 ─────────────────────────
// 화면에 보이는 "입장 N명"은 지금 접속해 있는 학생 수다. 저장하지 않고 메모리에만 둔다.
//   - 학생 화면이 2초마다 상태를 물어볼 때마다 "들어와 있음"으로 표시한다
//   - 창을 닫으면 학생 화면이 알려 주고(markLeft), 알리지 못하고 끊긴 경우는 일정 시간 뒤에 빠진다
//   - 수업을 종료하면 0으로 돌아간다. 그 수업에 참여한 전체 인원은 participants 로 따로 센다
// 알림 없이 끊긴 학생을 빼는 시간: 화면이 보이는 창은 2초마다 확인하므로 10초, 가려진 탭은 브라우저가 확인 주기를
// 1분까지 늦추므로 75초를 기다린다 (PRESENCE_SECONDS 로 바꿀 수 있다)
const HIDDEN_MS = Math.max(2, Number(process.env.PRESENCE_SECONDS) || 75) * 1000;
const VISIBLE_MS = Math.min(10_000, HIDDEN_MS);
const presence = new Map(); // 강의자료 코드 → Map(학생 내부 번호 → 이 시각까지는 들어와 있는 것으로 본다)

function markPresent(lecture, student, hidden = false) {
  if (!student || student.simulated || lecture.session.status === 'ended') return;
  let seen = presence.get(lecture.code);
  if (!seen) presence.set(lecture.code, (seen = new Map()));
  seen.set(student.id, now() + (hidden ? HIDDEN_MS : VISIBLE_MS));
}

function markLeft(lecture, student) {
  const seen = presence.get(lecture.code);
  if (seen && student) seen.delete(student.id);
}

function presentCount(lecture) {
  if (lecture.session.status === 'ended') return 0;
  let count = 0;
  const seen = presence.get(lecture.code);
  if (seen) {
    for (const [id, until] of seen) {
      if (now() > until || !lecture.students[id]) seen.delete(id);
      else count++;
    }
  }
  // 가상 학생은 화면이 없으므로, 이번 수업에서 참여시킨 가상 학생을 들어와 있는 것으로 센다
  const since = lecture.session.startedAt || 0;
  for (const s of Object.values(lecture.students)) if (s.simulated && s.joinedAt >= since) count++;
  return count;
}

// ───────────────────────── 질문 묶기 ─────────────────────────

function variantTexts(cluster) {
  const set = new Set([cluster.question]);
  for (const m of cluster.members) {
    if (m.text) set.add(m.text);
    if (set.size >= 8) break;
  }
  return [...set];
}

/** 기존 질문 묶음을 새 질문과 비슷한 순으로 정렬 */
function rankSimilar(lecture, rt, q) {
  const ranked = [];
  for (const cluster of lecture.clusters) {
    let best = 0;
    for (const text of variantTexts(cluster)) best = Math.max(best, similarity(q, analysisOf(rt, text), rt.index));
    if (best > 0) ranked.push({ cluster, sim: best });
  }
  ranked.sort((a, b) => b.sim - a.sim || b.cluster.members.length - a.cluster.members.length);
  return ranked;
}

/** 입력 중인 글과 비슷한 질문 추천 (최대 3개) */
function suggest(lecture, text) {
  const t = String(text || '').trim();
  if (t.length < 2) return [];
  const rt = runtime(lecture);
  return rankSimilar(lecture, rt, analyze(t, rt.aliasMap, rt.index))
    .filter((r) => r.sim >= T_SUGGEST)
    .slice(0, 3)
    .map((r) => ({
      id: r.cluster.id,
      question: r.cluster.question,
      count: r.cluster.members.length,
      slideNo: r.cluster.slideNo,
      status: r.cluster.status,
      similarity: Math.round(r.sim * 100) / 100,
    }));
}

/** 학생을 기존 질문 묶음에 넣는다 = 이미 만든 답을 재사용한다 (AI 호출 없음) */
function attach(lecture, student, cluster, text, sim = null) {
  const already = cluster.members.some((m) => m.studentId === student.id);
  if (!already) {
    cluster.members.push({ studentId: student.id, text: text || null, at: now(), phase: phaseOf(lecture) });
    student.thread.push({
      id: 't' + ++lecture.seq,
      at: now(),
      kind: text ? 'ask' : 'join', // ask: 직접 입력한 질문이 묶임, join: "나도 궁금해요" 버튼
      text: text || cluster.question,
      clusterId: cluster.id,
      reused: true,
    });
    store.save();
  }
  return { result: 'merged', clusterId: cluster.id, already, similarity: sim };
}

function recordAiCall(lecture, answer, kind) {
  if (!answer || !answer.tokens) return;
  // 토큰 사용량 기록: kind 는 answer(첫 답변) / detail(풀어 쓴 설명) / note(복습 안내문)
  logger.log('ai.call', { lecture: lecture.code, kind, engine: answer.engine, model: answer.model || undefined, found: answer.found, tokens: answer.tokens, fallback: answer.warning });
  lecture.stats.aiCalls++;
  lecture.stats.tokensUsed += answer.tokens.total;
  if (answer.tokens.estimated) lecture.stats.estimated = true;
}

function packAnswer(answer) {
  return { text: answer.text, sources: answer.sources, engine: answer.engine, model: answer.model || null, tokens: answer.tokens, at: now() };
}

function markNoSource(lecture, cluster) {
  cluster.status = 'no_source';
  cluster.needsProfessor = true;
  cluster.slideNo = lecture.session.currentSlide;
}

// ───────────────────────── 질문하기 ─────────────────────────

/**
 * 질문은 수업 중에만 받는다. 교수가 "수업 시작"을 누르기 전과 "수업 종료"를 누른 뒤에는 받지 않는다.
 * 받을 수 없는 상태면 거절 결과를, 받을 수 있으면 null 을 돌려준다.
 */
function closedReason(lecture) {
  const status = lecture.session.status;
  if (status === 'live') return null;
  if (status === 'ended') {
    return { result: 'blocked', reason: 'ended', message: '수업이 끝나서 더 이상 질문할 수 없어요. 복습노트에서 오늘 질문과 답변을 볼 수 있어요.' };
  }
  return { result: 'blocked', reason: 'not_started', message: '아직 수업이 시작되지 않았어요. 교수님이 수업을 시작하면 질문할 수 있어요.' };
}

/** 질문 한 건을 처리하고, 어떤 경로로 처리됐는지 기록을 남긴다 */
async function ask(lecture, student, rawText) {
  const started = now();
  const trace = {};
  const result = await answerQuestion(lecture, student, rawText, trace);
  logger.log('question', {
    lecture: lecture.code,
    student: student.id, // 내부 번호. 학번·이름은 남기지 않는다
    simulated: student.simulated || undefined,
    result: result.result, // answered / merged / no_source / blocked
    why: result.reason,
    cluster: result.clusterId,
    // 거절된 글(부적절 글 필터 등)은 내용을 남기지 않는다
    text: result.result === 'blocked' ? undefined : String(rawText || '').trim(),
    ...trace,
    ms: now() - started,
  });
  return result;
}

async function answerQuestion(lecture, student, rawText, trace) {
  const closed = closedReason(lecture);
  if (closed) return closed;
  const text = String(rawText || '').trim();

  // 0단계: 부적절 글 필터
  const check = checkText(text);
  if (!check.ok) {
    if (check.reason === 'inappropriate' || check.reason === 'spam') {
      lecture.stats.blocked++; // 내용은 저장하지 않고 건수만 센다
      store.save();
    }
    return { result: 'blocked', reason: check.reason, message: check.message };
  }
  if (!student.simulated) {
    if (now() - (student.lastAskAt || 0) < ASK_INTERVAL_MS) {
      return { result: 'blocked', reason: 'too_fast', message: '질문을 너무 빠르게 보내고 있어요. 잠시 뒤에 다시 보내 주세요.' };
    }
    student.lastAskAt = now();
  }

  const rt = runtime(lecture);
  const q = analysisOf(rt, text);
  const { hits, found } = retrieve(rt, q);
  const topSlide = found ? hits[0].no : null;
  trace.intent = q.intent;
  trace.found = found;
  trace.search = hits.map((h) => ({ p: h.no, score: h.score, cover: h.coverage, words: h.wordHits }));

  // 1단계: 비슷한 질문이 이미 있으면 묶는다
  const best = rankSimilar(lecture, rt, q)[0];
  if (best) {
    const sameSpot = topSlide != null && best.cluster.slideNo === topSlide && q.intent !== 'etc' && q.intent === best.cluster.intent;
    if (best.sim >= T_MERGE || (sameSpot && best.sim >= T_MERGE_SAME_SLIDE)) {
      trace.similarity = best.sim;
      return attach(lecture, student, best.cluster, text, best.sim);
    }
  }

  // 새 질문 묶음. 답을 기다리는 동안 들어온 비슷한 질문도 여기에 묶이도록 먼저 등록한다.
  const cluster = {
    id: 'q' + ++lecture.seq,
    slideNo: topSlide ?? lecture.session.currentSlide,
    question: text,
    intent: q.intent,
    createdAt: now(),
    phase: phaseOf(lecture),
    members: [{ studentId: student.id, text, at: now(), phase: phaseOf(lecture) }],
    status: 'pending',
    answer: null,
    detail: null,
    feedback: {},
    pinned: false,
    needsProfessor: false,
    aiTokens: 0,
    detailTokens: 0,
  };
  lecture.clusters.push(cluster);
  student.thread.push({ id: 't' + ++lecture.seq, at: now(), kind: 'ask', text, clusterId: cluster.id, reused: false });
  store.save();

  // 2단계: 강의자료에 근거가 없으면 AI를 부르지 않고 교수님께 넘긴다
  if (!found) {
    markNoSource(lecture, cluster);
    store.save();
    return { result: 'no_source', clusterId: cluster.id };
  }

  // 3단계: 검색된 슬라이드만 근거로 답변 생성
  const answer = await ai.generateAnswer({ lecture, rt, question: text, hits, level: 1 });
  if (!lecture.clusters.includes(cluster)) return { result: 'reset' }; // 기다리는 사이 데모가 초기화됨
  recordAiCall(lecture, answer, 'answer');
  trace.engine = answer.engine;
  trace.tokens = answer.tokens ? answer.tokens.total : 0;
  if (answer.found) {
    cluster.answer = packAnswer(answer);
    cluster.status = 'answered';
    cluster.slideNo = answer.sources[0] ?? cluster.slideNo;
    cluster.aiTokens = answer.tokens.total;
  } else {
    markNoSource(lecture, cluster);
    cluster.aiTokens = answer.tokens ? answer.tokens.total : 0;
  }
  store.save();
  return { result: cluster.status === 'answered' ? 'answered' : 'no_source', clusterId: cluster.id };
}

/** "나도 궁금해요" 버튼 */
function joinCluster(lecture, student, clusterId) {
  const closed = closedReason(lecture);
  if (closed) return closed;
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { result: 'error', message: '질문을 찾을 수 없어요.' };
  return attach(lecture, student, cluster, null);
}

// ───────────────────────── 반응: 이해됐어요 / 아직 모르겠어요 ─────────────────────────

async function feedback(lecture, student, clusterId, value) {
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { ok: false, message: '질문을 찾을 수 없어요.' };
  if (!cluster.members.some((m) => m.studentId === student.id)) {
    return { ok: false, message: '먼저 "나도 궁금해요"를 눌러 주세요.' };
  }
  if (cluster.status !== 'answered') return { ok: false, message: '아직 답변이 없는 질문이에요.' };

  if (value === 'understood') {
    cluster.feedback[student.id] = 'understood';
    store.save();
    return { ok: true, state: 'understood' };
  }
  if (value !== 'confused') return { ok: false, message: '알 수 없는 반응이에요.' };

  // 풀어 쓴 설명을 보고도 다시 누르면 교수님께 넘긴다
  const before = cluster.feedback[student.id];
  if (before === 'confused' || before === 'still') {
    cluster.feedback[student.id] = 'still';
    cluster.needsProfessor = true;
    store.save();
    return { ok: true, state: 'still' };
  }
  cluster.feedback[student.id] = 'confused';
  store.save();

  // 풀어 쓴 설명은 묶음마다 한 번만 만들고, 다음 학생부터는 재사용한다
  if (!cluster.detail && !cluster.detailPending) {
    cluster.detailPending = true;
    try {
      const rt = runtime(lecture);
      let { hits } = retrieve(rt, analysisOf(rt, cluster.question));
      if (!hits.length) hits = (cluster.answer.sources || []).map((no) => ({ no, score: 1, coverage: 1, wordHits: 1 }));
      const detail = hits.length
        ? await ai.generateAnswer({ lecture, rt, question: cluster.question, hits, level: 2, previous: cluster.answer.text })
        : { found: false };
      if (lecture.clusters.includes(cluster)) {
        recordAiCall(lecture, detail, 'detail');
        if (detail.found) {
          cluster.detail = packAnswer(detail);
          cluster.detailTokens = detail.tokens.total;
        } else {
          cluster.needsProfessor = true;
          cluster.detail = {
            text: '강의자료만으로는 더 자세히 설명하기 어려워요. 이 질문은 교수님께 전달했어요.',
            sources: [],
            engine: 'system',
            at: now(),
          };
        }
      }
    } finally {
      delete cluster.detailPending;
      store.save();
    }
  }
  return { ok: true, state: 'confused' };
}

// ───────────────────────── 교수: 답변 고정, 수업 진행 ─────────────────────────

function pinAnswer(lecture, clusterId, rawText) {
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { ok: false, message: '질문을 찾을 수 없어요.' };
  const text = String(rawText || '').trim();
  if (text.length < 2 || text.length > 1000) return { ok: false, message: '답변은 2자 이상 1000자 이내로 적어 주세요.' };
  cluster.answer = { text, sources: cluster.answer ? cluster.answer.sources : [], engine: 'professor', model: null, tokens: null, at: now() };
  cluster.status = 'answered';
  cluster.pinned = true;
  cluster.needsProfessor = false;
  store.save();
  return { ok: true };
}

/**
 * 수업 진도를 남긴다 (수업을 끝낼 때 부른다).
 * reached 는 지금까지의 수업 중 가장 멀리 넘긴 쪽, stoppedAt 은 끝낼 때 보고 있던 쪽이다.
 * (끝나기 직전에 앞쪽으로 돌아가 설명해도 진도가 뒤로 가지 않게 둘을 따로 둔다.)
 */
function recordProgress(lecture) {
  const s = lecture.session;
  const prev = lecture.progress || {};
  lecture.progress = {
    reached: Math.max(prev.reached || 0, s.reached || 0, s.currentSlide || 1),
    stoppedAt: s.currentSlide || 1,
    endedAt: s.endedAt || now(),
    classes: (prev.classes || 0) + 1,
  };
}

/** 화면에 내려 주는 진도. 수업 중이면 지금 수업에서 넘긴 쪽까지 포함한다. 자료를 고쳐 쪽수가 줄었으면 그 안으로 맞춘다. */
function progressOf(lecture) {
  const total = lecture.slides.length;
  const p = lecture.progress || {};
  const live = lecture.session.status === 'live';
  const reached = Math.min(Math.max(p.reached || 0, live ? lecture.session.reached || lecture.session.currentSlide || 0 : 0), total);
  return {
    reached, // 0 이면 아직 수업한 적이 없다
    total,
    done: total > 0 && reached >= total,
    endedAt: p.endedAt || null, // 마지막으로 수업을 끝낸 때
    classes: p.classes || 0, // 끝낸 수업 횟수
  };
}

function sessionAction(lecture, action, payload = {}) {
  const s = lecture.session;
  if (action === 'start') {
    s.status = 'live';
    s.startedAt = now();
    s.endedAt = null;
    s.reached = s.currentSlide;
    // 한 강의에서는 한 번에 강의자료 하나만 수업 중이다. 다른 자료로 수업을 시작하면 앞의 자료는 종료하고,
    // 학생 화면은 새 자료로 넘어간다. 질문은 자료마다 따로 보관되므로 앞 자료의 질문이 따라오지 않는다.
    const course = store.getCourse(lecture.courseCode);
    if (course) {
      for (const other of store.lecturesOf(course.code)) {
        if (other === lecture || other.session.status !== 'live') continue;
        cancelSimulation(other.code);
        other.session.status = 'ended';
        other.session.endedAt = now();
        recordProgress(other);
        presence.delete(other.code);
      }
      course.activeCode = lecture.code;
    }
  } else if (action === 'end') {
    if (s.status !== 'live') return { ok: false, message: '진행 중인 수업이 없어요.' };
    s.status = 'ended';
    s.endedAt = now();
    recordProgress(lecture);
    presence.delete(lecture.code); // 입장 인원은 0으로 돌아간다 (다시 시작하면 접속해 있는 학생부터 다시 센다)
  } else if (action === 'slide') {
    const n = Math.round(Number(payload.slideNo));
    if (!Number.isFinite(n)) return { ok: false, message: '슬라이드 번호가 올바르지 않아요.' };
    s.currentSlide = Math.min(Math.max(n, 1), lecture.slides.length);
    // 수업 전에 미리 넘겨 본 것은 진도로 치지 않는다
    if (s.status === 'live') s.reached = Math.max(s.reached || 0, s.currentSlide);
  } else if (action === 'reset') {
    cancelSimulation(lecture.code);
    presence.delete(lecture.code);
    store.resetClassroom(lecture);
  } else {
    return { ok: false, message: '알 수 없는 동작이에요.' };
  }
  store.save();
  return { ok: true };
}

// ───────────────────────── 화면에 내려 주는 데이터 ─────────────────────────

/** 이 강의에서 지금 수업 중인 "다른" 강의자료의 코드. 학생 화면이 그쪽으로 넘어가야 할 때만 값이 있다. */
function followCode(lecture) {
  const course = store.getCourse(lecture.courseCode);
  if (!course || !course.activeCode || course.activeCode === lecture.code) return null;
  const active = store.getLecture(course.activeCode);
  return active && active.session.status === 'live' ? active.code : null;
}

/** 같은 강의에 올라온 강의자료 목록 (파일 바꾸기, 복습노트 고르기에 쓴다). deviceId 를 주면 그 학생이 입장했던 자료인지도 알려 준다. */
function courseFiles(lecture, deviceId) {
  return store.lecturesOf(lecture.courseCode).map((l) => {
    const file = { code: l.code, title: l.title, week: l.week || null, status: l.session.status };
    if (deviceId) file.mine = hasIdentity(findStudent(l, deviceId));
    return file;
  });
}

function courseSummary(course) {
  return {
    code: course.code,
    courseName: course.courseName,
    section: course.section || '',
    sample: Boolean(course.sample),
    activeCode: course.activeCode || null,
    files: store.lecturesOf(course.code).map(lectureSummary),
  };
}

/**
 * 학생이 입장 코드로 들어왔을 때 보여 줄 강의자료를 고른다.
 * 강의 코드: 수업 중인 자료 → 마지막으로 수업한 자료 → 가장 최근에 올린 자료
 * 강의자료 코드: 그 자료 (같은 강의에서 다른 자료가 수업 중이면 그 자료)
 */
function enter(code) {
  const lecture = store.getLecture(code);
  if (lecture) return { ok: true, lectureCode: followCode(lecture) || lecture.code };
  const course = store.getCourse(code);
  if (!course) return { ok: false, status: 404, message: '강의를 찾을 수 없어요. 입장 코드를 확인해 주세요.' };
  const files = store.lecturesOf(course.code);
  if (!files.length) return { ok: false, status: 404, message: '이 강의에는 아직 강의자료가 없어요. 교수님이 자료를 올리면 입장할 수 있어요.' };
  const live = files.find((l) => l.session.status === 'live');
  const picked = live || store.getLecture(course.activeCode) || files[files.length - 1];
  return { ok: true, lectureCode: picked.code };
}

function lectureMeta(lecture) {
  return {
    code: lecture.code,
    courseCode: lecture.courseCode || null,
    joinCode: lecture.courseCode || lecture.code, // 학생이 들어오는 코드 (QR 에 들어간다)
    courseName: lecture.courseName,
    section: lecture.section || '',
    week: lecture.week || null,
    title: lecture.title,
    professor: lecture.professor || '',
    source: lecture.source,
    slideCount: lecture.slides.length,
    hasPdf: Boolean(lecture.hasPdf),
  };
}

function lectureSummary(lecture) {
  return {
    ...lectureMeta(lecture),
    status: lecture.session.status,
    joined: presentCount(lecture), // 지금 들어와 있는 학생
    participants: Object.keys(lecture.students).length, // 한 번이라도 입장한 학생
    questions: lecture.clusters.reduce((sum, c) => sum + c.members.length, 0),
    createdAt: lecture.createdAt || 0,
    currentSlide: lecture.session.currentSlide,
    progress: progressOf(lecture),
  };
}

const publicAnswer = (a) => (a ? { text: a.text, sources: a.sources || [], engine: a.engine } : null);

/** 학생에게 보이는 질문 묶음: 다른 학생이 누구인지, 뭐라고 썼는지는 내려 주지 않는다 */
function studentCluster(cluster, studentId) {
  return {
    id: cluster.id,
    slideNo: cluster.slideNo,
    question: cluster.question,
    count: cluster.members.length,
    status: cluster.status,
    phase: cluster.phase,
    pinned: cluster.pinned,
    createdAt: cluster.createdAt,
    answer: publicAnswer(cluster.answer),
    detail: publicAnswer(cluster.detail),
    joined: studentId ? cluster.members.some((m) => m.studentId === studentId) : false,
    feedback: (studentId && cluster.feedback[studentId]) || null,
  };
}

function studentState(lecture, student, deviceId = student && student.deviceId) {
  return {
    lecture: lectureMeta(lecture),
    session: lecture.session,
    joined: presentCount(lecture),
    me: hasIdentity(student) ? { id: student.id, nickname: student.nickname } : null,
    clusters: lecture.clusters.map((c) => studentCluster(c, student && student.id)),
    thread: student ? student.thread : [],
    engine: ai.engineInfo().engine,
    follow: followCode(lecture),
    files: courseFiles(lecture, deviceId),
  };
}

function computeStats(lecture) {
  let questionEvents = 0;
  let tokensSaved = 0;
  let detailReuses = 0;
  let outside = 0;
  for (const c of lecture.clusters) {
    const n = c.members.length;
    questionEvents += n;
    tokensSaved += (n - 1) * (c.aiTokens || 0);
    outside += c.members.filter((m) => m.phase !== 'live').length;
    if (c.detail) {
      const k = Object.values(c.feedback).filter((v) => v === 'confused' || v === 'still').length;
      if (k > 1) {
        detailReuses += k - 1;
        tokensSaved += (k - 1) * (c.detailTokens || 0);
      }
    }
  }
  const clusters = lecture.clusters.length;
  const { aiCalls, tokensUsed, blocked, estimated } = lecture.stats;
  return {
    questionEvents, // 전체 질문 수 (직접 질문 + "나도 궁금해요")
    clusters, // 질문 묶음 수
    aiCalls,
    reuses: questionEvents - clusters + detailReuses, // AI를 다시 부르지 않고 처리한 횟수
    reuseRate: questionEvents ? (questionEvents - clusters) / questionEvents : 0,
    tokensUsed,
    tokensSaved,
    avgTokensPerQuestion: questionEvents ? Math.round(tokensUsed / questionEvents) : 0,
    blocked,
    outside,
    estimated, // true 면 모의 엔진의 추정 토큰이 섞여 있음
  };
}

function professorCluster(cluster) {
  const reactions = Object.values(cluster.feedback);
  return {
    id: cluster.id,
    slideNo: cluster.slideNo,
    question: cluster.question,
    variants: variantTexts(cluster).filter((t) => t !== cluster.question),
    count: cluster.members.length,
    outsideCount: cluster.members.filter((m) => m.phase !== 'live').length,
    status: cluster.status,
    phase: cluster.phase,
    pinned: cluster.pinned,
    needsProfessor: cluster.needsProfessor,
    createdAt: cluster.createdAt,
    answer: publicAnswer(cluster.answer),
    detail: publicAnswer(cluster.detail),
    understood: reactions.filter((v) => v === 'understood').length,
    confused: reactions.filter((v) => v === 'confused').length,
    still: reactions.filter((v) => v === 'still').length,
    tokens: (cluster.aiTokens || 0) + (cluster.detailTokens || 0),
  };
}

/** 규칙 기반 자동 분석 (토큰 0) */
function insights(lecture, perSlide, stats, clusters) {
  if (!stats.questionEvents) return ['아직 질문이 없어요. 학생들이 QR로 입장해서 질문하면 여기에 분석이 나타나요.'];
  const out = [];
  const hot = perSlide.filter((s) => s.questions > 0).sort((a, b) => b.questions - a.questions).slice(0, 2);
  if (hot.length) {
    out.push(`질문이 가장 몰린 곳은 ${hot.map((s) => `p.${s.no} "${s.title}"(${s.questions}건)`).join(', ')}이에요. 다음 분반에서는 이 슬라이드에 그림이나 예시를 한 장 더 넣어 보세요.`);
  }
  const hard = clusters.filter((c) => c.confused + c.still >= 2 || c.still >= 1).sort((a, b) => b.confused + b.still - (a.confused + a.still))[0];
  if (hard) {
    out.push(`"${hard.question}" 질문은 답변을 본 뒤에도 ${hard.confused + hard.still}명이 어려워했어요. 다음 시간을 시작할 때 5분 정도 다시 짚어 주면 좋아요.`);
  }
  const noSource = clusters.filter((c) => c.status === 'no_source');
  if (noSource.length) {
    out.push(`강의자료에서 답을 찾지 못해 교수님께 넘어온 질문이 ${noSource.length}건 있어요. (예: "${noSource[0].question}")`);
  }
  if (stats.questionEvents > stats.clusters) {
    out.push(`전체 질문 ${stats.questionEvents}건 중 ${stats.questionEvents - stats.clusters}건(${Math.round(stats.reuseRate * 100)}%)은 이미 만든 답변을 재사용해서 AI를 다시 호출하지 않았어요.`);
  }
  if (stats.outside) out.push(`수업 시간 밖에 들어온 질문이 ${stats.outside}건 있어요. 리포트의 "수업 외 질문"에서 확인할 수 있어요.`);
  return out;
}

function dashboard(lecture) {
  const perSlide = lecture.slides.map((s) => ({ no: s.no, title: s.title, questions: 0 }));
  for (const c of lecture.clusters) {
    const row = perSlide[c.slideNo - 1];
    if (row) row.questions += c.members.length;
  }
  const clusters = lecture.clusters.map(professorCluster);
  const stats = computeStats(lecture);
  const students = Object.values(lecture.students);
  const hot = perSlide.reduce((best, s) => (s.questions > (best ? best.questions : 0) ? s : best), null);
  return {
    lecture: lectureMeta(lecture),
    session: lecture.session,
    joined: presentCount(lecture), // 지금 들어와 있는 학생 (수업을 종료하면 0)
    participants: students.length, // 이 수업에 한 번이라도 입장한 학생 (리포트용)
    joinedSimulated: students.filter((s) => s.simulated).length,
    clusters,
    perSlide,
    stats,
    hot,
    insights: insights(lecture, perSlide, stats, clusters),
    engine: ai.engineInfo(),
    simulating: simulations.has(lecture.code),
    files: courseFiles(lecture),
    progress: progressOf(lecture),
  };
}

// ───────────────────────── 복습노트 ─────────────────────────

/** 규칙 기반 복습 안내 (토큰 0). Claude 가 켜져 있으면 수업 종료 후 AI 안내문으로 대체된다. */
function ruleGuide(lecture, items) {
  if (!items.length) return '아직 질문한 내용이 없어요. 수업 중 궁금한 점을 질문하거나 "나도 궁금해요"를 누르면 여기에 정리돼요.';
  const pages = [...new Set(items.filter((i) => i.status === 'answered').map((i) => i.slideNo))].sort((a, b) => a - b);
  const parts = [];
  if (pages.length) {
    parts.push(`오늘 궁금했던 내용은 ${pages.slice(0, 4).map((no) => `p.${no} "${slideTitle(lecture, no)}"`).join(', ')}에 모여 있어요.`);
  }
  if (pages.length > 1) parts.push(`${pages.map((p) => 'p.' + p).join(' → ')} 순서로 슬라이드를 다시 보면 흐름이 이어져요.`);
  const hard = items.filter((i) => i.feedback === 'confused' || i.feedback === 'still').length;
  if (hard) parts.push(`"아직 모르겠어요"로 표시한 질문 ${hard}개는 아래의 풀어 쓴 설명부터 읽어 보세요.`);
  const pending = items.filter((i) => i.status === 'no_source').length;
  if (pending) parts.push(`강의자료에 없던 질문 ${pending}개는 교수님께 전달됐어요.`);
  return parts.join(' ');
}

async function noteGuide(lecture, student, items) {
  const answered = items.filter((i) => i.status === 'answered');
  // AI 안내문은 수업이 끝난 뒤, 학생당 한 번만 만든다 (내용이 바뀌면 다시 만든다)
  if (lecture.session.status === 'ended' && answered.length && ai.engineInfo().engine === 'claude') {
    const key = answered.map((i) => `${i.clusterId}:${i.feedback || ''}`).join(',');
    if (!student.noteGuide || student.noteGuide.key !== key) {
      const made = await ai.generateNoteGuide({
        lecture,
        items: answered.map((i) => ({ question: i.question, answer: i.answer, slideNo: i.slideNo })),
      });
      if (made && lecture.students[student.id] === student) {
        recordAiCall(lecture, made, 'note');
        student.noteGuide = { key, text: made.text };
        store.save();
      }
    }
    if (student.noteGuide && student.noteGuide.key === key) return { text: student.noteGuide.text, by: 'claude' };
  }
  return { text: ruleGuide(lecture, items), by: 'rule' };
}

function noteText(lecture, student, note) {
  const lines = [];
  const week = lecture.week ? `${lecture.week}주차 ` : '';
  lines.push('[Class Helper 복습노트]');
  lines.push(`${lecture.courseName} ${lecture.section || ''} · ${week}${lecture.title}`.replace(/\s+/g, ' '));
  lines.push(`${student.nickname} (익명) · ${new Date().toLocaleDateString('ko-KR')}`);
  lines.push('', '■ 복습 안내', note.guide.text);
  const section = (title, items) => {
    if (!items.length) return;
    lines.push('', `■ ${title}`);
    items.forEach((it, i) => {
      lines.push(`${i + 1}. ${it.myText}`);
      lines.push(`   (p.${it.slideNo} ${it.slideTitle}${it.count > 1 ? ` · ${it.count}명이 같이 궁금해함` : ''})`);
      if (it.status === 'answered') {
        lines.push(`   답변${it.answerBy === 'professor' ? '(교수님)' : ''}: ${it.answer}`);
        if (it.detail) lines.push(`   풀어 쓴 설명: ${it.detail}`);
        if (it.sources.length) lines.push(`   근거: ${it.sources.map((p) => 'p.' + p).join(', ')}`);
      } else if (it.status === 'pending') {
        lines.push('   답변을 만들고 있어요.');
      } else {
        lines.push('   강의자료에 없는 내용이라 교수님께 전달됐어요.');
      }
    });
  };
  section('내가 한 질문', note.asked);
  section('같이 궁금해한 질문', note.joined);
  section('우리 반이 많이 한 질문', note.classTop);
  return lines.join('\n');
}

async function buildNote(lecture, student) {
  const byId = new Map(lecture.clusters.map((c) => [c.id, c]));
  const toItem = (kind, myText, cluster) => {
    const fb = cluster.feedback[student.id] || null;
    return {
      clusterId: cluster.id,
      kind,
      myText,
      question: cluster.question,
      slideNo: cluster.slideNo,
      slideTitle: slideTitle(lecture, cluster.slideNo),
      count: cluster.members.length,
      status: cluster.status,
      answer: cluster.answer ? cluster.answer.text : null,
      answerBy: cluster.answer ? cluster.answer.engine : null,
      detail: cluster.detail && (fb === 'confused' || fb === 'still') ? cluster.detail.text : null,
      sources: cluster.answer ? cluster.answer.sources || [] : [],
      feedback: fb,
    };
  };
  const mine = student.thread.filter((e) => byId.has(e.clusterId)).map((e) => toItem(e.kind, e.text, byId.get(e.clusterId)));
  const mineIds = new Set(mine.map((i) => i.clusterId));
  const classTop = lecture.clusters
    .filter((c) => !mineIds.has(c.id) && c.status === 'answered' && c.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length)
    .slice(0, 3)
    .map((c) => toItem('class', c.question, c));
  const note = {
    lecture: lectureMeta(lecture),
    nickname: student.nickname,
    ready: lecture.session.status === 'ended',
    guide: await noteGuide(lecture, student, mine),
    asked: mine.filter((i) => i.kind === 'ask'),
    joined: mine.filter((i) => i.kind === 'join'),
    classTop,
  };
  note.text = noteText(lecture, student, note);
  return note;
}

// ───────────────────────── 강의자료 등록 ─────────────────────────

const SLIDE_TITLE_MAX = 100;
const SLIDE_TEXT_MAX = 20000;

/** 슬라이드 본문을 줄 단위로 다듬는다 (줄 안의 연속 공백은 하나로, 빈 줄은 제거) */
function cleanLines(raw) {
  return String(raw || '')
    .slice(0, SLIDE_TEXT_MAX)
    .replace(/\r/g, '')
    .split('\n')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const cleanTitle = (raw) => String(raw || '').replace(/\s+/g, ' ').trim().slice(0, SLIDE_TITLE_MAX);

// ── PDF 에서 뽑은 글에서 슬라이드 제목 고르기 ──
// 쪽 번호("16")나 장식 기호("{")가 첫 줄인 PDF 가 많다. 그런 줄을 제목으로 쓰면 "X가 뭐예요?" 같은 질문에서
// 그 개념을 소개하는 슬라이드를 고르지 못하므로, 글자가 있는 첫 줄을 제목으로 쓴다.
const hasWords = (line) => (line.match(/[가-힣A-Za-z]/g) || []).length >= 2;
const isBullet = (line) => /^[✓✔•·▪■□◦○●▶▷\-*–—]/.test(line);
const stripBullet = (line) => line.replace(/^[✓✔•·▪■□◦○●▶▷\-*–—{}\s]+/, '').trim();

/** 글자도 숫자도 없는 장식 줄, 그 쪽의 번호만 적힌 줄을 뺀다 */
function contentLines(lines, pageNo) {
  return lines.filter((line) => /[가-힣A-Za-z0-9]/.test(line) && !(/^\d{1,3}$/.test(line) && Number(line) === pageNo));
}

/** 여러 쪽의 맨 위에 똑같이 반복되는 짧은 머리글 ("Pandas", "Review" 같은 단원 이름) */
function repeatedHeaders(pages) {
  const count = new Map();
  for (const lines of pages) {
    const i = lines.findIndex(hasWords);
    if (i < 0) continue;
    const next = lines.slice(i + 1).find(hasWords);
    // 바로 다음 줄이 제목처럼 보일 때만 머리글로 센다 (다음 줄이 목록 항목이면 이 줄이 진짜 제목이다)
    if (lines[i].length <= 14 && next && !isBullet(next)) count.set(lines[i], (count.get(lines[i]) || 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n >= 2).map(([line]) => line)); // 두 쪽 이상에서 같은 자리에 나오면 머리글로 본다
}

/** 한 쪽의 줄 목록 → { title, text }. 제목으로 쓴 줄은 본문에서 뺀다. */
function splitTitle(lines, headers, no) {
  const candidates = lines.map((line, i) => (hasWords(line) ? i : -1)).filter((i) => i >= 0);
  if (!candidates.length) return { title: `슬라이드 ${no}`, text: lines.join('\n') };
  let at = candidates[0];
  if (headers.has(lines[at]) && candidates.length > 1) at = candidates[1]; // 머리글은 본문에 남기고 그 다음 줄을 제목으로
  const first = stripBullet(lines[at]) || lines[at];
  if (first.length <= 60) return { title: first, text: lines.filter((_, i) => i !== at).join('\n') };
  return { title: first.slice(0, 40) + '…', text: lines.join('\n') };
}

/**
 * 예전 방식(첫 줄 = 제목)으로 등록되어 제목이 쪽 번호로 잡힌 PDF 자료를 바로잡는다. 서버를 켤 때 한 번 본다.
 * 제목이 숫자뿐인 슬라이드만 고치므로, "자료 수정"에서 직접 적은 제목은 그대로 둔다.
 */
function repairNumericTitles(lecture) {
  if (lecture.source !== 'pdf') return 0;
  const numeric = lecture.slides.filter((s) => /^\d{1,3}$/.test(s.title));
  if (numeric.length < 2 || numeric.length < lecture.slides.length / 2) return 0;
  const pages = lecture.slides.map((s) => contentLines(cleanLines((/^\d{1,3}$/.test(s.title) ? '' : s.title + '\n') + (s.text || '')), s.no));
  const headers = repeatedHeaders(pages);
  let fixed = 0;
  lecture.slides.forEach((s, i) => {
    if (!/^\d{1,3}$/.test(s.title) || !pages[i].some(hasWords)) return;
    const made = splitTitle(pages[i], headers, s.no);
    s.title = made.title;
    s.text = made.text;
    fixed++;
  });
  if (fixed) {
    lecture.slides = lecture.slides.slice(); // 검색 색인을 다시 만들게 한다
    store.save();
  }
  return fixed;
}

/** 올린 쪽별 글 → 강의자료. 제목을 따로 주지 않으면 각 쪽에서 글자가 있는 첫 줄을 슬라이드 제목으로 쓴다. */
function createLectureFromPages(course, { week, title, professor, source, pages }) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length || list.length > 300) return { ok: false, message: '슬라이드는 1장 이상 300장 이하여야 해요.' };
  const given = list.map((p) => cleanTitle(p && p.title)); // 직접 입력: 제목을 따로 받는다
  const pageLines = list.map((p, i) => (given[i] ? cleanLines(p && p.text) : contentLines(cleanLines(p && p.text), i + 1)));
  const headers = repeatedHeaders(pageLines.filter((_, i) => !given[i]));
  const slides = pageLines.map((lines, i) => {
    if (given[i]) return { no: i + 1, title: given[i], text: lines.join('\n') };
    // PDF·붙여넣기: 쪽 번호·장식 줄·반복 머리글을 건너뛰고 글자가 있는 첫 줄을 제목으로 쓴다
    return { no: i + 1, ...splitTitle(lines, headers, i + 1) };
  });
  const totalChars = slides.reduce((sum, s) => sum + s.title.length + s.text.length, 0);
  if (totalChars < 20) {
    return {
      ok: false,
      message: source === 'pdf'
        ? '글자를 거의 추출하지 못했어요. 스캔한 이미지 PDF는 지원하지 않아요. "직접 입력"으로 내용을 적어 넣을 수 있어요.'
        : '내용이 너무 적어요. 슬라이드 제목과 내용을 적어 주세요.',
    };
  }
  if (totalChars > 2_000_000) return { ok: false, message: '강의자료가 너무 커요.' };
  const clean = (v, max) => String(v || '').trim().slice(0, max);
  const lecture = store.createLecture({
    courseCode: course.code,
    courseName: course.courseName,
    section: course.section || '',
    week: Number.isFinite(Number(week)) && Number(week) > 0 ? Math.round(Number(week)) : null,
    title: clean(title, 60) || '제목 없는 강의',
    professor: clean(professor, 30),
    source: source === 'pdf' ? 'pdf' : 'manual',
    aliases: [],
    slides,
    hasPdf: false,
  });
  return { ok: true, lecture, analysis: analyzeSlides(lecture) };
}

/**
 * 이 강의자료를 어디까지 고칠 수 있는지.
 *   - 샘플 강의: 코드(lib/sample.js)에서 관리하므로 화면에서는 고칠 수 없다
 *   - PDF 로 올린 자료: 발표 화면이 PDF 쪽수와 맞아야 하므로 글만 고칠 수 있다
 *   - 질문이 이미 달린 자료: 질문이 가리키는 쪽 번호가 어긋나지 않도록 글만 고칠 수 있다
 */
function slideEditInfo(lecture) {
  const sample = lecture.source === 'sample';
  const hasPdf = Boolean(lecture.hasPdf);
  const hasQuestions = lecture.clusters.length > 0;
  return { sample, hasPdf, hasQuestions, canEdit: !sample, canChangeCount: !sample && !hasPdf && !hasQuestions };
}

/** 슬라이드 수정 (직접 입력한 자료를 고치거나, PDF 에서 잘못 뽑힌 글을 바로잡을 때) */
function updateSlides(lecture, rawSlides) {
  const info = slideEditInfo(lecture);
  if (!info.canEdit) return { ok: false, message: '샘플 강의는 화면에서 수정할 수 없어요.' };
  const list = Array.isArray(rawSlides) ? rawSlides : [];
  if (!list.length || list.length > 300) return { ok: false, message: '슬라이드는 1장 이상 300장 이하여야 해요.' };
  if (!info.canChangeCount && list.length !== lecture.slides.length) {
    return {
      ok: false,
      message: info.hasPdf
        ? 'PDF로 올린 자료는 쪽 수를 바꿀 수 없어요. 글만 고쳐 주세요.'
        : '이미 질문이 달린 자료는 슬라이드를 추가하거나 지울 수 없어요. 글만 고치거나, 수업 화면에서 데모 초기화를 한 뒤 다시 시도해 주세요.',
    };
  }
  const slides = list.map((s, i) => ({
    no: i + 1,
    title: cleanTitle(s && s.title) || `슬라이드 ${i + 1}`,
    text: cleanLines(s && s.text).join('\n'),
  }));
  const totalChars = slides.reduce((sum, s) => sum + s.title.length + s.text.length, 0);
  if (totalChars < 20) return { ok: false, message: '내용이 너무 적어요. 슬라이드 제목과 내용을 적어 주세요.' };
  if (totalChars > 2_000_000) return { ok: false, message: '강의자료가 너무 커요.' };
  lecture.slides = slides; // 배열이 바뀌면 검색 색인이 다음 질문 때 새로 만들어진다
  if (lecture.session.currentSlide > slides.length) lecture.session.currentSlide = slides.length;
  store.save();
  return { ok: true, analysis: analyzeSlides(lecture) };
}

/** 업로드 직후 보여 주는 "AI가 검색할 수 있게 저장한 결과" */
function analyzeSlides(lecture) {
  const rt = runtime(lecture);
  return lecture.slides.map((s) => ({
    no: s.no,
    title: s.title,
    chars: (s.text || '').length,
    keywords: topKeywords(rt.index, s.no, 4),
  }));
}

// ───────────────────────── 가상 학생 시뮬레이션 (시연 도구) ─────────────────────────

const simulations = new Map(); // code → 타이머 목록

function cancelSimulation(code) {
  for (const t of simulations.get(code) || []) clearTimeout(t);
  simulations.delete(code);
}

/** 직접 올린 강의자료용: 글이 많은 슬라이드 3장에 질문이 몰리는 시나리오를 만든다 */
function genericScenario(lecture) {
  const picked = lecture.slides
    .filter((s) => s.title && (s.text || '').length >= 40)
    .sort((a, b) => b.text.length - a.text.length)
    .slice(0, 3)
    .sort((a, b) => a.no - b.no);
  const sizes = [12, 7, 4];
  return {
    students: 20,
    groups: picked.map((s, i) => ({
      key: 'g' + s.no,
      size: sizes[i],
      asks: [`${s.title} 부분을 다시 설명해 주세요`, `${s.title} 내용이 잘 이해가 안 돼요`],
      understood: Math.floor(sizes[i] * 0.6),
      confused: i === 0 ? 2 : 0,
      still: 0,
    })),
  };
}

/**
 * 가상 학생들이 몇 초에 걸쳐 입장하고 질문한다. 실제 학생과 똑같이 ask()/attach()/feedback() 을 거치므로
 * 묶기·재사용·통계가 그대로 동작한다.
 */
function simulate(lecture) {
  if (lecture.session.status !== 'live') return { ok: false, message: '수업 중일 때만 쓸 수 있어요. 수업을 먼저 시작해 주세요.' };
  if (simulations.has(lecture.code)) return { ok: false, message: '가상 학생들이 이미 질문하고 있어요.' };
  if (Object.values(lecture.students).some((s) => s.simulated)) {
    return { ok: false, message: '가상 학생이 이미 참여했어요. 다시 하려면 "데모 초기화"를 먼저 눌러 주세요.' };
  }
  const scenario = lecture.code === SAMPLE_CODE ? sampleScenario : genericScenario(lecture);
  if (!scenario.groups.length) return { ok: false, message: '시뮬레이션에 쓸 슬라이드 내용이 부족해요.' };

  const timers = [];
  simulations.set(lecture.code, timers);
  const epoch = lecture.clusters; // 초기화되면 배열이 새로 만들어진다 → 남은 동작을 멈춘다
  const at = (ms, fn) => {
    timers.push(
      setTimeout(() => {
        if (lecture.clusters !== epoch) return;
        Promise.resolve()
          .then(fn)
          .catch((err) => console.error('[시뮬레이션]', err));
      }, ms),
    );
  };
  // 가상 학생에게는 가상의 학번·이름을 준다 (관리자 모드 시연용, 실제 학생 정보 아님)
  const student = (i) =>
    join(lecture, `sim-${i}`, { simulated: true, studentNo: '2099' + String(i + 1).padStart(4, '0'), name: '가상학생' + (i + 1) });

  // 1) 입장
  for (let i = 0; i < scenario.students; i++) at(200 + i * 60, () => student(i));

  // 2) 질문, 3) 반응
  let cursor = 0;
  let endAt = 0;
  const clusterIdOf = {};
  scenario.groups.forEach((g, gi) => {
    const start = 3000 + gi * 700;
    const step = Math.max(250, Math.min(900, Math.round(7000 / g.size)));
    const memberIdx = [];
    for (let k = 0; k < g.size; k++) {
      const idx = cursor++ % scenario.students;
      memberIdx.push(idx);
      at(start + k * step, async () => {
        const st = student(idx);
        const cluster = lecture.clusters.find((c) => c.id === clusterIdOf[g.key]);
        if (k < g.asks.length || !cluster) {
          // 직접 질문: 첫 학생은 새 묶음을 만들고, 표현이 다른 다음 학생들은 자동으로 묶인다
          const pending = ask(lecture, st, g.asks[Math.min(k, g.asks.length - 1)]);
          const last = st.thread[st.thread.length - 1];
          if (last && !clusterIdOf[g.key]) clusterIdOf[g.key] = last.clusterId;
          await pending;
        } else {
          attach(lecture, st, cluster, null); // "나도 궁금해요"
        }
      });
    }
    const groupEnd = start + g.size * step;
    let r = 0;
    const react = (count, times) => {
      for (let n = 0; n < count && r < memberIdx.length; n++, r++) {
        const idx = memberIdx[r];
        at(groupEnd + 800 + r * 150, async () => {
          if (!clusterIdOf[g.key]) return;
          for (let t = 0; t < Math.abs(times); t++) {
            await feedback(lecture, student(idx), clusterIdOf[g.key], times < 0 ? 'understood' : 'confused');
          }
        });
      }
    };
    react(g.understood, -1);
    react(g.confused, 1);
    react(g.still, 2);
    endAt = Math.max(endAt, groupEnd + 800 + memberIdx.length * 150 + 600);
  });
  at(endAt, () => simulations.delete(lecture.code));
  return { ok: true, students: scenario.students, seconds: Math.ceil(endAt / 1000) };
}

// ───────────────────────── 관리자 모드 ─────────────────────────

/** 관리자 화면의 질문 목록. 여기에도 학번·이름은 넣지 않고 닉네임만 준다. */
function adminQuestions(lecture) {
  return {
    lecture: lectureMeta(lecture),
    session: lecture.session,
    joined: Object.keys(lecture.students).length,
    clusters: lecture.clusters
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((c) => ({
        id: c.id,
        slideNo: c.slideNo,
        question: c.question,
        status: c.status,
        createdAt: c.createdAt,
        members: c.members.map((m) => {
          const st = lecture.students[m.studentId];
          return {
            studentId: m.studentId,
            nickname: st ? st.nickname : '(알 수 없음)',
            simulated: Boolean(st && st.simulated),
            text: m.text, // null 이면 "나도 궁금해요" 버튼으로 참여
            at: m.at,
            phase: m.phase,
          };
        }),
      })),
  };
}

/** 질문 한 건의 작성자 확인. 사유를 반드시 받고, 누구를 왜 확인했는지 기록을 남긴다. */
function revealIdentity(lecture, clusterId, studentId, rawReason) {
  const reason = String(rawReason || '').trim();
  if (reason.length < 2 || reason.length > 100) return { ok: false, message: '확인하는 사유를 2~100자로 적어 주세요.' };
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  const member = cluster && cluster.members.find((m) => m.studentId === studentId);
  const student = member && lecture.students[studentId];
  if (!student) return { ok: false, message: '해당 질문의 작성자를 찾을 수 없어요.' };
  store.addAudit({
    lectureCode: lecture.code,
    lectureTitle: lecture.title,
    clusterId,
    question: member.text || cluster.question,
    studentId,
    nickname: student.nickname,
    reason,
  });
  return {
    ok: true,
    identity: {
      studentNo: student.studentNo || null,
      name: student.name || null,
      nickname: student.nickname,
      simulated: Boolean(student.simulated),
    },
  };
}

module.exports = {
  join,
  validateIdentity,
  hasIdentity,
  adminQuestions,
  revealIdentity,
  findStudent,
  markPresent,
  markLeft,
  ask,
  suggest,
  joinCluster,
  feedback,
  pinAnswer,
  sessionAction,
  studentState,
  dashboard,
  buildNote,
  lectureMeta,
  lectureSummary,
  courseSummary,
  enter,
  createLectureFromPages,
  repairNumericTitles,
  slideEditInfo,
  updateSlides,
  analyzeSlides,
  simulate,
};
