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
const { analyze, buildAliasMap, buildIndex, search, similarity, topKeywords, tokenize } = require('./text');
const { checkText } = require('./filter');
const crypto = require('crypto');
const fs = require('fs');
const ai = require('./ai');
const store = require('./store');
const logger = require('./logger');
const { sampleScenario } = require('./sample');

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
function join(lecture, deviceId, { simulated = false, studentNo = null, name = null, pass = null } = {}) {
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
  if (pass) student.pass = pass; // 어느 수업의 입장권으로 들어왔는지 (다음 수업에서는 새 입장권이 필요하다)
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
  // 토큰 사용량 기록: kind 는 answer(첫 답변) / followup(이전 답변에 나온 말 보충) / detail(풀어 쓴 설명) / note(복습 안내문) / study(복습 자료)
  logger.log('ai.call', { lecture: lecture.code, kind, engine: answer.engine, model: answer.model || undefined, found: answer.found, tokens: answer.tokens, fallback: answer.warning });
  store.addUsage(Date.now(), { engine: answer.engine, model: answer.model, kind, tokens: answer.tokens }); // 재배포해도 남는 날짜별 합계
  const stats = usageSplit(lecture);
  stats.aiCalls++;
  stats.tokensUsed += answer.tokens.total;
  if (answer.tokens.estimated) {
    // 모의 엔진이 대신 답한 호출: 실제 토큰은 쓰지 않았으므로 따로 센다
    stats.estimated = true;
    stats.mockCalls++;
    stats.tokensEstimated += answer.tokens.total;
  }
}

/**
 * 통계에서 모의 엔진이 대신 답한 횟수(mockCalls)와 그 추정 토큰(tokensEstimated)을 실제 사용량과 나눠 둔다.
 * 이 칸이 생기기 전에 쌓인 통계는, 질문 묶음에 남아 있는 답변을 보고 한 번 계산해 채운다.
 */
function usageSplit(lecture) {
  const stats = lecture.stats;
  if (typeof stats.tokensEstimated !== 'number' || typeof stats.mockCalls !== 'number') {
    let calls = 0;
    let tokens = 0;
    if (stats.estimated) {
      const parts = lecture.clusters.flatMap((c) => [c.answer, c.detail]).filter((p) => p && p.tokens);
      if (parts.some((p) => p.engine === 'claude')) {
        for (const p of parts) {
          if (!p.tokens.estimated) continue;
          calls++;
          tokens += p.tokens.total || 0;
        }
      } else {
        // Claude 가 답한 것이 하나도 없으면 전부 모의 엔진의 추정치다
        calls = stats.aiCalls;
        tokens = stats.tokensUsed;
      }
    }
    stats.mockCalls = Math.min(calls, stats.aiCalls);
    stats.tokensEstimated = Math.min(tokens, stats.tokensUsed);
  }
  return stats;
}

// ── 모의 엔진이 대신 만든 답을 새로 만들기 ──
// Claude 를 부르지 못했을 때(키를 넣기 전, 호출 실패) 모의 엔진이 만든 답은 묶음에 남아, 그 뒤의 비슷한 질문에도 그대로 쓰인다.
// Claude 를 쓸 수 있게 된 뒤 같은 질문이 다시 들어오면 그때 Claude 로 한 번 새로 만든다. (묶음마다 한 번. 또 실패하면 잠시 뒤에 다시 본다)
const REFRESH_RETRY_MS = 60_000;
const refreshing = new Map(); // 강의 코드:묶음 번호 → 진행 중인 작업

/** 새로 만들 것이 있으면 그 작업(Promise)을, 없으면 null 을 돌려준다 */
function refreshMockAnswer(lecture, cluster) {
  if (cluster.status !== 'answered' || !cluster.answer || cluster.answer.engine !== 'mock') return null;
  if (ai.engineInfo().engine !== 'claude') return null;
  if (cluster.mockKept || now() - (cluster.refreshTriedAt || 0) < REFRESH_RETRY_MS) return null;
  const key = lecture.code + ':' + cluster.id;
  if (!refreshing.has(key)) {
    cluster.refreshTriedAt = now();
    refreshing.set(key, remakeAnswer(lecture, cluster)
      .catch((err) => console.warn('[AI] 답을 새로 만들지 못했어요: ' + (err && err.message)))
      .finally(() => refreshing.delete(key)));
  }
  return refreshing.get(key);
}

async function remakeAnswer(lecture, cluster) {
  const rt = runtime(lecture);
  const followUp = cluster.answer.scope === 'followup';
  let answer;
  if (followUp) {
    // 이전 답변에 나온 말을 물은 질문: 그 답변을 바탕으로 다시 만든다
    const prev = lecture.clusters.find((c) => c.id === cluster.followOf);
    if (!prev || !prev.answer) {
      cluster.mockKept = true;
      return;
    }
    const body = [prev.answer.text, prev.detail && prev.detail.engine !== 'system' ? prev.detail.text : ''].filter(Boolean).join(' ');
    const have = new Set(tokenize(body, rt.aliasMap));
    const words = [...new Set(tokenize(cluster.question, rt.aliasMap))].filter((w) => have.has(w));
    answer = await ai.generateFollowUp({ lecture, rt, question: cluster.question, previous: { question: prev.question, text: body, sources: prev.answer.sources || [] }, words });
  } else {
    const { hits, found } = retrieve(rt, analysisOf(rt, cluster.question));
    if (!found) {
      cluster.mockKept = true;
      return;
    }
    answer = await ai.generateAnswer({ lecture, rt, question: cluster.question, hits, level: 1 });
  }
  if (!lecture.clusters.includes(cluster)) return; // 기다리는 사이 초기화됨
  // 이번에도 Claude 를 부르지 못했으면 그대로 둔다. (실패는 ai.error 로 남았고, 같은 질문을 통계에 두 번 넣지 않는다)
  if (answer.engine !== 'claude') return;
  recordAiCall(lecture, answer, followUp ? 'followup' : 'answer');
  logger.log('ai.refresh', { lecture: lecture.code, cluster: cluster.id, found: answer.found });
  if (!cluster.answer || cluster.answer.engine !== 'mock') {
    store.save(); // 그 사이 교수님이 답했다: 그 답을 둔다
    return;
  }
  if (!answer.found) {
    // Claude 는 자료만으로 답할 수 없다고 봤다: 있던 답을 두고 교수님께 알린다. 다시 묻지 않는다
    cluster.mockKept = true;
    cluster.needsProfessor = true;
    store.save();
    return;
  }
  cluster.answer = packAnswer(answer);
  cluster.slideNo = answer.sources[0] ?? cluster.slideNo;
  cluster.aiTokens = answer.tokens.total;
  // 모의 엔진의 보충 답변이라서 교수님께 올려 둔 표시는 내린다 ("아직 모르겠어요"로 올라간 것은 둔다)
  if (followUp && !Object.values(cluster.feedback).includes('still')) cluster.needsProfessor = false;
  store.save();
}

function packAnswer(answer) {
  const packed = { text: answer.text, sources: answer.sources, engine: answer.engine, model: answer.model || null, tokens: answer.tokens, at: now() };
  if (answer.scope) packed.scope = answer.scope; // 'followup': 강의자료가 아니라 이전 답변을 바탕으로 한 보충 설명
  return packed;
}

// ── 이전 답변에 나온 말을 다시 묻는 질문 ──
// AI 답변에는 강의자료에 없는 말(비유, 풀어 쓴 표현)이 섞일 수 있다. 학생이 그 말을 다시 물으면
// 강의자료에서는 찾을 수 없지만, 그 말이 나온 답변을 바탕으로 답한다. 관계없는 질문은 지금처럼 교수님께 넘긴다.
const FOLLOW_MIN_COVER = 0.5; // 질문의 핵심어 가운데 이만큼은 이전 답변에 나와야 한다

function findFollowUp(lecture, rt, student, text) {
  const words = [...new Set(tokenize(text, rt.aliasMap))];
  if (!words.length) return null;
  let best = null;
  for (const c of lecture.clusters) {
    if (c.status !== 'answered' || !c.answer) continue;
    const body = [c.answer.text, c.detail && c.detail.engine !== 'system' ? c.detail.text : ''].filter(Boolean).join(' ');
    const have = new Set(tokenize(body, rt.aliasMap));
    const matched = words.filter((w) => have.has(w));
    if (!matched.length || matched.length / words.length < FOLLOW_MIN_COVER) continue;
    // 이 학생이 받은 답변을 먼저 보고, 같으면 더 최근 답변을 고른다
    const mine = c.members.some((m) => m.studentId === student.id);
    const score = matched.length / words.length + (mine ? 0.5 : 0);
    if (!best || score > best.score || (score === best.score && (c.answer.at || 0) > (best.cluster.answer.at || 0))) best = { score, cluster: c, words: matched, body };
  }
  if (!best) return null;
  return { cluster: best.cluster, words: best.words, previous: { question: best.cluster.question, text: best.body, sources: best.cluster.answer.sources || [] } };
}

/** 이전 답변을 바탕으로 답을 만든다. 답했으면 true, 답하지 못했으면 false, 기다리는 사이 초기화됐으면 'reset' */
async function answerFollowUp(lecture, rt, cluster, text, follow, trace) {
  const answer = await ai.generateFollowUp({ lecture, rt, question: text, previous: follow.previous, words: follow.words });
  if (!lecture.clusters.includes(cluster)) return 'reset';
  recordAiCall(lecture, answer, 'followup');
  trace.followOf = follow.cluster.id;
  trace.engine = answer.engine;
  trace.tokens = (trace.tokens || 0) + (answer.tokens ? answer.tokens.total : 0);
  cluster.aiTokens = (cluster.aiTokens || 0) + (answer.tokens ? answer.tokens.total : 0);
  if (!answer.found) return false;
  cluster.answer = packAnswer(answer);
  cluster.status = 'answered';
  cluster.slideNo = answer.sources[0] ?? follow.cluster.slideNo;
  cluster.followOf = follow.cluster.id;
  // 모의 엔진은 이전 답변의 문장을 다시 보여 줄 뿐이라, 교수님도 볼 수 있게 표시해 둔다
  if (answer.engine === 'mock') cluster.needsProfessor = true;
  return true;
}

/**
 * 강의자료에 없는 것을 물은 질문: AI 가 일반 지식으로 짧게 답하고, "강의자료에 없는 질문"으로 교수님께도 보인다.
 * 답하지 못하면(수업 운영 질문, 모의 엔진 등) false 를 돌려주고, 지금처럼 교수님께만 넘긴다.
 */
async function answerGeneral(lecture, cluster, text, trace) {
  const answer = await ai.generateGeneral({ lecture, question: text });
  if (!lecture.clusters.includes(cluster)) return 'reset';
  recordAiCall(lecture, answer, 'general');
  if (answer.tokens) {
    trace.engine = answer.engine;
    trace.tokens = (trace.tokens || 0) + answer.tokens.total;
    cluster.aiTokens = (cluster.aiTokens || 0) + answer.tokens.total;
  }
  if (!answer.found) return false;
  cluster.answer = packAnswer(answer);
  cluster.status = 'answered';
  cluster.slideNo = lecture.session.currentSlide;
  cluster.offSlide = true; // 강의자료에 없는 질문 (교수 화면의 필터 기준)
  cluster.needsProfessor = true;
  trace.offSlide = true;
  return true;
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
      const merged = attach(lecture, student, best.cluster, text, best.sim);
      // 묶인 곳의 답이 모의 엔진이 대신 만든 것이면, Claude 를 쓸 수 있을 때 새로 만든다
      const remake = refreshMockAnswer(lecture, best.cluster);
      if (remake) {
        await remake;
        trace.refreshed = Boolean(best.cluster.answer && best.cluster.answer.engine === 'claude');
      }
      return merged;
    }
  }
  // 강의자료에 없는 말을 묻는 질문: 같은 이전 답변의 말을 묻는 보충 질문이 이미 있으면 거기에 묶는다 (답을 다시 만들지 않는다)
  const follow = found ? null : findFollowUp(lecture, rt, student, text);
  if (follow) {
    // (그 말이 나온 답변이 보충 답변 자신일 수도 있다: 보충 답변에도 같은 말이 들어 있다)
    const same = rankSimilar(lecture, rt, q).find((x) => x.cluster.followOf && x.cluster.status === 'answered' && x.sim >= T_MERGE_SAME_SLIDE
      && (x.cluster.followOf === follow.cluster.id || x.cluster === follow.cluster || x.cluster.followOf === follow.cluster.followOf));
    if (same) {
      trace.similarity = same.sim;
      trace.followOf = follow.cluster.id;
      const merged = attach(lecture, student, same.cluster, text, same.sim);
      const remake = refreshMockAnswer(lecture, same.cluster);
      if (remake) {
        await remake;
        trace.refreshed = Boolean(same.cluster.answer && same.cluster.answer.engine === 'claude');
      }
      return merged;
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
  //         다만 이전 AI 답변에 나온 말을 다시 묻는 것이면 그 답변을 바탕으로 답한다.
  if (!found) {
    const done = follow ? await answerFollowUp(lecture, rt, cluster, text, follow, trace) : false;
    if (done === 'reset') return { result: 'reset' };
    if (!done) {
      const general = await answerGeneral(lecture, cluster, text, trace);
      if (general === 'reset') return { result: 'reset' };
      if (!general) markNoSource(lecture, cluster);
    }
    store.save();
    return { result: cluster.status === 'answered' ? 'answered' : 'no_source', clusterId: cluster.id };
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
    cluster.aiTokens = answer.tokens ? answer.tokens.total : 0;
    // 슬라이드로는 답할 수 없다고 한 질문도, 이전 답변에 나온 말을 묻는 것이면 한 번 더 본다
    const later = findFollowUp(lecture, rt, student, text);
    const done = later ? await answerFollowUp(lecture, rt, cluster, text, later, trace) : false;
    if (done === 'reset') return { result: 'reset' };
    if (!done) {
      const general = await answerGeneral(lecture, cluster, text, trace);
      if (general === 'reset') return { result: 'reset' };
      if (!general) markNoSource(lecture, cluster);
    }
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
  const merged = attach(lecture, student, cluster, null);
  refreshMockAnswer(lecture, cluster); // 기다리지 않는다. 새 답은 화면이 다음에 새로 읽을 때 보인다
  return merged;
}

// ───────────────────────── 반응: 이해됐어요 / 아직 모르겠어요 ─────────────────────────

async function feedback(lecture, student, clusterId, value) {
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { ok: false, message: '질문을 찾을 수 없어요.' };
  if (!cluster.members.some((m) => m.studentId === student.id)) {
    return { ok: false, message: '먼저 "나도 궁금해요"를 눌러 주세요.' };
  }
  if (cluster.status !== 'answered') return { ok: false, message: '아직 답변이 없는 질문이에요.' };
  // 교수님이 직접 준 답변에는 이해 여부를 받지 않는다 (학생 화면에도 버튼이 없다)
  if (cluster.answer && cluster.answer.engine === 'professor') return { ok: false, message: '교수님이 답한 질문에는 표시하지 않아요.' };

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
      // 이전 답변을 바탕으로 한 보충 설명은 질문으로 슬라이드를 찾을 수 없으므로, 그 답의 근거 슬라이드를 쓴다
      if (!hits.length || cluster.answer.scope === 'followup') hits = (cluster.answer.sources || []).map((no) => ({ no, score: 1, coverage: 1, wordHits: 1 }));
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
  // 교수 답변은 AI 답변을 고치지 않고 따로 둔다(cluster.professor). 학생 화면에는 AI 답변 아래에 교수님 답변으로 따로 보인다.
  // AI 답변이 없던 질문(자료에 없음 등)과, 예전에 교수 답변으로 바꿔 둔 질문은 교수 답변이 그 질문의 답이 된다.
  if (cluster.answer && cluster.answer.engine !== 'professor') {
    cluster.professor = { text, at: now() };
  } else {
    cluster.answer = { text, sources: cluster.answer ? cluster.answer.sources : [], engine: 'professor', model: null, tokens: null, at: now() };
  }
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

// ── 수업 입장권: 수업을 시작할 때마다 새로 만드는 QR·입장 코드 ──
// 지난 수업의 QR 을 다시 쓰지 못하게, 처음 입장하는 기기는 지금 수업의 입장권이 있어야 들어온다.
// 입장권은 강의자료에 따로 둔다(lecture.pass). session 은 학생 화면에 그대로 내려가므로 거기에 넣지 않는다.

const PASS_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 글자(I, O, 0, 1)는 뺀다
const PASS_LENGTH = 6; // 강의·강의자료 코드(4자)와 길이가 달라 겹치지 않는다

function newPass() {
  for (;;) {
    const bytes = crypto.randomBytes(PASS_LENGTH);
    const code = Array.from(bytes, (b) => PASS_CHARS[b % PASS_CHARS.length]).join('');
    if (!store.getCourse(code) && !store.getLecture(code) && !store.listLectures().some((l) => l.pass && l.pass.code === code)) return code;
  }
}

/** 지금 수업 중일 때만 입장권을 돌려준다 (교수 화면의 QR·입장 코드에 쓴다) */
function livePass(lecture) {
  if (!lecture || lecture.session.status !== 'live') return null;
  if (!lecture.pass) {
    // 입장권이 생기기 전에 시작해 둔 수업 (예전 저장 내용): 지금 하나 만든다
    lecture.pass = { code: newPass(), at: now() };
    store.save();
  }
  return lecture.pass.code;
}

/**
 * 이 학생(기기)이 지금 이 강의자료를 써도 되는지.
 * 수업 중에는 이번 수업의 입장권으로 들어온 기기만 된다. 수업 전·후에는 입장했던 기기면 된다(복습노트 보기).
 */
function admitted(lecture, student) {
  if (!hasIdentity(student)) return false;
  if (student.simulated) return true;
  const pass = livePass(lecture);
  return !pass || student.pass === pass;
}

/** 수업 도중에 강의자료가 바뀐 경우: 같은 강의의 다른 자료에 이번 입장권으로 들어와 있던 기기인지 */
function carriedPass(lecture, deviceId) {
  const pass = livePass(lecture);
  if (!pass || !lecture.courseCode) return false;
  return store.lecturesOf(lecture.courseCode).some((other) => {
    if (other === lecture || !other.pass || other.pass.code !== pass) return false;
    const student = findStudent(other, deviceId);
    return hasIdentity(student) && student.pass === pass;
  });
}

/** 처음 입장하는 기기가 들어와도 되는지. 이미 입장했던 기기는 이 확인을 거치지 않는다. */
function checkPass(lecture, pass) {
  const status = lecture.session.status;
  if (status === 'idle') return { ok: false, reason: 'not_started', message: '아직 수업이 시작되지 않았어요. 수업이 시작되면 교수님 화면의 QR 코드로 들어와 주세요.' };
  if (status !== 'live') return { ok: false, reason: 'ended', message: '끝난 수업이에요. 수업 중에 입장한 기기에서만 복습노트를 볼 수 있어요.' };
  const given = String(pass || '').toUpperCase();
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(String(livePass(lecture) || '')).digest();
  if (!given || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'old_pass', message: '지난 수업의 QR이거나 주소가 올바르지 않아요. 교수님 화면에 떠 있는 이번 수업의 QR 코드를 찍거나 입장 코드를 넣어 주세요.' };
  }
  return { ok: true };
}

function sessionAction(lecture, action, payload = {}) {
  const s = lecture.session;
  if (action === 'start') {
    // 이미 수업 중인데 다시 누른 경우에는 입장권을 바꾸지 않는다
    let pass = s.status === 'live' && lecture.pass ? lecture.pass : null;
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
        // 수업 도중에 강의자료만 바꾼 것이면 같은 수업이므로 입장권을 이어 쓴다 (학생이 QR 을 다시 찍지 않아도 된다)
        if (!pass && other.pass) pass = other.pass;
        cancelSimulation(other.code);
        other.session.status = 'ended';
        other.session.endedAt = now();
        recordProgress(other);
        presence.delete(other.code);
      }
      course.activeCode = lecture.code;
    }
    lecture.pass = pass ? { code: pass.code, at: pass.at } : { code: newPass(), at: now() };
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
    lecture.pass = null;
    store.resetClassroom(lecture);
  } else {
    return { ok: false, message: '알 수 없는 동작이에요.' };
  }
  store.save();
  return { ok: true };
}

// ───────────────────────── 객관식 문제 ─────────────────────────
// 교수가 수업 중에 객관식 문제를 내면 학생 화면에 바로 뜨고, 학생은 보기 하나를 고른다.
// 교수 화면에는 보기별 인원만 보인다. 누가 무엇을 골랐는지는 어디에도 내려 주지 않는다.

const QUIZ_KEEP = 30; // 한 강의자료에 보관하는 문제 수
const QUIZ_TEXT_MAX = 200;
const QUIZ_OPTION_MAX = 80;
const QUIZ_SECONDS = [0, 30, 60, 120, 180, 300]; // 제한 시간 (0 = 없음)

const quizzesOf = (lecture) => lecture.quizzes || (lecture.quizzes = []);
const oneLine = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

/** 제한 시간이 지났거나 수업이 끝난 문제는 읽을 때 마감한다 */
function settleQuizzes(lecture) {
  let changed = false;
  for (const quiz of quizzesOf(lecture)) {
    if (quiz.status !== 'open') continue;
    const timeUp = quiz.endsAt && now() >= quiz.endsAt;
    if (timeUp || lecture.session.status !== 'live') {
      quiz.status = 'closed';
      quiz.closedAt = timeUp ? quiz.endsAt : now();
      changed = true;
    }
  }
  if (changed) store.save();
}

function createQuiz(lecture, raw = {}) {
  if (lecture.session.status !== 'live') return { ok: false, message: '수업 중에만 문제를 낼 수 있어요. 먼저 수업을 시작해 주세요.' };
  const text = oneLine(raw.text, QUIZ_TEXT_MAX);
  if (text.length < 2) return { ok: false, message: '문제를 적어 주세요.' };
  const given = Array.isArray(raw.options) ? raw.options.map((o) => oneLine(o, QUIZ_OPTION_MAX)) : [];
  // 빈 보기는 빼고, 정답 번호는 빼고 난 뒤의 자리로 옮긴다
  let correct = Number.isInteger(raw.correct) && given[raw.correct] ? given.slice(0, raw.correct).filter(Boolean).length : null;
  const options = given.filter(Boolean);
  if (options.length < 2) return { ok: false, message: '보기를 2개 이상 적어 주세요.' };
  if (options.length > 5) return { ok: false, message: '보기는 5개까지 넣을 수 있어요.' };
  if (new Set(options).size !== options.length) return { ok: false, message: '같은 보기가 두 번 들어 있어요.' };
  if (correct != null && !(correct >= 0 && correct < options.length)) correct = null;
  const seconds = QUIZ_SECONDS.includes(Number(raw.seconds)) ? Number(raw.seconds) : 0;
  const check = checkText(text + ' ' + options.join(' '));
  if (!check.ok && (check.reason === 'inappropriate' || check.reason === 'spam')) return { ok: false, message: check.message };

  settleQuizzes(lecture);
  const list = quizzesOf(lecture);
  for (const other of list) {
    if (other.status === 'open') { // 한 번에 한 문제만 받는다
      other.status = 'closed';
      other.closedAt = now();
    }
  }
  const quiz = {
    id: 'z' + ++lecture.seq,
    text,
    options,
    correct, // 정답 보기의 번호(0부터). 설문처럼 정답이 없으면 null
    seconds,
    status: 'open',
    createdAt: now(),
    endsAt: seconds ? now() + seconds * 1000 : null,
    closedAt: null,
    revealed: false, // 정답을 학생에게 공개했는지
    answers: {}, // 학생 내부 번호 → 고른 보기 번호
  };
  list.push(quiz);
  if (list.length > QUIZ_KEEP) list.splice(0, list.length - QUIZ_KEEP);
  simulateQuizAnswers(lecture, quiz);
  store.save();
  return { ok: true, quiz };
}

/** 시연용 가상 학생이 들어와 있으면 몇 초에 걸쳐 답하게 한다 (정답이 있으면 정답 쪽이 조금 더 많다) */
function simulateQuizAnswers(lecture, quiz) {
  const sims = Object.values(lecture.students).filter((s) => s.simulated);
  sims.forEach((student, i) => {
    const timer = setTimeout(() => {
      if (!quizzesOf(lecture).includes(quiz) || quiz.status !== 'open' || !lecture.students[student.id]) return;
      const lean = quiz.correct != null && Math.random() < 0.55;
      quiz.answers[student.id] = lean ? quiz.correct : Math.floor(Math.random() * quiz.options.length);
      store.save();
    }, 700 + i * 220 + Math.floor(Math.random() * 900));
    if (timer.unref) timer.unref();
  });
}

function quizAction(lecture, id, action) {
  settleQuizzes(lecture);
  const list = quizzesOf(lecture);
  const quiz = list.find((q) => q.id === id);
  if (!quiz) return { ok: false, status: 404, message: '문제를 찾을 수 없어요.' };
  if (action === 'close') {
    if (quiz.status === 'open') {
      quiz.status = 'closed';
      quiz.closedAt = now();
    }
  } else if (action === 'reveal') {
    if (quiz.correct == null) return { ok: false, status: 400, message: '정답을 정하지 않은 문제예요.' };
    if (quiz.status === 'open') { // 정답을 공개하면 더 받지 않는다
      quiz.status = 'closed';
      quiz.closedAt = now();
    }
    quiz.revealed = true;
  } else if (action === 'delete') {
    list.splice(list.indexOf(quiz), 1);
  } else {
    return { ok: false, status: 400, message: '알 수 없는 동작이에요.' };
  }
  store.save();
  return { ok: true, quiz };
}

function answerQuiz(lecture, student, id, rawChoice) {
  settleQuizzes(lecture);
  const quiz = quizzesOf(lecture).find((q) => q.id === id);
  if (!quiz) return { ok: false, status: 404, message: '문제를 찾을 수 없어요.' };
  if (quiz.status !== 'open') return { ok: false, status: 409, message: '마감된 문제예요.' };
  const choice = Number(rawChoice);
  if (!Number.isInteger(choice) || choice < 0 || choice >= quiz.options.length) return { ok: false, status: 400, message: '보기를 골라 주세요.' };
  quiz.answers[student.id] = choice; // 마감 전에는 바꿀 수 있다
  store.save();
  return { ok: true };
}

const quizCounts = (quiz) => quiz.options.map((_, i) => Object.values(quiz.answers).filter((v) => v === i).length);

/** 교수 화면: 보기별 인원. 누가 골랐는지는 넣지 않는다. */
function professorQuiz(quiz) {
  return {
    id: quiz.id, text: quiz.text, options: quiz.options, correct: quiz.correct, seconds: quiz.seconds,
    status: quiz.status, createdAt: quiz.createdAt, endsAt: quiz.endsAt, closedAt: quiz.closedAt, revealed: quiz.revealed,
    counts: quizCounts(quiz), answered: Object.keys(quiz.answers).length,
  };
}

/**
 * 학생 화면에 보여 줄 문제 하나: 받고 있는 문제, 없으면 이번 수업에서 가장 최근에 마감된 문제(결과).
 * 받는 중에는 보기별 인원과 정답을 주지 않는다(다른 학생을 따라 고르지 않게). 정답은 교수가 공개한 뒤에만 준다.
 */
function studentQuiz(lecture, student) {
  if (lecture.session.status !== 'live') return null;
  const list = quizzesOf(lecture).filter((q) => q.createdAt >= (lecture.session.startedAt || 0));
  const quiz = list.find((q) => q.status === 'open') || list[list.length - 1];
  if (!quiz) return null;
  const mine = quiz.answers[student.id];
  const out = { id: quiz.id, text: quiz.text, options: quiz.options, status: quiz.status, endsAt: quiz.endsAt, mine: mine == null ? null : mine, answered: Object.keys(quiz.answers).length };
  if (quiz.status === 'closed') {
    out.counts = quizCounts(quiz);
    out.correct = quiz.revealed ? quiz.correct : null;
    out.closedFor = Math.max(0, now() - (quiz.closedAt || now())); // 마감된 지 몇 ms (학생 화면이 3분 뒤 결과를 접어 둔다)
  }
  return out;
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

/** 이 강의(과목·분반)에서 지금 수업 중인 자료의 입장권. 수업 중이 아니면 null */
function coursePass(course) {
  return livePass(store.lecturesOf(course.code).find((l) => l.session.status === 'live'));
}

function courseSummary(course) {
  return {
    code: course.code,
    courseName: course.courseName,
    section: course.section || '',
    sample: Boolean(course.sample),
    activeCode: course.activeCode || null,
    pass: coursePass(course), // 교수 화면 전용: 수업 중일 때의 입장 코드
    files: store.lecturesOf(course.code).map(lectureSummary),
  };
}

/**
 * 학생이 입장 코드로 들어왔을 때 보여 줄 강의자료를 고른다.
 * 강의 코드: 수업 중인 자료 → 마지막으로 수업한 자료 → 가장 최근에 올린 자료
 * 강의자료 코드: 그 자료 (같은 강의에서 다른 자료가 수업 중이면 그 자료)
 */
function enter(code, deviceId) {
  const found = (lecture, usedPass) => ({ ok: true, lectureCode: lecture.code, courseCode: lecture.courseCode || lecture.code, usedPass: Boolean(usedPass) });
  const lecture = store.getLecture(code);
  if (lecture) return found(store.getLecture(followCode(lecture)) || lecture);
  const course = store.getCourse(code);
  if (!course) {
    // 수업 입장권(QR 에 든 코드). 수업이 끝난 뒤에도 그 수업의 자료를 가리킨다: 입장했던 기기는 복습노트를 보러 다시 들어올 수 있다.
    // (처음 들어오는 기기는 입장할 때 다시 확인해서, 지금 수업 중인 입장권이 아니면 거절한다)
    // 수업 도중에 자료를 바꾸면 두 자료가 같은 입장권을 쓴다: 수업 중인 자료, 없으면 가장 늦게 끝난 자료를 고른다
    const same = store.listLectures().filter((l) => l.pass && l.pass.code === String(code).toUpperCase());
    const byPass = same.find((l) => l.session.status === 'live') || same.sort((x, y) => (y.session.endedAt || 0) - (x.session.endedAt || 0))[0];
    if (byPass) return found(byPass, true);
    return { ok: false, status: 404, message: '수업을 찾을 수 없어요. 지난 수업의 QR이라면 교수님 화면에 떠 있는 이번 수업의 QR 코드를 찍어 주세요.' };
  }
  const files = store.lecturesOf(course.code);
  if (!files.length) return { ok: false, status: 404, message: '이 강의에는 아직 강의자료가 없어요. 교수님이 자료를 올리면 입장할 수 있어요.' };
  const live = files.find((l) => l.session.status === 'live');
  let picked = live || store.getLecture(course.activeCode) || files[files.length - 1];
  // 수업 중이 아닐 때: 이 기기가 그 자료에 입장한 적이 없으면, 입장했던 자료 가운데 가장 최근 것으로 보낸다 (복습노트를 볼 수 있게)
  if (!live && deviceId && !hasIdentity(findStudent(picked, deviceId))) {
    const mine = files.filter((l) => hasIdentity(findStudent(l, deviceId))).sort((x, y) => (y.session.endedAt || 0) - (x.session.endedAt || 0))[0];
    if (mine) picked = mine;
  }
  return found(picked);
}

/**
 * 이 학생이 입장했던 강의(과목·분반)를 최근 순으로. 첫 화면의 "최근 들어간 수업"에 쓴다.
 * 학생을 가리는 값(계정 또는 기기)으로 찾으므로 다른 계정의 것은 나오지 않는다. 수업 입장 코드(pass)는 넣지 않는다.
 */
function recentFor(deviceId, limit = 4) {
  if (!deviceId) return [];
  const byCourse = new Map();
  for (const lecture of store.listLectures()) {
    const student = findStudent(lecture, deviceId);
    if (!student || student.simulated || !hasIdentity(student)) continue;
    if (lecture.trial) continue; // 체험모드의 수업은 "최근 들어간 수업"에 넣지 않는다
    const code = lecture.courseCode || lecture.code;
    const at = Math.max(student.joinedAt || 0, student.lastAskAt || 0);
    const before = byCourse.get(code);
    if (!before || at > before.at) {
      byCourse.set(code, { at, code, courseName: lecture.courseName, section: lecture.section || '', week: lecture.week || null, title: lecture.title });
    }
  }
  return [...byCourse.values()].sort((x, y) => y.at - x.at).slice(0, limit).map(({ at, ...rest }) => rest);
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

const publicAnswer = (a) => (a ? { text: a.text, sources: a.sources || [], engine: a.engine, scope: a.scope || null } : null);
// AI 답변과 따로 붙인 교수 답변
/**
 * 교수가 질문에 붙이는 "수업태도 불량" 표시와 메모. 교수 화면과 관리자 화면에만 보이고 학생에게는 내려가지 않는다.
 * 교수는 닉네임만 알기 때문에, 누구인지는 관리자가 사유를 적는 작성자 확인으로 본다.
 */
function flagCluster(lecture, clusterId, { on, note } = {}) {
  const cluster = lecture.clusters.find((c) => c.id === clusterId);
  if (!cluster) return { ok: false, message: '질문을 찾을 수 없어요.' };
  if (on === false) delete cluster.flag;
  else {
    const text = String(note || '').replace(/\s+/g, ' ').trim();
    if (text.length > 200) return { ok: false, message: '메모는 200자 이내로 적어 주세요.' };
    cluster.flag = { at: cluster.flag ? cluster.flag.at : now(), note: text };
  }
  store.save();
  return { ok: true };
}
const publicFlag = (cluster) => (cluster.flag ? { at: cluster.flag.at, note: cluster.flag.note || '' } : null);

const publicProfessor = (cluster) => (cluster.professor ? { text: cluster.professor.text, at: cluster.professor.at } : null);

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
    professor: publicProfessor(cluster),
    joined: studentId ? cluster.members.some((m) => m.studentId === studentId) : false,
    feedback: (studentId && cluster.feedback[studentId]) || null,
  };
}

function studentState(lecture, student, deviceId = student && student.deviceId) {
  const ok = admitted(lecture, student);
  settleQuizzes(lecture);
  return {
    now: now(), // 문제의 남은 시간을 맞추는 데 쓴다 (기기 시계가 달라도 되게)
    quiz: ok ? studentQuiz(lecture, student) : null,
    lecture: lectureMeta(lecture),
    session: lecture.session,
    joined: presentCount(lecture),
    me: ok ? { id: student.id, nickname: student.nickname } : null,
    // 질문 목록은 입장한 학생에게만 준다 (주소만 아는 사람이 입장하지 않고 읽지 못하게)
    clusters: ok ? lecture.clusters.map((c) => studentCluster(c, student.id)) : [],
    thread: ok ? student.thread : [],
    // 전에 입장했던 기기인데 새 수업이 시작된 경우: 이번 수업의 QR 을 다시 찍어야 한다
    needPass: hasIdentity(student) && !ok,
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
  let savedEstimated = false; // 절약 토큰에 모의 엔진의 추정치가 섞여 있음
  for (const c of lecture.clusters) {
    const n = c.members.length;
    questionEvents += n;
    tokensSaved += (n - 1) * (c.aiTokens || 0);
    if (n > 1 && c.answer && c.answer.tokens && c.answer.tokens.estimated) savedEstimated = true;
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
  const { aiCalls, tokensUsed, blocked, mockCalls, tokensEstimated } = usageSplit(lecture);
  const tokensReal = tokensUsed - tokensEstimated;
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
    estimated: tokensEstimated > 0, // true 면 tokensUsed 에 모의 엔진의 추정 토큰이 섞여 있음
    mockCalls, // Claude 를 부르지 못해 모의 엔진이 대신 답한 횟수 (aiCalls 에 포함)
    tokensEstimated, // 그 호출들의 추정 토큰 (실제로 쓴 것이 아님)
    tokensReal, // Claude 가 실제로 쓴 토큰
    avgRealPerQuestion: questionEvents ? Math.round(tokensReal / questionEvents) : 0,
    savedEstimated,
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
    offSlide: Boolean(cluster.offSlide), // 강의자료에 없는 질문 (AI 가 일반 지식으로 답함)
    flag: publicFlag(cluster), // 교수의 "수업태도 불량" 표시 (교수용 응답에만)
    createdAt: cluster.createdAt,
    answer: publicAnswer(cluster.answer),
    detail: publicAnswer(cluster.detail),
    professor: publicProfessor(cluster),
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
  const pass = livePass(lecture); // 교수 화면 전용: 이번 수업의 QR·입장 코드 (수업 중일 때만)
  settleQuizzes(lecture);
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
    pass,
    now: now(),
    quizzes: quizzesOf(lecture).map(professorQuiz),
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

// ── 복습 자료: 질문 묶음마다 붙는 용어 풀이·예시·확인 질문 ──
// 학생마다가 아니라 질문 묶음마다 한 번 만들어 묶음에 저장하고, 그 묶음에 참여한 모든 학생의 복습노트가 같이 쓴다.

const STUDY_BATCH = 8; // 한 번의 AI 호출에 넣는 질문 묶음 수
const STUDY_BATCHES_PER_RUN = 2; // 한 번에 돌리는 호출 수 (남은 묶음은 다음에 이어서 만든다)
const STUDY_RETRY_MS = 5 * 60 * 1000; // 호출이 실패하면 이만큼 지난 뒤에 다시 시도한다
const studyJobs = new Map(); // 강의자료 코드 → 만들고 있는 작업 (요청이 겹쳐도 한 번만 만든다)
const studyRetryAt = new Map();

const studyKey = (cluster) => String(cluster.answer.at) + (cluster.detail ? ':' + cluster.detail.at : '');
const studySources = (cluster) => (cluster.answer.sources && cluster.answer.sources.length ? cluster.answer.sources : [cluster.slideNo]);
const firstSentence = (text) => (String(text || '').match(/^[\s\S]*?[.!?。](?=\s|$)/) || [String(text || '')])[0].trim();

/** AI 없이 강의자료에서 뽑는 복습 자료: 슬라이드 제목·항목은 용어로, 비유·예시 메모와 코드는 예시로 */
function ruleStudy(lecture, cluster) {
  const slides = studySources(cluster).map((no) => lecture.slides.find((s) => s.no === no)).filter(Boolean).slice(0, 2);
  const terms = [];
  const examples = [];
  const addTerm = (term, meaning) => {
    term = String(term || '').trim();
    meaning = String(meaning || '').trim();
    if (!term || !meaning || term === meaning || terms.length >= 3 || terms.some((t) => t.term === term)) return;
    terms.push({ term: term.slice(0, 40), meaning: meaning.slice(0, 240) });
  };
  for (const s of slides) {
    if (!/^\d{1,3}$/.test(s.title)) addTerm(s.title, firstSentence(s.text) || (s.bullets && s.bullets[0]));
    for (const b of s.bullets || []) {
      const m = b.match(/^([^:]{2,24}?)\s*:\s+(.{2,})$/); // "k번째 노드 접근: O(n)" 같은 항목 (코드 줄은 용어로 보지 않는다)
      if (m && !/[;(){}=<>]/.test(m[1])) addTerm(m[1], m[2]);
    }
    if (s.note && examples.length < 2) examples.push(s.note.slice(0, 320));
    if (s.code && examples.length < 2) examples.push('코드: ' + s.code.replace(/\s*\n\s*/g, '  ').slice(0, 200));
    if (!s.note && examples.length < 2) {
      const found = String(s.text || '').split(/(?<=[.!?])\s+/).find((x) => /예를 들|예시|예\)|비유|가령/.test(x));
      if (found) examples.push(found.trim().slice(0, 320));
    }
  }
  const first = slides[0];
  const check = first ? `p.${first.no} "${first.title}"의 내용을 자료를 보지 않고 한 문장으로 설명해 보세요.` : '';
  return terms.length || examples.length ? { terms, examples, check, by: 'rule' } : null;
}

/** 복습노트에 넣을 복습 자료. AI 가 만든 것이 있으면 그것을, 없으면 강의자료에서 뽑은 것을 쓴다. */
function studyOf(lecture, cluster) {
  if (cluster.status !== 'answered' || !cluster.answer) return null;
  const s = cluster.study;
  if (s && s.key === studyKey(cluster) && !s.none) return { terms: s.terms, examples: s.examples, check: s.check, by: 'claude' };
  return ruleStudy(lecture, cluster);
}

/**
 * 수업이 끝난 뒤, 아직 복습 자료가 없는 질문 묶음을 모아 AI 로 한 번에 만든다.
 * 같은 강의자료에 요청이 겹치면 먼저 시작한 작업을 같이 기다린다.
 */
async function ensureStudy(lecture) {
  if (lecture.session.status !== 'ended' || ai.engineInfo().engine !== 'claude') return;
  const todo = () => lecture.clusters
    .filter((c) => c.status === 'answered' && c.answer && (!c.study || c.study.key !== studyKey(c)))
    .sort((a, b) => b.members.length - a.members.length);
  if (!todo().length || now() < (studyRetryAt.get(lecture.code) || 0)) return;
  let job = studyJobs.get(lecture.code);
  if (!job) {
    job = (async () => {
      for (let run = 0; run < STUDY_BATCHES_PER_RUN; run++) {
        const batch = todo().slice(0, STUDY_BATCH);
        if (!batch.length) break;
        const keys = batch.map(studyKey);
        const made = await ai.generateStudy({
          lecture,
          items: batch.map((c) => ({ question: c.question, answer: c.answer.text, sources: studySources(c) })),
        });
        if (!made) {
          studyRetryAt.set(lecture.code, now() + STUDY_RETRY_MS);
          break;
        }
        recordAiCall(lecture, made, 'study');
        batch.forEach((c, i) => {
          if (!lecture.clusters.includes(c) || !c.answer || studyKey(c) !== keys[i]) return; // 그 사이에 답이 바뀌었으면 다음에 다시 만든다
          const s = made.studies[i];
          // 모델이 이 질문을 빼먹었으면 없다고 적어 둔다 (같은 질문으로 호출을 되풀이하지 않게). 화면에는 강의자료에서 뽑은 것이 나간다.
          c.study = s ? { key: keys[i], terms: s.terms, examples: s.examples, check: s.check } : { key: keys[i], none: true };
        });
        store.save();
      }
    })().catch((err) => {
      console.warn('[복습 자료] 만들지 못했어요: ' + (err && err.message));
      studyRetryAt.set(lecture.code, now() + STUDY_RETRY_MS);
    }).finally(() => studyJobs.delete(lecture.code));
    studyJobs.set(lecture.code, job);
  }
  await job;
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
        if (it.professor) lines.push(`   교수님 답변: ${it.professor}`);
        if (it.sources.length) lines.push(`   근거: ${it.sources.map((p) => 'p.' + p).join(', ')}`);
        if (it.study) {
          it.study.terms.forEach((t) => lines.push(`   용어 · ${t.term}: ${t.meaning}`));
          it.study.examples.forEach((x) => lines.push(`   예시 · ${x}`));
          if (it.study.check) lines.push(`   스스로 확인 · ${it.study.check}`);
        }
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
  // 복습 안내문(학생마다)과 복습 자료(질문 묶음마다)는 서로 기다리지 않게 같이 시작한다
  const studyReady = ensureStudy(lecture).catch(() => {});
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
      professor: cluster.professor ? cluster.professor.text : null, // AI 답변과 따로 붙인 교수 답변
      detail: cluster.detail && (fb === 'confused' || fb === 'still') ? cluster.detail.text : null,
      sources: cluster.answer ? cluster.answer.sources || [] : [],
      feedback: fb,
      study: null, // 아래에서 채운다 (AI 가 만드는 동안 기다려야 해서)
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
  await studyReady;
  for (const item of [...note.asked, ...note.joined, ...note.classTop]) item.study = studyOf(lecture, byId.get(item.clusterId));
  note.studyBy = [...note.asked, ...note.joined, ...note.classTop].some((i) => i.study && i.study.by === 'claude') ? 'claude' : 'rule';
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
function createLectureFromPages(course, { week, title, professor, source, pages, force }) {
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
  // 글을 거의 뽑지 못한 PDF(스캔본 등)는 분석 실패로 알린다. 교수가 "그래도 등록"을 고르면(force) 글 없이 등록한다:
  // 발표 화면에는 PDF 가 그대로 보이고, 질문은 강의자료에 없는 질문으로 처리된다.
  if (totalChars < 20 && !(force === true && source === 'pdf')) {
    return {
      ok: false,
      reason: source === 'pdf' ? 'no_text' : undefined,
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

/** 자료 이름이 같은지 견줄 때 쓰는 값: 주차 + 띄어쓰기를 뺀 제목 */
const fileKey = (lecture) => (lecture.week || '') + '|' + String(lecture.title || '').replace(/\s+/g, '').toLowerCase();

/**
 * 다른 분반의 강의자료를 이 분반으로 복사한다. 슬라이드 글·주차·제목·PDF 만 가져오고,
 * 질문·학생·입장 코드·통계는 가져오지 않는다 (새 자료는 수업 전 상태로 시작한다).
 * 이 분반에 주차와 제목이 같은 자료가 이미 있으면 건너뛴다.
 */
function copyLectures(target, sources) {
  const have = new Set(store.lecturesOf(target.code).map(fileKey));
  const made = [];
  const skipped = [];
  const base = now();
  sources.forEach((src, i) => {
    if (have.has(fileKey(src))) return skipped.push(src.title);
    const lecture = store.createLecture({
      courseCode: target.code,
      courseName: target.courseName,
      section: target.section || '',
      week: src.week || null,
      title: src.title,
      professor: src.professor || '',
      source: src.source,
      aliases: JSON.parse(JSON.stringify(src.aliases || [])),
      slides: JSON.parse(JSON.stringify(src.slides || [])),
      hasPdf: false,
      sortAt: base + i, // 원래 분반에서의 순서대로
    });
    if (src.hasPdf) {
      try {
        store.savePdf(lecture, fs.readFileSync(store.pdfPath(src.code)));
      } catch {
        // PDF 원본을 읽지 못하면 글만 복사된 자료로 둔다
      }
    }
    have.add(fileKey(lecture));
    made.push(lecture);
    return null;
  });
  return { made, skipped };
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
/**
 * 강의 관리 화면의 "편집": 올린 자료의 주차를 정하고, 같은 주차 안에서 순서를 위·아래로 옮긴다.
 *   week: 1~30 의 숫자. 비우면(null, '') 주차 미지정.   move: 'up' | 'down'
 */
function updateMeta(lecture, { week, move, before } = {}) {
  if (week !== undefined) {
    if (week === null || week === '' || Number(week) === 0) lecture.week = null;
    else {
      const n = Number(week);
      if (!Number.isInteger(n) || n < 1 || n > 30) return { ok: false, message: '주차는 1~30 사이의 숫자로 적어 주세요. 비우면 주차 미지정이 돼요.' };
      lecture.week = n;
    }
  }
  if (move !== undefined) {
    if (move !== 'up' && move !== 'down') return { ok: false, message: '옮길 방향을 알 수 없어요.' };
    const weekOf = (l) => (Number(l.week) > 0 ? Number(l.week) : null);
    const group = store.lecturesOf(lecture.courseCode).filter((l) => weekOf(l) === weekOf(lecture));
    const i = group.indexOf(lecture);
    const j = move === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= group.length) return { ok: false, message: move === 'up' ? '이 주차의 맨 위 자료예요.' : '이 주차의 맨 아래 자료예요.' };
    // 같은 주차 자료들의 자리를 다시 매긴 뒤 둘을 맞바꾼다 (다른 주차 자료의 순서는 건드리지 않는다)
    const slots = group.map((l) => (Number.isFinite(l.sortAt) ? l.sortAt : l.createdAt || 0)).sort((a, b) => a - b).map((v, k, all) => (k && v <= all[k - 1] ? (all[k] = all[k - 1] + 1) : v));
    [group[i], group[j]] = [group[j], group[i]];
    group.forEach((l, k) => { l.sortAt = slots[k]; });
  }
  // 끌어다 놓기: (바뀐) 주차 안에서 before 자료의 바로 앞에 둔다. before 가 null 이면 그 주차의 맨 끝.
  if (before !== undefined) {
    const weekOf = (l) => (Number(l.week) > 0 ? Number(l.week) : null);
    const group = store.lecturesOf(lecture.courseCode).filter((l) => weekOf(l) === weekOf(lecture));
    const slots = group.map((l) => (Number.isFinite(l.sortAt) ? l.sortAt : l.createdAt || 0)).sort((a, b) => a - b).map((v, k, all) => (k && v <= all[k - 1] ? (all[k] = all[k - 1] + 1) : v));
    const others = group.filter((l) => l !== lecture);
    let at = others.length;
    if (before !== null && before !== '') {
      at = others.findIndex((l) => l.code === String(before).toUpperCase());
      if (at < 0) return { ok: false, message: '놓을 자리를 찾지 못했어요. 화면을 새로 고친 뒤 다시 해 주세요.' };
    }
    others.splice(at, 0, lecture);
    others.forEach((l, k) => { l.sortAt = slots[k]; });
  }
  store.save();
  return { ok: true };
}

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
        : '이미 질문이 달린 자료는 슬라이드를 추가하거나 지울 수 없어요. 글만 고쳐 주세요.',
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
    return { ok: false, message: '가상 학생이 이미 참여했어요.' };
  }
  const scenario = lecture.source === 'sample' ? sampleScenario : genericScenario(lecture); // 샘플 데이터로 만든 자료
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
        flag: publicFlag(c), // 교수가 붙인 "수업태도 불량" 표시와 메모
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
  flagCluster,
  sessionAction,
  studentState,
  dashboard,
  buildNote,
  lectureMeta,
  recentFor,
  lectureSummary,
  courseSummary,
  enter,
  checkPass,
  livePass,
  createQuiz,
  quizAction,
  answerQuiz,
  admitted,
  carriedPass,
  coursePass,
  createLectureFromPages,
  repairNumericTitles,
  slideEditInfo,
  updateSlides,
  updateMeta,
  copyLectures,
  analyzeSlides,
  simulate,
};
