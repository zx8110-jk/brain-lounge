// 히든 워드 (데블스 플랜: 데드 어게인 '히든 워드'를 바탕으로 한 커스텀 게임)
// 규칙 기준: 사용자 명세서 (2~8명, 2라운드, 출제자당 최대 3차, 정답 6/3/1점, 방어 1/2/3점, 2라운드 2배)
import {
  db, ensureUser, ref, set, get, update, push, onValue, onDisconnect, runTransaction, serverTimestamp
} from '../../js/firebase.js';
import { WORDS } from './words.js';

// ───────── 규칙 값 ─────────
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const WORDS_PER_ENVELOPE = 5;
const MAX_PHASES = 3;                         // 출제자당 최대 3차
const SOLVE_SCORE = 90;                       // 이 점수 이상 힌트가 나오면 힌트 단계 즉시 종료
const HINT_MAX = 10;                          // 차수마다 힌트 최대 10개
const HINT_SEC = 15 * 60;                     // 힌트 단계 15분
const GUESS_SEC = 5 * 60;                     // 추리 단계 5분
const GUESS_POINTS = { 1: 6, 2: 3, 3: 1 };    // 정답자 점수 (1라운드)
const DEFEND_POINTS = { 1: 1, 2: 2, 3: 3 };   // 출제자 방어 점수 (1라운드)
const ROUND2_MULT = 2;
// 서든데스: 동점자끼리 1판 (라운드 번호 3으로 진행), 최대 2차, 힌트 5개·2분, 추리 2분, 점수 1배
const SD_ROUND = 3;
const SD_RULES = { hintMax: 5, hintSec: 2 * 60, guessSec: 2 * 60, maxPhases: 2 };
const NORMAL_RULES = { hintMax: HINT_MAX, hintSec: HINT_SEC, guessSec: GUESS_SEC, maxPhases: MAX_PHASES };
const rulesFor = (round) => (round === SD_ROUND ? SD_RULES : NORMAL_RULES);
const DEFAULTS = { pieces: 2, target: 25 };  // 피스 기본 보유량(기존 규칙), 목표 점수 기본 스탠다드 25점
const TARGETS = { 15: '라이트', 25: '스탠다드', 40: '하드코어' };
// 힌트 보기 10개: 구간별 개수 (1구간 95점 이상 3개, 2~4구간에 7개, 관계없는 5구간은 안 넣음). 점수는 출제자에게 보여 주지 않음
const SUGGEST_PLAN = [[1, 3], [2, 2], [3, 3], [4, 2]];
const bandOf = (s) => (s >= 95 ? 1 : s >= 85 ? 2 : s >= 70 ? 3 : s >= 40 ? 4 : 5);
const SCORE_VERSION = 'v8';                  // 채점 기준을 바꾸면 버전을 올려서 예전 저장 점수를 안 쓰게 함
const HOST_HANDOFF_MS = 10 * 1000;            // 방장이 10초 이상 끊기면 다음 사람에게 방장 위임
const PRESENTER_SKIP_MS = 60 * 1000;          // 출제자가 60초 이상 끊기면 그 차례 자동 건너뛰기
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ───────── 상태 ─────────
const app = document.getElementById('app');
let me = null, code = null, room = null, secret = {}, offset = 0;
let busy = false, sending = false, claiming = false, suggesting = false, lastHtml = '', roomLoaded = false;
const done = new Set();
const offlineSince = {};                      // 사람별 연결 끊긴 시각 (이 기기에서 관찰)

// ───────── 도우미 ─────────
const now = () => Date.now() + offset;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').replace(/\s+/g, '');
const isHangulNoun = (s) => /^[가-힣]{1,12}$/.test(s);
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 무시 */ } };
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function genCode() { let s = ''; for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return s; }
const R = (p) => ref(db, `rooms/${code}${p ? '/' + p : ''}`);
const settings = () => ({ ...DEFAULTS, ...((room && room.meta && room.meta.settings) || {}) });
const isHost = () => room && room.meta && room.meta.host === me.uid;
const players = () => (room && room.players) || {};
const P = (uid) => players()[uid] || {};
const pname = (uid) => P(uid).name || '(나간 사람)';
const online = (uid) => !!players()[uid] && P(uid).online !== false;
const playerIds = () => Object.keys(players()).sort((a, b) => (P(a).joinedAt || 0) - (P(b).joinedAt || 0));
const mult = (round) => (round === 2 ? ROUND2_MULT : 1);
// 2라운드는 1라운드 출제 순서의 역순
const turnOrder = (round) => {
  const g = room.game || {};
  if (round === SD_ROUND) return g.sdOrder || [];
  const o = g.order || [];
  return round === 2 ? o.slice().reverse() : o;
};
// 이번 라운드에 참여하는 사람 (서든데스는 동점자만)
const roundPlayers = (g) => (g.round === SD_ROUND ? (g.sdOrder || []) : (g.order || []));
const guessKey = (g) => `${g.id}_${g.round}_${g.turnIdx}_${g.phase}`;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

// 같은 행동(점수 계산, 단계 전환 등)이 두 번 실행되지 않게 막기
function once(name, fn) {
  const g = (room && room.game) || {};
  const k = `${g.id}-${g.round}-${g.turnIdx}-${g.phase}-${g.stage}-${name}`;
  if (done.has(k) || busy) return;
  done.add(k); busy = true;
  Promise.resolve().then(fn)
    .catch((e) => { console.error(e); done.delete(k); toast('오류: ' + e.message); })
    .finally(() => { busy = false; });
}

// 데이터베이스 잠금: 여러 기기가 동시에 같은 단계(채점·전환)를 실행해도 한 번만 실행되게 함
async function lockedRun(name, fn) {
  const g = room.game || {};
  const key = `${g.id}_${g.round}_${g.turnIdx}_${g.phase}_${g.stage}_${name}`;
  const lockRef = R('locks/' + key);
  const res = await runTransaction(lockRef, (cur) => (cur ? undefined : me.uid));
  if (!res || !res.committed) return;
  try { await fn(); }
  catch (e) { await set(lockRef, null).catch(() => {}); throw e; }
}

function trackOffline(uid) {
  if (online(uid)) { delete offlineSince[uid]; return 0; }
  if (!offlineSince[uid]) offlineSince[uid] = Date.now();
  return Date.now() - offlineSince[uid];
}

// 방장이 끊기면, 연결된 사람 중 가장 먼저 들어온 사람이 방장을 이어받음
function checkHostHandoff() {
  if (!room || !room.meta) return;
  const host = room.meta.host;
  if (!host || online(host)) { if (host) delete offlineSince[host]; return; }
  if (trackOffline(host) < HOST_HANDOFF_MS) return;
  const next = playerIds().find((u) => online(u));
  if (next !== me.uid) return;
  once('handoff-' + host, () => runTransaction(R('meta/host'), (cur) => (cur === host ? me.uid : undefined)));
}

// ───────── 시작 ─────────
async function init() {
  app.innerHTML = '<p class="muted">접속 중…</p>';
  try { me = await ensureUser(); }
  catch (e) {
    app.innerHTML = `<div class="card"><h2>연결에 실패했어요</h2><p class="error">${esc(e.message)}</p>
      <p class="muted">README 2단계(Firebase 설정, 익명 로그인 켜기)를 확인해 주세요.</p></div>`;
    return;
  }
  onValue(ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });
  const c = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (c) {
    code = c;
    const mine = await get(R('players/' + me.uid));
    if (mine.exists()) { enterRoom(); return; }
  }
  renderJoin(c);
}

function renderJoin(c) {
  const saved = lsGet('bl-name') || '';
  app.innerHTML = `
    <div class="topbar"><a href="../../">← 브레인 라운지</a></div>
    <div class="card">
      <h1>🔍 히든 워드</h1>
      <p class="muted">내 단어는 숨기고, 상대의 단어는 찾아내는 게임이에요. (${MIN_PLAYERS}~${MAX_PLAYERS}명)</p>
      <label>닉네임</label>
      <input id="nm" maxlength="10" value="${esc(saved)}" placeholder="예: 동민">
      ${c
        ? `<button class="btn primary block" id="join">방 <span class="code">${esc(c)}</span> 들어가기</button>`
        : `<button class="btn primary block" id="create">새 방 만들기</button>
           <label>방 코드로 들어가기</label>
           <div class="row"><input id="cd" maxlength="5" placeholder="ABCDE"><button class="btn" id="join2">참가</button></div>`}
      <p id="err" class="error"></p>
    </div>
    ${rulesCard()}`;
  const nameVal = () => {
    const n = document.getElementById('nm').value.trim();
    if (!n) { document.getElementById('err').textContent = '닉네임을 적어 주세요.'; return null; }
    lsSet('bl-name', n); return n;
  };
  const b1 = document.getElementById('create');
  if (b1) b1.onclick = () => { const n = nameVal(); if (n) createRoom(n); };
  const b2 = document.getElementById('join');
  if (b2) b2.onclick = () => { const n = nameVal(); if (n) joinRoom(n); };
  const b3 = document.getElementById('join2');
  if (b3) b3.onclick = () => {
    const n = nameVal(); const cd = document.getElementById('cd').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!n) return;
    if (cd.length !== 5) { document.getElementById('err').textContent = '방 코드 5자리를 적어 주세요.'; return; }
    code = cd; joinRoom(n);
  };
}

async function createRoom(name) {
  try {
    for (let i = 0; i < 5; i++) {
      code = genCode();
      if (!(await get(R('meta'))).exists()) break;
    }
    await set(R(), {
      meta: { host: me.uid, status: 'lobby', createdAt: serverTimestamp(), settings: DEFAULTS },
      players: { [me.uid]: { name, score: 0, pieces: DEFAULTS.pieces, joinedAt: Date.now(), online: true } },
    });
    history.replaceState(null, '', `?room=${code}`);
    enterRoom();
  } catch (e) { document.getElementById('err').textContent = '방을 만들지 못했어요: ' + e.message; }
}

async function joinRoom(name) {
  const err = document.getElementById('err');
  try {
    const snap = await get(R());
    if (!snap.exists()) { err.textContent = '없는 방이에요. 코드를 확인해 주세요.'; return; }
    const r = snap.val();
    if (r.players && r.players[me.uid]) { history.replaceState(null, '', `?room=${code}`); enterRoom(); return; }
    if (r.meta.status !== 'lobby') { err.textContent = '이미 게임이 시작된 방이에요.'; return; }
    if (Object.keys(r.players || {}).length >= MAX_PLAYERS) { err.textContent = `방이 꽉 찼어요 (최대 ${MAX_PLAYERS}명).`; return; }
    const st = { ...DEFAULTS, ...(r.meta.settings || {}) };
    await set(R('players/' + me.uid), { name, score: 0, pieces: st.pieces, joinedAt: Date.now(), online: true });
    history.replaceState(null, '', `?room=${code}`);
    enterRoom();
  } catch (e) { err.textContent = '들어가지 못했어요: ' + e.message; }
}

function enterRoom() {
  const onl = R(`players/${me.uid}/online`);
  onValue(ref(db, '.info/connected'), (s) => {
    if (s.val() === true) { onDisconnect(onl).set(false); set(onl, true); }
  });
  onValue(R(), (s) => { room = s.val(); roomLoaded = true; render(); tick(); });
  onValue(ref(db, `secrets/${code}/${me.uid}`), (s) => { secret = s.val() || {}; render(); tick(); });
  setInterval(() => { updateTimers(); tick(); }, 1000);
}

// ───────── 자동 진행 (방장·출제자 화면이 담당) ─────────
function tick() {
  checkHostHandoff();
  if (!room || !room.game || !room.meta || room.meta.status !== 'playing') return;
  const g = room.game, t = room.turn || {};

  // 봉투 나눠 주기: 방장이 고른 봉투의 단어를 각자에게만 전달 (늦게 고른 사람도 어느 단계에서든 받음)
  if (isHost()) {
    const claims = room.claims || {};
    const deck = secret.deck || [];
    const pending = Object.keys(claims).filter((k) => players()[claims[k]] && !P(claims[k]).gotEnv);
    if (pending.length && !deck.length) {
      // 방장이 바뀌어 봉투 목록이 없으면 새로 만들어서 나눠 줌
      once('redeck', () => set(ref(db, `secrets/${code}/${me.uid}/deck`), makeEnvelopes(g.envCount)));
      return;
    }
    if (pending.length && deck.length) {
      once('deal-' + pending.join(','), () => {
        const upd = {};
        pending.forEach((k) => {
          const uid = claims[k];
          upd[`secrets/${code}/${uid}/envelope`] = deck[Number(k)];
          upd[`rooms/${code}/players/${uid}/gotEnv`] = true;
        });
        return update(ref(db), upd);
      });
      return;
    }
  }

  // 봉투 단계: 연결된 사람이 모두 봉투를 받으면 히든 워드 고르기로
  if (g.stage === 'envelope' && isHost()) {
    const waiting = g.order.filter((u) => online(u) && !P(u).gotEnv);
    if (!waiting.length) once('toPick', () => lockedRun('toPick', () => update(R('game'), { stage: 'pick' })));
    return;
  }

  // 히든 워드 고르기: 모두 고르면 방장이 첫 출제자 차례 시작
  if (g.stage === 'pick' && isHost()) {
    const waiting = roundPlayers(g).filter((u) => online(u) && P(u).gotEnv && !(P(u).picked && P(u).picked[g.round]));
    if (!waiting.length) once('begin', () => lockedRun('begin', () => beginTurn(0, g.round)));
    return;
  }

  // 라운드 결과 화면: 방장이 '2라운드 시작'을 누를 때까지 기다림 (다 같이 결과를 충분히 보도록)
  if (g.stage === 'roundEnd') return;

  // 출제자가 60초 넘게 끊기면 방장이 그 차례를 자동으로 건너뜀 (점수 없음)
  if (isHost() && t.presenter && t.presenter !== me.uid && ['hint', 'guess', 'result'].includes(g.stage)) {
    if (trackOffline(t.presenter) >= PRESENTER_SKIP_MS) {
      once('autoskip', () => lockedRun('skip', () => beginTurn(g.turnIdx + 1, g.round)));
      return;
    }
  }

  // 출제자 화면: 힌트 종료, 채점, 다음 단계 (잠금으로 한 번만 실행)
  if (t.presenter === me.uid) {
    if (g.stage === 'hint') {
      const ph = phaseHints();
      if (now() > g.deadline || ph.length >= rulesFor(g.round).hintMax || ph.some(([, h]) => h.score >= SOLVE_SCORE)) once('endHint', () => lockedRun('endHint', endHintPhase));
    } else if (g.stage === 'guess') {
      if (allGuessed() || now() > g.deadline) once('grade', () => lockedRun('grade', grade));
    } else if (g.stage === 'result') {
      if (now() > g.resultUntil) once('advance', () => lockedRun('advance', advance));
    }
  }
}

function phaseHints() {
  const g = room.game, hints = (room.turn && room.turn.hints) || {};
  return Object.keys(hints).sort().map((id) => [id, hints[id]]).filter(([, h]) => h.phase === g.phase);
}
function guessers() {
  const g = room.game, t = room.turn || {};
  return roundPlayers(g).filter((u) => u !== t.presenter && online(u));
}
function submittedMap() {
  const g = room.game;
  return (room.turn && room.turn.submitted && room.turn.submitted[g.phase]) || {};
}
function allGuessed() {
  const sub = submittedMap();
  return guessers().every((u) => sub[u]);
}

// 지난 판들에 봉투로 나왔던 단어는 다음 판에 빼요 (시작 버튼을 누른 폰에 기억). 남은 단어가 모자라면 기록을 지우고 처음부터.
const DEALT_KEY = 'hw-dealt-v1';
function makeEnvelopes(envCount) {
  const need = envCount * WORDS_PER_ENVELOPE;
  let dealt = []; try { dealt = JSON.parse(lsGet(DEALT_KEY) || '[]'); } catch (e) { dealt = []; }
  let pool = WORDS.filter((w) => !dealt.includes(w));
  if (pool.length < need) { dealt = []; pool = WORDS.slice(); }
  const deck = shuffle(pool), envelopes = [];
  for (let i = 0; i < envCount; i++) envelopes.push(deck.slice(i * WORDS_PER_ENVELOPE, (i + 1) * WORDS_PER_ENVELOPE));
  lsSet(DEALT_KEY, JSON.stringify(dealt.concat(deck.slice(0, need))));
  return envelopes;
}

async function startGame() {
  const ps = playerIds();
  if (ps.length < MIN_PLAYERS) { toast(`${MIN_PLAYERS}명 이상 있어야 시작할 수 있어요.`); return; }
  if (ps.length > MAX_PLAYERS) { toast(`최대 ${MAX_PLAYERS}명까지 할 수 있어요.`); return; }
  const st = settings();
  const order = shuffle(ps);
  const envCount = ps.length + 1;               // 참가자 수 + 1개 (남는 1개는 사용하지 않음)
  if (WORDS.length < envCount * WORDS_PER_ENVELOPE) { toast('단어가 부족해요. words.js에 단어를 추가해 주세요.'); return; }
  // 바로 전 판 봉투 단어도 빼요 (이 기능이 생기기 전에 시작한 판까지 포함)
  try {
    const prev = (await get(ref(db, `secrets/${code}/${me.uid}/deck`))).val();
    if (prev) { const d = JSON.parse(lsGet(DEALT_KEY) || '[]'); lsSet(DEALT_KEY, JSON.stringify([...new Set(d.concat([].concat(...Object.values(prev).map((e) => Object.values(e)))))])); }
  } catch (e) { /* 못 읽어도 시작은 됨 */ }
  const envelopes = makeEnvelopes(envCount);
  const upd = {};
  ps.forEach((uid) => {
    upd[`secrets/${code}/${uid}/envelope`] = null;
    upd[`secrets/${code}/${uid}/hidden`] = null;
    upd[`secrets/${code}/${uid}/suggest`] = null;
    upd[`rooms/${code}/players/${uid}/score`] = 0;
    upd[`rooms/${code}/players/${uid}/pieces`] = st.pieces;
    upd[`rooms/${code}/players/${uid}/picked`] = null;
    upd[`rooms/${code}/players/${uid}/gotEnv`] = null;
    upd[`rooms/${code}/players/${uid}/stats`] = null;
    upd[`rooms/${code}/players/${uid}/sd`] = null;
    upd[`rooms/${code}/players/${uid}/pieceSnap`] = null;
  });
  upd[`secrets/${code}/${me.uid}/deck`] = envelopes;
  upd[`rooms/${code}/claims`] = null;
  upd[`rooms/${code}/locks`] = null;
  upd[`rooms/${code}/game`] = { id: Date.now(), order, envCount, round: 1, turnIdx: 0, stage: 'envelope', phase: 1, turnOver: false };
  upd[`rooms/${code}/turn`] = null;
  upd[`rooms/${code}/meta/status`] = 'playing';
  await update(ref(db), upd);
}

async function claimEnvelope(k) {
  const claims = room.claims || {};
  if (Object.values(claims).includes(me.uid) || claiming) return;
  claiming = true;
  try {
    const res = await runTransaction(R('claims/' + k), (cur) => (cur ? undefined : me.uid));
    if (!res || !res.committed) toast('이미 다른 사람이 고른 봉투예요.');
  } finally { claiming = false; }
}

// 지금 히든 워드를 고를 수 있는지: 고르기 단계이거나, 늦게 왔어도 내 출제 차례가 아직 안 왔으면 가능
function canPickNow() {
  const g = room.game || {};
  if (!['pick', 'hint', 'guess', 'result'].includes(g.stage)) return false;
  if (!roundPlayers(g).includes(me.uid) || !P(me.uid).gotEnv) return false;
  if (P(me.uid).picked && P(me.uid).picked[g.round]) return false;
  if (g.stage === 'pick') return true;
  return turnOrder(g.round).indexOf(me.uid) > g.turnIdx;
}
function usedWords() {
  const h = secret.hidden || {};
  return [h[1], h[2]].filter(Boolean);
}

async function pickWord(w) {
  const g = room.game;
  if (!canPickNow()) return toast('지금은 히든 워드를 고를 수 없어요.');
  const env = secret.envelope || [];
  if (!env.includes(w)) return;
  if (usedWords().includes(w)) return toast('이미 쓴 단어는 다시 고를 수 없어요.');
  await update(ref(db), {
    [`secrets/${code}/${me.uid}/hidden/${g.round}`]: w,
    [`rooms/${code}/players/${me.uid}/picked/${g.round}`]: true,
  });
}

// idx번째 출제자부터 차례 시작 (히든 워드를 고르지 않은 사람은 건너뜀)
async function beginTurn(idx, round) {
  const order = turnOrder(round);
  while (idx < order.length && !(P(order[idx]).picked && P(order[idx]).picked[round])) idx++;
  if (idx >= order.length) {
    if (round === 1) {
      // 1라운드 끝 → 결과 화면. 방장이 '2라운드 시작'을 누르면 2라운드 히든 워드 고르기로
      await update(R(), { 'game/stage': 'roundEnd', turn: null });
    } else if (round === 2) {
      await finishGame('complete');
    } else {
      // 서든데스 끝 → 최종 결과
      await update(R(), { 'game/stage': 'end', 'game/endReason': room.game.preReason || 'complete', 'game/sdDone': true, 'meta/status': 'ended', turn: null });
    }
    return;
  }
  await update(R(), {
    'game/round': round, 'game/turnIdx': idx, 'game/stage': 'hint', 'game/phase': 1, 'game/turnOver': false,
    'game/deadline': now() + rulesFor(round).hintSec * 1000,
    turn: { presenter: order[idx] },
  });
}

// ───────── 순위·동점 처리 ─────────
// 비교 순서: 점수 → ①정답 횟수 → ②더 빠른 차수 정답(1차→2차→3차) → ③방어 성공 횟수 → ④남은 피스
//           (서든데스 후) → 서든데스 점수 → 정답까지 본 힌트 수(적을수록 유리) → 그래도 같으면 공동 순위
const RANK_LABELS = ['점수', '정답 횟수', '1차 정답 수', '2차 정답 수', '3차 정답 수', '방어 성공 횟수', '남은 피스', '서든데스 점수', '정답까지 본 힌트 수'];
function rankKeys(u, withSd) {
  const p = P(u), st = p.stats || {}, sd = p.sd || {};
  const pieces = p.pieceSnap != null ? p.pieceSnap : (p.pieces || 0);   // 서든데스 시작 시점의 피스로 비교
  const k = [p.score || 0, st.correct || 0, st.c1 || 0, st.c2 || 0, st.c3 || 0, st.defend || 0, pieces];
  if (withSd) k.push(sd.score || 0, -(sd.solved ? (sd.hints || 0) : 1e9));
  return k;
}
function cmpKeys(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return { diff: b[i] - a[i], at: i };
  return { diff: 0, at: -1 };
}
// [{uid, rank, keys}] 정렬된 순위 (같은 기록이면 같은 순위)
function rankPlayers(withSd) {
  const ids = playerIds().map((u) => ({ uid: u, keys: rankKeys(u, withSd) }));
  ids.sort((a, b) => cmpKeys(a.keys, b.keys).diff);
  let rank = 0;
  return ids.map((r, i) => {
    if (i === 0 || cmpKeys(ids[i - 1].keys, r.keys).diff !== 0) rank = i + 1;
    return { ...r, rank };
  });
}

// 게임 종료: 1위가 동점 기록까지 같으면 동점자끼리 서든데스, 아니면 바로 결과
async function finishGame(reason) {
  const ranked = rankPlayers(false);
  const top = ranked.filter((r) => r.rank === 1).map((r) => r.uid);
  if (top.length > 1) {
    const snap = {};
    playerIds().forEach((u) => { snap[`players/${u}/pieceSnap`] = P(u).pieces || 0; });
    await update(R(), {
      ...snap,
      'game/round': SD_ROUND, 'game/turnIdx': 0, 'game/stage': 'pick', 'game/phase': 1, 'game/turnOver': false,
      'game/endAfter': null, 'game/sdOrder': shuffle(top), 'game/preReason': reason, turn: null,
    });
    return;
  }
  await update(R(), { 'game/stage': 'end', 'game/endReason': reason, 'meta/status': 'ended', turn: null });
}

async function submitHint(raw) {
  const g = room.game;
  if (g.stage !== 'hint' || (room.turn || {}).presenter !== me.uid) return;
  const w = norm(raw);
  const hidden = secret.hidden && secret.hidden[g.round];
  if (!hidden) return toast('히든 워드를 찾을 수 없어요.');
  if (!isHangulNoun(w)) return toast('힌트는 한글 명사 한 단어로 적어 주세요.');
  if (w === hidden) return toast('히든 워드 자체는 힌트로 낼 수 없어요.');
  const used = Object.values((room.turn && room.turn.hints) || {}).map((h) => h.word);
  if (used.includes(w)) return toast('이미 낸 힌트예요.');
  if (phaseHints().length >= rulesFor(g.round).hintMax || now() > g.deadline) return toast('이번 차수 힌트는 끝났어요.');
  if (phaseHints().some(([, h]) => h.score >= SOLVE_SCORE)) return;
  if (sending) return;
  sending = true; render();
  try {
    const score = await getScore(hidden, w);
    const g2 = room.game;
    // 계산하는 사이 단계가 바뀌었으면 기록하지 않음
    if (g2.stage !== 'hint' || g2.phase !== g.phase || g2.turnIdx !== g.turnIdx || g2.round !== g.round) return;
    if (phaseHints().length >= rulesFor(g.round).hintMax) return;
    const id = push(R('turn/hints')).key;
    await set(R('turn/hints/' + id), { word: w, score, phase: g.phase });
    const inp = document.getElementById('hintIn'); if (inp) inp.value = '';
  } catch (e) { toast('오류: ' + e.message); }
  finally { sending = false; render(); }
}

// 유사도 점수: 저장된 점수가 있으면 그대로 쓰고(같은 조합은 항상 같은 점수), 없으면 AI 심판에게 물어보고 저장
async function getScore(hidden, w) {
  const cacheRef = ref(db, `simcache/${SCORE_VERSION}/${hidden}/${w}`);
  try {
    const c = await get(cacheRef);
    if (c.exists() && Number.isFinite(c.val())) return c.val();
  } catch (e) { /* 저장된 점수를 못 읽으면 새로 계산 */ }
  const r = await fetch('/api/judge', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: hidden, b: [w] }),
  });
  const j = await r.json().catch(() => ({}));
  const score = j.results && j.results[0] && j.results[0].score;
  if (!r.ok || !Number.isFinite(score)) throw new Error(j.error || '유사도 계산에 실패했어요. 다시 내 주세요.');
  set(cacheRef, score).catch(() => { /* 이미 저장돼 있으면 무시 */ });
  return score;
}

// 힌트 보기 10개 만들기 (출제자만)
//  1) AI가 구간별 후보 단어를 넉넉히 만들고  2) 실제 채점(/api/judge)으로 점수를 매겨 저장해 두고
//  3) 점수에 맞춰 1구간 3개 + 나머지 구간 7개를 골라 섞어서 내 비밀 공간에 단어만 저장 (점수는 저장·표시 안 함)
//  점수를 미리 저장해 두기 때문에, 보기 단어를 힌트로 내면 고를 때 매긴 점수가 그대로 나와요.
async function makeSuggestions() {
  const g = room.game;
  if (g.stage !== 'hint' || (room.turn || {}).presenter !== me.uid || suggesting) return;
  const hidden = secret.hidden && secret.hidden[g.round];
  if (!hidden) return toast('히든 워드를 찾을 수 없어요.');
  const saved = secret.suggest && secret.suggest[g.round];
  if (saved && saved.hidden === hidden) return;
  suggesting = true; render();
  try {
    const r = await fetchSlow('/api/suggest', { a: hidden }, 25000);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.candidates) throw new Error(j.error || '후보 단어를 받지 못했어요');
    const words = [...new Set(Object.values(j.candidates).flat())]
      .map(norm).filter((w) => isHangulNoun(w) && w !== hidden && !w.includes(hidden)).slice(0, 30);
    if (!words.length) throw new Error('후보 단어가 없어요');
    const scores = await scoreMany(hidden, words);
    const pick = pickSuggestions(scores);
    if (!pick.length) throw new Error('후보 점수를 받지 못했어요');
    await set(ref(db, `secrets/${code}/${me.uid}/suggest/${g.round}`), { hidden, words: pick });
  } catch (e) { toast('보기를 만들지 못했어요. 다시 눌러 주세요. (' + e.message + ')'); }
  finally { suggesting = false; render(); }
}

// 서버에 묻되, 너무 오래 걸리면 기다리지 않고 '다시 눌러 주세요'로 (보기 버튼이 한없이 '만드는 중'에 머물지 않게)
async function fetchSlow(url, body, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'AI가 지금 바빠요' : '연결이 불안정해요');
  } finally { clearTimeout(timer); }
}

// 여러 단어 점수: 저장된 점수는 그대로 쓰고, 없는 것만 한 번에 채점해서 저장
async function scoreMany(hidden, words) {
  const scores = {};
  await Promise.all(words.map(async (w) => {
    try {
      const c = await get(ref(db, `simcache/${SCORE_VERSION}/${hidden}/${w}`));
      if (c.exists() && Number.isFinite(c.val())) scores[w] = c.val();
    } catch (e) { /* 못 읽으면 새로 채점 */ }
  }));
  const ask = words.filter((w) => !(w in scores));
  if (ask.length) {
    const r = await fetchSlow('/api/judge', { a: hidden, b: ask }, 40000);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !Array.isArray(j.results)) throw new Error(j.error || '채점에 실패했어요');
    j.results.forEach((x) => {
      if (!x || !ask.includes(x.word) || !Number.isFinite(x.score)) return;
      scores[x.word] = x.score;
      set(ref(db, `simcache/${SCORE_VERSION}/${hidden}/${x.word}`), x.score).catch(() => { /* 이미 저장돼 있으면 무시 */ });
    });
  }
  return scores;
}

// 구간별 개수에 맞춰 고르기. 어떤 구간이 모자라면 1구간이 아닌 남은 단어(점수 높은 순)로 채움
function pickSuggestions(scores) {
  const byBand = { 1: [], 2: [], 3: [], 4: [], 5: [] };
  Object.entries(scores).forEach(([w, s]) => byBand[bandOf(s)].push(w));
  Object.keys(byBand).forEach((b) => { byBand[b] = shuffle(byBand[b]); });
  const out = [];
  SUGGEST_PLAN.forEach(([b, n]) => out.push(...byBand[b].splice(0, n)));
  const total = SUGGEST_PLAN.reduce((s, [, n]) => s + n, 0);
  const rest = [2, 3, 4].flatMap((b) => byBand[b]).sort((a, b) => scores[b] - scores[a]);   // 관계없는 말(5구간)로는 채우지 않음
  while (out.length < total && rest.length) out.push(rest.shift());
  return shuffle(out);
}

function suggestBox(g) {
  const hidden = secret.hidden && secret.hidden[g.round];
  const s = secret.suggest && secret.suggest[g.round];
  if (!s || s.hidden !== hidden || !Array.isArray(s.words)) {
    return `<button class="btn block" data-act="suggest" ${suggesting ? 'disabled' : ''}>${suggesting ? '💡 보기 만드는 중… (5초쯤 걸려요)' : '💡 뭘 낼지 모르겠으면 보기 10개 보기'}</button>`;
  }
  const used = Object.values((room.turn && room.turn.hints) || {}).map((h) => h.word);
  return `<p class="muted">💡 보기를 누르면 힌트 칸에 들어가요. 점수는 내기 전까지 알 수 없어요.</p>
    <div class="words">${s.words.map((w) => `<button class="btn word-btn" data-act="usehint" data-w="${esc(w)}" ${used.includes(w) ? 'disabled' : ''}>${esc(w)}</button>`).join('')}</div>`;
}

// 힌트 단계 종료: 90점 미달이면 이번 차수 최고 점수 힌트를 '강제 공개'로 표시하고 추리로
async function endHintPhase() {
  const ph = phaseHints();
  const upd = {};
  const solved = ph.some(([, h]) => h.score >= SOLVE_SCORE);
  if (!solved && ph.length) {
    const top = ph.reduce((a, b) => (b[1].score > a[1].score ? b : a));
    upd[`turn/hints/${top[0]}/forced`] = true;
  }
  upd['game/stage'] = 'guess';
  upd['game/deadline'] = now() + rulesFor(room.game.round).guessSec * 1000;
  await update(R(), upd);
}

async function submitGuess() {
  const g = room.game, t = room.turn || {}, meP = P(me.uid);
  if (g.stage !== 'guess' || t.presenter === me.uid || !roundPlayers(g).includes(me.uid)) return;
  if (submittedMap()[me.uid]) return toast('이미 제출했어요.');
  if (now() > g.deadline) return toast('추리 시간이 끝났어요.');
  const w1 = norm(document.getElementById('g1').value);
  const pieceBox = document.getElementById('usePiece');
  const usePiece = !!(pieceBox && pieceBox.checked);
  const w2 = usePiece ? norm(document.getElementById('g2').value) : '';
  if (!w1) return toast('정답이라고 생각하는 단어를 적어 주세요.');
  if (usePiece) {
    if ((meP.pieces || 0) < 1) return toast('남은 피스가 없어요.');
    if (t.pieceUsed && t.pieceUsed[me.uid]) return toast('이 히든 워드에는 이미 피스를 썼어요.');
    if (!w2) return toast('피스를 쓰려면 추가 답안도 적어 주세요.');
    if (w2 === w1) return toast('추가 답안은 첫 답과 달라야 해요.');
  }
  const words = usePiece ? [w1, w2] : [w1];
  // 답안은 본인과 출제자만 읽을 수 있는 곳에 저장 (다른 참가자에게 실시간 노출 안 됨)
  await set(ref(db, `guesses/${code}/${me.uid}/${guessKey(g)}`), { words, piece: usePiece });
  const upd = { [`turn/submitted/${g.phase}/${me.uid}`]: true };
  if (usePiece) {
    upd[`players/${me.uid}/pieces`] = (meP.pieces || 0) - 1;
    upd[`turn/pieceUsed/${me.uid}`] = true;
  }
  await update(R(), upd);
}

async function grade() {
  const g = room.game, t = room.turn || {};
  const hiddenRaw = secret.hidden && secret.hidden[g.round];
  const hidden = norm(hiddenRaw);
  const m = mult(g.round);
  const isSd = g.round === SD_ROUND;
  const rules = rulesFor(g.round);
  const sub = submittedMap();
  const key = guessKey(g);
  const reveals = {};
  const correct = [];
  for (const u of roundPlayers(g)) {
    if (u === t.presenter) continue;
    if (!sub[u]) { if (players()[u]) reveals[u] = { none: true }; continue; }
    const s = await get(ref(db, `guesses/${code}/${u}/${key}`));
    const v = s.val() || { words: [] };
    const ok = (v.words || []).some((w) => norm(w) === hidden);
    reveals[u] = { words: v.words || [], piece: !!v.piece, correct: ok };
    if (ok) correct.push(u);
  }
  const upd = {};
  const hintsSeen = Object.keys(t.hints || {}).length;   // 정답을 맞힌 시점까지 공개된 힌트 수
  let award, turnOver;
  if (correct.length) {
    const pts = GUESS_POINTS[g.phase] * m;
    correct.forEach((u) => {
      const p = P(u);
      if (isSd) {
        const sd = p.sd || {};
        upd[`players/${u}/sd`] = { score: (sd.score || 0) + pts, hints: (sd.hints || 0) + hintsSeen, solved: true };
      } else {
        const st = p.stats || {};
        upd[`players/${u}/score`] = (p.score || 0) + pts;
        upd[`players/${u}/stats/correct`] = (st.correct || 0) + 1;
        upd[`players/${u}/stats/c${g.phase}`] = (st[`c${g.phase}`] || 0) + 1;
      }
    });
    award = { type: 'solved', uids: correct, points: pts };
    turnOver = true;                            // 정답자가 나오면 출제자 턴 종료, 방어 점수 없음
  } else {
    const pts = DEFEND_POINTS[g.phase] * m;
    const p = P(me.uid);
    if (isSd) {
      const sd = p.sd || {};
      upd[`players/${me.uid}/sd/score`] = (sd.score || 0) + pts;
    } else {
      upd[`players/${me.uid}/score`] = (p.score || 0) + pts;
      upd[`players/${me.uid}/stats/defend`] = ((p.stats || {}).defend || 0) + 1;
    }
    award = { type: 'defend', points: pts };
    turnOver = g.phase >= rules.maxPhases;
  }
  // 목표 점수 확인 (서든데스 제외): 누군가 목표에 도달하면 이 결과를 보여 준 뒤 게임 종료 (동점이면 동점 규칙 적용)
  if (!isSd) {
    const target = Number(settings().target) || DEFAULTS.target;
    const reached = playerIds().some((u) => {
      const v = upd[`players/${u}/score`] != null ? upd[`players/${u}/score`] : (P(u).score || 0);
      return v >= target;
    });
    if (reached) { upd['game/endAfter'] = 'target'; turnOver = true; }
  }
  if (turnOver) {
    upd['turn/answer'] = hiddenRaw;
    // 라운드 결과 화면용 기록: 출제자·히든 워드·결과·이 차례에서 각자 얻은 점수
    const all = { ...(t.results || {}), [g.phase]: award };
    const gains = {};
    Object.values(all).forEach((a) => {
      if (!a) return;
      if (a.type === 'solved') a.uids.forEach((u) => { gains[u] = (gains[u] || 0) + a.points; });
      else gains[t.presenter] = (gains[t.presenter] || 0) + a.points;
    });
    // 이 차례에 나온 힌트와 점수 (낸 순서대로, 차수·강제 공개 표시 포함)
    const th = t.hints || {};
    const hints = Object.keys(th).sort().map((id) => ({ w: th[id].word, s: th[id].score, p: th[id].phase, f: !!th[id].forced }));
    upd[`game/history/${g.round}_${g.turnIdx}`] = {
      round: g.round, turnIdx: g.turnIdx, presenter: t.presenter, answer: hiddenRaw,
      solved: award.type === 'solved', uids: award.uids || [], phase: g.phase, gains, hints,
    };
  }
  upd[`turn/reveals/${g.phase}`] = reveals;
  upd[`turn/results/${g.phase}`] = award;
  upd['game/stage'] = 'result';
  upd['game/turnOver'] = turnOver;
  upd['game/resultUntil'] = now() + (turnOver ? 10000 : 8000);
  await update(R(), upd);
}

async function advance() {
  const g = room.game;
  if (g.endAfter === 'target') {
    await finishGame('target');
    return;
  }
  if (!g.turnOver) {
    await update(R('game'), { stage: 'hint', phase: g.phase + 1, deadline: now() + rulesFor(g.round).hintSec * 1000 });
    return;
  }
  await beginTurn(g.turnIdx + 1, g.round);
}

// ───────── 화면 ─────────
function rulesCard() {
  return `<details class="card rules"><summary>📖 게임 방법 (처음이면 꼭 읽어 주세요)</summary>
    <h3>🎯 한 줄 요약</h3>
    <p>내가 고른 <b>비밀 단어(히든 워드)</b>를 힌트로 설명하고, 다른 사람의 비밀 단어는 힌트를 보고 맞히는 게임이에요. 힌트가 정답과 얼마나 비슷한지는 <b>AI가 0~100점</b>으로 알려줘요.</p>

    <h3>1. 준비</h3>
    <ul>
      <li>${MIN_PLAYERS}~${MAX_PLAYERS}명이 할 수 있어요. (3명 이상 추천)</li>
      <li>봉투를 하나 고르면 단어 ${WORDS_PER_ENVELOPE}개가 들어 있어요. 그중 하나를 <b>히든 워드</b>로 골라요. 나만 볼 수 있어요.</li>
      <li>게임은 <b>2라운드</b>예요. 라운드마다 모두 한 번씩 출제자가 돼요. 2라운드는 1라운드의 반대 순서예요.</li>
      <li>1라운드가 끝나면 차례마다 정답과 힌트 점수를 보여 줘요. 다 같이 본 뒤 <b>방장이 '2라운드 시작'</b>을 누르면 넘어가요.</li>
    </ul>

    <h3>2. 출제자: 힌트 내기</h3>
    <ul>
      <li>내 히든 워드와 관련된 <b>한글 명사</b>를 힌트로 내요. 힌트와 점수는 모두에게 보여요. (히든 워드 그대로는 낼 수 없어요)</li>
      <li>힌트가 <b>${SOLVE_SCORE}점 이상</b>(거의 같은 뜻)이 나오면 힌트가 바로 끝나요.</li>
      <li>그렇지 않으면 <b>${HINT_MAX}개를 다 내거나 15분</b>이 지날 때까지 계속 내야 해요. 끝나면 가장 높은 점수의 힌트에 <b>'강제 공개'</b> 표시가 붙어요.</li>
      <li>💡 너무 가까운 힌트를 내면 다들 맞히고, 너무 먼 힌트만 내면 ${HINT_MAX}개를 채워야 해요.</li>
      <li>💡 뭘 낼지 모르겠으면 <b>'보기 10개 보기'</b>를 눌러요. 아주 가까운 말부터 먼 말까지 섞여 나오고, 점수는 내기 전까지 알 수 없어요. 보기는 출제자에게만 보여요.</li>
    </ul>

    <h3>3. 나머지 사람: 정답 맞히기</h3>
    <ul>
      <li>5분 안에 정답이라고 생각하는 단어를 적어요. 모두 내거나 시간이 끝나면 <b>동시에 공개</b>돼요.</li>
      <li>정답은 <b>글자가 똑같아야</b> 인정돼요. (띄어쓰기는 상관없음) 뜻이 같아도 다른 말이면 틀려요. (예: 정답이 '계란'인데 '달걀'이라고 쓰면 오답)</li>
      <li><b>피스</b>를 1개 쓰면 답을 하나 더 적을 수 있어요. (출제자 한 명당 1번)</li>
      <li>아무도 못 맞히면 2차, 3차 힌트가 이어져요. (출제자 한 명당 최대 3차)</li>
    </ul>

    <h3>4. 점수</h3>
    <ul>
      <li>맞힌 사람: 1차 <b>6점</b> · 2차 <b>3점</b> · 3차 <b>1점</b> (누군가 맞히면 그 출제자 차례 끝)</li>
      <li>아무도 못 맞히면 출제자가 막아낸 점수: 1차 <b>1점</b> · 2차 <b>2점</b> · 3차 <b>3점</b> (쌓여요)</li>
      <li>2라운드는 모든 점수가 <b>2배</b>예요.</li>
    </ul>

    <h3>5. 게임 끝 · 승부</h3>
    <ul>
      <li>누군가 <b>목표 점수</b>(라이트 15 / 스탠다드 25 / 하드코어 40)에 도달하면 바로 끝나요. 아니면 2라운드가 끝날 때 점수로 순위를 정해요.</li>
      <li>1등이 동점이면 ① 정답 횟수 → ② 더 빠른 차수에 맞힌 횟수 → ③ 막아낸 횟수 → ④ 남은 피스 순으로 비교해요.</li>
      <li>그래도 같으면 동점자끼리 <b>서든데스</b>! 한 번씩 더 출제해요. (최대 2차, 힌트 5개·2분, 추리 2분, 점수 1배) 서든데스 점수 → 정답을 맞힐 때 본 힌트가 적은 사람 순으로 정하고, 그래도 같으면 공동 우승이에요.</li>
    </ul>

    <h3>6. 연결이 끊겼을 때</h3>
    <ul>
      <li>잠깐 끊겼어도 <b>내 출제 차례 전에</b> 돌아오면 봉투와 히든 워드를 고를 수 있어요.</li>
      <li>출제자가 1분 넘게 끊기면 그 차례는 건너뛰어요. 방장이 끊기면 다음 사람이 방장이 돼요.</li>
    </ul>
  </details>`;
}

function topbar() {
  return `<div class="topbar"><a href="../../">← 브레인 라운지</a><span>방 <span class="code">${esc(code)}</span></span></div>`;
}

function scoreboard() {
  const ids = playerIds().sort((a, b) => (P(b).score || 0) - (P(a).score || 0));
  const showPieces = room.meta.status !== 'lobby';
  const tgt = Number(settings().target) || DEFAULTS.target;
  const g = room.game || {};
  const sdOn = g.round === SD_ROUND && room.meta.status === 'playing';
  return `<div class="card"><h2>점수 <span class="muted">· 목표 ${tgt}점 (${TARGETS[tgt] || ''})</span></h2><ul class="players">${ids.map((u) => {
    const p = P(u);
    const sdTxt = sdOn && (g.sdOrder || []).includes(u) ? ` · <span class="badge forced-badge">서든데스 ${(p.sd && p.sd.score) || 0}점</span>` : '';
    return `<li><span><i class="dot ${online(u) ? '' : 'off'}"></i>${esc(p.name)}${u === room.meta.host ? '<span class="badge">방장</span>' : ''}${u === me.uid ? '<span class="badge me">나</span>' : ''}</span>
      <span>${showPieces ? `<span class="muted">피스 ${p.pieces || 0}</span> · ` : ''}<span class="score">${p.score || 0}점</span>${sdTxt}</span></li>`;
  }).join('')}</ul></div>`;
}

function lobbyView() {
  const st = settings(), host = isHost(), n = playerIds().length;
  const link = `${location.origin}${location.pathname}?room=${code}`;
  const opt = [0, 1, 2, 3, 5].map((v) => `<option value="${v}" ${Number(st.pieces) === v ? 'selected' : ''}>${v}개</option>`).join('');
  return `
  <div class="card">
    <h1>🔍 히든 워드 대기실</h1>
    <p class="muted">아래 링크를 친구들에게 보내 주세요. (${n}/${MAX_PLAYERS}명)</p>
    ${n === 2 ? '<p class="error">💡 3명 이상 플레이를 추천합니다. 2명이면 추리하는 사람이 1명뿐이라 출제자 방어가 유리해요.</p>' : ''}
    <div class="row"><input id="link" readonly value="${esc(link)}"><button class="btn" data-act="copy">복사</button></div>
  </div>
  <div class="card">
    <h2>설정 ${host ? '' : '<span class="muted">(방장만 바꿀 수 있어요)</span>'}</h2>
    <label>목표 점수 (먼저 도달하면 게임 종료)</label><select data-setting="target" ${host ? '' : 'disabled'}>${Object.keys(TARGETS).map((v) => `<option value="${v}" ${Number(st.target) === Number(v) ? 'selected' : ''}>${TARGETS[v]} (${v}점)</option>`).join('')}</select>
    <label>1인당 피스</label><select data-setting="pieces" ${host ? '' : 'disabled'}>${opt}</select>
    <p class="muted">힌트 차수마다 최대 ${HINT_MAX}개 · 15분, 추리 5분 · 동점이면 기록 비교 후 서든데스</p>
    ${host
      ? `<button class="btn primary block" data-act="start" ${n < MIN_PLAYERS ? 'disabled' : ''}>${n < MIN_PLAYERS ? `${MIN_PLAYERS}명 이상 모이면 시작할 수 있어요` : '게임 시작'}</button>`
      : '<p class="muted">방장이 시작하기를 기다리는 중…</p>'}
  </div>
  ${rulesCard()}`;
}

function envelopeView() {
  const g = room.game, claims = room.claims || {};
  const myK = Object.keys(claims).find((k) => claims[k] === me.uid);
  const waiting = g.order.filter((u) => online(u) && !P(u).gotEnv).map(pname);
  let body;
  if (!g.order.includes(me.uid)) body = '<p class="muted">이번 판에는 참여하지 않아요.</p>';
  else if (myK != null) body = `<p>봉투 <b>${Number(myK) + 1}번</b>을 골랐어요. ${secret.envelope ? '' : '단어를 받는 중…'}</p>
      <p class="muted">다른 사람이 고르기를 기다리는 중… (${waiting.map(esc).join(', ') || '곧 시작해요'})</p>`;
  else {
    const btns = [];
    for (let k = 0; k < g.envCount; k++) {
      const taken = !!claims[k];
      btns.push(`<button class="btn word-btn" data-act="envelope" data-k="${k}" ${taken ? 'disabled' : ''}>✉️ ${k + 1}${taken ? '<br><small>선택됨</small>' : ''}</button>`);
    }
    body = `<p>봉투 하나를 골라 주세요. 봉투마다 단어 ${WORDS_PER_ENVELOPE}개가 들어 있고, 안의 단어는 나만 볼 수 있어요.</p><div class="words">${btns.join('')}</div>`;
  }
  return `<div class="card"><h1>✉️ 봉투 고르기</h1>${body}</div>`;
}

// 늦게 돌아온 사람: 봉투나 히든 워드를 아직 안 골랐으면 (자기 차례 전까지) 고를 수 있게
function latePanel() {
  const g = room.game || {};
  if (!roundPlayers(g).includes(me.uid)) return '';
  if (!P(me.uid).gotEnv) {
    if (g.round === SD_ROUND) return '';
    const claims = room.claims || {};
    const mine = Object.keys(claims).find((k) => claims[k] === me.uid);
    if (mine != null) return '<div class="card"><p>봉투를 골랐어요. 단어를 받는 중…</p></div>';
    if (g.stage !== 'pick' && turnOrder(g.round).indexOf(me.uid) <= g.turnIdx) return '';
    const btns = [];
    for (let k = 0; k < g.envCount; k++) if (!claims[k]) btns.push(`<button class="btn word-btn" data-act="envelope" data-k="${k}">✉️ ${k + 1}</button>`);
    if (!btns.length) return '';
    return `<div class="card"><h2>✉️ 아직 봉투를 안 고르셨어요</h2><p class="muted">내 출제 차례가 오기 전에 골라 주세요.</p><div class="words">${btns.join('')}</div></div>`;
  }
  if (g.stage === 'pick' || !canPickNow()) return '';
  const words = (secret.envelope || []).filter((w) => !usedWords().includes(w));
  return `<div class="card"><h2>✉️ 아직 히든 워드를 안 고르셨어요</h2><p class="muted">내 출제 차례가 오기 전에 골라 주세요. 다른 사람에게는 보이지 않아요.</p>
    <div class="words">${words.map((w) => `<button class="btn word-btn" data-act="pick" data-w="${esc(w)}">${esc(w)}</button>`).join('')}</div></div>`;
}

function pickView() {
  const g = room.game;
  const isSd = g.round === SD_ROUND;
  const mine = P(me.uid).picked && P(me.uid).picked[g.round];
  const waiting = roundPlayers(g).filter((u) => online(u) && P(u).gotEnv && !(P(u).picked && P(u).picked[g.round]));
  const words = (secret.envelope || []).filter((w) => !usedWords().includes(w));
  const title = isSd ? '⚔️ 서든데스' : `✉️ ${g.round}라운드`;
  const badge = isSd ? '<span class="badge">동점자끼리 · 최대 2차 · 힌트 5개 · 1배</span>' : (g.round === 2 ? '<span class="badge">점수 2배 · 역순</span>' : '');
  let body;
  if (!roundPlayers(g).includes(me.uid)) body = isSd
    ? `<p class="muted">1위 동점자 (${(g.sdOrder || []).map(pname).map(esc).join(', ')}) 끼리 서든데스를 해요. 구경해 주세요!</p>`
    : '<p class="muted">이번 판에는 참여하지 않아요.</p>';
  else if (!P(me.uid).gotEnv) body = latePanelEnvelopeOnly();
  else if (mine) body = `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div><p class="muted">다른 사람이 고르기를 기다리는 중… (${waiting.map(pname).map(esc).join(', ') || '곧 시작해요'})</p>`;
  else body = `${isSd ? '<p>동점이라 <b>서든데스</b>로 승부를 가려요!</p>' : ''}<p>봉투 속 단어 중 <b>${isSd ? '서든데스' : g.round + '라운드'} 히든 워드</b>를 하나 골라 주세요. 다른 사람에게는 보이지 않아요.</p>
    <div class="words">${words.map((w) => `<button class="btn word-btn" data-act="pick" data-w="${esc(w)}">${esc(w)}</button>`).join('')}</div>`;
  return `<div class="card"><h1>${title} ${badge}</h1>${body}</div>`;
}
function latePanelEnvelopeOnly() {
  const html = latePanel();
  return html ? html.replace('<div class="card">', '<div>') : '<p class="muted">봉투를 받는 중…</p>';
}

function hintList() {
  const t = room.turn || {}, hints = t.hints || {};
  const ids = Object.keys(hints).sort();
  if (!ids.length) return '<p class="muted">아직 힌트가 없어요.</p>';
  let html = '', curPhase = 0, n = 0;
  ids.forEach((id) => {
    const h = hints[id];
    if (h.phase !== curPhase) { if (curPhase) html += '</ul>'; curPhase = h.phase; n = 0; html += `<h3>${h.phase}차 힌트</h3><ul class="hints">`; }
    n++;
    html += `<li class="${h.forced ? 'forced' : ''}"><span class="n">${n}</span>
      <span class="w">${esc(h.word)}${h.forced ? ' <span class="badge forced-badge">강제 공개</span>' : ''}</span>
      <div class="bar ${h.score >= SOLVE_SCORE ? 'hot' : ''}"><i style="width:${h.score}%"></i><b>${h.score}</b></div></li>`;
  });
  return html + '</ul>';
}

function turnView() {
  const g = room.game, t = room.turn || {};
  const pres = t.presenter, amP = pres === me.uid, inGame = roundPlayers(g).includes(me.uid);
  const rules = rulesFor(g.round);
  const isSd = g.round === SD_ROUND;
  const meP = P(me.uid);
  const order = turnOrder(g.round);
  let main = '';

  if (g.stage === 'hint') {
    const ph = phaseHints();
    if (amP) {
      main = `<p>히든 워드와 관련된 한글 명사를 힌트로 내세요. 힌트와 점수는 모두에게 공개돼요.</p>
        <form data-act="hint" class="row"><input id="hintIn" maxlength="12" autocomplete="off" placeholder="힌트 단어" ${sending ? 'disabled' : ''}>
        <button class="btn primary" type="submit" ${sending ? 'disabled' : ''}>${sending ? '계산 중…' : '내기'}</button></form>
        <p class="muted">${ph.length}/${rules.hintMax}개 · ${SOLVE_SCORE}점 이상이 나오거나 ${rules.hintMax}개·${rules.hintSec / 60}분이 되면 추리로 넘어가요.</p>
        ${suggestBox(g)}`;
    } else {
      main = `<p><b>${esc(pname(pres))}</b>님이 힌트를 내는 중이에요. (${ph.length}/${rules.hintMax}개)</p>`;
    }
  } else if (g.stage === 'guess') {
    const sub = submittedMap();
    const doneList = guessers().filter((u) => sub[u]).map(pname);
    const pieceOk = (meP.pieces || 0) > 0 && !(t.pieceUsed && t.pieceUsed[me.uid]);
    if (amP || !inGame) {
      main = `<p>다른 사람들이 정답을 적는 중이에요.</p><p class="muted">제출: ${doneList.map(esc).join(', ') || '아직 없음'} (${doneList.length}/${guessers().length})</p>`;
    } else if (sub[me.uid]) {
      main = `<p>제출 완료!</p><p class="muted">시간이 끝나거나 모두 제출하면 동시에 공개돼요. (${doneList.length}/${guessers().length})</p>`;
    } else {
      main = `<p><b>${esc(pname(pres))}</b>님의 히든 워드는 뭘까요?</p>
        <form data-act="guess">
          <input id="g1" maxlength="12" autocomplete="off" placeholder="정답 단어">
          ${pieceOk ? `<label class="check"><input type="checkbox" id="usePiece"> 피스 1개 써서 추가 답안 내기 (남은 피스 ${meP.pieces}, 이 히든 워드에 1번만)</label>
          <input id="g2" maxlength="12" autocomplete="off" placeholder="추가 답안 (피스 사용 시)">` : `<p class="muted">${(meP.pieces || 0) > 0 ? '이 히든 워드에는 이미 피스를 썼어요.' : '남은 피스가 없어요.'}</p>`}
          <button class="btn primary block" type="submit">제출</button>
        </form>`;
    }
  } else if (g.stage === 'result') {
    const res = (t.results && t.results[g.phase]) || {};
    const rv = (t.reveals && t.reveals[g.phase]) || {};
    const list = Object.keys(rv).map((u) => {
      const v = rv[u];
      if (v.none) return `<li>${esc(pname(u))}: <span class="muted">무응답</span></li>`;
      return `<li>${esc(pname(u))}: ${(v.words || []).map((w) => (t.answer && norm(w) === norm(t.answer) ? `<span class="ok">${esc(w)} ✓</span>` : esc(w))).join(', ')}${v.piece ? ' <span class="badge">피스</span>' : ''}</li>`;
    }).join('');
    main = res.type === 'solved'
      ? `<p class="result good">🎉 ${res.uids.map(pname).map(esc).join(', ')} 정답! ${res.uids.length > 1 ? '각각 ' : ''}+${res.points}점</p>`
      : `<p class="result">아무도 못 맞혔어요. 출제자 ${esc(pname(pres))} 방어 +${res.points}점</p>${g.turnOver ? '' : `<p class="muted">곧 ${g.phase + 1}차 힌트가 시작돼요.</p>`}`;
    if (isSd) main = main.replace('점</p>', '점 (서든데스 점수)</p>');
    if (g.endAfter === 'target') main += `<p class="result good">🎯 목표 점수 도달! 곧 게임이 끝나요.</p>`;
    if (t.answer) main += `<p class="answer">히든 워드: <b>${esc(t.answer)}</b></p>`;
    main += `<h3>제출한 답</h3><ul class="guess-list">${list || '<li class="muted">추리할 사람이 없어요</li>'}</ul>`;
  }

  const deadline = g.stage === 'result' ? g.resultUntil : g.deadline;
  const stageName = { hint: `${g.phase}차 힌트`, guess: `${g.phase}차 추리`, result: `${g.phase}차 결과` }[g.stage] || '';
  const presOff = !online(pres);
  return `
  <div class="card">
    <div class="status"><h2>${isSd ? '⚔️ 서든데스' : `${g.round}라운드${g.round === 2 ? ' (2배)' : ''}`} · ${stageName}</h2><span class="timer" data-deadline="${deadline || 0}"></span></div>
    <p class="muted">출제자: <b>${esc(pname(pres))}</b> · ${g.turnIdx + 1}/${order.length}번째 차례</p>
    ${amP ? `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div>` : ''}
    ${main}
  </div>
  ${latePanel()}
  <div class="card"><h2>힌트</h2>${hintList()}</div>
  ${isHost() && !amP ? `<div class="card">${presOff ? '<p class="error">출제자 연결이 끊겼어요.</p>' : ''}<button class="btn danger" data-act="skip">이 출제자 차례 건너뛰기 (점수 없음)</button></div>` : ''}`;
}

// 라운드 결과: 차례별 히든 워드·결과와, 이번 라운드에 각자 얻은 점수
function roundSummary(round) {
  const g = room.game || {};
  const turns = Object.values(g.history || {}).filter((h) => h.round === round).sort((a, b) => a.turnIdx - b.turnIdx);
  if (!turns.length) return '<p class="muted">기록된 차례가 없어요.</p>';
  const gained = {};
  const rows = turns.map((h) => {
    Object.entries(h.gains || {}).forEach(([u, v]) => { gained[u] = (gained[u] || 0) + v; });
    const out = h.solved
      ? `<span class="ok">${(h.uids || []).map(pname).map(esc).join(', ')} 정답</span> <span class="muted">(${h.phase}차)</span>`
      : `<span class="muted">아무도 못 맞힘 → 방어 성공</span>`;
    // 힌트별 점수 (차수마다 한 줄)
    const hs = Array.isArray(h.hints) ? h.hints : Object.values(h.hints || {});
    const byPhase = {};
    hs.forEach((x) => { if (x) (byPhase[x.p] = byPhase[x.p] || []).push(x); });
    const hintRows = Object.keys(byPhase).sort((a, b) => a - b).map((p) => `<div class="hint-sum"><span class="ph">${p}차</span>${byPhase[p].map((x) =>
      `<span class="hs${x.s >= SOLVE_SCORE ? ' hot' : ''}${x.f ? ' forced' : ''}">${esc(x.w)} <b>${x.s}</b></span>`).join('')}</div>`).join('');
    return `<li>${esc(pname(h.presenter))}의 히든 워드 <b>${esc(h.answer)}</b> · ${out}${hintRows}</li>`;
  }).join('');
  const label = round === SD_ROUND ? '서든데스' : `${round}라운드`;
  const ids = playerIds().slice().sort((a, b) => (gained[b] || 0) - (gained[a] || 0));
  const pts = ids.map((u) => `<li><span>${esc(pname(u))}${u === me.uid ? '<span class="badge me">나</span>' : ''}</span><span class="score">+${gained[u] || 0}점</span></li>`).join('');
  return `<h3>${label} 차례별 결과</h3><ul class="guess-list">${rows}</ul>
    <h3>${label}에 얻은 점수</h3><ul class="players">${pts}</ul>`;
}

function roundEndView() {
  const g = room.game;
  return `<div class="card">
    <h2>📊 ${g.round}라운드 결과</h2>
    ${roundSummary(g.round)}
    ${isHost() ? '<button class="btn primary block" data-act="nextRound">2라운드 시작 (점수 2배 · 역순)</button>'
      : '<p class="muted">다 보셨으면 잠시 기다려 주세요. 방장이 \'2라운드 시작\'을 누르면 넘어가요.</p>'}
  </div>`;
}

function endView() {
  const g = room.game || {};
  const withSd = !!g.sdDone;
  const ranked = rankPlayers(withSd);
  const tgt = Number(settings().target) || DEFAULTS.target;
  const reason = g.endReason === 'target' ? `🎯 목표 점수 ${tgt}점 도달로 게임이 끝났어요.` : '2라운드가 모두 끝났어요.';
  const winners = ranked.filter((r) => r.rank === 1).map((r) => r.uid);
  // 1·2위 점수가 같았다면 무엇으로 갈렸는지 표시
  let decided = '';
  if (ranked.length > 1 && ranked[0].keys[0] === ranked[1].keys[0]) {
    const c = cmpKeys(ranked[0].keys, ranked[1].keys);
    decided = c.at >= 0 ? `<p class="muted">⚖️ 점수가 같아서 <b>${RANK_LABELS[c.at]}</b>(으)로 순위를 정했어요.</p>` : '<p class="muted">⚖️ 모든 기준이 같아서 공동 우승이에요.</p>';
  }
  const rows = ranked.map((r) => {
    const p = P(r.uid), st = p.stats || {};
    const sd = withSd && (g.sdOrder || []).includes(r.uid) ? ` · 서든데스 ${(p.sd && p.sd.score) || 0}점` : '';
    return `<li><span><b>${r.rank}위</b> ${esc(pname(r.uid))}${r.uid === me.uid ? '<span class="badge me">나</span>' : ''}
      <br><small class="muted">정답 ${st.correct || 0}회 (1차 ${st.c1 || 0} · 2차 ${st.c2 || 0} · 3차 ${st.c3 || 0}) · 방어 ${st.defend || 0}회 · 피스 ${p.pieceSnap != null ? p.pieceSnap : (p.pieces || 0)}${sd}</small></span>
      <span class="score">${p.score || 0}점</span></li>`;
  }).join('');
  return `<div class="card"><h1>🏆 게임 끝</h1><p class="muted">${reason}${withSd ? ' 동점이라 서든데스까지 했어요.' : ''}</p>
    <p class="result good">${winners.length > 1 ? '공동 우승' : '우승'}: ${winners.map(pname).map(esc).join(', ')} (${P(winners[0]).score || 0}점)</p>
    ${decided}
    <h3>최종 순위</h3><ul class="players">${rows}</ul>
    ${[1, 2, SD_ROUND].filter((r) => Object.values(g.history || {}).some((h) => h.round === r)).map((r) => `<details class="round-sum"${r === g.round ? ' open' : ''}><summary>${r === SD_ROUND ? '서든데스' : r + '라운드'} 결과 보기</summary>${roundSummary(r)}</details>`).join('')}
    ${isHost() ? '<button class="btn primary block" data-act="lobby">대기실로 돌아가서 다시 하기</button>' : '<p class="muted">방장이 다시 시작할 수 있어요.</p>'}</div>`;
}

function render() {
  if (!me || !code || !roomLoaded) return;
  if (!room || !room.meta) {
    app.innerHTML = `${topbar()}<div class="card"><h2>방을 찾을 수 없어요</h2><a class="btn" href="./">새 방 만들기</a></div>`;
    lastHtml = ''; return;
  }
  const g = room.game || {};
  let html = topbar();
  if (room.meta.status === 'lobby') html += lobbyView();
  else if (g.stage === 'end' || room.meta.status === 'ended') html += endView();
  else if (g.stage === 'envelope') html += envelopeView();
  else if (g.stage === 'pick') html += pickView();
  else if (g.stage === 'roundEnd') html += roundEndView();
  else html += turnView();
  html += scoreboard();
  patch(html);
}

// 입력 중인 글자가 지워지지 않게 화면 갱신
function patch(html) {
  if (html === lastHtml) return;
  const keep = {};
  app.querySelectorAll('input[id]').forEach((el) => { keep[el.id] = el.type === 'checkbox' ? el.checked : el.value; });
  const act = document.activeElement && document.activeElement.id;
  app.innerHTML = html; lastHtml = html;
  Object.keys(keep).forEach((id) => {
    const el = document.getElementById(id);
    if (!el || id === 'link') return;
    if (el.type === 'checkbox') el.checked = keep[id]; else el.value = keep[id];
  });
  if (act) { const el = document.getElementById(act); if (el && !el.disabled) el.focus(); }
  updateTimers();
}

function updateTimers() {
  document.querySelectorAll('.timer[data-deadline]').forEach((el) => {
    const d = Number(el.dataset.deadline);
    if (!d) { el.textContent = ''; return; }
    const left = Math.max(0, Math.ceil((d - now()) / 1000));
    el.textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
    el.classList.toggle('low', left <= 10);
  });
}

// ───────── 버튼·입력 처리 ─────────
const actions = {
  copy: () => {
    const v = document.getElementById('link').value;
    (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject())
      .then(() => toast('링크를 복사했어요!'))
      .catch(() => { const el = document.getElementById('link'); el.select(); toast('링크를 길게 눌러 복사해 주세요.'); });
  },
  start: () => { if (isHost()) startGame().catch((e) => toast('오류: ' + e.message)); },
  envelope: (d) => claimEnvelope(Number(d.k)).catch((e) => toast('오류: ' + e.message)),
  pick: (d) => pickWord(d.w).catch((e) => toast('오류: ' + e.message)),
  hint: () => submitHint(document.getElementById('hintIn').value),
  suggest: () => makeSuggestions().catch((e) => toast('오류: ' + e.message)),
  usehint: (d) => { const el = document.getElementById('hintIn'); if (el && !el.disabled) { el.value = d.w; el.focus(); } },
  guess: () => submitGuess().catch((e) => toast('오류: ' + e.message)),
  nextRound: () => {
    if (!isHost() || (room.game || {}).stage !== 'roundEnd') return;
    once('nextRound', () => lockedRun('nextRound', () => update(R('game'), { round: 2, turnIdx: 0, stage: 'pick', phase: 1, turnOver: false })));
  },
  skip: () => { if (isHost()) once('skip', () => lockedRun('skip', () => beginTurn(room.game.turnIdx + 1, room.game.round))); },
  lobby: () => { if (isHost()) update(R(), { 'meta/status': 'lobby', game: null, turn: null, claims: null, locks: null }); },
};

app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.tagName === 'FORM') return;
  e.preventDefault();
  if (b.disabled) return;
  const f = actions[b.dataset.act]; if (f) f(b.dataset);
});
app.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = actions[e.target.dataset.act]; if (f) f(e.target.dataset);
});
app.addEventListener('change', (e) => {
  const el = e.target;
  if (!el.dataset.setting || !isHost()) return;
  const v = Number(el.value);
  const upd = { [`meta/settings/${el.dataset.setting}`]: v };
  if (el.dataset.setting === 'pieces') playerIds().forEach((u) => { upd[`players/${u}/pieces`] = v; });
  update(R(), upd);
});

init();
