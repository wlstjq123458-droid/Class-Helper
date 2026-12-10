'use strict';
/**
 * 모델별 토큰 사용량 측정 도구
 *
 * 같은 수업(샘플 강의 "연결 리스트", 가상 학생 40명 · 질문 50건)을 모델만 바꿔 가며 한 번씩 진행하고,
 * 그 수업에서 Claude 가 실제로 쓴 토큰을 종류별(첫 답변 / 풀어 쓴 설명 / 복습 안내문)로 잰다.
 *
 *   node tools/measure-tokens.js                      무엇을 할지와 예상 비용만 보여 준다 (API 호출 없음)
 *   node tools/measure-tokens.js --run                실제로 잰다 (API 비용이 든다)
 *   node tools/measure-tokens.js --run claude-haiku-5-5 claude-sonnet-5-5   잴 모델을 고른다
 *
 * 동작: 모델마다 임시 데이터 폴더와 다른 포트로 서버를 따로 켜서 재고, 끝나면 지운다.
 * 지금 켜 둔 서버와 저장된 데이터는 건드리지 않는다. API 키는 .env 의 것을 서버가 그대로 읽는다.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DEFAULT_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
// 공개 가격표 (100만 토큰당 달러, 2026-11 확인). 비용은 어림값이고 토큰 수가 측정값이다.
const PRICE = { 'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5] };
const NOTE_STUDENTS = 3; // 복습 안내문은 학생마다 한 번씩 만들어진다. 몇 명만 재서 평균을 낸다.
const CLASS_SIZE = 40;
const SAMPLE = 'DS07';

const args = process.argv.slice(2);
const run = args.includes('--run');
const models = args.filter((a) => !a.startsWith('--'));
const targets = models.length ? models : DEFAULT_MODELS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (n) => Math.round(n).toLocaleString('ko-KR');

if (!run) {
  console.log('\n모델별 토큰 측정 (아직 아무것도 실행하지 않았어요)\n');
  console.log('  잴 모델   ' + targets.join(', '));
  console.log('  진행 내용 모델마다 샘플 수업 1회: 가상 학생 ' + CLASS_SIZE + '명이 질문 50건 → 수업 종료 → 학생 ' + NOTE_STUDENTS + '명의 복습 안내문');
  console.log('  API 호출  모델마다 약 ' + (7 + 2 + NOTE_STUDENTS) + '회 (첫 답변 약 7, 풀어 쓴 설명 약 2, 복습 안내문 ' + NOTE_STUDENTS + ')');
  let total = 0;
  for (const m of targets) {
    const p = PRICE[m];
    const cost = p ? (12000 * p[0] + 6000 * p[1]) / 1e6 : null; // 입력 1.2만 · 출력 0.6만 토큰쯤으로 어림
    if (cost != null) total += cost;
    console.log('  예상 비용 ' + m.padEnd(20) + (cost == null ? '가격 정보 없음' : '약 $' + cost.toFixed(3)));
  }
  console.log('  합계      약 $' + total.toFixed(2) + ' (환율 1,400원이면 약 ' + num(total * 1400) + '원)');
  console.log('\n실제로 재려면:  node tools/measure-tokens.js --run\n');
  process.exit(0);
}

async function measure(model, port) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-measure-'));
  const base = 'http://127.0.0.1:' + port;
  // 로그인은 끄고(측정에 필요 없음), 관리자·e-Class 도 끈 채로 켠다
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, AI_ENGINE: 'claude', CLAUDE_MODEL: model, LOGS: '', PROFESSOR_ID: '', PROFESSOR_PASSWORD: '', STUDENT_ID: '', STUDENT_PASSWORD: '', ADMIN_PASSWORD: '', ECLASS_TOKEN: '' };
  const app = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  const L = '/api/lectures/' + SAMPLE;
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { try { await fetch(base + '/api/info'); up = true; } catch { await sleep(250); } }
    if (!up) throw new Error('서버가 켜지지 않았어요');
    const info = (await call('GET', '/api/info')).data;
    if (info.engine.engine !== 'claude') throw new Error('Claude 엔진이 켜지지 않았어요: ' + (info.engine.note || 'API 키를 확인해 주세요'));

    await call('POST', L + '/session', { action: 'start' });
    await call('POST', L + '/simulate');
    let dash = null;
    for (let i = 0; i < 180; i++) {
      await sleep(1000);
      dash = (await call('GET', L + '/dashboard')).data;
      if (!dash.simulating && dash.joinedSimulated >= CLASS_SIZE && !dash.clusters.some((c) => c.status === 'pending')) break;
    }
    await sleep(1500);
    // 복습 안내문을 잴 학생: 가장 많이 나온 질문에 "나도 궁금해요"로 참여만 한다 (AI 호출 없음)
    const top = dash.clusters.slice().sort((a, b) => b.count - a.count)[0];
    const devices = Array.from({ length: NOTE_STUDENTS }, (_, i) => 'measuredevice' + String(i).padStart(3, '0'));
    for (const [i, deviceId] of devices.entries()) {
      await call('POST', L + '/join', { deviceId, studentNo: '2098' + String(1000 + i), name: '측정 학생', pass: dash.pass }); // 이번 수업의 입장 코드
      await call('POST', L + '/clusters/' + top.id + '/join', { deviceId });
    }
    await call('POST', L + '/session', { action: 'end' });
    for (const deviceId of devices) await call('GET', L + '/note?deviceId=' + deviceId);
    await sleep(800);

    // 동작 기록에서 이 수업의 AI 호출을 종류별로 더한다
    const kinds = { answer: { calls: 0, input: 0, output: 0 }, detail: { calls: 0, input: 0, output: 0 }, note: { calls: 0, input: 0, output: 0 } };
    let failed = 0;
    const logDir = path.join(dataDir, 'logs');
    for (const file of fs.existsSync(logDir) ? fs.readdirSync(logDir) : []) {
      for (const line of fs.readFileSync(path.join(logDir, file), 'utf8').split('\n')) {
        if (!line) continue;
        const e = JSON.parse(line);
        if (e.type === 'ai.error') failed++;
        if (e.type !== 'ai.call' || e.engine !== 'claude' || !kinds[e.kind]) continue;
        kinds[e.kind].calls++;
        kinds[e.kind].input += e.tokens.input || 0;
        kinds[e.kind].output += e.tokens.output || 0;
      }
    }
    const final = (await call('GET', L + '/dashboard')).data;
    // 질문 수는 직접 입력한 질문과 "나도 궁금해요"를 합친 것 (측정용 학생의 참여 포함)
    return { model, kinds, failed, questions: final.stats.questionEvents, clusters: final.clusters.length, noSource: final.clusters.filter((c) => c.status === 'no_source').length };
  } finally {
    app.kill();
    await sleep(500);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

(async () => {
  console.log('\n모델별 토큰 측정을 시작해요. 모델마다 1~2분 걸려요.\n');
  const results = [];
  for (const [i, model] of targets.entries()) {
    process.stdout.write('  ' + model + ' 측정 중… ');
    try {
      const r = await measure(model, 4300 + i);
      results.push(r);
      console.log('완료' + (r.failed ? ' (Claude 호출 실패 ' + r.failed + '회: 그만큼은 모의 엔진이 답해서 빠졌어요)' : ''));
    } catch (err) {
      console.log('실패: ' + err.message);
    }
  }
  if (!results.length) process.exit(1);

  const sum = (k) => k.input + k.output;
  console.log('\n수업 1회 기준 (가상 학생 ' + CLASS_SIZE + '명 · 질문 ' + results[0].questions + '건 · 비슷한 질문끼리 묶어 ' + results[0].clusters + '가지)\n');
  const rows = [['모델', '첫 답변', '풀어 쓴 설명', '안내문 1명', '수업 합계(안내문 제외)', '수업 합계(안내문 ' + CLASS_SIZE + '명 포함)', '예상 비용']];
  for (const r of results) {
    const { answer, detail, note } = r.kinds;
    const notePer = note.calls ? { input: note.input / note.calls, output: note.output / note.calls } : { input: 0, output: 0 };
    const core = { input: answer.input + detail.input, output: answer.output + detail.output };
    const all = { input: core.input + notePer.input * CLASS_SIZE, output: core.output + notePer.output * CLASS_SIZE };
    const p = PRICE[r.model];
    rows.push([
      r.model,
      answer.calls + '회 ' + num(sum(answer)),
      detail.calls + '회 ' + num(sum(detail)),
      note.calls ? num(sum(notePer)) : '–',
      num(sum(core)),
      num(sum(all)),
      p ? '$' + ((all.input * p[0] + all.output * p[1]) / 1e6).toFixed(3) : '–',
    ]);
  }
  const width = rows[0].map((_, c) => Math.max(...rows.map((row) => String(row[c]).length)));
  for (const row of rows) console.log('  ' + row.map((cell, c) => String(cell).padEnd(width[c] + 2)).join(''));
  console.log('\n  숫자는 토큰 수(입력+출력)예요. 복습 안내문은 학생마다 한 번씩 만들어져서 ' + NOTE_STUDENTS + '명을 재고 ' + CLASS_SIZE + '명으로 곱했어요.');
  console.log('  자세한 값(JSON):');
  console.log('  ' + JSON.stringify(results));
  console.log('');
})().catch((err) => {
  console.error('측정 중 오류:', err.message);
  process.exit(1);
});
