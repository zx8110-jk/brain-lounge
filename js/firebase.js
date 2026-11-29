// Firebase 연결 (모든 게임이 같이 씀)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

// 로그인 화면 없이 익명으로 접속. 같은 브라우저면 새로고침해도 같은 사람으로 인식돼요.
export function ensureUser() {
  return new Promise((resolve, reject) => {
    let tried = false;
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user) { unsub(); resolve(user); }
      else if (!tried) {
        tried = true;
        signInAnonymously(auth).catch((e) => { unsub(); reject(e); });
      }
    });
  });
}

export {
  ref, set, get, update, push, remove, onValue, onDisconnect, runTransaction, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
