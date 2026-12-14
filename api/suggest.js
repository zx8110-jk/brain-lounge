// 힌트 보기 후보 만들기 (Vercel 서버리스 함수)
// 출제자가 무슨 힌트를 낼지 막막할 때 쓸 '보기' 후보 단어를 구간별로 넉넉히 만들어요.
// 점수는 여기서 매기지 않아요. 게임 쪽에서 /api/judge(실제 채점)로 점수를 매기고 저장한 뒤 10개를 골라요.
// 요청: POST /api/suggest  { "a": "히든워드" }
// 응답: { candidates: { "1": [...], "2": [...], "3": [...], "4": [...] }, model }

const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-3.6-flash', 'gemini-2.5-flash'];
let workingModel = null;

// 구간마다 몇 개씩 만들지 (실제 채점에서 구간이 달라질 수 있어서 넉넉히)
const WANT = { 1: 6, 2: 7, 3: 8, 4: 6 };

function buildPrompt(a) {
  return `너는 단어 추리 게임 '히든 워드'의 도우미야. 출제자는 히든 워드를 직접 말하지 않고 '힌트 단어' 하나씩으로 설명해.
히든 워드에 대해 아래 4개 구간별로 힌트 후보 단어를 만들어 줘.
이 게임은 어휘력이 높지 않은 사람들도 하니까, 무엇보다 '쉬운 말'이어야 해.

[구간]
1구간: 히든 워드와 거의 같은 뜻의 말 — 동의어·다른 이름·누구나 듣자마자 떠올리는 대표 하위 종류. (${WANT[1]}개)
2구간: 아주 가까운 말 — 직접 상위어, 핵심 재료·부분, 사는 곳, 그곳에서 하는 핵심 활동. (${WANT[2]}개)
3구간: 관련 있는 말 — 대표 배경·용도, 전용 도구·옷차림, 밀접한 특징. (${WANT[3]}개)
4구간: 한 번 더 생각해야 이어지는 말 — 계절·상황·2차 연상. 관계없는 말은 쓰지 마. (${WANT[4]}개)

[쉬운 말 기준 — 가장 중요]
- 초등학교 3학년 아이도 듣자마자 뜻을 아는 말만 써. 평소 대화에서 자주 쓰는 말이어야 해.
- 쓰지 말 것: 어려운 한자어, 전문 용어, 옛날 말, 문어체 말, 잘 안 쓰는 동의어.
  나쁜 예 → 열판, 인두, 다듬이(다리미) / 유황천, 설경(온천) / 경면, 광학, 반사체(거울) / 기면(하품)
  좋은 예 → 옷, 주름, 빨래, 셔츠(다리미) / 목욕, 수건, 김, 일본(온천) / 얼굴, 화장, 유리(거울)
- 쉬운 말로 채울 수 없으면 개수가 모자라도 괜찮아. 어려운 말로 개수를 채우지 마.

[조건]
- 모두 띄어쓰기 없는 한글 명사 한 단어.
- 국어사전에 실제로 있는 말만. 말을 붙여서 지어내지 마. (예: '입벌림' 같은 말 금지)
- 1구간에 넣을 말이 정말 없으면 억지로 채우지 말고 있는 만큼만 써.
- 히든 워드 자체나 히든 워드 글자가 그대로 들어간 말은 쓰지 마.
- 같은 단어를 두 번 쓰지 마. 고유명사·외국어 철자 표기는 피해.

히든 워드: ${a}

다른 말 없이 JSON 객체만 출력해. 예: {"1": ["단어", ...], "2": [...], "3": [...], "4": [...]}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callModel(model, prompt, key) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt === 1 ? 700 : 1500);
    let resp, j;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.5, responseMimeType: 'application/json' },
        }),
      });
      j = await resp.json().catch(() => ({}));
    } catch (e) { lastErr = e; continue; }
    if (!resp.ok) {
      const err = new Error((j && j.error && j.error.message) || `Gemini 오류 (${resp.status})`);
      if (resp.status >= 500) { lastErr = err; continue; }
      throw err;   // 사용량 초과 등은 다음 모델로
    }
    const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
    try { return JSON.parse(m[0]); } catch (e) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
  }
  throw lastErr || new Error('보기 만들기 실패');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST 요청만 받아요' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Vercel에 GEMINI_API_KEY 환경변수가 없어요' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const a = String(body.a == null ? '' : body.a).replace(/\s+/g, '').slice(0, 20);
  if (!/^[가-힣]{1,20}$/.test(a)) return res.status(400).json({ error: '히든 워드를 넣어 주세요' });

  const prompt = buildPrompt(a);
  const models = process.env.JUDGE_MODEL ? [process.env.JUDGE_MODEL] : (workingModel ? [workingModel, ...MODELS.filter((m) => m !== workingModel)] : MODELS);
  let lastErr = null;
  for (const model of models) {
    try {
      const raw = await callModel(model, prompt, key);
      const seen = new Set();
      const candidates = {};
      for (const b of [1, 2, 3, 4]) {
        candidates[b] = (Array.isArray(raw[b]) ? raw[b] : [])
          .map((w) => String(w).replace(/\s+/g, ''))
          .filter((w) => /^[가-힣]{1,12}$/.test(w) && !w.includes(a) && !seen.has(w) && seen.add(w));
      }
      if (!Object.values(candidates).some((l) => l.length)) throw new Error('후보 단어가 없어요');
      workingModel = model;
      return res.status(200).json({ candidates, model });
    } catch (e) { lastErr = e; }
  }
  return res.status(502).json({ error: lastErr ? lastErr.message : '알 수 없는 오류' });
};
