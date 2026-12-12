// 성경 단어 맞히기 (교회 레크리에이션용 · 진행자 화면 하나로 진행)
// 진행자가 노트북을 빔프로젝터/TV에 연결 → 힌트를 하나씩 공개 → 손 든 사람이 맞히면 그 조 버튼을 눌러 점수
// 인터넷 연결·로그인·AI가 필요 없어요. 진행 상황은 이 브라우저에 저장돼서 새로고침해도 이어져요.
import { WORDS, CATEGORIES } from './words.js';

const TEAM_COLORS = ['var(--t0)', 'var(--t1)', 'var(--t2)', 'var(--t3)', 'var(--t4)', 'var(--t5)'];
const TEAM_NAMES = ['사랑', '희망', '믿음', '기쁨', '평화', '온유'];
const MAX_POINTS = 4;                                  // 1번 힌트에서 맞히면 4점 → 4번 힌트에서 맞히면 1점
const SAVE_KEY = 'bibleword-state-v1';
const USED_KEY = 'bibleword-used-v1';                  // 지난 판에 나온 문제는 되도록 뒤로 미룸

const app = document.getElementById('app');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
const save = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* 저장 못 해도 진행은 됨 */ } };

// 화면 상태
//  setup: 준비 / play: 문제 진행 / end: 최종 결과
let S = load(SAVE_KEY, null) || freshState();
let bump = -1;   // 방금 점수가 오른 조 (잠깐 크게 보여 주기)

function freshState() {
  return {
    screen: 'setup',
    opt: { teamCount: 4, teamNames: TEAM_NAMES.slice(), cats: Object.keys(CATEGORIES), levels: [1], count: 15 },
    teams: [], queue: [], qi: 0, shown: 1, revealed: false, winner: null, points: 0,
  };
}

function pool(opt) {
  return WORDS.map((w, i) => ({ ...w, id: i })).filter((w) => opt.cats.includes(w.c) && opt.levels.includes(w.lv));
}

function startGame() {
  const o = S.opt;
  const used = new Set(load(USED_KEY, []));
  const list = pool(o);
  // 안 나온 문제를 먼저, 그다음 지난번에 나온 문제 (각각 섞어서)
  const fresh = shuffle(list.filter((w) => !used.has(w.id))), old = shuffle(list.filter((w) => used.has(w.id)));
  const n = o.count === 0 ? list.length : Math.min(o.count, list.length);
  const queue = fresh.concat(old).slice(0, n).map((w) => w.id);
  if (!queue.length) return;
  // 모든 문제가 한 번씩 나왔으면 기록을 비워서 다시 처음부터
  const allUsed = list.every((w) => used.has(w.id) || queue.includes(w.id));
  const nextUsed = allUsed ? queue : [...used, ...queue];
  localStorage.setItem(USED_KEY, JSON.stringify([...new Set(nextUsed)]));
  S = { ...S, screen: 'play', teams: o.teamNames.slice(0, o.teamCount).map((name, i) => ({ name: name.trim() || `${i + 1}조`, score: 0 })),
    queue, qi: 0, shown: 1, revealed: false, winner: null, points: 0 };
  save(); render();
}

const cur = () => WORDS[S.queue[S.qi]];
const worth = () => MAX_POINTS - S.shown + 1;

// ───── 진행 동작 ─────
const act = {
  nextHint() { if (S.screen !== 'play' || S.revealed || S.shown >= cur().h.length) return; S.shown++; save(); render(); },
  award(t) {
    if (S.screen !== 'play' || S.revealed || !S.teams[t]) return;
    S.points = worth(); S.teams[t].score += S.points; S.winner = t; S.revealed = true; bump = t;
    save(); render(); setTimeout(() => { bump = -1; render(); }, 900);
  },
  reveal() { if (S.screen !== 'play' || S.revealed) return; S.winner = null; S.points = 0; S.revealed = true; save(); render(); },
  undo() {
    if (S.screen !== 'play' || !S.revealed) return;
    if (S.winner != null && S.teams[S.winner]) S.teams[S.winner].score -= S.points;
    S.winner = null; S.points = 0; S.revealed = false; save(); render();
  },
  next() {
    if (S.screen !== 'play' || !S.revealed) return;
    if (S.qi + 1 >= S.queue.length) { S.screen = 'end'; save(); render(); return; }
    S.qi++; S.shown = 1; S.revealed = false; S.winner = null; S.points = 0; save(); render();
  },
  adj(t, d) { if (!S.teams[t]) return; S.teams[t].score = Math.max(0, S.teams[t].score + d); save(); render(); },
  finish() { if (confirm('지금 게임을 끝내고 결과를 볼까요?')) { S.screen = 'end'; save(); render(); } },
  again() { S.screen = 'setup'; save(); render(); },
  rematch() { startGame(); },
  full() { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen(); },
};

// ───── 화면 그리기 ─────
function setupView() {
  const o = S.opt, n = pool(o).length;
  const chip = (on, a, label, data = '') => `<button class="chip ${on ? 'on' : ''}" data-a="${a}" ${data}>${label}</button>`;
  const cats = Object.entries(CATEGORIES).map(([k, v]) => chip(o.cats.includes(k), 'cat', `${v.emoji} ${v.name}`, `data-v="${k}"`)).join('');
  const lv = [[1, '😊 쉬움'], [2, '🤔 보통']].map(([v, l]) => chip(o.levels.includes(v), 'lv', l, `data-v="${v}"`)).join('');
  const tc = [2, 3, 4, 5, 6].map((v) => chip(o.teamCount === v, 'tc', `${v}조`, `data-v="${v}"`)).join('');
  const cnt = [[10, '10문제'], [15, '15문제'], [20, '20문제'], [0, '전부']].map(([v, l]) => chip(o.count === v, 'cnt', l, `data-v="${v}"`)).join('');
  const names = o.teamNames.slice(0, o.teamCount).map((nm, i) => `<input data-team="${i}" maxlength="8" value="${esc(nm)}" style="border-color:${TEAM_COLORS[i]}">`).join('');
  const resume = S.teams.length && S.queue.length ? `<button class="link-btn" data-a="resume">← 하던 게임으로 돌아가기 (${S.qi + 1}/${S.queue.length}번 문제)</button>` : '';
  return `<div class="setup">
    <p><a href="../../">← 브레인 라운지</a></p>
    <h1>📖 성경 단어 맞히기</h1>
    <p class="sub">힌트를 보고 성경 속 인물·물건·장소·동물을 맞혀요. 아는 사람은 손을 번쩍!</p>
    <div class="box"><h2>👥 몇 조로 할까요?</h2><div class="chips">${tc}</div><div class="teams">${names}</div>
      <p class="muted">조 이름을 눌러서 바꿀 수 있어요.</p></div>
    <div class="box"><h2>🗂️ 어떤 문제를 낼까요?</h2><div class="chips">${cats}</div>
      <h2 style="margin-top:14px">난이도</h2><div class="chips">${lv}</div>
      <p class="muted">쉬움은 어린이도 아는 이야기, 보통은 조금 더 아는 사람용이에요. 지금 고른 문제: <b>${n}개</b></p></div>
    <div class="box"><h2>🔢 몇 문제 할까요?</h2><div class="chips">${cnt}</div></div>
    <button class="big-btn" data-a="start" ${n ? '' : 'disabled'}>${n ? '게임 시작 ▶' : '분류와 난이도를 하나 이상 골라 주세요'}</button>
    ${resume}
    <div class="box" style="margin-top:14px"><h2>🎤 진행 방법</h2>
      <ul class="keys">
        <li>노트북을 빔프로젝터나 TV에 연결하고 <b>전체 화면</b>(<kbd>F</kbd>)으로 띄워 주세요.</li>
        <li>힌트는 어려운 것부터 하나씩 나와요. 빨리 맞힐수록 점수가 커요 (<b>4점 → 3점 → 2점 → 1점</b>).</li>
        <li>손 든 사람이 맞히면 그 <b>조 버튼</b>을 누르세요. 점수가 오르고 정답이 나와요.</li>
        <li>틀리면 <b>다음 힌트</b>를 누르세요. 4번째 힌트까지 아무도 못 맞히면 <b>정답 공개</b>를 누르세요.</li>
        <li>키보드로도 할 수 있어요: <kbd>스페이스</kbd> 다음 힌트·다음 문제 · <kbd>1</kbd>~<kbd>6</kbd> 맞힌 조 · <kbd>Enter</kbd> 정답 공개 · <kbd>Backspace</kbd> 되돌리기</li>
        <li>점수판의 <b>＋ / －</b>로 점수를 직접 고칠 수도 있어요.</li>
      </ul></div>
  </div>`;
}

function boardView(withAdj) {
  return `<div class="board">${S.teams.map((t, i) => `<div class="t ${bump === i ? 'up' : ''}" style="border-color:${TEAM_COLORS[i]}">
    <div class="nm" style="color:${TEAM_COLORS[i]}">${esc(t.name)}</div><div class="sc">${t.score}</div>
    ${withAdj ? `<div class="adj"><button data-a="adj" data-t="${i}" data-d="-1" title="1점 빼기">－</button><button data-a="adj" data-t="${i}" data-d="1" title="1점 더하기">＋</button></div>` : ''}
  </div>`).join('')}</div>`;
}

function playView() {
  const w = cur(), cat = CATEGORIES[w.c];
  const hints = w.h.map((h, i) => (i < S.shown
    ? `<li><span class="n">${i + 1}</span><span>${esc(h)}</span></li>`
    : `<li class="hidden"><span class="n">${i + 1}</span><span>${S.revealed ? esc(h) : '?'}</span></li>`)).join('');
  const last = S.qi + 1 >= S.queue.length;
  let mid;
  if (S.revealed) {
    const who = S.winner != null
      ? `<div class="who" style="color:${TEAM_COLORS[S.winner]}">🎉 ${esc(S.teams[S.winner].name)} 정답! +${S.points}점</div>`
      : '<div class="who none">정답은…</div>';
    mid = `<div class="answer">${who}<div class="emoji">${w.e}</div><div class="word">${esc(w.a)}</div><div class="ref">📖 ${esc(w.ref)}</div></div>`;
  } else {
    mid = `<p class="worth">지금 맞히면 ${worth()}점!</p>`;
  }
  const controls = S.revealed
    ? `<div class="ctl-row"><button class="ctl" data-a="undo">↩ 되돌리기</button><button class="ctl main" data-a="next">${last ? '🏆 최종 결과 보기' : '다음 문제 ▶'}</button></div>`
    : `<div class="ctl-row"><span class="ctl-label">맞힌 조:</span>${S.teams.map((t, i) => `<button class="team-btn" data-a="award" data-t="${i}" style="background:${TEAM_COLORS[i]}">${esc(t.name)}<small>+${worth()}점 · 키 ${i + 1}</small></button>`).join('')}</div>
       <div class="ctl-row"><button class="ctl main" data-a="nextHint" ${S.shown >= w.h.length ? 'disabled' : ''}>다음 힌트 ▶</button><button class="ctl" data-a="reveal">정답 공개 (아무도 못 맞힘)</button></div>`;
  return `<div class="top"><span class="q">${S.qi + 1} / ${S.queue.length}번 문제</span>
      <span><button data-a="full">⛶ 전체 화면</button> <button data-a="again">⚙ 설정</button> <button data-a="finish">끝내기</button></span></div>
    <div class="stage">
      <div class="cat">${cat.emoji} ${cat.name}${w.lv === 2 ? '<small>보통</small>' : ''}</div>
      ${S.revealed ? '' : `<ul class="hints">${hints}</ul>`}
      ${mid}
    </div>
    ${boardView(true)}
    <div class="controls">${controls}</div>`;
}

function endView() {
  const ranked = S.teams.map((t, i) => ({ ...t, i })).sort((a, b) => b.score - a.score);
  let rank = 0;
  const rows = ranked.map((t, k) => {
    if (k === 0 || ranked[k - 1].score !== t.score) rank = k + 1;
    const medal = ['🥇', '🥈', '🥉'][rank - 1] || `${rank}위`;
    return `<li style="border-color:${TEAM_COLORS[t.i]}"><span>${medal} <span style="color:${TEAM_COLORS[t.i]}">${esc(t.name)}</span></span><span>${t.score}점</span></li>`;
  }).join('');
  const top = ranked.filter((t) => t.score === ranked[0].score);
  return `<div class="final">
    <h1>🏆 게임 끝!</h1>
    <div class="win">${top.length > 1 ? '공동 우승' : '우승'}: ${top.map((t) => `<span style="color:${TEAM_COLORS[t.i]}">${esc(t.name)}</span>`).join(', ')}</div>
    <ul class="rank">${rows}</ul>
    <div class="btns"><button class="ctl main" data-a="rematch">같은 설정으로 한 판 더</button><button class="ctl" data-a="again">⚙ 설정 바꾸기</button></div>
  </div>`;
}

function render() {
  if (S.screen === 'play' && !cur()) S.screen = 'setup';
  app.innerHTML = S.screen === 'play' ? playView() : S.screen === 'end' ? endView() : setupView();
}

// ───── 버튼·입력 ─────
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  const a = b.dataset.a, o = S.opt, v = b.dataset.v;
  if (a === 'cat') { o.cats = o.cats.includes(v) ? o.cats.filter((x) => x !== v) : [...o.cats, v]; save(); render(); return; }
  if (a === 'lv') { const n = Number(v); o.levels = o.levels.includes(n) ? o.levels.filter((x) => x !== n) : [...o.levels, n]; save(); render(); return; }
  if (a === 'tc') { o.teamCount = Number(v); save(); render(); return; }
  if (a === 'cnt') { o.count = Number(v); save(); render(); return; }
  if (a === 'start') { if (!S.teams.length || S.screen !== 'setup' || !S.queue.length || confirm('새 게임을 시작할까요? (하던 게임 점수는 사라져요)')) startGame(); return; }
  if (a === 'resume') { S.screen = 'play'; save(); render(); return; }
  if (a === 'award') return act.award(Number(b.dataset.t));
  if (a === 'adj') return act.adj(Number(b.dataset.t), Number(b.dataset.d));
  if (act[a]) act[a]();
});
app.addEventListener('input', (e) => {
  const t = e.target.dataset.team;
  if (t == null) return;
  S.opt.teamNames[Number(t)] = e.target.value; save();   // 글자를 치는 중이라 화면은 다시 그리지 않음
});
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'f' || e.key === 'F') { act.full(); return; }
  if (S.screen !== 'play') return;
  if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); if (S.revealed) act.next(); else act.nextHint(); }
  else if (e.key === 'Enter') { e.preventDefault(); act.reveal(); }
  else if (e.key === 'Backspace') { e.preventDefault(); act.undo(); }
  else if (/^[1-6]$/.test(e.key)) act.award(Number(e.key) - 1);
});

render();
