// 유사도 계산 API (Vercel 서버리스 함수)
// 요청: POST /api/similarity  { "a": "기준단어", "b": ["비교단어1", "비교단어2", ...] }
// 응답: { results: [{ word, raw, score }], low, high, model }
//   raw   = 코사인 유사도 원본 값 (0~1 근처)
//   score = 게임에서 쓰는 0~100 점수 (SIM_LOW ~ SIM_HIGH 구간을 0~100으로 늘린 값)

const MODEL = 'gemini-embedding-001';
const URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:batchEmbedContents`;
const cache = new Map(); // 서버가 켜져 있는 동안 같은 단어 임베딩 재사용

function num(v, d) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : d;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

async function callGemini(texts, key, withTaskType) {
  const body = {
    requests: texts.map((t) => {
      const r = { model: `models/${MODEL}`, content: { parts: [{ text: t }] } };
      if (withTaskType) r.taskType = 'SEMANTIC_SIMILARITY';
      return r;
    }),
  };
  return fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
}

async function embed(texts, key) {
  const need = texts.filter((t) => !cache.has(t));
  if (need.length) {
    let resp = await callGemini(need, key, true);
    // taskType 형식이 바뀌어 거절되면 taskType 없이 한 번 더 시도
    if (resp.status === 400) resp = await callGemini(need, key, false);
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok || !Array.isArray(j.embeddings)) {
      throw new Error((j && j.error && j.error.message) || `Gemini 오류 (${resp.status})`);
    }
    if (cache.size > 3000) cache.clear();
    need.forEach((t, i) => cache.set(t, j.embeddings[i].values));
  }
  return texts.map((t) => cache.get(t));
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST 요청만 받아요' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Vercel에 GEMINI_API_KEY 환경변수가 없어요' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  body = body || {};

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, '').slice(0, 20);
  const a = clean(body.a);
  const list = (Array.isArray(body.b) ? body.b : [body.b]).map(clean).filter(Boolean).slice(0, 30);
  if (!a || !list.length) return res.status(400).json({ error: '단어를 넣어 주세요' });

  const low = num(process.env.SIM_LOW, 0.6);
  const high = num(process.env.SIM_HIGH, 0.92);

  try {
    const uniq = [...new Set([a, ...list])];
    const vecs = await embed(uniq, key);
    const map = new Map(uniq.map((t, i) => [t, vecs[i]]));
    const results = list.map((w) => {
      if (w === a) return { word: w, raw: 1, score: 100 };
      const raw = cosine(map.get(a), map.get(w));
      let s = (raw - low) / (high - low || 1);
      s = Math.max(0, Math.min(1, s));
      // 완전히 같은 단어만 100점, 나머지는 최대 99점
      return { word: w, raw: Math.round(raw * 10000) / 10000, score: Math.min(99, Math.round(s * 100)) };
    });
    return res.status(200).json({ results, low, high, model: MODEL });
  } catch (e) {
    return res.status(502).json({ error: e.message });
  }
};
