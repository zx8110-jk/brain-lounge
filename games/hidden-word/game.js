// 히든 워드 (데블스 플랜: 데드 어게인 5일차 메인 매치 규칙을 바탕으로 한 팬메이드 게임)
import {
  db, ensureUser, ref, set, get, update, push, onValue, onDisconnect, serverTimestamp
} from '../../js/firebase.js';
import { WORDS } from './words.js';

// ───────── 설정값 ─────────
const MAX_PLAYERS = 8;
const MAX_PHASES = 3;      // 한 출제자당 힌트 단계 (1차 1점, 2차 2점, 3차 3점)
const SOLVE_SCORE = 95;    // 이 점수 이상 힌트가 나오면 힌트 단계 즉시 종료
const DEFAULTS = { hintSec: 300, guessSec: 120, hintMax: 10, pieces: 2, reveal: 'top' };
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ───────── 상태 ─────────
const app = document.getElementById('app');
let me = null, code = null, room = null, secret = {}, offset = 0;
let busy = false, sending = false, lastHtml = '', roomLoaded = false;
const done = new Set();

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
const S = (p) => ref(db, `secrets/${code}/${me.uid}${p ? '/' + p : ''}`);
const settings = () => ({ ...DEFAULTS, ...((room && room.meta && room.meta.settings) || {}) });
const isHost = () => room && room.meta && room.meta.host === me.uid;
const players = () => room.players || {};
const pname = (uid) => (players()[uid] && players()[uid].name) || '(나간 사람)';
const online = (uid) => players()[uid] && players()[uid].online !== false;
const playerIds = () => Object.keys(players()).sort((a, b) => (players()[a].joinedAt || 0) - (players()[b].joinedAt || 0));

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}

// 같은 행동이 두 번 실행되지 않게 막기
function once(name, fn) {
  const g = (room && room.game) || {};
  const k = `${g.round}-${g.turnIdx}-${g.phase}-${g.stage}-${name}`;
  if (done.has(k) || busy) return;
  done.add(k); busy = true;
  Promise.resolve().then(fn)
    .catch((e) => { console.error(e); done.delete(k); toast('오류: ' + e.message); })
    .finally(() => { busy = false; });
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
      <p class="muted">내 단어는 숨기고, 상대의 단어는 찾아내는 게임이에요.</p>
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
  onValue(S(), (s) => { secret = s.val() || {}; render(); tick(); });
  setInterval(() => { updateTimers(); tick(); }, 1000);
}

// ───────── 자동 진행 (방장·출제자 화면이 담당) ─────────
function tick() {
  if (!room || !room.game || !room.meta || room.meta.status !== 'playing') return;
  const g = room.game, t = room.turn || {}, st = settings();

  if (g.stage === 'pick' && isHost()) {
    const waiting = g.order.filter((u) => online(u) && !(players()[u] && players()[u].picked && players()[u].picked[g.round]));
    if (!waiting.length) once('begin', () => beginTurn(0, g.round));
    return;
  }

  if (t.presenter === me.uid) {
    if (g.stage === 'hint') {
      const ph = phaseHints();
      if (now() > g.deadline || ph.length >= st.hintMax || ph.some(([, h]) => h.score >= SOLVE_SCORE)) once('endHint', endHintPhase);
    } else if (g.stage === 'guess') {
      if (allGuessed() || now() > g.deadline) once('grade', grade);
    } else if (g.stage === 'result') {
      if (now() > g.resultUntil) once('advance', advance);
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
function allGuessed() {
  const g = room.game, gs = (room.turn && room.turn.guesses && room.turn.guesses[g.phase]) || {};
  return guessers().every((u) => gs[u]);
}

async function startGame() {
  const ps = playerIds();
  if (ps.length < 2) { toast('2명 이상 있어야 시작할 수 있어요.'); return; }
  const st = settings();
  const order = shuffle(ps);
  const deck = shuffle(WORDS);
  const upd = {};
  order.forEach((uid, i) => {
    upd[`secrets/${code}/${uid}/envelope`] = deck.slice(i * 5, i * 5 + 5);
    upd[`secrets/${code}/${uid}/hidden`] = null;
    upd[`secrets/${code}/${uid}/hints`] = null;
    upd[`rooms/${code}/players/${uid}/score`] = 0;
    upd[`rooms/${code}/players/${uid}/pieces`] = st.pieces;
    upd[`rooms/${code}/players/${uid}/picked`] = null;
  });
  upd[`rooms/${code}/game`] = { order, round: 1, turnIdx: 0, stage: 'pick', phase: 1, turnOver: false };
  upd[`rooms/${code}/turn`] = null;
  upd[`rooms/${code}/meta/status`] = 'playing';
  await update(ref(db), upd);
}

async function pickWord(w) {
  const g = room.game;
  await update(ref(db), {
    [`secrets/${code}/${me.uid}/hidden/${g.round}`]: w,
    [`rooms/${code}/players/${me.uid}/picked/${g.round}`]: true,
  });
}

// idx번째 출제자부터 차례 시작 (히든 워드를 안 고른 사람은 건너뜀)
async function beginTurn(idx, round) {
  const order = room.game.order;
  while (idx < order.length && !(players()[order[idx]] && players()[order[idx]].picked && players()[order[idx]].picked[round])) idx++;
  if (idx >= order.length) {
    if (round === 1) {
      await update(R(), { 'game/round': 2, 'game/turnIdx': 0, 'game/stage': 'pick', 'game/phase': 1, 'game/turnOver': false, turn: null });
    } else {
      await update(R(), { 'game/stage': 'end', 'meta/status': 'ended', turn: null });
    }
    return;
  }
  await update(R(), {
    'game/round': round, 'game/turnIdx': idx, 'game/stage': 'hint', 'game/phase': 1, 'game/turnOver': false,
    'game/deadline': now() + settings().hintSec * 1000,
    turn: { presenter: order[idx] },
  });
}

async function submitHint(raw) {
  const g = room.game, st = settings();
  const w = norm(raw);
  const hidden = secret.hidden && secret.hidden[g.round];
  if (!hidden) return toast('히든 워드를 찾을 수 없어요.');
  if (!isHangulNoun(w)) return toast('힌트는 한글 명사 한 단어로 적어 주세요.');
  if (w === hidden) return toast('히든 워드 자체는 힌트로 낼 수 없어요.');
  const used = Object.keys((room.turn && room.turn.hints) || {}).map((id) => secret.hints && secret.hints[id]);
  if (used.includes(w)) return toast('이미 낸 힌트예요.');
  if (phaseHints().length >= st.hintMax) return;
  if (sending) return;
  sending = true; render();
  try {
    const r = await fetch('/api/similarity', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: hidden, b: [w] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || '유사도 계산 실패');
    const score = j.results[0].score;
    const g2 = room.game;
    if (g2.stage !== 'hint' || g2.phase !== g.phase || g2.turnIdx !== g.turnIdx || g2.round !== g.round) return;
    const id = push(R('turn/hints')).key;
    await update(ref(db), {
      [`secrets/${code}/${me.uid}/hints/${id}`]: w,
      [`rooms/${code}/turn/hints/${id}`]: { score, phase: g.phase },
    });
    const inp = document.getElementById('hintIn'); if (inp) inp.value = '';
  } catch (e) { toast('오류: ' + e.message); }
  finally { sending = false; render(); }
}

// 힌트 단계 끝: 가장 높은 점수의 힌트(또는 설정에 따라 전부)를 공개하고 추리 단계로
async function endHintPhase() {
  const g = room.game, st = settings();
  const ph = phaseHints();
  const texts = secret.hints || {};
  let reveal = [];
  if (st.reveal === 'all') reveal = ph;
  else if (ph.length) reveal = [ph.reduce((a, b) => (b[1].score > a[1].score ? b : a))];
  const upd = {};
  reveal.forEach(([id]) => { upd[`turn/hints/${id}/word`] = texts[id] || '?'; });
  upd['game/stage'] = 'guess';
  upd['game/deadline'] = now() + st.guessSec * 1000;
  await update(R(), upd);
}

async function submitGuess() {
  const g = room.game, me_ = players()[me.uid] || {};
  const w1 = norm(document.getElementById('g1').value);
  const usePiece = document.getElementById('usePiece') && document.getElementById('usePiece').checked;
  const w2 = usePiece ? norm(document.getElementById('g2').value) : '';
  if (!w1) return toast('정답이라고 생각하는 단어를 적어 주세요.');
  if (usePiece && !w2) return toast('피스를 쓰려면 두 번째 단어도 적어 주세요.');
  if (usePiece && (me_.pieces || 0) < 1) return toast('남은 피스가 없어요.');
  const words = usePiece ? [w1, w2] : [w1];
  const upd = { [`turn/guesses/${g.phase}/${me.uid}`]: { words, piece: !!usePiece } };
  if (usePiece) upd[`players/${me.uid}/pieces`] = (me_.pieces || 0) - 1;
  await update(R(), upd);
}

async function grade() {
  const g = room.game, t = room.turn || {};
  const hiddenRaw = secret.hidden && secret.hidden[g.round];
  const hidden = norm(hiddenRaw);
  const mult = g.round === 2 ? 2 : 1;
  const gs = (t.guesses && t.guesses[g.phase]) || {};
  const correct = Object.keys(gs).filter((u) => (gs[u].words || []).some((w) => norm(w) === hidden));
  const upd = {};
  let award, turnOver;
  if (correct.length) {
    correct.forEach((u) => { upd[`players/${u}/score`] = ((players()[u] && players()[u].score) || 0) + mult; });
    award = { type: 'solved', uids: correct, points: mult };
    turnOver = true;
  } else {
    const pts = g.phase * mult;
    upd[`players/${me.uid}/score`] = ((players()[me.uid] && players()[me.uid].score) || 0) + pts;
    award = { type: 'fail', points: pts };
    turnOver = g.phase >= MAX_PHASES;
  }
  if (turnOver) upd['turn/answer'] = hiddenRaw;
  upd[`turn/results/${g.phase}`] = award;
  upd['game/stage'] = 'result';
  upd['game/turnOver'] = turnOver;
  upd['game/resultUntil'] = now() + (turnOver ? 9000 : 7000);
  await update(R(), upd);
}

async function advance() {
  const g = room.game;
  if (!g.turnOver) {
    await update(R('game'), { stage: 'hint', phase: g.phase + 1, deadline: now() + settings().hintSec * 1000 });
    return;
  }
  await beginTurn(g.turnIdx + 1, g.round);
}

// ───────── 화면 ─────────
function rulesCard() {
  return `<details class="card"><summary>게임 방법</summary><ul>
    <li>각자 단어 5개가 든 봉투를 받고, 그중 하나를 <b>히든 워드</b>로 몰래 골라요.</li>
    <li>모두 한 번씩 출제자가 돼요. 출제자는 히든 워드와 관련된 <b>한글 명사</b> 힌트를 최대 10개 내요. (고유명사는 쓰지 않기로 약속해요.)</li>
    <li>힌트를 낼 때마다 AI가 히든 워드와의 <b>유사도(0~100)</b>를 매겨요. 다른 사람에게는 점수만 보여요.</li>
    <li>${SOLVE_SCORE}점 이상 힌트가 나오면 바로 힌트가 끝나요. 힌트 단계가 끝나면 <b>점수가 가장 높은 힌트 1개</b>가 공개돼요.</li>
    <li>나머지 사람은 정답을 적어 동시에 공개해요. <b>피스</b> 1개를 쓰면 단어를 1개 더 적을 수 있어요.</li>
    <li>맞힌 사람은 <b>+1점</b>, 그 출제자 차례는 끝나요. 아무도 못 맞히면 출제자가 1차 +1, 2차 +2, 3차 +3점을 얻고 다음 힌트 단계로 넘어가요.</li>
    <li>2라운드는 남은 단어 4개 중 새 히든 워드를 고르고, <b>점수가 2배</b>예요.</li>
  </ul></details>`;
}

function topbar() {
  return `<div class="topbar"><a href="../../">← 브레인 라운지</a><span>방 <span class="code">${esc(code)}</span></span></div>`;
}

function scoreboard() {
  const ids = playerIds().sort((a, b) => (players()[b].score || 0) - (players()[a].score || 0));
  const showPieces = room.meta.status !== 'lobby';
  return `<div class="card"><h2>점수</h2><ul class="players">${ids.map((u) => {
    const p = players()[u];
    return `<li><span><i class="dot ${online(u) ? '' : 'off'}"></i>${esc(p.name)}${u === room.meta.host ? '<span class="badge">방장</span>' : ''}${u === me.uid ? '<span class="badge me">나</span>' : ''}</span>
      <span>${showPieces ? `<span class="muted">피스 ${p.pieces || 0}</span> · ` : ''}<span class="score">${p.score || 0}점</span></span></li>`;
  }).join('')}</ul></div>`;
}

function lobbyView() {
  const st = settings(), host = isHost(), n = playerIds().length;
  const link = `${location.origin}${location.pathname}?room=${code}`;
  const opt = (key, list, fmt) => list.map((v) => `<option value="${v}" ${String(st[key]) === String(v) ? 'selected' : ''}>${fmt(v)}</option>`).join('');
  const min = (s) => (s >= 60 ? `${s / 60}분` : `${s}초`);
  return `
  <div class="card">
    <h1>🔍 히든 워드 대기실</h1>
    <p class="muted">아래 링크를 친구들에게 보내 주세요. (${n}/${MAX_PLAYERS}명)</p>
    <div class="row"><input id="link" readonly value="${esc(link)}"><button class="btn" data-act="copy">복사</button></div>
  </div>
  <div class="card">
    <h2>설정 ${host ? '' : '<span class="muted">(방장만 바꿀 수 있어요)</span>'}</h2>
    <div class="grid2">
      <div><label>힌트 시간 (단계마다)</label><select data-setting="hintSec" ${host ? '' : 'disabled'}>${opt('hintSec', [60, 120, 180, 300, 600, 900], min)}</select></div>
      <div><label>추리 시간</label><select data-setting="guessSec" ${host ? '' : 'disabled'}>${opt('guessSec', [30, 60, 120, 180, 300], min)}</select></div>
      <div><label>1인당 피스</label><select data-setting="pieces" ${host ? '' : 'disabled'}>${opt('pieces', [0, 1, 2, 3, 5], (v) => v + '개')}</select></div>
      <div><label>힌트 공개 방식</label><select data-setting="reveal" data-type="str" ${host ? '' : 'disabled'}>${opt('reveal', ['top', 'all'], (v) => (v === 'top' ? '최고 점수 1개만 (원작)' : '전부 공개 (쉬움)'))}</select></div>
    </div>
    <p class="muted">원작은 힌트 15분, 추리 5분이에요.</p>
    ${host
      ? `<button class="btn primary block" data-act="start" ${n < 2 ? 'disabled' : ''}>${n < 2 ? '2명 이상 모이면 시작할 수 있어요' : '게임 시작'}</button>`
      : '<p class="muted">방장이 시작하기를 기다리는 중…</p>'}
  </div>
  ${rulesCard()}`;
}

function pickView() {
  const g = room.game;
  const env = secret.envelope || [];
  const prev = secret.hidden && secret.hidden[1];
  const mine = players()[me.uid] && players()[me.uid].picked && players()[me.uid].picked[g.round];
  const waiting = g.order.filter((u) => online(u) && !(players()[u] && players()[u].picked && players()[u].picked[g.round]));
  const words = g.round === 2 ? env.filter((w) => w !== prev) : env;
  let body;
  if (!g.order.includes(me.uid)) body = '<p class="muted">이번 판에는 참여하지 않아요. 구경해 주세요!</p>';
  else if (mine) body = `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div><p class="muted">다른 사람이 고르기를 기다리는 중… (${waiting.map(pname).map(esc).join(', ') || '곧 시작해요'})</p>`;
  else body = `<p>봉투 속 단어 중 <b>${g.round}라운드 히든 워드</b>를 하나 골라 주세요. 다른 사람에게는 보이지 않아요.</p>
    <div class="words">${words.map((w) => `<button class="btn word-btn" data-act="pick" data-w="${esc(w)}">${esc(w)}</button>`).join('')}</div>`;
  return `<div class="card"><h1>✉️ ${g.round}라운드 ${g.round === 2 ? '<span class="badge">점수 2배</span>' : ''}</h1>${body}</div>`;
}

function hintList(amP) {
  const t = room.turn || {}, hints = t.hints || {};
  const ids = Object.keys(hints).sort();
  if (!ids.length) return '<p class="muted">아직 힌트가 없어요.</p>';
  let html = '', curPhase = 0, n = 0;
  ids.forEach((id) => {
    const h = hints[id];
    if (h.phase !== curPhase) { if (curPhase) html += '</ul>'; curPhase = h.phase; n = 0; html += `<h3>${h.phase}차 힌트</h3><ul class="hints">`; }
    n++;
    const myText = amP && secret.hints && secret.hints[id];
    const word = h.word || myText;
    html += `<li><span class="n">${n}</span>
      <span class="w ${word ? (h.word ? 'rev' : '') : 'hidden'}">${word ? esc(word) : '???'}</span>
      <div class="bar ${h.score >= SOLVE_SCORE ? 'hot' : ''}"><i style="width:${h.score}%"></i><b>${h.score}</b></div></li>`;
  });
  return html + '</ul>';
}

function turnView() {
  const g = room.game, t = room.turn || {}, st = settings();
  const pres = t.presenter, amP = pres === me.uid, inGame = g.order.includes(me.uid);
  const meP = players()[me.uid] || {};
  let main = '';

  if (g.stage === 'hint') {
    const ph = phaseHints();
    if (amP) {
      main = `<p>히든 워드와 관련된 한글 명사를 힌트로 내세요. 너무 가까우면 다들 맞히고, 너무 멀면 아무도 못 맞혀요.</p>
        <form data-act="hint" class="row"><input id="hintIn" maxlength="12" autocomplete="off" placeholder="힌트 단어" ${sending ? 'disabled' : ''}>
        <button class="btn primary" type="submit" ${sending ? 'disabled' : ''}>${sending ? '계산 중…' : '내기'}</button></form>
        <p class="muted">${ph.length}/${st.hintMax}개 · ${SOLVE_SCORE}점 이상이 나오면 바로 끝나요.</p>
        <button class="btn ghost" data-act="endHint">힌트 그만 내고 추리로 넘기기</button>`;
    } else {
      main = `<p><b>${esc(pname(pres))}</b>님이 힌트를 내는 중이에요. 힌트 단어는 가려지고 점수만 보여요.</p>`;
    }
  } else if (g.stage === 'guess') {
    const gs = (t.guesses && t.guesses[g.phase]) || {};
    const done_ = guessers().filter((u) => gs[u]).map(pname);
    if (amP || !inGame) {
      main = `<p>다른 사람들이 정답을 적는 중이에요.</p><p class="muted">제출: ${done_.map(esc).join(', ') || '아직 없음'} (${done_.length}/${guessers().length})</p>`;
    } else if (gs[me.uid]) {
      main = `<p>제출 완료: <b>${gs[me.uid].words.map(esc).join(', ')}</b></p><p class="muted">모두 제출하면 동시에 공개돼요. (${done_.length}/${guessers().length})</p>`;
    } else {
      main = `<p><b>${esc(pname(pres))}</b>님의 히든 워드는 뭘까요?</p>
        <form data-act="guess">
          <input id="g1" maxlength="12" autocomplete="off" placeholder="정답 단어">
          ${(meP.pieces || 0) > 0 ? `<label class="check"><input type="checkbox" id="usePiece"> 피스 1개 써서 한 단어 더 적기 (남은 피스 ${meP.pieces})</label>
          <input id="g2" maxlength="12" autocomplete="off" placeholder="두 번째 단어 (피스 사용 시)">` : ''}
          <button class="btn primary block" type="submit">제출</button>
        </form>`;
    }
  } else if (g.stage === 'result') {
    const res = (t.results && t.results[g.phase]) || {};
    const gs = (t.guesses && t.guesses[g.phase]) || {};
    const ans = norm(t.answer);
    const list = Object.keys(gs).map((u) => `<li>${esc(pname(u))}: ${gs[u].words.map((w) => (ans && norm(w) === ans ? `<span class="ok">${esc(w)} ✓</span>` : esc(w))).join(', ')}${gs[u].piece ? ' <span class="badge">피스</span>' : ''}</li>`).join('');
    main = res.type === 'solved'
      ? `<p class="result good">🎉 ${res.uids.map(pname).map(esc).join(', ')} 정답! ${res.uids.length > 1 ? '각각 ' : ''}+${res.points}점</p>`
      : `<p class="result">아무도 못 맞혔어요. 출제자 ${esc(pname(pres))} +${res.points}점</p>${g.turnOver ? '' : `<p class="muted">곧 ${g.phase + 1}차 힌트가 시작돼요.</p>`}`;
    if (t.answer) main += `<p class="answer">히든 워드: <b>${esc(t.answer)}</b></p>`;
    main += `<h3>제출한 답</h3><ul class="guess-list">${list || '<li class="muted">제출한 사람이 없어요</li>'}</ul>`;
  }

  const deadline = g.stage === 'result' ? g.resultUntil : g.deadline;
  const stageName = { hint: `${g.phase}차 힌트`, guess: `${g.phase}차 추리`, result: '결과' }[g.stage] || '';
  const presOff = !online(pres);
  return `
  <div class="card">
    <div class="status"><h2>${g.round}라운드${g.round === 2 ? ' (2배)' : ''} · ${stageName}</h2><span class="timer" data-deadline="${deadline || 0}"></span></div>
    <p class="muted">출제자: <b>${esc(pname(pres))}</b> · ${g.turnIdx + 1}/${g.order.length}번째 차례</p>
    ${amP ? `<div class="secret">내 히든 워드: <b>${esc(secret.hidden && secret.hidden[g.round])}</b></div>` : ''}
    ${main}
  </div>
  <div class="card"><h2>힌트</h2>${hintList(amP)}</div>
  ${isHost() && !amP ? `<div class="card">${presOff ? '<p class="error">출제자 연결이 끊겼어요.</p>' : ''}<button class="btn danger" data-act="skip">이 출제자 차례 건너뛰기 (점수 없음)</button></div>` : ''}`;
}

function endView() {
  const ids = playerIds().sort((a, b) => (players()[b].score || 0) - (players()[a].score || 0));
  const top = ids.length ? players()[ids[0]].score || 0 : 0;
  const winners = ids.filter((u) => (players()[u].score || 0) === top).map(pname);
  return `<div class="card"><h1>🏆 게임 끝</h1><p class="result good">우승: ${winners.map(esc).join(', ')} (${top}점)</p>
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
  pick: (d) => pickWord(d.w).catch((e) => toast('오류: ' + e.message)),
  hint: () => submitHint(document.getElementById('hintIn').value),
  endHint: () => {
    if (!phaseHints().length && !confirmEmpty()) return;
    once('endHint', endHintPhase);
  },
  guess: () => submitGuess().catch((e) => toast('오류: ' + e.message)),
  skip: () => { if (isHost()) once('skip', () => beginTurn(room.game.turnIdx + 1, room.game.round)); },
  lobby: () => { if (isHost()) update(R(), { 'meta/status': 'lobby', game: null, turn: null }); },
};
function confirmEmpty() { toast('힌트를 하나 이상 내야 넘길 수 있어요.'); return false; }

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
  const v = el.dataset.type === 'str' ? el.value : Number(el.value);
  const upd = { [`meta/settings/${el.dataset.setting}`]: v };
  if (el.dataset.setting === 'pieces') playerIds().forEach((u) => { upd[`players/${u}/pieces`] = v; });
  update(R(), upd);
});

init();
