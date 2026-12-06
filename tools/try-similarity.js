'use strict';
/**
 * 유사도·검색 튜닝용 도구.
 *   node tools/try-similarity.js                → 샘플 시나리오 질문들로 점검
 *   node tools/try-similarity.js "질문1" "질문2" → 두 질문의 유사도와 검색 결과 확인
 */
const { sampleLecture, sampleScenario } = require('../lib/sample');
const { analyze, buildAliasMap, buildIndex, search, similarity, tokenize } = require('../lib/text');

const aliasMap = buildAliasMap(sampleLecture.aliases);
const index = buildIndex(sampleLecture.slides, aliasMap);

function show(question) {
  const q = analyze(question, aliasMap, index);
  const hits = search(index, q.feats, 3, q.intent);
  const hitText = hits.map((h) => `p.${h.no}(${h.score.toFixed(2)}, cov ${h.coverage.toFixed(2)}, w${h.wordHits})`).join('  ');
  console.log(`Q: ${question}\n   의도=${q.intent}  단어=[${tokenize(question, aliasMap).join(', ')}]\n   검색: ${hitText || '(없음)'}`);
  return q;
}

const args = process.argv.slice(2);
if (args.length >= 2) {
  const a = show(args[0]);
  const b = show(args[1]);
  console.log(`\n유사도 = ${similarity(a, b, index).toFixed(3)}`);
} else {
  const all = [];
  for (const g of sampleScenario.groups) {
    console.log(`\n=== 묶음: ${g.key} ===`);
    const analyzed = g.asks.map((t) => ({ t, q: show(t), g: g.key }));
    for (let i = 1; i < analyzed.length; i++) {
      console.log(`   → 첫 질문과의 유사도: ${similarity(analyzed[0].q, analyzed[i].q, index).toFixed(3)}  (${analyzed[i].t})`);
    }
    all.push(...analyzed);
  }
  console.log('\n=== 서로 다른 묶음 사이의 최대 유사도 (낮아야 정상) ===');
  let worst = { s: 0 };
  for (const x of all) {
    for (const y of all) {
      if (x.g >= y.g) continue;
      const s = similarity(x.q, y.q, index);
      if (s > worst.s) worst = { s, x: x.t, y: y.t };
    }
  }
  console.log(`   ${worst.s.toFixed(3)}  "${worst.x}"  vs  "${worst.y}"`);
}
