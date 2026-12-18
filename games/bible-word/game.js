// 성경 단어 맞히기 (교회 레크리에이션용 · 개인전 · 진행자 화면 하나로 진행)
// 진행자가 노트북을 빔프로젝터/TV에 연결 → 힌트를 하나씩 공개 → 손 든 사람이 맞히면 정답 공개
// 점수: 참가자 이름을 넣어 두고, 누가 맞히면 그 이름을 누르면 자동으로 점수가 올라가요(맞히면 1점). 주제를 고르면 그 주제 문제가 순서대로(뒤로 갈수록 어려워요) 나와요.
// 성경 문제는 words.js, 다른 주제(동물·음식·물건·교회 생활·명절·계절)는 topics.js에 있어요.
// 인터넷 연결·로그인·AI가 필요 없어요. 진행 상황은 이 브라우저에 저장돼서 새로고침해도 이어져요.
import { LEVELS } from './words.js';
import { TOPICS } from './topics.js';

const SAVE_KEY = 'bibleword-state-v2';
const app = document.getElementById('app');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = () => { try { return JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return null; } };
const save = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* 저장 못 해도 진행은 됨 */ } };
// ───── 참가자·점수 (게임을 새로 시작해도 지워지지 않게 따로 저장) ─────
const PKEY = 'bibleword-players-v1';
const PTS = 1; // 맞히면 1점 (힌트 수·난이도와 상관없이)
const loadP = () => { try { return JSON.parse(localStorage.getItem(PKEY)); } catch (e) { return null; } };
let P = loadP() || { names: ['나나', '진규', '동욱', '건호', '성영', '주은', '진우'], awards: {}, adj: {}, board: false };
const saveP = () => { try { localStorage.setItem(PKEY, JSON.stringify(P)); } catch (e) { /* 저장 못 해도 진행은 됨 */ } };
const qKey = () => `${S.topic}:${S.qi}`;
const ptsNow = () => PTS;
// 순위: 총점 → 어려움·아주 어려움 맞힌 개수 → 맞힌 개수 → 같으면 공동 순위
function ranking() {
  const rows = P.names.map((name, i) => ({ i, name, score: P.adj[i] || 0, hard: (P.hard && P.hard[i]) || 0, right: 0 }));
  Object.values(P.awards).forEach((a) => { const r = rows[a.p]; if (!r) return; r.score += a.pts; r.right++; if (a.lv >= 3) r.hard++; });
  rows.sort((x, y) => y.score - x.score || y.hard - x.hard || y.right - x.right);
  rows.forEach((r, k) => { const b = rows[k - 1]; r.rank = b && b.score === r.score && b.hard === r.hard && b.right === r.right ? b.rank : k + 1; });
  return rows;
}
function boardHTML(big) {
  const medal = { 1: '🥇', 2: '🥈', 3: '🥉' };
  const rows = ranking().map((r) => `<li class="${r.rank === 1 && r.score > 0 ? 'top1' : ''}"><span class="rk">${r.score > 0 ? medal[r.rank] || r.rank + '위' : '–'}</span>
      <span class="nm">${esc(r.name)}</span><span class="sub">${r.hard ? `어려운 문제 ${r.hard}` : ''}</span>
      ${big ? '' : `<button class="adj" data-a="adj" data-p="${r.i}" data-d="-1">−1</button><button class="adj" data-a="adj" data-p="${r.i}" data-d="1">+1</button>`}
      <b class="sc">${r.score}점</b></li>`).join('');
  return `<ol class="board ${big ? 'big' : ''}">${rows}</ol>`;
}

const topicOf = (id) => TOPICS.find((t) => t.id === id) || TOPICS[0];

// screen: setup 준비 / play 문제 진행 / end 끝
// topic: 지금 진행 중인 주제 · pick: 처음 화면에서 고른 주제
// lv: 0이면 그 주제 전체, 1~4면 그 단계 문제만 순서대로
let S = load() || { screen: 'setup', qi: 0, shown: 1, revealed: false, started: false, lv: 0 };
if (!S.lv) S.lv = 0;
if (!S.topic) S.topic = 'bible';
if (!S.pick) S.pick = S.topic;
const T = () => topicOf(S.topic);
const W = () => T().words;
const cur = () => W()[S.qi];
// 지금 진행하는 문제 번호들(주제 안의 위치) — 전체면 모두, 단계를 골랐으면 그 단계만
const order = () => W().map((w, i) => i).filter((i) => !S.lv || W()[i].lv === S.lv);
const pos = () => order().indexOf(S.qi);
const last = () => pos() + 1 >= order().length;
const first = () => pos() <= 0;

const act = {
  start(qi = 0, lv = 0, topic = S.pick) { S = { screen: 'play', qi, shown: 1, revealed: false, started: true, lv, topic, pick: topic }; save(); render(); },
  startLv(lv, topic = S.pick) { act.start(topicOf(topic).words.findIndex((w) => w.lv === lv), lv, topic); },
  nextHint() { if (S.revealed || S.shown >= cur().h.length) return; S.shown++; save(); render(); },
  reveal() { if (S.revealed) return; S.revealed = true; save(); render(); },
  hide() { if (!S.revealed) return; S.revealed = false; save(); render(); },
  next() { if (last()) { S.screen = 'end'; save(); render(); return; } S.qi = order()[pos() + 1]; S.shown = 1; S.revealed = false; save(); render(); },
  prev() { if (first()) return; S.qi = order()[pos() - 1]; S.shown = 1; S.revealed = false; save(); render(); },
  finish() { if (confirm('지금 게임을 끝낼까요?')) { S.screen = 'end'; save(); render(); } },
  setup() { S.screen = 'setup'; S.pick = S.topic; save(); render(); },
  // 이름을 한 번 누를 때마다 +1점 (두 번 누르면 2점). 잘못 눌렀으면 옆의 −로 1점씩 빼요.
  award(p) {
    P.adj[p] = (P.adj[p] || 0) + 1;
    if (S.screen === 'play' && cur() && cur().lv >= 3) { P.hard = P.hard || {}; P.hard[p] = (P.hard[p] || 0) + 1; }
    saveP(); render();
  },
  board() { P.board = !P.board; saveP(); render(); },
  adj(p, d) {
    P.adj[p] = (P.adj[p] || 0) + d;
    if (d < 0 && P.hard && P.hard[p] && P.adj[p] < P.hard[p]) P.hard[p] = P.adj[p] > 0 ? P.adj[p] : 0;
    saveP(); render();
  },
  full() { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen(); },
};

// 새로 시작하면 하던 게임이 사라지니까, 진행 중일 때만 한 번 물어봐요
const okToRestart = (msg) => !S.started || S.screen === 'end' || confirm(msg);

function setupView() {
  const TP = topicOf(S.pick);
  const PW = TP.words;
  const chips = TOPICS.map((t) => `<button class="topic-btn ${t.id === TP.id ? 'on' : ''}" data-a="pick" data-t="${t.id}">${t.emoji} ${esc(t.name)}<small>${t.words.length}문제</small></button>`).join('');
  const counts = Object.keys(LEVELS).map((k) => {
    const idx = PW.map((w, i) => (w.lv === Number(k) ? i + 1 : 0)).filter(Boolean);
    return idx.length ? `<button class="lv-btn lv${k}" data-a="lv" data-lv="${k}"><b>${LEVELS[k]}만</b><small>${idx[0]}~${idx[idx.length - 1]}번 · ${idx.length}문제</small></button>` : '';
  }).join('');
  const jump = PW.map((w, i) => `<option value="${i}" ${S.started && S.topic === TP.id && i === S.qi ? 'selected' : ''}>${i + 1}번 · ${LEVELS[w.lv]}</option>`).join('');
  const resume = S.started && S.screen !== 'end' && cur()
    ? `<button class="big-btn alt" data-a="resume">← 하던 곳에서 이어 하기 (${T().emoji} ${esc(T().name)} ${S.qi + 1}번 문제${S.lv ? ` · ${LEVELS[S.lv]}만` : ''})</button>` : '';
  return `<div class="setup">
    <p><a href="../../">← 브레인 라운지</a></p>
    <h1>📖 성경 단어 맞히기</h1>
    <p class="sub">힌트를 보고 정답을 맞혀요. 아는 사람은 손을 번쩍!</p>
    ${resume}
    <div class="box" style="margin-top:14px"><h2>📚 주제 고르기</h2>
      <div class="topic-row">${chips}</div></div>
    <button class="big-btn" data-a="start">${TP.emoji} ${esc(TP.name)} 1번부터 시작 ▶ <small>(쉬움 → 아주 어려움)</small></button>
    <div class="box" style="margin-top:14px"><h2>🎯 난이도 골라서 하기 (${esc(TP.name)} ${PW.length}문제 · 뒤로 갈수록 어려워요)</h2>
      <p class="keys" style="padding:0">고른 단계의 문제만 순서대로 나와요.</p>
      <div class="lv-row">${counts}</div>
      <div class="jump"><span>원하는 번호부터:</span><select id="jump">${jump}</select><button class="ctl" data-a="jump">이동</button></div></div>
    <div class="box"><h2>👥 참가자 (${P.names.length}명)</h2>
      <div class="names">${P.names.map((n, i) => `<div class="name-row"><span>${i + 1}</span><input data-p="${i}" value="${esc(n)}" maxlength="12"><button class="ctl" data-a="delP" data-p="${i}" title="빼기">✕</button></div>`).join('')}</div>
      <div class="ctl-row" style="justify-content:flex-start;margin-top:10px">
        <button class="ctl" data-a="addP">＋ 참가자 추가</button></div>
      <p class="muted" style="margin:10px 0 0">점수: 맞히면 <b>1점</b>씩</p>
      ${Object.values(P.adj).some((v) => v) ? `<h2 style="margin-top:14px">🏆 지금 점수</h2>${boardHTML(false)}
      <button class="link-btn" data-a="resetScore">점수 모두 0점으로 지우기</button>` : ''}</div>
    <div class="box"><h2>🎤 진행 방법</h2>
      <ul class="keys">
        <li>노트북을 빔프로젝터나 TV에 연결하고 <b>전체 화면</b>(<kbd>F</kbd>)으로 띄워 주세요.</li>
        <li>힌트는 3개예요. <b>① 살짝 힌트 → ② 의미 있는 힌트 → ③ 결정적인 힌트</b> 순서로 하나씩 나와요.</li>
        <li>개인전이에요. 화면 아래 <b>이름을 누를 때마다 1점</b>씩 올라가요(두 번 누르면 2점). 잘못 눌렀으면 이름 옆 <b>−</b>를 누르면 1점 빠져요. 점수는 이름 옆에 항상 보여요.</li>
        <li><kbd>S</kbd> 또는 <b>🏆 점수판</b> 버튼으로 순위를 크게 띄울 수 있어요. 동점이면 어려운 문제를 더 많이 맞힌 사람이 앞서요.</li>
        <li>누군가 맞히거나 힌트 3개로도 못 맞히면 <b>정답 공개</b>를 누르세요.</li>
        <li>키보드: <kbd>스페이스</kbd>/<kbd>→</kbd> 다음 힌트 → 정답 공개 → 다음 문제 · <kbd>Enter</kbd> 바로 정답 공개 · <kbd>←</kbd> 이전 문제 · <kbd>Backspace</kbd> 정답 다시 가리기</li>
      </ul></div>
  </div>`;
}

function playView() {
  const w = cur();
  const hints = w.h.map((h, i) => (i < S.shown || S.revealed
    ? `<li><span class="n">${i + 1}</span><span>${esc(h)}</span></li>`
    : `<li class="hidden"><span class="n">${i + 1}</span><span>?</span></li>`)).join('');
  const mid = S.revealed
    ? `<div class="answer"><div class="emoji">${w.e}</div><div class="word">${esc(w.a)}</div>
        ${w.alt ? `<div class="alt">(${esc(w.alt)}도 정답)</div>` : ''}${w.ref ? `<div class="ref">📖 ${esc(w.ref)}</div>` : ''}</div>`
    : '';
  const controls = S.revealed
    ? `<button class="ctl" data-a="prev" ${first() ? 'disabled' : ''}>◀ 이전 문제</button>
       <button class="ctl" data-a="hide">↩ 정답 가리기</button>
       <button class="ctl main" data-a="next">${last() ? '🏁 끝내기' : '다음 문제 ▶'}</button>`
    : `<button class="ctl" data-a="prev" ${first() ? 'disabled' : ''}>◀ 이전 문제</button>
       <button class="ctl main" data-a="nextHint" ${S.shown >= w.h.length ? 'disabled' : ''}>다음 힌트 ▶</button>
       <button class="ctl ${S.shown >= w.h.length ? 'main' : ''}" data-a="reveal">정답 공개</button>`;
  // 이름 버튼에 지금까지 총점을 항상 같이 보여 줘요 (점수판을 따로 안 열어도 보이게)
  const tot = {}; ranking().forEach((r) => { tot[r.i] = r; });
  const who = `<div class="who-head muted">이름을 누를 때마다 <b>+1점</b> · 잘못 눌렀으면 <b>−</b>로 1점 빼기</div><div class="ctl-row who">
      ${P.names.map((n, i) => `<span class="pchip ${tot[i].rank === 1 && tot[i].score > 0 ? 'lead' : ''}"><button class="pbtn" data-a="award" data-p="${i}">${esc(n)} <b class="pscore">${tot[i].score}</b></button><button class="pminus" data-a="adj" data-p="${i}" data-d="-1" ${tot[i].score > 0 ? '' : 'disabled'}>−</button></span>`).join('')}</div>`;
  const where = S.lv ? `${LEVELS[S.lv]}만 ${pos() + 1} / ${order().length} · ${S.qi + 1}번 문제` : `${S.qi + 1} / ${W().length}번 문제`;
  return `<div class="top"><span class="q">${T().emoji} ${esc(T().name)} · ${where}</span>
      <span><button data-a="board">🏆 점수판</button> <button data-a="full">⛶ 전체 화면</button> <button data-a="setup">⚙ 처음 화면</button> <button data-a="finish">끝내기</button></span></div>
    <div class="stage">
      <div class="cat lv${w.lv}">${LEVELS[w.lv]}</div>
      <ul class="hints ${S.revealed ? 'small' : ''}">${hints}</ul>
      ${mid}
    </div>
    <div class="controls">${who}<div class="ctl-row">${controls}</div></div>
    ${P.board ? `<div class="overlay" data-a="board"><div class="ov-box"><h1>🏆 점수판</h1>${boardHTML(true)}<p class="muted">아무 곳이나 누르거나 S 키로 닫기</p></div></div>` : ''}`;
}

function endView() {
  const name = `${T().emoji} ${esc(T().name)}`;
  return `<div class="final">
    <h1>🏁 수고하셨어요!</h1>
    <p class="win">${name} ${S.lv ? `${LEVELS[S.lv]} 단계 끝! (${S.qi + 1}번까지)` : `${S.qi + 1}번 문제까지 진행했어요`}</p>
    <div class="end-board">${boardHTML(true)}</div>
    <div class="btns">${S.lv ? `<button class="ctl main" data-a="lv" data-lv="${S.lv}">${LEVELS[S.lv]}만 다시</button>` : ''}<button class="ctl ${S.lv ? '' : 'main'}" data-a="start">${esc(T().name)} 1번부터 다시</button><button class="ctl" data-a="setup">⚙ 다른 주제 고르기</button></div>
  </div>`;
}

function render() {
  if (S.screen === 'play' && (!cur() || pos() < 0)) S.screen = 'setup';
  app.innerHTML = S.screen === 'play' ? playView() : S.screen === 'end' ? endView() : setupView();
}

app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  const a = b.dataset.a;
  // 끝 화면의 버튼은 방금 한 주제로, 처음 화면의 버튼은 고른 주제로 시작해요
  const topic = S.screen === 'end' ? S.topic : S.pick;
  const name = topicOf(topic).name;
  if (a === 'award') { act.award(Number(b.dataset.p)); return; }
  if (a === 'adj') { act.adj(Number(b.dataset.p), Number(b.dataset.d)); return; }
  if (a === 'addP') { P.names.push(`참가자 ${P.names.length + 1}`); saveP(); render(); return; }
  if (a === 'delP') {
    const i = Number(b.dataset.p);
    if (P.names.length <= 1 || !confirm(`${P.names[i]} 님을 빼고 점수도 지울까요?`)) return;
    P.names.splice(i, 1);
    const fix = (j) => (j > i ? j - 1 : j);
    Object.keys(P.awards).forEach((k) => { if (P.awards[k].p === i) delete P.awards[k]; else P.awards[k].p = fix(P.awards[k].p); });
    const adj = {}; Object.keys(P.adj).forEach((j) => { if (Number(j) !== i) adj[fix(Number(j))] = P.adj[j]; }); P.adj = adj;
    const hd = {}; Object.keys(P.hard || {}).forEach((j) => { if (Number(j) !== i) hd[fix(Number(j))] = P.hard[j]; }); P.hard = hd;
    saveP(); render(); return;
  }
  if (a === 'resetScore') { if (confirm('모든 점수를 0점으로 지울까요?')) { P.awards = {}; P.adj = {}; P.hard = {}; saveP(); render(); } return; }
  if (a === 'pick') { S.pick = b.dataset.t; save(); render(); return; }
  if (a === 'start') { if (okToRestart(`${name} 1번 문제부터 새로 시작할까요?`)) act.start(0, 0, topic); return; }
  if (a === 'resume') { S.screen = 'play'; save(); render(); return; }
  if (a === 'lv') { const lv = Number(b.dataset.lv); if (okToRestart(`${name} ${LEVELS[lv]} 단계 첫 문제부터 시작할까요?`)) act.startLv(lv, topic); return; }
  if (a === 'jump') { if (okToRestart(`${name} 이 번호부터 새로 시작할까요?`)) act.start(Number(document.getElementById('jump').value), 0, S.pick); return; }
  if (act[a]) act[a]();
});

app.addEventListener('input', (e) => {
  if (e.target.dataset.p !== undefined && e.target.tagName === 'INPUT') { P.names[Number(e.target.dataset.p)] = e.target.value.trim() || `참가자 ${Number(e.target.dataset.p) + 1}`; saveP(); }
});
app.addEventListener('change', (e) => { if (e.target.dataset.p !== undefined) render(); });

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  if (e.key === 's' || e.key === 'S' || (e.key === 'Escape' && P.board)) { if (S.screen === 'play' || P.board) act.board(); return; }
  if (e.key === 'f' || e.key === 'F') { act.full(); return; }
  if (S.screen !== 'play') return;
  if (e.key === ' ' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (S.revealed) act.next(); else if (S.shown < cur().h.length) act.nextHint(); else act.reveal();
  } else if (e.key === 'Enter') { e.preventDefault(); act.reveal(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); act.prev(); }
  else if (e.key === 'Backspace') { e.preventDefault(); act.hide(); }
});

render();
