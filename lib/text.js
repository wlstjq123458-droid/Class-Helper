'use strict';
/**
 * 한국어 텍스트 처리 (데모용 간이 구현)
 *
 * 질문과 슬라이드 글을 "특징(feature)"으로 바꾼 뒤
 *   1) 질문 ↔ 슬라이드 검색 (BM25)
 *   2) 질문 ↔ 질문 유사도 (코사인)
 * 를 계산합니다. 특징은 [조사·어미를 떼어 낸 단어] + [한글 2글자 조각] 입니다.
 *
 * 외부 모델을 쓰지 않으므로 토큰이 전혀 들지 않습니다.
 * 실제 서비스에서는 features()/similarity() 자리를 임베딩 API(교내 LLM 등)로 바꾸면 됩니다.
 */

// 단어 끝에서 떼어 낼 조사·어미 (긴 것부터 검사)
const SUFFIXES = [
  // 조사
  '에서는', '에서도', '으로는', '으로도', '에게서', '한테서', '이라는', '이라고', '이랑은',
  '에서', '에게', '한테', '으로', '부터', '까지', '처럼', '보다', '이랑', '이나', '에는', '에도',
  '와는', '과는', '이란', '라는', '라고', '마다', '밖에', '에선', '로는', '로도',
  '들이', '들은', '들을', '들의', '들도',
  '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만', '랑', '란', '들',
  // 하다 · 되다 · 이다 계열 어미
  '하는지', '하나요', '한가요', '할까요', '합니다', '했나요', '했어요', '하는데', '하려면', '하면서',
  '해야', '하는', '하면', '해요', '해서', '하고', '하게', '하기', '한다', '했', '할', '한', '함', '해',
  '되는지', '되나요', '됩니다', '되는', '되면', '돼요', '된다', '됨', '된', '될',
  '인가요', '인지', '이에요', '예요', '이죠', '이다', '입니다', '일까요', '인데', '이면',
].sort((a, b) => b.length - a.length);
const SUFFIX_SET = new Set(SUFFIXES);

// 뜻을 구분하는 데 도움이 안 되는 말 (질문 의도는 detectIntent 에서 따로 봅니다)
const STOPWORDS = new Set(`
그 이 저 것 거 게 건 걸 수 때 중 등 및 좀 더 또 잘 안 못 꼭 다 막 딱
왜 뭐 뭘 뭔 어떻게 어떡해 무엇 무슨 어떤 어느 언제 어디 누가 얼마나
있 없 있어 없어 있나요 없나요 있어요 없어요 있는 없는 있어야 없으면 있으면 있다 없다 있습니다 없습니다 있을까요
하 되 같 같아 같아요 같은 하나요 되나요 할까요 인가요 건가요 뭔가요 뭐예요 뭐에요 뭐야 뭔지 무엇인가요 뭘까요 건지 거죠 거예요 걸까요
하는 되는 하면 되면 해야 해서 해요 돼요 합니다 됩니다 한다 된다 했어요 하나 하고
질문 궁금 궁금해요 궁금합니다 알려주세요 알려줘 알려 설명 설명해주세요 해주세요 주세요 부탁 부탁드려요
혹시 그냥 근데 그런데 그리고 그러면 그럼 만약 정확히 자세히 다시 한번 따로 직접적 정도
이해 모르겠어요 모르겠 모르겠습니다 헷갈려요 헷갈리 헷갈 어려워요 어렵 안돼요 안되나요
필요 이유 차이 차이점 비교 방법 경우 부분 내용 개념 의미 뜻 정의 교수님 수업 저희 제가 저는 나 내 우리
써요 쓰나요 쓰는 쓰 사용 이용 되는지 하는지 인지
오늘 내일 어제 이번 저번 지난 요즘 지금 아까 방금 이따 나중
`.split(/\s+/).filter(Boolean));

// 한 글자여도 뜻이 있는 전공 용어
const KEEP_SINGLE = new Set(['큐', '힙', '값', '키', '앞', '뒤', '끝', '덱', '칸']);

// 슬라이드에 없는 단어의 기본 중요도 (질문끼리 비교할 때 사용)
const UNKNOWN_IDF = 1.5;

/** 소문자화, 기호 제거, 영문/한글 경계 띄우기 */
function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9가-힣]+/g, ' ')
    .replace(/([a-z0-9])([가-힣])/g, '$1 $2')
    .replace(/([가-힣])([a-z0-9])/g, '$1 $2')
    .replace(/([할될일을른는])때/g, '$1 때') // "삭제할때" → "삭제할 때"
    .replace(/\s+/g, ' ')
    .trim();
}

/** 조사·어미를 최대 passes 번 떼어 낸다. 남는 글자가 2자 미만이면 떼지 않는다. */
function stem(word, passes = 2) {
  if (!/[가-힣]/.test(word)) return word;
  // "큐의", "값을"처럼 한 글자 용어에 조사가 붙은 경우
  if (KEEP_SINGLE.has(word[0]) && SUFFIX_SET.has(word.slice(1))) return word[0];
  let w = word;
  for (let pass = 0; pass < passes; pass++) {
    const suf = SUFFIXES.find((s) => w.length - s.length >= 2 && w.endsWith(s));
    if (!suf) break;
    w = w.slice(0, -suf.length);
  }
  return w;
}

/**
 * 같은 뜻으로 볼 단어 묶음 → Map(변형 → 대표어)
 * 예: [['head', '헤드'], ['prev', '이전']]  →  헤드→head, 이전→prev
 */
function buildAliasMap(groups) {
  const map = new Map();
  for (const group of groups || []) {
    const canon = normalize(group[0]);
    for (const variant of group) {
      const n = normalize(variant);
      if (!n || n.includes(' ')) continue; // 한 단어짜리만 지원
      map.set(n, canon);
      map.set(stem(n), canon);
    }
  }
  return map;
}

/**
 * 글 → 의미 있는 단어 목록
 * onToken(단어, 보여 줄 형태): 색인을 만들 때 화면 표시용 원래 형태를 함께 모으는 데 쓴다
 */
function tokenize(text, aliasMap, onToken) {
  const out = [];
  for (const raw of normalize(text).split(' ')) {
    if (!raw) continue;
    if (/^[0-9]+$/.test(raw)) continue; // 숫자만
    if (/^[a-z]$/.test(raw)) continue; // 영문 한 글자 (O(n) 의 o, n 등)
    if (SUFFIX_SET.has(raw)) continue; // "next에는" 에서 떨어져 나온 조사("에는") 등
    let w = raw;
    if (aliasMap && aliasMap.has(raw)) {
      w = aliasMap.get(raw);
    } else {
      w = stem(raw);
      if (SUFFIX_SET.has(w)) continue; // "에서만" → "에서" 처럼 조사만 남은 경우
      if (aliasMap && aliasMap.has(w)) w = aliasMap.get(w);
    }
    if (STOPWORDS.has(w) || STOPWORDS.has(raw)) continue;
    if (/^[가-힣]$/.test(w) && !KEEP_SINGLE.has(w)) continue;
    out.push(w);
    if (onToken) onToken(w, stem(raw, 1));
  }
  return out;
}

/**
 * 띄어쓰기가 강의자료와 달라도 같은 말로 보도록, 질문의 단어를 자료에 나온 형태에 맞춘다.
 *   붙이기: "데이터 프레임" → 자료에 "데이터프레임"이 있으면 그 단어를 더한다 (이어진 2~3단어)
 *   나누기: "연결리스트"   → 자료에 "연결", "리스트"가 따로 있으면 두 단어를 더한다
 * 자료에 나온 형태는 모두 남기고, 붙이거나 나눠서 설명된 "자료에 없는 조각"만 버린다.
 * (2글자 조각만으로는 슬라이드를 찾았다고 보지 않으므로, 이 단계가 없으면 띄어쓰기만 달라도 답을 못 찾는다)
 */
function alignTokens(tokens, index, aliasMap) {
  const canon = (w) => (aliasMap && aliasMap.get(w)) || w; // "헤드" → "head" 처럼 같은 뜻으로 묶어 둔 말
  const known = (w) => index.idf.has('w:' + w);
  const usable = (w) => known(canon(w)) && (w.length >= 2 || KEEP_SINGLE.has(w));
  /** 단어를 자료에 나온 말 2~3개로 나눈다. 못 나누면 null */
  const segment = (w, maxParts) => {
    let best = null;
    for (let k = 1; k < w.length; k++) {
      const left = w.slice(0, k);
      if (!usable(left)) continue;
      const right = w.slice(k);
      const rest = usable(right) ? [right] : maxParts > 2 ? segment(right, maxParts - 1) : null;
      if (!rest) continue;
      const parts = [left, ...rest];
      const shortest = Math.min(...parts.map((x) => x.length));
      // 덜 잘게, 조각이 고르게 나뉜 쪽을 고른다
      if (!best || parts.length < best.parts.length || (parts.length === best.parts.length && shortest > best.shortest)) best = { parts, shortest };
    }
    return best ? best.parts : null;
  };
  const out = [];
  const covered = new Array(tokens.length).fill(false); // 붙인 말에 들어간 단어
  for (let i = 0; i < tokens.length; i++) {
    for (let n = Math.min(3, tokens.length - i); n >= 2; n--) {
      const joined = tokens.slice(i, i + n).join('');
      if (!known(joined)) continue;
      out.push(joined);
      for (let k = i; k < i + n; k++) covered[k] = true;
      break;
    }
  }
  tokens.forEach((w, i) => {
    const parts = w.length >= 3 ? segment(w, 3) : null;
    if (known(w)) out.push(w);
    if (parts) out.push(...parts.map(canon));
    if (!known(w) && !parts && !covered[i]) out.push(w); // 자료에 없는 말은 그대로 둔다
  });
  return out;
}

/**
 * 글 → Map(특징 → 가중치). 'w:단어' 는 1, 'b:두글자' 는 0.5
 * index 를 주면(질문을 분석할 때) 단어를 그 강의자료에 나온 형태에 맞춘다.
 */
function features(text, aliasMap, onToken, index) {
  const feats = new Map();
  const add = (key, weight) => feats.set(key, (feats.get(key) || 0) + weight);
  let hangulRun = '';
  const tokens = tokenize(text, aliasMap, onToken);
  for (const w of tokens) hangulRun += /[가-힣]/.test(w) ? w : ' ';
  for (const w of index ? alignTokens(tokens, index, aliasMap) : tokens) add('w:' + w, 1);
  // 띄어쓰기 차이("연결리스트" vs "연결 리스트")를 흡수하기 위한 2글자 조각
  for (const run of hangulRun.split(' ')) {
    for (let i = 0; i + 1 < run.length; i++) add('b:' + run.slice(i, i + 2), 0.5);
  }
  return feats;
}

/** 질문 의도: 같은 단어를 써도 "왜"와 "어떻게"는 다른 질문으로 본다. */
function detectIntent(text) {
  const t = normalize(text);
  if (/차이|다른 ?점|다르|비교|장단점|vs|뭐가 더|어느 ?게 더|어떤 ?게 더/.test(t)) return 'diff';
  if (/어떻게 (돼|되|됩)|무슨 일|문제가? 생|안 ?하면|빼먹으면|없으면 어떻게|하지 않으면/.test(t)) return 'effect';
  if (/왜|이유|어째서|때문|까닭/.test(t)) return 'why';
  if (/어떻게|방법|어떤 식|하려면|순서|과정|절차|구현/.test(t)) return 'how';
  if (/언제|어느 때|어떤 경우|어떤 때|경우/.test(t)) return 'when';
  if (/뭐|무엇|뭔|무슨|뜻|의미|정의|이란|개념|설명/.test(t)) return 'what';
  return 'etc';
}

/** 질문 하나를 분석한 결과. index 를 주면 단어를 그 강의자료의 띄어쓰기에 맞춘다. */
function analyze(text, aliasMap, index) {
  return { feats: features(text, aliasMap, null, index), intent: detectIntent(text) };
}

/** 슬라이드 묶음 → 검색 색인 */
function buildIndex(slides, aliasMap) {
  const display = new Map(); // 색인 단어 → 슬라이드에 처음 나온 형태 (핵심어 표시용)
  const remember = (w, shown) => {
    if (!display.has(w)) display.set(w, shown);
  };
  const docs = slides.map((s) => {
    // 제목은 두 번 넣어 가중치를 높인다
    const body = [s.title, s.title, s.text, (s.bullets || []).join(' ')].filter(Boolean).join(' ');
    const feats = features(body, aliasMap, remember);
    let len = 0;
    for (const v of feats.values()) len += v;
    const title = String(s.title || '').trim();
    return {
      no: s.no,
      feats,
      len,
      titleWords: new Set(tokenize(title, aliasMap)),
      // 개념을 소개하는 슬라이드인가: "X란?", "X의 개념", "용어(English)" 꼴의 제목
      definitional: /(이란|란)[?？]*$/.test(title) || /개념|정의|소개/.test(title) || /^[^()]{2,24}\([A-Za-z][^()]{1,30}\)$/.test(title),
    };
  });
  const df = new Map();
  for (const d of docs) for (const f of d.feats.keys()) df.set(f, (df.get(f) || 0) + 1);
  const N = docs.length;
  const idf = new Map();
  for (const [f, n] of df) idf.set(f, Math.log(1 + (N - n + 0.5) / (n + 0.5)));
  const avgLen = docs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, N);
  return { docs, idf, avgLen, N, display };
}

/** 질문 특징으로 슬라이드 검색 (BM25). 점수 높은 순으로 최대 topK 개. intent 는 질문 의도(선택) */
function search(index, qFeats, topK = 3, intent = null) {
  const k1 = 1.2;
  const b = 0.6;
  let total = 0;
  for (const [f, w] of qFeats) total += w * (index.idf.get(f) ?? UNKNOWN_IDF);
  const qWords = [...qFeats.keys()].filter((f) => f.startsWith('w:')).map((f) => f.slice(2));
  const results = [];
  for (const d of index.docs) {
    let score = 0;
    let matched = 0;
    let wordHits = 0;
    for (const [f, w] of qFeats) {
      const tf = d.feats.get(f);
      if (!tf) continue;
      const idf = index.idf.get(f);
      const tfNorm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.len) / (index.avgLen || 1)));
      score += w * idf * tfNorm;
      matched += w * idf;
      if (f.startsWith('w:')) wordHits++;
    }
    if (score > 0) {
      // 질문의 단어들이 슬라이드 제목과 겹칠수록 "그 주제를 다루는 슬라이드"로 보고 점수를 올린다
      const shared = qWords.filter((w) => d.titleWords.has(w)).length;
      const union = new Set([...qWords, ...d.titleWords]).size;
      score *= 1 + (union ? shared / union : 0);
      // "X가 뭐예요?" 같은 질문은 "X란?" 처럼 개념을 소개하는 슬라이드가 더 알맞다
      if (intent === 'what' && d.definitional && shared > 0) score *= 1.6;
      // coverage: 질문에서 중요한 말 중 이 슬라이드에 실제로 나온 비율
      results.push({ no: d.no, score, coverage: total ? matched / total : 0, wordHits });
    }
  }
  results.sort((x, y) => y.score - x.score);
  return results.slice(0, topK);
}

/** 두 질문의 유사도 0~1. 의도가 다르면 깎는다. */
function similarity(a, b, index) {
  const idfOf = (f) => (index && index.idf.get(f)) ?? UNKNOWN_IDF;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [f, w] of a.feats) {
    const x = w * idfOf(f);
    na += x * x;
    const wb = b.feats.get(f);
    if (wb) dot += x * wb * idfOf(f);
  }
  for (const [f, w] of b.feats) {
    const y = w * idfOf(f);
    nb += y * y;
  }
  if (!na || !nb) return 0;
  let sim = dot / Math.sqrt(na * nb);
  if (a.intent !== 'etc' && b.intent !== 'etc' && a.intent !== b.intent) sim *= 0.6;
  return sim;
}

/** 슬라이드 하나의 대표 키워드 (업로드 직후 "분석 결과"로 보여 준다) */
function topKeywords(index, slideNo, n = 4) {
  const doc = index.docs.find((d) => d.no === slideNo);
  if (!doc) return [];
  return [...doc.feats.entries()]
    .filter(([f]) => f.startsWith('w:'))
    .map(([f, tf]) => ({ word: f.slice(2), score: tf * (index.idf.get(f) || 0) }))
    .filter((k) => k.word.length >= 2 || KEEP_SINGLE.has(k.word))
    .sort((x, y) => y.score - x.score)
    .slice(0, n)
    .map((k) => index.display.get(k.word) || k.word);
}

module.exports = {
  normalize,
  stem,
  tokenize,
  alignTokens,
  features,
  detectIntent,
  analyze,
  buildAliasMap,
  buildIndex,
  search,
  similarity,
  topKeywords,
};
