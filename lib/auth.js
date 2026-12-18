'use strict';
/**
 * 로그인 (시연용 계정: 교수, 학생)
 *
 * 계정은 두 군데에서 온다.
 *   기본 계정  : 환경 변수(.env)에 적은 것. 역할마다 1개.
 *                교수 PROFESSOR_ID, PROFESSOR_PASSWORD, PROFESSOR_NAME(선택)
 *                학생 STUDENT_ID(학번 꼴의 숫자 6~10자리), STUDENT_PASSWORD, STUDENT_NAME(선택)
 *   추가 계정  : 관리자 화면에서 추가한 것. data/store.json 에 저장하고, 비밀번호는 되돌릴 수 없는 해시(scrypt)로만 둔다.
 * 소스코드에는 아이디도 비밀번호도 적지 않는다.
 *
 * 어떤 역할에 계정이 하나도 없으면 그 역할의 로그인은 꺼져 있고, 그 화면은 로그인 없이 열린다.
 *
 * 로그인하면 서명된 쿠키를 내려 준다. 서명에 그 계정의 비밀번호 해시 조각이 들어가므로,
 * 비밀번호를 바꾸거나 계정을 지우면 이전 쿠키는 무효가 된다.
 * 실제 서비스에서는 이 자리를 학교 계정 로그인으로 바꿔야 한다.
 */
const crypto = require('crypto');
const store = require('./store');
const envcheck = require('./envcheck');

const SESSION_MS = 8 * 60 * 60 * 1000; // 로그인 유지 8시간 (하루 수업)
const MAX_FAILURES = 5;
const LOCK_MS = 60 * 1000;
const FAILURE_WINDOW_MS = 10 * 60 * 1000; // 마지막으로 틀린 지 이만큼 지나면 틀린 횟수를 다시 센다
const MAX_TRACKED = 5000; // 틀린 기록을 들고 있는 아이디 수 상한 (없는 아이디를 마구 보내 메모리를 채우지 못하게)
const MIN_PASSWORD = 4; // 관리자 화면에서 추가하는 계정의 비밀번호 최소 길이

const ROLES = {
  professor: { idEnv: 'PROFESSOR_ID', passwordEnv: 'PROFESSOR_PASSWORD', nameEnv: 'PROFESSOR_NAME', cookieName: 'ch_prof', idRule: /^[A-Za-z0-9_-]{3,20}$/, idHelp: '교수 아이디는 영문·숫자 3~20자로 적어 주세요.', defaultName: '교수' },
  // 학생 계정의 아이디는 학번으로 쓰이므로 학번 꼴이어야 한다
  student: { idEnv: 'STUDENT_ID', passwordEnv: 'STUDENT_PASSWORD', nameEnv: 'STUDENT_NAME', cookieName: 'ch_stu', idRule: /^[0-9]{6,10}$/, idHelp: '학생 아이디(학번)는 숫자 6~10자리로 적어 주세요.', defaultName: '학생' },
};
const NAME_RULE = /^[가-힣a-zA-Z ]{2,20}$/;
const GUEST_NAME_RULE = /^[가-힣a-zA-Z0-9 ]{2,20}$/; // 게스트가 스스로 적는 이름: 숫자도 된다 (예: 홍길동2)
const GUEST_ID = '@guest';
const GUEST_SPACE_RULE = /^[a-f0-9]{12}$/;
const GUEST_STUDENT_NO = '99999999'; // 게스트 학생이 입장할 때 쓰는 가상 학번 (실제 학번이 아니다)

/**
 * 게스트 로그인을 쓸지. 기본은 켜짐이고, 두 군데에서 끌 수 있다.
 *   환경 변수 GUEST_LOGIN=off  : 아예 끈다 (관리자 화면에서도 켤 수 없다)
 *   관리자 화면의 "게스트 로그인" : 서버를 켠 채로 끄고 켠다
 */
const guestLocked = () => /^(off|0|false|no)$/i.test(envcheck.value('GUEST_LOGIN'));
const guestOn = () => !guestLocked() && store.getSetting('guest') !== false;

const sha = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
/** 글자 수나 일치 위치가 응답 시간으로 새지 않도록 해시끼리 비교한다 */
const sameText = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a), 'hex'), Buffer.from(sha(b), 'hex'));
const scrypt = (password, salt) => crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), 32).toString('hex');
const cleanName = (raw) => String(raw || '').replace(/\s+/g, ' ').trim();

function makeRole(role) {
  const R = ROLES[role];
  const ENV_ID = envcheck.value(R.idEnv);
  const ENV_PASSWORD = envcheck.value(R.passwordEnv);
  const ENV_NAME = cleanName(process.env[R.nameEnv]);
  const envOk = Boolean(ENV_ID && ENV_PASSWORD && R.idRule.test(ENV_ID));
  // 아이디별 틀린 횟수와 잠금 시각. 한 아이디를 여러 번 틀려도 다른 아이디의 로그인은 막지 않는다.
  // 메모리에만 두고 응답·로그에 넣지 않는다. (학생 아이디는 학번이다)
  const failures = new Map(); // 아이디 → { count, last, lockedUntil }
  const lockOf = (id) => {
    const f = failures.get(id);
    if (!f) return null;
    const now = Date.now();
    if (now >= f.lockedUntil && now - f.last > FAILURE_WINDOW_MS) {
      failures.delete(id);
      return null;
    }
    return f;
  };
  const recordFailure = (id) => {
    const now = Date.now();
    if (!failures.has(id) && failures.size >= MAX_TRACKED) {
      for (const [key, f] of failures) if (now >= f.lockedUntil && now - f.last > FAILURE_WINDOW_MS) failures.delete(key);
      if (failures.size >= MAX_TRACKED) failures.delete(failures.keys().next().value); // 가장 오래된 것부터
    }
    const f = lockOf(id) || { count: 0, last: 0, lockedUntil: 0 };
    f.count++;
    f.last = now;
    if (f.count >= MAX_FAILURES) {
      f.count = 0;
      f.lockedUntil = now + LOCK_MS;
    }
    failures.delete(id); // 다시 넣어 가장 최근 것으로 둔다
    failures.set(id, f);
  };

  /** 기본 계정 (.env). 비밀번호는 메모리에서만 비교하고 어디에도 저장하지 않는다. */
  const envAccount = () => (envOk ? { role, id: ENV_ID, name: NAME_RULE.test(ENV_NAME) ? ENV_NAME : R.defaultName, source: 'env' } : null);
  const added = () => store.listAccounts().filter((a) => a.role === role);
  // 게스트: 아이디·비밀번호 없이 둘러보는 사람. 아이디에 계정 아이디로는 쓸 수 없는 글자(@)를 넣어 실제 계정과 겹치지 않게 한다.
  const guestAccount = () => (guestOn() && enabled() ? { role, id: GUEST_ID, name: '게스트', source: 'guest' } : null);
  // 게스트가 들어올 때 적은 이름과, 들어올 때마다 새로 만드는 공간 값(space)을 쿠키에 '@guest:이름~공간' 꼴로 서명해 담는다. 계정의 id 는 늘 '@guest' 이다.
  // 공간 값은 게스트 교수가 만든 강의를 그 게스트의 것으로 구분하는 데 쓴다 (게스트끼리 서로의 강의를 보지 못한다). 응답·로그에는 넣지 않는다.
  const guestNamed = (name, space) => {
    const account = guestAccount();
    return account && GUEST_NAME_RULE.test(name) && GUEST_SPACE_RULE.test(space) ? { ...account, name, space, tokenId: GUEST_ID + ':' + name + '~' + space } : null;
  };
  const find = (id) => {
    if (id === GUEST_ID) return null; // 이름·공간 값이 없는 게스트 쿠키는 받지 않는다
    if (id.startsWith(GUEST_ID + ':')) {
      const rest = id.slice(GUEST_ID.length + 1);
      const cut = rest.lastIndexOf('~');
      return cut > 0 ? guestNamed(rest.slice(0, cut), rest.slice(cut + 1)) : null; // 공간 값이 없는 예전 게스트 쿠키는 무효
    }
    const env = envAccount();
    if (env && env.id === id) return env;
    const a = added().find((x) => x.id === id);
    return a ? { ...a, source: 'added' } : null;
  };
  const passwordOk = (account, password) => (account.source === 'env'
    ? sameText(password, ENV_PASSWORD)
    : sameText(scrypt(password, account.salt), account.hash));
  // 쿠키 서명에 넣는 값. 비밀번호가 바뀌면 달라져서 이전 쿠키가 무효가 된다.
  const stamp = (account) => (account.source === 'guest' ? 'guest' : account.source === 'env' ? sha('env|' + ENV_PASSWORD).slice(0, 16) : account.hash.slice(0, 16));
  const issue = (account) => {
    const expiresAt = Date.now() + SESSION_MS;
    return { ok: true, token: `${Buffer.from(account.tokenId || account.id).toString('base64url')}.${expiresAt}.${sign(account, expiresAt)}`, expiresAt };
  };
  const sign = (account, expires) => crypto.createHmac('sha256', store.sessionSecret()).update(`${role}|${account.tokenId || account.id}|${expires}|${stamp(account)}`).digest('hex');

  const enabled = () => Boolean(envAccount() || added().length);

  function login(id, password) {
    if (!enabled()) return { ok: false, status: 503, message: '이 로그인은 꺼져 있어요.' };
    const typed = String(id || '').trim();
    const lockKey = typed.slice(0, 64);
    const lock = lockOf(lockKey);
    if (lock && Date.now() < lock.lockedUntil) return { ok: false, status: 429, message: '이 아이디로 여러 번 틀렸어요. 1분 뒤에 다시 시도해 주세요.' };
    const account = typed.startsWith(GUEST_ID) ? null : find(typed); // 게스트는 아이디·비밀번호 로그인으로 들어올 수 없다
    // 없는 아이디여도 같은 시간과 같은 안내문으로 답한다 (어느 쪽이 틀렸는지 알려 주지 않는다)
    const ok = account ? passwordOk(account, password || '') : (sameText(password || '', crypto.randomBytes(8).toString('hex')), false);
    if (!ok) {
      recordFailure(lockKey);
      return { ok: false, status: 401, message: '아이디나 비밀번호가 맞지 않아요.' };
    }
    failures.delete(lockKey);
    if (account.source === 'added') store.touchAccount(role, account.id);
    return issue(account);
  }

  /** 게스트로 들어오기. 게스트 로그인이 꺼져 있거나 이 역할의 계정이 하나도 없으면 안 된다. */
  function guestLogin(name) {
    if (!guestAccount()) return { ok: false, status: 403, message: '게스트 로그인이 꺼져 있어요.' };
    const displayName = cleanName(name);
    if (!GUEST_NAME_RULE.test(displayName)) return { ok: false, status: 400, message: '이름을 한글·영문·숫자 2~20자로 적어 주세요.' };
    const space = crypto.randomBytes(6).toString('hex'); // 들어올 때마다 새 공간
    return { ...issue(guestNamed(displayName, space)), name: displayName, space };
  }

  /** 요청의 Cookie 머리글에서 이 역할의 로그인 쿠키 값을 꺼낸다 */
  function tokenOf(req) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const at = part.indexOf('=');
      if (at > 0 && part.slice(0, at).trim() === R.cookieName) return part.slice(at + 1).trim();
    }
    return '';
  }

  /** 이 역할로 로그인한 요청이면 그 계정을, 아니면 null 을 돌려준다 */
  function accountOf(req) {
    if (!enabled()) return null;
    const [encodedId, expires, mac] = tokenOf(req).split('.');
    if (!encodedId || !/^\d{10,16}$/.test(expires || '') || !/^[0-9a-f]{64}$/.test(mac || '')) return null;
    if (Number(expires) < Date.now()) return null;
    const account = find(Buffer.from(encodedId, 'base64url').toString());
    if (!account) return null; // 지워진 계정
    return crypto.timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(sign(account, expires), 'hex')) ? account : null;
  }

  /** 관리자 화면에서 계정 추가. 비밀번호는 해시로만 저장한다. */
  function add({ id, name, password }) {
    const cleanId = String(id || '').trim();
    const displayName = cleanName(name);
    if (!R.idRule.test(cleanId)) return { ok: false, message: R.idHelp };
    if (!NAME_RULE.test(displayName)) return { ok: false, message: '이름은 한글이나 영문 2~20자로 적어 주세요.' };
    if (String(password || '').length < MIN_PASSWORD || String(password).length > 100) return { ok: false, message: `비밀번호는 ${MIN_PASSWORD}자 이상으로 적어 주세요.` };
    if (find(cleanId)) return { ok: false, message: '같은 아이디의 계정이 이미 있어요.' };
    const salt = crypto.randomBytes(16).toString('hex');
    store.addAccount({ role, id: cleanId, name: displayName, salt, hash: scrypt(password, salt) });
    return { ok: true };
  }

  return {
    enabled,
    login,
    guestLogin,
    guestEnabled: () => Boolean(guestAccount()),
    isGuest: (req) => (accountOf(req) || {}).source === 'guest',
    add,
    remove: (id) => store.removeAccount(role, String(id || '')),
    accountOf,
    signedIn: (req) => Boolean(accountOf(req)),
    /** 화면에 보여 줄 계정 목록 (비밀번호·해시는 넣지 않는다) */
    list: () => [envAccount(), ...added()].filter(Boolean).map((a) => ({ role, id: a.id, name: a.name, source: a.source || 'added', createdAt: a.createdAt || null, lastLoginAt: a.lastLoginAt || null })),
    /**
     * 브라우저의 스크립트가 읽지 못하고(HttpOnly), 다른 사이트에서 온 요청에는 붙지 않는(SameSite) 쿠키.
     * untilClose 이면 유효 시간을 적지 않아, 브라우저를 닫을 때 지워진다 (게스트 로그인).
     * 그래도 쿠키 값 안의 만료 시각(8시간)은 그대로라, 닫지 않고 두어도 그 뒤에는 끝난다.
     */
    cookie: (token, secure, untilClose = false) => `${R.cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax${untilClose ? '' : `; Max-Age=${Math.floor(SESSION_MS / 1000)}`}${secure ? '; Secure' : ''}`,
    clearCookie: () => `${R.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    /** .env 에 적었는데 기본 계정이 켜지지 않은 이유 (서버 시작 안내용) */
    /** 환경 변수의 아이디가 규칙에 맞지 않을 때의 안내 (값은 넣지 않는다) */
    idProblem: () => {
      if (!ENV_ID || R.idRule.test(ENV_ID)) return null;
      if (role !== 'student') return R.idHelp;
      return /[^0-9]/.test(ENV_ID) ? '숫자가 아닌 글자가 들어 있어요. 학번처럼 숫자만 6~10자리로 적어 주세요' : '자릿수가 맞지 않아요. 숫자 6~10자리로 적어 주세요';
    },
    problem: () => (ENV_ID && ENV_PASSWORD && !envOk ? `${R.idEnv} 형식이 맞지 않아요` : (ENV_ID || ENV_PASSWORD) && !(ENV_ID && ENV_PASSWORD) ? `${R.idEnv} 와 ${R.passwordEnv} 를 모두 적어야 해요` : null),
  };
}

const professor = makeRole('professor');
const student = makeRole('student');

/**
 * 학생 화면에 입장할 때 쓰는 학번·이름. 서버에만 있고 화면에는 닉네임만 보인다.
 * 교수로만 로그인한 사람이 학생 화면을 미리 볼 때는 "미리보기" 신원을 쓴다.
 */
student.identity = (req) => {
  const account = student.accountOf(req);
  if (account && account.source === 'guest') return { studentNo: GUEST_STUDENT_NO, name: account.name }; // 게스트는 가상 학번과, 들어올 때 스스로 적은 이름 (확인된 신원이 아니다)
  return account ? { studentNo: account.id, name: account.name } : { studentNo: '00000000', name: '교수 미리보기' };
};

module.exports = { professor, student, MIN_PASSWORD, guest: { on: guestOn, locked: guestLocked } };
