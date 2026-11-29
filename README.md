# 🧠 브레인 라운지

친구들이 로그인 없이 링크로 들어와 같이 하는 두뇌게임 모음 사이트예요.
첫 게임은 **히든 워드**예요. 데블스 플랜: 데드 어게인 5일차 메인 매치를 바탕으로 만든 팬메이드 게임이에요.

- 사이트와 유사도 계산 → **Vercel** (무료)
- 실시간 방, 점수 → **Firebase Realtime Database** + 익명 로그인 (무료)
- 단어 유사도 → **Gemini** `gemini-embedding-001` (API 키 필요)
- 파일 보관 → **GitHub**

---

## 폴더 구조

```
brain-lounge/
├─ index.html              메인 화면 (게임 목록)
├─ lab.html                유사도 테스트랩
├─ css/style.css           공통 디자인
├─ js/
│  ├─ site.js              ★ 게임 목록 (새 게임은 여기에 등록)
│  ├─ firebase.js          Firebase 연결 (건드릴 필요 없음)
│  └─ firebase-config.js   ★ 2단계에서 내 Firebase 값 붙여넣기
├─ api/similarity.js       유사도 계산 (Vercel에서 실행됨)
├─ games/hidden-word/      히든 워드 게임
│  ├─ index.html
│  ├─ game.js
│  └─ words.js             봉투 단어 목록 (자유롭게 수정 가능)
└─ database.rules.json     ★ 2단계에서 Firebase에 붙여넣을 보안 규칙
```

---

## 1단계. 압축 풀기

`brain-lounge.zip`을 바탕화면 같은 곳에 압축 해제하세요. `brain-lounge` 폴더가 생겨요.

## 2단계. Firebase 설정

1. https://console.firebase.google.com 접속 → **프로젝트 만들기** → 이름 `brain-lounge` → Google 애널리틱스는 꺼도 돼요 → 만들기
2. 왼쪽 메뉴 **빌드(Build) → Authentication** → 시작하기 → **로그인 방법** 탭 → **익명(Anonymous)** → 사용 설정 → 저장
3. 왼쪽 메뉴 **빌드 → Realtime Database** → 데이터베이스 만들기
   - 위치: **싱가포르 (asia-southeast1)** 추천
   - 보안 규칙: **잠금 모드**로 시작
4. Realtime Database 화면의 **규칙** 탭 → 안에 있는 내용을 전부 지우고 `database.rules.json` 파일 내용을 붙여넣기 → **게시**
5. 왼쪽 위 톱니바퀴 ⚙ → **프로젝트 설정** → 아래쪽 "내 앱"에서 **웹(</> 모양)** 아이콘 → 앱 닉네임 `brain-lounge` → 등록 (Firebase 호스팅은 체크하지 않기)
6. 나오는 코드 중 `const firebaseConfig = { ... };` 부분을 복사해서 `js/firebase-config.js`의 같은 부분을 통째로 바꾸고, 맨 앞에 `export`가 붙어 있는지 확인하세요.
   - `databaseURL` 줄이 꼭 있어야 해요. 없다면 3번(데이터베이스 만들기)을 먼저 하고 프로젝트 설정에서 다시 복사하세요.

파일은 메모장으로 열어서 고치고 저장하면 돼요. (마우스 오른쪽 → 연결 프로그램 → 메모장)

## 3단계. GitHub에 올리기

1. https://github.com 로그인 → 오른쪽 위 **+ → New repository**
2. 이름 `brain-lounge` → Public이든 Private이든 상관없어요 → **Create repository**
3. 생긴 화면에서 **uploading an existing file** 글씨를 누르기
4. `brain-lounge` 폴더 **안에 있는 것 전부**(css, js, api, games 폴더와 파일들)를 선택해서 끌어다 놓기
   - 폴더 째로 끌어다 놓으면 폴더 구조가 그대로 올라가요 (크롬·엣지 브라우저 권장)
   - `index.html`이 저장소 맨 위에 보여야 정상이에요. `brain-lounge/index.html`처럼 한 단계 안에 들어가면 안 돼요.
5. 아래 **Commit changes** 누르기

## 4단계. Gemini API 키 준비

https://aistudio.google.com → **Get API key** → **Create API key** → 나온 키를 복사해 두세요.
⚠️ 이 키는 비밀번호예요. 파일에 적거나 GitHub에 올리지 말고, 5단계에서 Vercel에만 넣으세요.

## 5단계. Vercel로 배포

1. https://vercel.com 로그인 (GitHub 계정으로) → **Add New… → Project**
2. `brain-lounge` 저장소 옆 **Import**
3. Framework Preset은 **Other** 그대로 두기
4. **Environment Variables** 펼치기 → 아래 1개 추가
   - Key: `GEMINI_API_KEY` / Value: 4단계에서 복사한 키
5. **Deploy** → 1분 정도 기다리면 `https://brain-lounge-xxxx.vercel.app` 같은 주소가 생겨요.

## 6단계. 테스트

1. `내주소/lab.html` 접속 → **점수 보기** → 점수가 나오면 유사도 API 성공이에요.
   - "GEMINI_API_KEY 환경변수가 없어요"가 뜨면 → 5단계 4번을 확인하고, Vercel의 Deployments에서 **Redeploy**를 해주세요.
2. 메인 화면 → 히든 워드 → **새 방 만들기** → 링크 복사 → 휴대폰이나 다른 브라우저(시크릿 창)로 그 링크에 들어가서 2명으로 시작해 보기
   - "연결에 실패했어요"가 뜨면 → 2단계 2번(익명 로그인)과 6번(firebase-config.js)을 확인해 주세요.

## 7단계. 유사도 점수 보정 (SIM_LOW / SIM_HIGH)

AI가 주는 원본 값(대략 0.5~1.0)을 게임 점수 0~100으로 바꿀 때 쓰는 기준이에요.

- **원본 값 ≤ SIM_LOW → 0점**, **원본 값 ≥ SIM_HIGH → 99점**, 그 사이는 비례해서 계산 (완전히 같은 단어만 100점)
- 기본값: `SIM_LOW = 0.6`, `SIM_HIGH = 0.92`

테스트랩에서 여러 단어를 넣어 보고 이렇게 바꾸면 돼요.

| 이런 느낌이면 | 이렇게 바꾸기 |
|---|---|
| 전혀 상관없는 단어도 점수가 꽤 높다 | SIM_LOW를 올리기 (예: 0.65) |
| 관련 있는 단어도 점수가 너무 낮다 | SIM_LOW를 내리기 (예: 0.55) |
| 95점 이상이 너무 쉽게 나온다 | SIM_HIGH를 올리기 (예: 0.95) |
| 거의 같은 뜻인데도 95점이 안 나온다 | SIM_HIGH를 내리기 (예: 0.9) |

바꾸는 법: Vercel → 프로젝트 → **Settings → Environment Variables**에 `SIM_LOW`, `SIM_HIGH`를 추가하거나 수정 → **Deployments → 맨 위 배포 … → Redeploy**

---

## 히든 워드 규칙 (이 사이트 기준)

1. 각자 단어 5개가 든 봉투를 받고, 그중 1개를 히든 워드로 몰래 골라요.
2. 순서를 무작위로 정해 한 명씩 출제자가 돼요. 출제자는 한글 명사 힌트를 단계마다 최대 10개 내요. (고유명사는 쓰지 않기로 약속해요.)
3. 힌트를 낼 때마다 AI 유사도가 공개돼요. 다른 사람에게는 **점수만** 보이고 힌트 단어는 가려져요.
4. 95점 이상 힌트가 나오면 힌트 단계가 바로 끝나요. 단계가 끝나면 **점수가 가장 높은 힌트 1개**가 공개돼요. (설정에서 "전부 공개"로 바꿀 수 있어요.)
5. 나머지 사람들은 정답을 적어 동시에 공개해요. 피스 1개를 쓰면 한 단어를 더 적을 수 있어요.
6. 맞힌 사람은 +1점, 그 출제자 차례는 끝나요. 아무도 못 맞히면 출제자가 1차 +1, 2차 +2, 3차 +3점을 얻고 다음 힌트 단계로 넘어가요.
7. 2라운드는 남은 4개 단어 중 새로 고르고, 점수는 2배예요.

원작 방송에서 확실하지 않은 부분(가려진 힌트의 공개 방식, 2라운드 2배, 피스 개수)은 팬메이드 게임들과 공개된 규칙 설명을 참고해 정했어요. 바꾸고 싶으면 `games/hidden-word/game.js` 맨 위 설정값을 고치면 돼요.

---

## 새 게임 추가하는 법

1. `games/새게임이름/` 폴더를 만들고 `index.html`을 넣기 (히든 워드 폴더를 참고)
2. `js/site.js`의 `GAMES` 목록에 한 줄 추가
3. GitHub에 올리면 Vercel이 자동으로 다시 배포해요.

## 알아두면 좋은 점

- 히든 워드와 출제자의 힌트 단어는 Firebase 규칙으로 **본인만 읽을 수 있게** 막혀 있어요. 추리 단계에 제출한 답은 공개 영역에 저장돼서, 개발자 도구를 열면 미리 볼 수는 있어요. 친구끼리 하는 용도로는 충분해요.
- 출제자 화면이 게임 진행(채점, 다음 단계)을 맡아요. 출제자가 나가면 방장이 "이 출제자 차례 건너뛰기"를 누르면 돼요.
- `/api/similarity` 주소를 아는 사람은 누구나 호출할 수 있어서, 많이 쓰면 Gemini 무료 사용량을 넘을 수 있어요. 친구끼리 쓰는 정도는 괜찮아요.
- 다 끝난 방 데이터는 Firebase에 남아 있어요. 가끔 Realtime Database 화면에서 `rooms`, `secrets`를 지워 정리하면 돼요.
