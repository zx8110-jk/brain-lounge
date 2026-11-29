// AI 심판 방식 유사도 (Vercel 서버리스 함수)
// Gemini 생성 모델에게 5단계 기준표로 '구간을 먼저 정한 뒤 그 안에서 점수'를 매기게 해요. (temperature 0)
// 같은 (히든 워드, 힌트) 조합은 게임 쪽에서 Firebase에 저장해 항상 같은 점수를 써요.
// 요청: POST /api/judge  { "a": "히든워드", "b": ["힌트1", "힌트2", ...] }
// 응답: { results: [{ word, score, band, aiScore, adjusted }], model }

// 쓸 수 있는 모델을 앞에서부터 차례로 시도 (Vercel 환경변수 JUDGE_MODEL로 직접 지정 가능)
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-2.5-flash'];
let workingModel = null;

// 5단계 구간 [최저, 최고]
const BANDS = { 1: [95, 99], 2: [85, 94], 3: [70, 84], 4: [40, 69], 5: [0, 39] };

function buildPrompt(a, list) {
  return `너는 단어 추리 게임 '히든 워드'의 유사도 심판이야. 히든 워드와 각 힌트 단어의 의미적 거리를 채점해.

[채점 순서 — 반드시 이 순서로]
1단계: 아래 5개 구간 중 어느 구간인지 먼저 판정한다.
2단계: 판정한 구간의 점수 범위 안에서, 관계의 강도에 따라 정수 점수를 정한다.

[5단계 구간]
1구간 95~99점 (종료 구간): 동의어·유의어·핵심 본질이 거의 같은 단어
  예) 빙하↔빙산·유빙·만년설 / 사과↔능금·풋사과
2구간 85~94점 (근접 구간): 직접 상위어·핵심 성분·최인접 개념
  예) 빙하↔얼음·남극·설산 / 사과↔과일·과수원·배
3구간 70~84점 (연관 구간): 대표 배경·환경·용도·밀접한 특징
  예) 빙하↔북극·극지방·추위 / 사과↔빨강·주스·껍질
4구간 40~69점 (간접 구간): 2차 연상·계절·현상
  예) 빙하↔바다·펭귄·겨울 / 사과↔나무·가을·달콤함
5구간 0~39점 (무관 구간): 의미적·문맥적 접점이 거의 없는 단어
  예) 빙하↔책상·피아노·자동차 / 사과↔망치·지하철·구름

[주의]
- 다의어는 히든 워드와 가장 밀접한 의미로 해석해.
- 글자 모양이 같은지는 보지 말고 뜻과 연상만 기준으로 채점해.
- 의미가 분명히 연결되면 4구간(40점) 이상이야. 무관한데 점수를 주지 마.

히든 워드: ${a}
힌트 단어: ${JSON.stringify(list)}

다른 말 없이 JSON 객체만 출력해. 키는 힌트 단어, 값은 {"band": 구간번호, "score": 점수}.
예: {"단어1": {"band": 3, "score": 76}, "단어2": {"band": 5, "score": 12}}`;
}

// 같은 글자 보정 (사용자 규칙, 완화판)
//  - 힌트에 히든 워드 전체가 들어 있음 (돈→돈다발, 빙하→빙하수): 최소 85점
//  - 일부 글자만 겹침 (1·2글자는 한 글자, 3글자 이상은 연속 두 글자): AI가 관련 있다고 본 경우(40점 이상)에만 최소 80점
//  - 글자 보정만으로는 95점(힌트 종료)이 나오지 않음
const FULL_MIN = 85;
const PARTIAL_MIN = 80;
const PARTIAL_NEEDS = 40;
function partialOverlap(a, w) {
  if (a.length <= 2) return [...new Set(a)].some((ch) => w.includes(ch));
  for (let i = 0; i + 2 <= a.length; i++) if (w.includes(a.slice(i, i + 2))) return true;
  return false;
}
function applyCharFloor(a, w, score) {
  if (w.includes(a)) return Math.max(score, FULL_MIN);
  if (partialOverlap(a, w) && score >= PARTIAL_NEEDS) return Math.max(score, PARTIAL_MIN);
  return score;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callModel(model, prompt, key) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  let lastErr;
  // 429(사용량 초과)·5xx·네트워크 오류는 짧게 2번까지 다시 시도
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt === 1 ? 700 : 1500);
    let resp, j;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' },
        }),
      });
      j = await resp.json().catch(() => ({}));
    } catch (e) { lastErr = e; continue; }   // 네트워크 오류 → 재시도
    if (!resp.ok) {
      const err = new Error((j && j.error && j.error.message) || `Gemini 오류 (${resp.status})`);
      err.status = resp.status;
      if (resp.status === 429 || resp.status >= 500) { lastErr = err; continue; }
      throw err;                               // 400·403·404 등은 재시도해도 같으니 바로 다음 모델로
    }
    const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
    try { return JSON.parse(m[0]); } catch (e) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
  }
  throw lastErr || new Error('AI 채점 실패');
}

// AI 답 하나를 {band, score}로 정리. 점수가 구간 밖이면 구간 안으로 맞춤
function normalize(v) {
  let band = null, score = null;
  if (v && typeof v === 'object') { band = Math.round(Number(v.band)); score = Math.round(Number(v.score)); }
  else score = Math.round(Number(v));
  if (!Number.isFinite(score)) return null;
  score = Math.max(0, Math.min(99, score));
  if (!BANDS[band]) band = Number(Object.keys(BANDS).find((k) => score >= BANDS[k][0] && score <= BANDS[k][1]));
  const [lo, hi] = BANDS[band];
  return { band, score: Math.max(lo, Math.min(hi, score)) };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST 요청만 받아요' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Vercel에 GEMINI_API_KEY 환경변수가 없어요' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, '').slice(0, 20);
  const a = clean(body.a);
  const list = [...new Set((Array.isArray(body.b) ? body.b : [body.b]).map(clean).filter(Boolean))].slice(0, 30);
  if (!a || !list.length) return res.status(400).json({ error: '단어를 넣어 주세요' });

  const ask = list.filter((w) => w !== a);
  const prompt = buildPrompt(a, ask);
  const candidates = process.env.JUDGE_MODEL ? [process.env.JUDGE_MODEL] : (workingModel ? [workingModel, ...MODELS.filter((m) => m !== workingModel)] : MODELS);
  let lastErr = null;
  for (const model of candidates) {
    try {
      const raw = ask.length ? await callModel(model, prompt, key) : {};
      const results = list.map((w) => {
        if (w === a) return { word: w, score: 100, band: 1, aiScore: 100, adjusted: false };
        const n = normalize(raw[w]);
        if (!n) return null;
        const score = applyCharFloor(a, w, n.score);
        return { word: w, score, band: n.band, aiScore: n.score, adjusted: score !== n.score };
      });
      if (results.some((r) => r === null)) throw new Error('일부 단어 점수가 빠졌어요');
      workingModel = model;
      return res.status(200).json({ results, model });
    } catch (e) {
      lastErr = e;
      if (e.status === 429 || (e.status && e.status >= 500)) break;   // 재시도까지 실패한 사용량·서버 오류는 중단
    }
  }
  return res.status(502).json({ error: lastErr ? lastErr.message : '알 수 없는 오류' });
};
