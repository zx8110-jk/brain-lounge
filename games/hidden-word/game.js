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
const SOLVE_SCORE = 95;                       // 이 점수 이상 힌트가 나오면 힌트 단계 즉시 종료
const HINT_MAX = 10;                          // 차수마다 힌트 최대 10개
const HINT_SEC = 15 * 60;                     // 힌트 단계 15분
const GUESS_SEC = 5 * 60;                     // 추리 단계 5분
const GUESS_POINTS = { 1: 6, 2: 3, 3: 1 };    // 정답자 점수 (1라운드)
const DEFEND_POINTS = { 1: 1, 2: 2, 3: 3 };   // 출제자 방어 점수 (1라운드)
const ROUND2_MULT = 2;
const DEFAULTS = { pieces: 2, target: 25 };  // 피스 기본 보유량(기존 규칙), 목표 점수 기본 스탠다드 25점
const TARGETS = { 15: '라이트', 25: '스탠다드', 40: '하드코어' };
const SCORE_VERSION = 'v2';                   // 채점 기준을 바꾸면 버전을 올려서 예전 저장 점수를 안 쓰게 함
const HOST_HANDOFF_MS = 10 * 1000;            // 방장이 10초 이상 끊기면 다음 사람에게 방장 위임
const PRESENTER_SKIP_MS = 60 * 1000;          // 출제자가 60초 이상 끊기면 그 차례 자동 건너뛰기
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ───────── 상태 ─────────
const app = document.getElementById('app');
let me = null, code = null, room = null, secret = {}, offset = 0;
let busy = false, sending = false, claiming = false, lastHtml = '', roomLoaded = false;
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
const turnOrder = (round) => { const o = (room.game && room.game.order) || []; return round === 2 ? o.slice().reverse() : o; };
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

  // 봉투 단계: 방장이 고른 봉투의 단어를 각자에게만 전달
  if (g.stage === 'envelope' && isHost()) {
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
    const waiting = g.order.filter((u) => online(u) && !P(u).gotEnv);
    if (!waiting.length) once('toPick', () => lockedRun('toPick', () => update(R('game'), { stage: 'pick' })));
    return;
  }

  // 히든 워드 고르기: 모두 고르면 방장이 첫 출제자 차례 시작
  if (g.stage === 'pick' && isHost()) {
    const waiting = g.order.filter((u) => online(u) && P(u).gotEnv && !(P(u).picked && P(u).picked[g.round]));
    if (!waiting.length) once('begin', () => lockedRun('begin', () => beginTurn(0, g.round)));
    return;
  }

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
      if (now() > g.deadline || ph.length >= HINT_MAX || ph.some(([, h]) => h.score >= SOLVE_SCORE)) once('endHint', () => lockedRun('endHint', endHintPhase));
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
  return g.order.filter((u) => u !== t.presenter && online(u));
}
function submittedMap() {
  const g = room.game;
  return (room.turn && room.turn.submitted && room.turn.submitted[g.phase]) || {};
}
function allGuessed() {
  const sub = submittedMap();
  return guessers().every((u) => sub[u]);
}

function makeEnvelopes(envCount) {
  const deck = shuffle(WORDS), envelopes = [];
  for (let i = 0; i < envCount; i++) envelopes.push(deck.slice(i * WORDS_PER_ENVELOPE, (i + 1) * WORDS_PER_ENVELOPE));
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
  const envelopes = makeEnvelopes(envCount);
  const upd = {};
  ps.forEach((uid) => {
    upd[`secrets/${code}/${uid}/envelope`] = null;
    upd[`secrets/${code}/${uid}/hidden`] = null;
    upd[`rooms/${code}/players/${uid}/score`] = 0;
    upd[`rooms/${code}/players/${uid}/pieces`] = st.pieces;
    upd[`rooms/${code}/players/${uid}/picked`] = null;
    upd[`rooms/${code}/players/${uid}/gotEnv`] = null;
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

async function pickWord(w) {
  const g = room.game;
  if (g.stage !== 'pick') return;
  const env = secret.envelope || [];
  if (!env.includes(w)) return;
  if (g.round === 2 && secret.hidden && secret.hidden[1] === w) return toast('1라운드에 쓴 단어는 다시 고를 수 없어요.');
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
      await update(R(), { 'game/round': 2, 'game/turnIdx': 0, 'game/stage': 'pick', 'game/phase': 1, 'game/turnOver': false, turn: null });
    } else {
      await update(R(), { 'game/stage': 'end', 'game/endReason': 'complete', 'meta/status': 'ended', turn: null });
    }
    return;
  }
  await update(R(), {
    'game/round': round, 'game/turnIdx': idx, 'game/stage': 'hint', 'game/phase': 1, 'game/turnOver': false,
    'game/deadline': now() + HINT_SEC * 1000,
    turn: { presenter: order[idx] },
  });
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
  if (phaseHints().length >= HINT_MAX || now() > g.deadline) return toast('이번 차수 힌트는 끝났어요.');
  if (phaseHints().some(([, h]) => h.score >= SOLVE_SCORE)) return;
  if (sending) return;
  sending = true; render();
  try {
    const score = await getScore(hidden, w);
    const g2 = room.game;
    // 계산하는 사이 단계가 바뀌었으면 기록하지 않음
    if (g2.stage !== 'hint' || g2.phase !== g.phase || g2.turnIdx !== g.turnIdx || g2.round !== g.round) return;
    if (phaseHints().length >= HINT_MAX) return;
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

// 힌트 단계 종료: 95점 미달이면 이번 차수 최고 점수 힌트를 '강제 공개'로 표시하고 추리로
async function endHintPhase() {
  const ph = phaseHints();
  const upd = {};
  const solved = ph.some(([, h]) => h.score >= SOLVE_SCORE);
  if (!solved && ph.length) {
    const top = ph.reduce((a, b) => (b[1].score > a[1].score ? b : a));
    upd[`turn/hints/${top[0]}/forced`] = true;
  }
  upd['game/stage'] = 'guess';
  upd['game/deadline'] = now() + GUESS_SEC * 1000;
  await update(R(), upd);
}

async function submitGuess() {
  const g = room.game, t = room.turn || {}, meP = P(me.uid);
  if (g.stage !== 'guess' || t.presenter === me.uid || !g.order.includes(me.uid)) return;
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
  const sub = submittedMap();
  const key = guessKey(g);
  const reveals = {};
  const correct = [];
  for (const u of g.order) {
    if (u === t.presenter) continue;
    if (!sub[u]) { if (players()[u]) reveals[u] = { none: true }; continue; }
    const s = await get(ref(db, `guesses/${code}/${u}/${key}`));
    const v = s.val() || { words: [] };
    const ok = (v.words || []).some((w) => norm(w) === hidden);
    reveals[u] = { words: v.words || [], piece: !!v.piece, correct: ok };
    if (ok) correct.push(u);
  }
  const upd = {};
  let award, turnOver;
  if (correct.length) {
    const pts = GUESS_POINTS[g.phase] * m;
    correct.forEach((u) => { upd[`players/${u}/score`] = (P(u).score || 0) + pts; });
    award = { type: 'solved', uids: correct, points: pts };
    turnOver = true;                            // 정답자가 나오면 출제자 턴 종료, 방어 점수 없음
  } else {
    const pts = DEFEND_POINTS[g.phase] * m;
    upd[`players/${me.uid}/score`] = (P(me.uid).score || 0) + pts;
    award = { type: 'defend', points: pts };
    turnOver = g.phase >= MAX_PHASES;
  }
  // 목표 점수 확인: 점수가 바뀐 뒤 누군가 목표에 도달하면 이 결과를 보여 준 뒤 게임 종료
  const target = Number(settings().target) || DEFAULTS.target;
  const after = {};
  playerIds().forEach((u) => { after[u] = upd[`players/${u}/score`] != null ? upd[`players/${u}/score`] : (P(u).score || 0); });
  const reached = Object.keys(after).filter((u) => after[u] >= target);
  if (reached.length) { upd['game/endAfter'] = 'target'; turnOver = true; }
  if (turnOver) upd['turn/answer'] = hiddenRaw;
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
    await update(R(), { 'game/stage': 'end', 'game/endReason': 'target', 'meta/status': 'ended', turn: null });
    return;
  }
  if (!g.turnOver) {
    await update(R('game'), { stage: 'hint', phase: g.phase + 1, deadline: now() + HINT_SEC * 1000 });
    return;
  }
  await beginTurn(g.turnIdx + 1, g.round);
}

// ───────── 화면 ─────────
function rulesCard() {
  return `<details class="card"><summary>게임 방법</summary><ul>
    <li>${MIN_PLAYERS}~${MAX_PLAYERS}명. 참가자 수보다 1개 많은 봉투(각 단어 ${WORDS_PER_ENVELOPE}개) 중 하나를 고르고, 그 안에서 <b>히든 워드</b>를 몰래 골라요.</li>
    <li>2라운드 동안 모두 라운드마다 한 번씩 출제자가 돼요. 1라운드 순서는 무작위, <b>2라운드는 1라운드의 역순</b>이에요.</li>
    <li>출제자는 한글 명사 힌트를 내요. 힌트와 AI 유사도(0~100)는 모두에게 공개돼요.</li>
    <li>${SOLVE_SCORE}점 이상 힌트가 나오면 힌트 단계가 바로 끝나요. 아니면 <b>${HINT_MAX}개 또는 15분</b>이 될 때까지 계속 내야 하고, 끝나면 최고 점수 힌트가 <b>강제 공개</b>로 표시돼요.</li>
    <li>추리 5분: 나머지 사람이 답을 적어 동시에 공개해요. <b>피스</b> 1개로 한 히든 워드당 1번, 추가 답안을 낼 수 있어요.</li>
    <li>정답자 점수: 1차 <b>6점</b>, 2차 <b>3점</b>, 3차 <b>1점</b> (맞히면 그 출제자 차례 끝)</li>
    <li>아무도 못 맞히면 출제자 방어 점수: 1차 <b>1점</b>, 2차 <b>2점</b>, 3차 <b>3점</b> (누적, 최대 3차)</li>
    <li>2라운드는 모든 점수 <b>2배</b>예요.</li>
    <li>누군가 <b>목표 점수</b>(라이트 15 / 스탠다드 25 / 하드코어 40)에 도달하면 바로 게임이 끝나요. 아무도 도달하지 못하면 2라운드가 끝난 뒤 점수로 순위를 정해요.</li>
  </ul></details>`;
}

function topbar() {
  return `<div class="topbar"><a href="../../">← 브레인 라운지</a><span>방 <span class="code">${esc(code)}</span></span></div>`;
}

function scoreboard() {
  const ids = playerIds().sort((a, b) => (P(b).score || 0) - (P(a).score || 0));
  const showPieces = room.meta.status !== 'lobby';
  const tgt = Number(settings().target) || DEFAULTS.target;
  return `<div class="card"><h2>점수 <span class="muted">· 목표 ${tgt}점 (${TARGETS[tgt] || ''})</span></h2><ul class="players">${ids.map((u) => {
    const p = P(u);
    return `<li><span><i class="dot ${online(u) ? '' : 'off'}"></i>${esc(p.name)}${u === room.meta.host ? '<span class="badge">방장</span>' : ''}${u === me.uid ? '<span class="badge me">나</span>' : ''}</span>
      <span>${showPieces ? `<span class="muted">피스 ${p.pieces || 0}</span> · ` : ''}<span class="score">${p.score || 0}점</span></span></li>`;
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
    <div class="row"><input id="link" readonly value="${esc(link)}"><button class="btn" data-act="copy">복사</button></div>
  </div>
  <div class="card">
    <h2>설정 ${host ? '' : '<span class="muted">(방장만 바꿀 수 있어요)</span>'}</h2>
    <label>목표 점수 (먼저 도달하면 게임 종료)</label><select data-setting="target" ${host ? '' : 'disabled'}>${Object.keys(TARGETS).map((v) => `<option value="${v}" ${Number(st.target) === Number(v) ? 'selected' : ''}>${TARGETS[v]} (${v}점)</option>`).join('')}</select>
    <label>1인당 피스</label><select data-setting="pieces" ${host ? '' : 'disabled'}>${opt}</select>
    <p class="muted">힌트 차수마다 최대 ${HINT_MAX}개 · 15분, 추리 5분</p>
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

function pickView() {
  const g = room.game;
  const env = secret.envelope || [];
  const prev = secret.hidden && secret.hidden[1];
  const mine = P(me.uid).picked && P(me.uid).picked[g.round];
  const waiting = g.order.filter((u) => online(u) && P(u).gotEnv && !(P(u).picked && P(u).picked[g.round]));
  const words = g.round === 2 ? env.filter((w) => w !== prev) : env;
  let body;
  if (!g.order.includes(me.uid) || !P(me.uid).gotEnv) body = '<p class="muted">이번 판에는 출제하지 않아요. 추리에는 참여할 수 있어요.</p>';
  else if (mine) body = `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div><p class="muted">다른 사람이 고르기를 기다리는 중… (${waiting.map(pname).map(esc).join(', ') || '곧 시작해요'})</p>`;
  else body = `<p>봉투 속 단어 중 <b>${g.round}라운드 히든 워드</b>를 하나 골라 주세요. 다른 사람에게는 보이지 않아요.</p>
    <div class="words">${words.map((w) => `<button class="btn word-btn" data-act="pick" data-w="${esc(w)}">${esc(w)}</button>`).join('')}</div>`;
  return `<div class="card"><h1>✉️ ${g.round}라운드 ${g.round === 2 ? '<span class="badge">점수 2배 · 역순</span>' : ''}</h1>${body}</div>`;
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
  const pres = t.presenter, amP = pres === me.uid, inGame = g.order.includes(me.uid);
  const meP = P(me.uid);
  const order = turnOrder(g.round);
  let main = '';

  if (g.stage === 'hint') {
    const ph = phaseHints();
    if (amP) {
      main = `<p>히든 워드와 관련된 한글 명사를 힌트로 내세요. 힌트와 점수는 모두에게 공개돼요.</p>
        <form data-act="hint" class="row"><input id="hintIn" maxlength="12" autocomplete="off" placeholder="힌트 단어" ${sending ? 'disabled' : ''}>
        <button class="btn primary" type="submit" ${sending ? 'disabled' : ''}>${sending ? '계산 중…' : '내기'}</button></form>
        <p class="muted">${ph.length}/${HINT_MAX}개 · ${SOLVE_SCORE}점 이상이 나오거나 ${HINT_MAX}개·15분이 되면 추리로 넘어가요.</p>`;
    } else {
      main = `<p><b>${esc(pname(pres))}</b>님이 힌트를 내는 중이에요. (${ph.length}/${HINT_MAX}개)</p>`;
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
    if (g.endAfter === 'target') main += `<p class="result good">🎯 목표 점수 도달! 곧 게임이 끝나요.</p>`;
    if (t.answer) main += `<p class="answer">히든 워드: <b>${esc(t.answer)}</b></p>`;
    main += `<h3>제출한 답</h3><ul class="guess-list">${list || '<li class="muted">추리할 사람이 없어요</li>'}</ul>`;
  }

  const deadline = g.stage === 'result' ? g.resultUntil : g.deadline;
  const stageName = { hint: `${g.phase}차 힌트`, guess: `${g.phase}차 추리`, result: `${g.phase}차 결과` }[g.stage] || '';
  const presOff = !online(pres);
  return `
  <div class="card">
    <div class="status"><h2>${g.round}라운드${g.round === 2 ? ' (2배)' : ''} · ${stageName}</h2><span class="timer" data-deadline="${deadline || 0}"></span></div>
    <p class="muted">출제자: <b>${esc(pname(pres))}</b> · ${g.turnIdx + 1}/${order.length}번째 차례</p>
    ${amP ? `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div>` : ''}
    ${main}
  </div>
  <div class="card"><h2>힌트</h2>${hintList()}</div>
  ${isHost() && !amP ? `<div class="card">${presOff ? '<p class="error">출제자 연결이 끊겼어요.</p>' : ''}<button class="btn danger" data-act="skip">이 출제자 차례 건너뛰기 (점수 없음)</button></div>` : ''}`;
}

function endView() {
  const g = room.game || {};
  const ids = playerIds().sort((a, b) => (P(b).score || 0) - (P(a).score || 0));
  const top = ids.length ? P(ids[0]).score || 0 : 0;
  const winners = ids.filter((u) => (P(u).score || 0) === top).map(pname);
  const tgt = Number(settings().target) || DEFAULTS.target;
  const reason = g.endReason === 'target' ? `🎯 목표 점수 ${tgt}점 도달로 게임이 끝났어요.` : '2라운드가 모두 끝났어요.';
  // 동점은 같은 순위 (예: 1, 1, 3)
  let rank = 0, prev = null;
  const rows = ids.map((u, i) => {
    const sc = P(u).score || 0;
    if (sc !== prev) { rank = i + 1; prev = sc; }
    return `<li><span><b>${rank}위</b> ${esc(pname(u))}${u === me.uid ? '<span class="badge me">나</span>' : ''}</span><span class="score">${sc}점</span></li>`;
  }).join('');
  return `<div class="card"><h1>🏆 게임 끝</h1><p class="muted">${reason}</p>
    <p class="result good">${winners.length > 1 ? '공동 우승' : '우승'}: ${winners.map(esc).join(', ')} (${top}점)</p>
    <h3>최종 순위</h3><ul class="players">${rows}</ul>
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
  guess: () => submitGuess().catch((e) => toast('오류: ' + e.message)),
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
