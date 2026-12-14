// 게임 목록. 새 게임을 만들면 games/게임이름/ 폴더를 만들고 여기에 한 줄 추가하면 돼요.
export const GAMES = [
  {
    id: 'hidden-word',
    title: '히든 워드',
    emoji: '🔍',
    players: '2~8명',
    time: '20~40분',
    desc: '내 단어는 숨기고, 상대의 단어는 찾아내요. 힌트를 내면 AI가 히든 워드와 얼마나 비슷한지 점수를 매겨요.',
    path: 'games/hidden-word/',
  },
  {
    id: 'bible-word',
    title: '성경 단어 맞히기',
    emoji: '📖',
    players: '여럿이 개인전',
    time: '15~30분',
    desc: '교회 레크리에이션용. 진행자가 화면에 힌트를 하나씩 띄우면, 아는 사람이 손을 들고 성경·동물·음식·물건·교회 생활·명절 문제를 맞혀요. 힌트 3개, 뒤로 갈수록 어려워요.',
    path: 'games/bible-word/',
  },
  // { id: 'my-game', title: '새 게임', emoji: '🎲', players: '3~6명', time: '15분', desc: '설명', path: 'games/my-game/' },
];

const list = document.getElementById('games');
if (list) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  list.innerHTML = GAMES.map((g) => `
    <a class="game-card" href="${esc(g.path)}">
      <div class="game-emoji">${g.emoji}</div>
      <div>
        <h2>${esc(g.title)}</h2>
        <p>${esc(g.desc)}</p>
        <div class="tags"><span>${esc(g.players)}</span><span>${esc(g.time)}</span></div>
      </div>
    </a>`).join('');
}
