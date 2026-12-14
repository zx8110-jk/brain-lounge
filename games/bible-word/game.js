// 성경 단어 맞히기 (교회 레크리에이션용 · 개인전 · 진행자 화면 하나로 진행)
// 진행자가 노트북을 빔프로젝터/TV에 연결 → 힌트를 하나씩 공개 → 손 든 사람이 맞히면 정답 공개
// 점수는 진행자가 직접 매겨요(화면에는 점수판이 없어요). 주제를 고르면 그 주제 문제가 순서대로(뒤로 갈수록 어려워요) 나와요.
// 성경 문제는 words.js, 다른 주제(동물·음식·물건·교회 생활·명절·계절)는 topics.js에 있어요.
// 인터넷 연결·로그인·AI가 필요 없어요. 진행 상황은 이 브라우저에 저장돼서 새로고침해도 이어져요.
import { LEVELS } from './words.js';
import { TOPICS } from './topics.js';

const SAVE_KEY = 'bibleword-state-v2';
const app = document.getElementById('app');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = () => { try { return JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return null; } };
const save = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* 저장 못 해도 진행은 됨 */ } };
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
  full() { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen(); },
};

// 새로 시작하면 하던 게임이 사라지니까, 진행 중일 때만 한 번 물어봐요
const okToRestart = (msg) => !S.started || S.screen === 'end' || confirm(msg);

function setupView() {
  const P = topicOf(S.pick);
  const PW = P.words;
  const chips = TOPICS.map((t) => `<button class="topic-btn ${t.id === P.id ? 'on' : ''}" data-a="pick" data-t="${t.id}">${t.emoji} ${esc(t.name)}<small>${t.words.length}문제</small></button>`).join('');
  const counts = Object.keys(LEVELS).map((k) => {
    const idx = PW.map((w, i) => (w.lv === Number(k) ? i + 1 : 0)).filter(Boolean);
    return idx.length ? `<button class="lv-btn lv${k}" data-a="lv" data-lv="${k}"><b>${LEVELS[k]}만</b><small>${idx[0]}~${idx[idx.length - 1]}번 · ${idx.length}문제</small></button>` : '';
  }).join('');
  const jump = PW.map((w, i) => `<option value="${i}" ${S.started && S.topic === P.id && i === S.qi ? 'selected' : ''}>${i + 1}번 · ${LEVELS[w.lv]}</option>`).join('');
  const resume = S.started && S.screen !== 'end' && cur()
    ? `<button class="big-btn alt" data-a="resume">← 하던 곳에서 이어 하기 (${T().emoji} ${esc(T().name)} ${S.qi + 1}번 문제${S.lv ? ` · ${LEVELS[S.lv]}만` : ''})</button>` : '';
  return `<div class="setup">
    <p><a href="../../">← 브레인 라운지</a></p>
    <h1>📖 성경 단어 맞히기</h1>
    <p class="sub">힌트를 보고 정답을 맞혀요. 아는 사람은 손을 번쩍!</p>
    ${resume}
    <div class="box" style="margin-top:14px"><h2>📚 주제 고르기</h2>
      <div class="topic-row">${chips}</div></div>
    <button class="big-btn" data-a="start">${P.emoji} ${esc(P.name)} 1번부터 시작 ▶ <small>(쉬움 → 아주 어려움)</small></button>
    <div class="box" style="margin-top:14px"><h2>🎯 난이도 골라서 하기 (${esc(P.name)} ${PW.length}문제 · 뒤로 갈수록 어려워요)</h2>
      <p class="keys" style="padding:0">고른 단계의 문제만 순서대로 나와요.</p>
      <div class="lv-row">${counts}</div>
      <div class="jump"><span>원하는 번호부터:</span><select id="jump">${jump}</select><button class="ctl" data-a="jump">이동</button></div></div>
    <div class="box"><h2>🎤 진행 방법</h2>
      <ul class="keys">
        <li>노트북을 빔프로젝터나 TV에 연결하고 <b>전체 화면</b>(<kbd>F</kbd>)으로 띄워 주세요.</li>
        <li>힌트는 3개예요. <b>① 살짝 힌트 → ② 의미 있는 힌트 → ③ 결정적인 힌트</b> 순서로 하나씩 나와요.</li>
        <li>개인전이에요. 점수는 진행자가 따로 매겨 주세요.</li>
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
  const where = S.lv ? `${LEVELS[S.lv]}만 ${pos() + 1} / ${order().length} · ${S.qi + 1}번 문제` : `${S.qi + 1} / ${W().length}번 문제`;
  return `<div class="top"><span class="q">${T().emoji} ${esc(T().name)} · ${where}</span>
      <span><button data-a="full">⛶ 전체 화면</button> <button data-a="setup">⚙ 처음 화면</button> <button data-a="finish">끝내기</button></span></div>
    <div class="stage">
      <div class="cat lv${w.lv}">${LEVELS[w.lv]}</div>
      <ul class="hints ${S.revealed ? 'small' : ''}">${hints}</ul>
      ${mid}
    </div>
    <div class="controls"><div class="ctl-row">${controls}</div></div>`;
}

function endView() {
  const name = `${T().emoji} ${esc(T().name)}`;
  return `<div class="final">
    <h1>🏁 수고하셨어요!</h1>
    <p class="win">${name} ${S.lv ? `${LEVELS[S.lv]} 단계 끝! (${S.qi + 1}번까지)` : `${S.qi + 1}번 문제까지 진행했어요`}</p>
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
  if (a === 'pick') { S.pick = b.dataset.t; save(); render(); return; }
  if (a === 'start') { if (okToRestart(`${name} 1번 문제부터 새로 시작할까요?`)) act.start(0, 0, topic); return; }
  if (a === 'resume') { S.screen = 'play'; save(); render(); return; }
  if (a === 'lv') { const lv = Number(b.dataset.lv); if (okToRestart(`${name} ${LEVELS[lv]} 단계 첫 문제부터 시작할까요?`)) act.startLv(lv, topic); return; }
  if (a === 'jump') { if (okToRestart(`${name} 이 번호부터 새로 시작할까요?`)) act.start(Number(document.getElementById('jump').value), 0, S.pick); return; }
  if (act[a]) act[a]();
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT') return;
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
