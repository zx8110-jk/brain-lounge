// AI 심판 방식 유사도 (Vercel 서버리스 함수)
// Gemini 생성 모델에게 5단계 기준표로 '구간을 먼저 정한 뒤 그 안에서 점수'를 매기게 해요. (temperature 0)
// 같은 (히든 워드, 힌트) 조합은 게임 쪽에서 Firebase에 저장해 항상 같은 점수를 써요.
// 요청: POST /api/judge  { "a": "히든워드", "b": ["힌트1", "힌트2", ...] }
// 응답: { results: [{ word, score, band, aiScore, adjusted }], model }

// 쓸 수 있는 모델을 앞에서부터 차례로 시도 (Vercel 환경변수 JUDGE_MODEL로 직접 지정 가능)
// 2026-12-14 채점 v8: 기본 모델을 3.1-flash-lite로 (3.5는 '사용자 많음'이 잦고 느림, 섞여서 채점되던 문제). 2.5 계열은 서비스 종료로 뺌
const MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'];

// 5단계 구간 [최저, 최고]
const BANDS = { 1: [95, 99], 2: [85, 94], 3: [70, 84], 4: [40, 69], 5: [0, 39] };
const W = { identity: 0.5, direct: 0.3, clarity: 0.2 };   // 정체성 일치도 50%, 추리 직결도 30%, 단어 선명도 20%

// AI의 세부 점수는 구간마다 좁은 범위에 몰리는 경향이 있어서, 구간별로 흔히 나오는 범위를 0~1로 넓게 펴서 씀 (v4)
//  예) 2구간은 가중합 5.5 이하 → 구간 맨 아래(85), 8.5 이상 → 구간 맨 위(94)
const SPREAD = { 1: [6.5, 9.5], 2: [5.5, 8.5], 3: [4.5, 7.5], 4: [2.5, 5.5], 5: [0, 3] };

// 가중합 = 정체성*0.5 + 추리*0.3 + 선명도*0.2 (0~10)
// 점수 = round(구간최저 + 구간폭 × clamp((가중합 - 펴기최저) / (펴기최고 - 펴기최저), 0, 1))
function calcScore(band, identity, direct, clarity) {
  const [lo, hi] = BANDS[band];
  const [sl, sh] = SPREAD[band];
  const w = identity * W.identity + direct * W.direct + clarity * W.clarity;   // 0~10
  const t = Math.max(0, Math.min(1, (w - sl) / (sh - sl)));
  return Math.round(lo + (hi - lo) * t);
}

// 채점 예시 (세부 점수 → 점수는 위 계산식으로 자동 계산해서 프롬프트에 넣음)
//  v7 예시 원칙 (2026-12-11 사용자 확정): 1구간은 누구나 아는 같은 뜻의 말만, 옛말·희귀어는 2구간,
//  하위 종류는 상위어보다 2~3점 낮게, 넓은 말·같은 급의 다른 것(강아지↔고양이)은 1구간 아님, 오타는 다른 단어(5구간).
//  시험 세트 단어(사무실·곰·과학자·무지개·의사·사과·지하철·김치·스마트폰·도서관)는 예시에 쓰지 않음.
const EXAMPLES = [
  ['아이', '어린이', 1, 9.0, 8.5, 8.7], ['식당', '음식점', 1, 8.2, 8.0, 7.7], ['자동차', '차량', 1, 7.5, 7.3, 6.7],
  ['식당', '가게', 2, 6.0, 6.8, 7.1], ['개', '동물', 2, 7.5, 7.7, 5.6], ['개', '진돗개', 2, 6.9, 5.9, 6.6], ['강', '가람', 2, 7.4, 5.9, 5.4],
  ['자동차', '바퀴', 2, 6.4, 6.9, 7.9], ['학교', '수업', 2, 7.3, 8.0, 7.3], ['눈', '안경', 2, 5.1, 6.5, 6.5],
  ['식당', '메뉴판', 3, 6.2, 7.2, 7.1], ['라면', '농심', 3, 5.3, 6.9, 6.4], ['고양이', '강아지', 3, 5.6, 4.4, 5.2], ['자동차', '오토바이', 3, 5.4, 4.2, 4.8],
  ['커피', '머그컵', 4, 4.1, 4.9, 5.4], ['수박', '여름', 4, 4.1, 5.7, 5.2], ['호랑이', '곶감', 4, 3.2, 5.0, 5.0],
  ['고양이', '고앙이', 5, 0.3, 1.5, 1.8], ['바다', '바디', 5, 0.3, 1.0, 1.5], ['자동차', '연필', 5, 0.2, 0.4, 0.8], ['빙하', '책상', 5, 0.2, 0.2, 0.3],
];
const exampleText = EXAMPLES.map(([a, w, b, i, d, c]) =>
  `  ${a}↔${w}: ${b}구간, 정체성 ${i.toFixed(1)} / 추리 ${d.toFixed(1)} / 선명도 ${c.toFixed(1)} → ${calcScore(b, i, d, c)}점`).join('\n');

function buildPrompt(a, list) {
  return `너는 단어 추리 게임 '히든 워드'의 유사도 심판이야. 히든 워드와 각 힌트 단어의 의미적 거리를 평가해.

[평가 순서 — 반드시 이 순서로]
1단계: 아래 5개 구간 중 어느 구간인지 먼저 판정한다.
2단계: 구간 안에서의 위치를 정하기 위해 세 가지 세부 항목을 각각 0.0~10.0 (소수점 첫째 자리까지) 로 평가한다.
  - identity (정체성 일치도): 히든 워드의 본질·핵심 실체·정체성과 얼마나 맞닿아 있는가
  - direct (추리 직결도): 중간 추리 단계 없이 히든 워드를 떠올리는 데 얼마나 직접적인가
  - clarity (단어 선명도): 힌트 단어의 뜻이 모호하거나 지나치게 넓지 않고, 이 맥락에서 명확하게 읽히는가
  최종 점수는 프로그램이 계산하니 너는 점수를 쓰지 마. 같은 구간에 든 단어끼리도 세부 항목이 똑같지 않게, 차이를 꼼꼼히 반영해.

[5단계 구간]
1구간 95~99점 (종료 구간): 동의어·유의어·다른 이름, 거의 같은 개념, 대표 하위 종류(누구나 듣자마자 히든 워드의 한 종류로 떠올리는 것), 핵심 본질 그 자체
2구간 85~94점 (근접 구간): 직접 상위어, 핵심 성분·물질·재료, 부분·구성 요소, 그것이 만들어 내는 것(생성물), 사는 곳·서식지, 그곳에서 하는 핵심 활동, 그것이 섬기거나 다루는 핵심 대상, 특정 품종·학술 분류 같은 전문적인 하위 종류, 색·모양+상위어처럼 다른 것도 가리키는 말, 최인접 개념
3구간 70~84점 (연관 구간): 대표 배경·환경, 그것이 무엇에 쓰이는지(대표 용도), 그 장소·활동에서만 쓰는 전용 장비·옷차림, 밀접한 특징, 제조사·브랜드
4구간 40~69점 (간접 구간): 2차 연상, 계절·현상, 여러 곳에서 두루 쓰는 도구·그릇, 먹거나 쓰는 때·상황, 대중적인 놀이·속담·관용 표현 속 연상
5구간 0~39점 (무관 구간): 의미적·문맥적 접점이 거의 없음

[채점 예시]
${exampleText}

[주의]
- 1구간은 의미의 본질과 직접성으로만 판정해. 히든 워드와 같은 글자가 들어 있다는 사실은 1구간의 근거가 아니야.
- 95점 이상은 정말 거의 같은 것을 가리킬 때만. 관련이 깊어도 같은 것이 아니면 2구간 이하야.
- 히든 워드의 한 부분, 히든 워드가 만들어 내는 것, 히든 워드가 사는 곳은 아무리 가까워도 1구간이 아니라 2구간이야.
- 장소·기관에서 하는 핵심 활동이나 그곳의 핵심 대상은 그 장소 자체가 아니니 1구간이 아니라 2구간이야. 대신 존재 이유와 직결되면 2구간 위쪽으로 줘.
- 하위 종류는 누구나 아는 대표적인 것만 1구간이야. 특정 품종·학술 분류·전문 용어는 2구간이야.
- 색·모양·크기에 상위어를 붙인 말(예: 노란꽃, 큰새)은 다른 것도 가리킬 수 있으니 1구간이 아니야.
- 다의어는 히든 워드와 가장 밀접한 의미로 해석해.
- 의미가 분명히 연결되면 4구간 이상이야. 무관한데 높게 주지 마.
- 힌트는 적힌 글자 그대로 읽어. 오타나 맞춤법이 틀린 말(예: 고앙이, 바디)을 비슷한 바른 말로 고쳐서 해석하지 마. 바른 말을 잘못 쓴 것으로 보이면 뜻이 없는 말이니 5구간이야. 히든 워드나 그와 관련된 말을 한 글자만 틀리게 쓴 경우도 똑같이 5구간이야.

히든 워드: ${a}
힌트 단어: ${JSON.stringify(list)}

다른 말 없이 JSON 객체만 출력해. 키는 힌트 단어, 값은 {"band": 구간번호, "identity": 0.0~10.0, "direct": 0.0~10.0, "clarity": 0.0~10.0}.
예: {"단어1": {"band": 3, "identity": 6.5, "direct": 8.0, "clarity": 5.5}}`;
}

// AI가 준 세부 항목으로 점수 계산
function scoreFromParts(band, v) {
  const f = (x) => Math.max(0, Math.min(10, Number(x)));
  const i = f(v.identity), d = f(v.direct), c = f(v.clarity);
  if (![i, d, c].every(Number.isFinite)) return null;
  return calcScore(band, i, d, c);
}

// 같은 글자 보정 (사용자 규칙, 완화판)
//  - 힌트에 히든 워드 전체가 들어 있음 (돈→돈다발, 빙하→빙하수): 최소 85점
//  - 일부 글자만 겹침 (1·2글자는 한 글자, 3글자 이상은 연속 두 글자): AI가 관련이 분명하다고 본 경우(70점 이상, 3구간 이상)에만 최소 80점
//  - 글자 보정만으로는 95점(힌트 종료)이 나오지 않음
const FULL_MIN = 85;
const PARTIAL_MIN = 80;
const PARTIAL_NEEDS = 70;   // v6: 40 → 70 (빙하→하늘처럼 간접 연상 수준이면 보정 없음)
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
  // 5xx·네트워크 오류는 짧게 2번까지 다시 시도
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt === 1 ? 700 : 1500);
    let resp, j;
    // 한 번 물을 때 15초가 넘으면 끊고 다음 모델로 (2026-12-14: 몇 분씩 답이 없는 경우가 있었음. 채점 기준은 그대로)
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      resp = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json' },
        }),
      });
      j = await resp.json().catch(() => ({}));
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`${model} 응답이 너무 느려요`);   // 느린 모델은 다시 기다리지 않음
      lastErr = e; continue;   // 네트워크 오류 → 재시도
    } finally { clearTimeout(timer); }
    if (!resp.ok) {
      const err = new Error((j && j.error && j.error.message) || `Gemini 오류 (${resp.status})`);
      err.status = resp.status;
      if (resp.status >= 500) { lastErr = err; continue; }   // 일시적 서버 오류만 같은 모델로 재시도
      throw err;   // 429(분당 사용량 초과)·400·403·404는 바로 다음 모델로 (모델마다 무료 사용량이 따로 계산됨)
    }
    const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
    const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
    try { return JSON.parse(m[0]); } catch (e) { lastErr = new Error('AI 응답을 읽지 못했어요'); continue; }
  }
  throw lastErr || new Error('AI 채점 실패');
}

// AI 답 하나를 {band, score}로 정리
//  - 세부 항목(identity·direct·clarity)이 있으면 코드가 구간 안 점수를 계산
//  - 점수만 왔으면 그 점수를 구간 안으로 맞춰서 사용 (예비용)
function normalize(v) {
  let band = null, score = null;
  if (v && typeof v === 'object') {
    band = Math.round(Number(v.band));
    if (BANDS[band] && v.identity != null) score = scoreFromParts(band, v);
    if (score == null && v.score != null) score = Math.round(Number(v.score));
  } else score = Math.round(Number(v));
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
  // 늘 기본 모델(3.1)부터: 한 번 예비 모델로 넘어가도 계속 예비 모델로 채점하지 않게 (모델이 섞이는 것 방지)
  const candidates = process.env.JUDGE_MODEL ? [process.env.JUDGE_MODEL] : MODELS;
  let lastErr = null;
  for (const model of candidates) {
    try {
      const raw = ask.length ? await callModel(model, prompt, key) : {};
      const results = list.map((w) => {
        if (w === a) return { word: w, score: 100, band: 1, aiScore: 100, adjusted: false };
        const n = normalize(raw[w]);
        if (!n) return null;
        const score = applyCharFloor(a, w, n.score);
        const v = raw[w] && typeof raw[w] === 'object' ? raw[w] : {};
        const num = (x) => (Number.isFinite(Number(x)) ? Math.round(Number(x) * 10) / 10 : null);
        // 테스트랩에서 확인할 수 있게 세부 항목도 함께 돌려줌
        return { word: w, score, band: n.band, aiScore: n.score, adjusted: score !== n.score,
          identity: num(v.identity), direct: num(v.direct), clarity: num(v.clarity) };
      });
      if (results.some((r) => r === null)) throw new Error('일부 단어 점수가 빠졌어요');
      return res.status(200).json({ results, model });
    } catch (e) {
      lastErr = e;   // 사용량 초과(429)나 모델 오류면 다음 모델로 계속
    }
  }
  return res.status(502).json({ error: lastErr ? lastErr.message : '알 수 없는 오류' });
};
