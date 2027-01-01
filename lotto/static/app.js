"use strict";

const THEME_KEY = "lotto_theme";
const CART_KEY = "lotto_cart";
const TODAY_KEY = "lotto_today_pick";
const DEVICE_KEY = "lotto_device";
const CLIENT_KEY = "lotto_client_id";
const FAV_KEY = "lotto_favorites";
const PREVIOUS_KEY = "lotto_previous_pick";
const TICKET_LIMIT = 50;

const CATEGORIES = [
  { id: "independent", name: "독립 50:50 방식", shortName: "독립 50:50", tag: "표준", color: "var(--accent)",
    desc: "역대 많이 나온 번호 3개 + 적게 나온 번호 1개에, 나머지 2개는 각각 반반 확률로 많이·적게 나온 번호에서 고릅니다." },
  { id: "fixed", name: "고정 1:1 방식", shortName: "고정 1:1", tag: "표준", color: "var(--accent)",
    desc: "역대 많이 나온 번호 4개 + 적게 나온 번호 2개로 비율을 딱 정해 고릅니다." },
  { id: "all_high", name: "고빈도만", shortName: "고빈도만", tag: "고빈도", color: "var(--high)",
    desc: "6개 모두 역대 가장 많이 나온 번호 15개 중에서 고릅니다." },
  { id: "all_low", name: "저빈도만", shortName: "저빈도만", tag: "저빈도", color: "var(--low)",
    desc: "6개 모두 역대 가장 적게 나온 번호 15개 중에서 고릅니다." },
  { id: "biased", name: "최근 100회 빈도 기준", shortName: "최근 100회", tag: "실험적", color: "var(--warn)",
    desc: "독립 50:50과 같은 방식인데, 역대 전체 대신 최근 100회 기준으로 많이·적게 나온 번호를 씁니다." },
  { id: "unpopular", name: "비인기 조합", shortName: "비인기 조합", tag: "분할회피", color: "var(--neutral)",
    desc: "32 이상 큰 번호·연속 번호처럼 남들이 잘 안 고르는 조합을 만듭니다. 당첨되면 상금을 나눌 사람이 적을 수 있습니다." },
];
const RANDOM_LABEL = "무작위 선택";

function categoryById(id) {
  return CATEGORIES.find(c => c.id === id) || CATEGORIES[0];
}

/* ---------- 유틸 ---------- */
const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) {
    let message = `요청 실패 (${res.status})`;
    try {
      const body = await res.json();
      if (body && typeof body.detail === "string") message = body.detail;
    } catch { /* JSON이 아니면 기본 메시지 */ }
    throw Object.assign(new Error(message), { status: res.status });
  }
  return res.json();
}

function sortNums(numbers) {
  return [...numbers].sort((a, b) => a - b);
}

function fmtInt(n) {
  return n.toLocaleString("ko-KR");
}

function fmtWon(n) {
  if (n >= 1e8) return `${(n / 1e8).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}억원`;
  if (n >= 1e4) return `${(n / 1e4).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}만원`;
  return `${fmtInt(n)}원`;
}

function fmtAmount(n) {
  if (n >= 1e4) return `${fmtInt(n / 1e4)}만개`;
  return `${fmtInt(n)}개`;
}

/* 번호 공 색은 십의 자리로 구분: 1~9, 10~19, 20~29, 30~39, 40~45 */
function ballColorClass(n) {
  return "d" + (Math.floor(n / 10) + 1);
}

function ball(n, cls) {
  return el("span", "ball " + cls, n);
}

async function copyText(text, btn, doneLabel, idleLabel) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = doneLabel;
    setTimeout(() => { btn.textContent = idleLabel; }, 1500);
  } catch (err) {
    alert("복사 실패: " + err.message);
  }
}

/* ---------- 테마 ---------- */
const themeToggleBtn = $("theme-toggle");
function applyTheme(theme, persist) {
  document.documentElement.setAttribute("data-theme", theme);
  if (persist) storageSet(THEME_KEY, theme);
  const label = theme === "light" ? "다크 모드로 바꾸기" : "라이트 모드로 바꾸기";
  themeToggleBtn.setAttribute("aria-label", label);
  themeToggleBtn.title = label;
}
applyTheme(document.documentElement.getAttribute("data-theme") || "dark", false);
themeToggleBtn.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme");
  applyTheme(current === "dark" ? "light" : "dark", true);
});

/* ---------- 앱 설치 / 즐겨찾기 ---------- */
// 휴대폰: 크롬이 주는 설치 창을 띄운다. 카카오톡 안 브라우저는 설치가 안 돼 외부 브라우저로 연다.
// PC: 웹페이지가 즐겨찾기를 직접 추가할 수는 없어서 Ctrl+D 안내를 띄운다.
const installBtn = $("install-btn");
const isDesktop = matchMedia("(hover: hover) and (pointer: fine)").matches;
const isStandalone = matchMedia("(display-mode: standalone)").matches;
const UA = navigator.userAgent;
const isAndroid = /Android/i.test(UA);
// 카카오톡·네이버·인스타그램 등 앱 안 브라우저 ("; wv)"는 안드로이드 웹뷰 표시)
const isInAppBrowser = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\/|; wv\)/i.test(UA);

// 앱 안 브라우저는 설치가 안 되고, 스크립트로 다른 앱을 여는 것도 막혀 있다.
// 그래서 사람이 직접 누르는 링크 두 개로 크롬을 연다. "앱 설치하기"는 ?install=1을 붙여
// 크롬에 도착하자마자 설치 창을 띄울 수 있게 한다.
function chromeUrl(query) {
  const path = location.pathname + query;
  return isAndroid
    ? `intent://${location.host}${path}#Intent;scheme=https;package=com.android.chrome;end`
    : "kakaotalk://web/openExternal?url=" + encodeURIComponent(location.origin + path);
}
if (isInAppBrowser && !isDesktop) {
  $("inapp-actions").hidden = false;
  $("inapp-install").href = chromeUrl("?install=1");
  $("open-chrome").href = chromeUrl("");
}
let installPrompt = null;

function showHelp(title, steps) {
  $("install-help-title").textContent = title;
  $("install-help-steps").replaceChildren(...steps.map(html => {
    const li = el("li");
    li.innerHTML = html; // 고정 문구만 넣는다
    return li;
  }));
  if (!$("install-help").open) $("install-help").showModal(); // 이미 떠 있으면 내용만 바꾼다
}

if (!isStandalone && !(isInAppBrowser && !isDesktop)) {
  installBtn.hidden = false;
  if (isDesktop) {
    $("install-label").textContent = "즐겨찾기";
    installBtn.querySelector("use").setAttribute("href", "#i-star");
  }
}
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault(); // 크롬 기본 안내 대신 우리 버튼으로 띄운다
  installPrompt = event;
});
// 안드로이드 크롬은 설치를 "시작"할 때 appinstalled를 보내고, 홈 화면 아이콘은 그 뒤에 만들어진다.
// 그래서 신호를 받아도 "설치하는 중"을 유지하고, 실제로 설치됐는지 2초마다 물어본 뒤 완료를 알린다.
const INSTALL_CHECK_MS = 2000;
const INSTALL_CHECK_LIMIT_MS = 120000;

async function waitUntilInstalled() {
  if (!("getInstalledRelatedApps" in navigator)) return false;
  for (let waited = 0; waited < INSTALL_CHECK_LIMIT_MS; waited += INSTALL_CHECK_MS) {
    try {
      if ((await navigator.getInstalledRelatedApps()).length) return true;
    } catch { return false; }
    await new Promise(resolve => setTimeout(resolve, INSTALL_CHECK_MS));
  }
  return false;
}

window.addEventListener("appinstalled", async () => {
  installBtn.hidden = true;
  $("install-now").hidden = true;
  showHelp("설치하는 중입니다", ["홈 화면에 아이콘을 만들고 있어요. 끝나면 이 창에서 알려 드립니다."]);
  if (await waitUntilInstalled()) {
    showHelp("설치가 완료되었습니다", ["홈 화면에 생긴 <b>로또</b> 아이콘으로 여세요."]);
  } else {
    showHelp("설치가 거의 끝났습니다", ["홈 화면에 <b>로또</b> 아이콘이 생기면 설치가 끝난 것입니다."]);
  }
});

async function installApp() {
  if (installPrompt) {
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    installPrompt = null;
    if (outcome === "accepted") {
      installBtn.hidden = true;
      showHelp("설치하는 중입니다", ["잠시만 기다려 주세요. 설치가 끝나면 이 창에서 알려 드립니다."]);
    }
    return;
  }
  // 이미 설치했거나, 크롬이 아직 설치 창을 준비하지 않았거나, 아이폰 사파리인 경우
  showHelp("홈 화면에 앱 설치하기", /iPhone|iPad/i.test(UA) ? [
    "사파리 아래쪽의 <b>공유</b> 버튼을 누르세요.",
    "<b>홈 화면에 추가</b>를 누르세요.",
  ] : [
    "크롬 오른쪽 위 <b>⋮</b> 메뉴를 누르세요.",
    "<b>설치 및 바로가기 만들기</b>를 누르세요.",
    "<b>설치</b>를 고르면 홈 화면에 로또 앱이 생깁니다.",
    "이미 설치했다면 홈 화면의 <b>로또</b> 아이콘으로 여세요.",
  ]);
}

$("install-now").addEventListener("click", () => {
  $("install-help").close();
  installApp();
});
$("install-help").addEventListener("close", () => {
  $("install-now").hidden = true;
  $("install-help-close").textContent = "확인";
});

// 카카오톡에서 "앱 설치하기"로 넘어온 경우: 크롬은 사용자가 눌러야 설치 창을 띄울 수 있어서 버튼 하나를 내민다
if (new URLSearchParams(location.search).has("install")) {
  history.replaceState(null, "", location.pathname + location.hash);
  if (!isStandalone && !isDesktop && !isInAppBrowser) {
    showHelp("로또 앱 설치", ["아래 <b>지금 설치</b>를 누르고, 뜨는 창에서 <b>설치</b>를 누르세요."]);
    $("install-now").hidden = false;
    $("install-help-close").textContent = "나중에";
  }
}

installBtn.addEventListener("click", async () => {
  if (isDesktop) {
    const mac = /Mac/i.test(navigator.platform);
    showHelp("즐겨찾기에 추가하기", [
      `키보드에서 <kbd>${mac ? "⌘" : "Ctrl"}</kbd> + <kbd>D</kbd>를 누르세요.`,
      "뜨는 창에서 <b>완료</b>를 누르면 즐겨찾기에 저장됩니다.",
    ]);
  } else {
    await installApp();
  }
});

/* ---------- 탭 ---------- */
const tabButtons = [...document.querySelectorAll(".tab")];
const tabLoaders = {};

function reveal(node) {
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "start", behavior: "instant" });
}

function showTab(name, { target, initial = false } = {}) {
  $("cart-feedback").hidden = true;
  tabButtons.forEach(btn => {
    const selected = btn.dataset.tab === name;
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll(".panel").forEach(panel => {
    panel.hidden = panel.id !== "panel-" + name;
  });
  document.body.dataset.tab = name;
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
  if (tabLoaders[name]) tabLoaders[name]();
  if (target) reveal($(target));
  else if (!initial) window.scrollTo({ top: 0, behavior: "instant" });
}
tabButtons.forEach((btn, index) => {
  const name = btn.dataset.tab;
  btn.id = "tab-" + name;
  btn.setAttribute("aria-controls", "panel-" + name);
  $("panel-" + name).setAttribute("aria-labelledby", btn.id);
  btn.addEventListener("click", () => showTab(name));
  btn.addEventListener("keydown", event => {
    const end = tabButtons.length - 1;
    const next = { ArrowLeft: index ? index - 1 : end, ArrowRight: index === end ? 0 : index + 1, Home: 0, End: end }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    tabButtons[next].focus();
    showTab(tabButtons[next].dataset.tab);
  });
});

window.addEventListener("hashchange", () => {
  const name = location.hash.slice(1);
  if (tabButtons.some(b => b.dataset.tab === name)) showTab(name);
});

/* ---------- 툴팁 ---------- */
const tooltip = $("tooltip");
function showTooltip(target, title, sub) {
  tooltip.replaceChildren(el("strong", null, title), document.createTextNode(sub));
  tooltip.hidden = false;
  const rect = target.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
  let top = rect.top - tipRect.height - 8;
  if (top < 8) top = rect.bottom + 8;
  tooltip.style.left = left + "px";
  tooltip.style.top = top + "px";
}
function hideTooltip() {
  tooltip.hidden = true;
}
function attachTooltip(node, title, sub) {
  node.addEventListener("pointerenter", () => showTooltip(node, title, sub));
  node.addEventListener("pointerleave", hideTooltip);
  node.addEventListener("focus", () => showTooltip(node, title, sub));
  node.addEventListener("blur", hideTooltip);
}
window.addEventListener("scroll", hideTooltip, { passive: true });

/* ---------- 장바구니 (조합 단위로 저장) ---------- */
function loadJson(key, fallback) {
  try {
    return JSON.parse(storageGet(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
const isCombo = item => Array.isArray(item) && item.length === 6 && new Set(item).size === 6
  && item.every(n => Number.isInteger(n) && n >= 1 && n <= 45);
const validPicks = items => Array.isArray(items) ? items.filter(isCombo) : [];
function loadCart() {
  return validPicks(loadJson(CART_KEY, []));
}
function loadTodayPicks() {
  const parsed = loadJson(TODAY_KEY, null);
  if (parsed && Array.isArray(parsed.picks)) {
    return { round: parsed.round ?? null, picks: validPicks(parsed.picks), pending: !!parsed.pending };
  }
  return { round: null, picks: isCombo(parsed) ? [parsed] : validPicks(parsed) };
}

let cart = loadCart();

// 장바구니가 기기마다 따로인지 사람이 직접 비교할 수 있게, 기기(브라우저)마다 한 번 만든 코드를 보여 준다
function deviceCode() {
  let code = storageGet(DEVICE_KEY);
  if (!code) {
    code = Math.random().toString(16).slice(2, 6).toUpperCase().padEnd(4, "0");
    storageSet(DEVICE_KEY, code);
  }
  return code;
}
$("device-code").textContent = deviceCode();
let { round: todayRound, picks: todayPicks, pending: todayPending = false } = loadTodayPicks();
let favorites = validPicks(loadJson(FAV_KEY, []));
const cartBadge = $("cart-badge");

function comboKey(numbers) {
  return sortNums(numbers).join(",");
}
function findCartIndex(numbers) {
  const key = comboKey(numbers);
  return cart.findIndex(c => comboKey(c) === key);
}
function persistCart() {
  const saved = storageSet(CART_KEY, JSON.stringify(cart));
  updateJourney();
  if (!saved) showCartFeedback("이 브라우저에서는 장바구니를 임시로만 보관합니다.");
  if (shareCart.checked) syncCart();
  cartBadge.textContent = cart.length;
  document.querySelectorAll(".cart-btn[data-numbers]").forEach(updateCartBtn);
}
function persistTodayPicks() {
  return storageSet(TODAY_KEY, JSON.stringify({ round: todayRound, picks: todayPicks, pending: todayPending }));
}

// 보관 기간이 지난 회차는 마지막으로 열었던 탭의 기록에서도 복원하지 않는다.
function archivePrevious(round, stored) {
  const previous = loadJson(PREVIOUS_KEY, null);
  const ending = stored.round === round - 1 ? stored
    : todayRound === round - 1 && stored.round !== round
      ? { round: todayRound, picks: todayPicks, pending: todayPending } : null;
  if (ending?.picks.length || ending?.pending) storageSet(PREVIOUS_KEY, JSON.stringify(ending));
  else if (previous && (previous.round !== round - 1 || ending)) {
    try { localStorage.removeItem(PREVIOUS_KEY); } catch { /* 저장소를 쓸 수 없는 환경 */ }
  }
}

// 이용자 당첨 집계용 익명 기기 식별자 (화면의 4자리 기기 코드와는 별개)
let temporaryId;
function clientId() {
  let id = storageGet(CLIENT_KEY) || temporaryId;
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    if (!storageSet(CLIENT_KEY, id)) temporaryId = id;
  }
  return id;
}

const shareCart = $("share-cart");
const SHARE_CART_KEY = "lotto_share_cart";
function migrateCartConsent(savedRound, openRound) {
  const legacy = storageGet(SHARE_CART_KEY);
  if (legacy !== "on" && legacy !== "removing") return;
  // 구버전은 앱을 열 때마다 장바구니를 동기화한 회차를 오늘의 번호에 기록했다.
  // 회차를 알 수 없으면 조합 전송은 보류하고, 해제 요청만 빈 목록으로 처리한다.
  const round = savedRound ?? (legacy === "removing" ? openRound : null);
  storageSet(SHARE_CART_KEY, round ? `${legacy}:${round}` : "off");
}
function readCartConsent() {
  const consent = storageGet(SHARE_CART_KEY);
  shareCart.checked = consent === `on:${todayRound}`;
  return consent === `removing:${todayRound}`;
}
let cartChain = Promise.resolve();
shareCart.addEventListener("change", () => {
  if (!salesReady()) {
    readCartConsent();
    refreshIfClosed();
    return;
  }
  storageSet(SHARE_CART_KEY, (shareCart.checked ? "on:" : "removing:") + todayRound);
  syncCart();
});

function syncCart() {
  const status = $("cart-sync");
  const enabled = shareCart.checked;
  const round = todayRound;
  if (!round || !salesReady()) {
    status.hidden = false;
    status.textContent = "회차를 확인한 뒤 다시 집계에 동의해 주세요.";
    refreshIfClosed();
    return;
  }
  const numbers = enabled ? cart.slice(0, TICKET_LIMIT) : [];
  status.hidden = false;
  status.textContent = "장바구니 집계를 갱신하고 있습니다.";
  const job = cartChain = cartChain.then(async () => {
    if (job !== cartChain || round !== todayRound || !salesReady()) return;
    try {
      const res = await api("/api/picks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId(), round, source: "cart", numbers }),
      });
      if (job !== cartChain || round !== todayRound) return;
      if (!enabled && storageGet(SHARE_CART_KEY) === `removing:${round}`) storageSet(SHARE_CART_KEY, "off");
      status.textContent = enabled
        ? `${res.round}회 장바구니 ${res.count}개 집계 중${cart.length > 50 ? " (먼저 담은 50개까지)" : ""}`
        : `${res.round}회 장바구니 집계를 해제했습니다.`;
    } catch (err) {
      if (job !== cartChain || round !== todayRound) return;
      status.textContent = "장바구니 집계 변경에 실패했습니다. 새로고침하면 다시 시도합니다.";
      if (err.status === 409) {
        await refreshOpenRound();
        if (job !== cartChain) return;
        status.hidden = false;
        status.textContent = `제${round}회 마감으로 장바구니 집계를 변경하지 못했습니다. 다음 회차에는 보내지 않았습니다.`;
      }
      showCartFeedback(status.textContent);
    }
  });
  return job;
}

// 선택한 회차와 조합을 한 요청으로 고정한다. 마감 뒤에는 새 회차로 자동 재전송하지 않는다.
let pushChain = Promise.resolve();
let salesCloseMs = 0;
let roundTimer, roundLoading = false, roundConfirmed = false;
const salesReady = () => roundConfirmed && Date.now() < salesCloseMs;

function todayStatus(text, retry = false) {
  $("today-status").hidden = !text;
  $("today-sync").textContent = text;
  $("today-retry").hidden = !retry;
}
function pushTodayPicks() {
  if (!salesReady() || !todayRound || todayPicks.length > TICKET_LIMIT) return;
  const round = todayRound;
  const numbers = todayPicks.slice();
  const local = persistTodayPicks();
  todayStatus(`${round}회 선택을 저장하고 있습니다.`);
  const job = pushChain = pushChain.then(async () => {
    if (round !== todayRound || job !== pushChain) return;
    try {
      const res = await api("/api/picks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId(), round, numbers }),
      });
      if (round !== todayRound || job !== pushChain) return;
      if (res.round !== round) throw new Error("회차가 변경됐습니다.");
      const stored = loadTodayPicks();
      if (local && (stored.round !== round || JSON.stringify(stored.picks) !== JSON.stringify(numbers))) return;
      todayPending = false;
      if (local) persistTodayPicks();
      todayStatus(`${round}회 오늘의 번호 ${res.count}개 저장 완료` + (local ? "" : " · 기기 저장 불가"));
      updateJourney();
    } catch (err) {
      if (job !== pushChain) return;
      if (err.status === 409) {
        if (round === todayRound) await refreshOpenRound();
        if (job !== pushChain) return;
        const message = `제${round}회 마감으로 변경 사항을 서버에 저장하지 못했습니다. 다음 회차에는 보내지 않았습니다.`;
        todayStatus(message);
        showCartFeedback(message);
        return;
      }
      if (round !== todayRound) return;
      todayStatus(local ? "이 기기에만 보관 중입니다. 서버에 저장하지 못했습니다." : "저장하지 못했습니다. 화면을 닫기 전에 번호를 복사하세요.", true);
      showCartFeedback($("today-sync").textContent, null, true);
      updateJourney();
    }
  });
}
$("today-retry").onclick = $("retry-pick").onclick = () => {
  $("cart-feedback").hidden = true;
  if (!salesReady()) return refreshOpenRound();
  if (todayPending) pushTodayPicks();
};

function refreshIfClosed() {
  if (!salesReady()) refreshOpenRound();
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshIfClosed();
});
window.addEventListener("pageshow", refreshIfClosed);

async function refreshOpenRound() {
  if (roundLoading) return;
  roundLoading = true;
  clearTimeout(roundTimer);
  roundConfirmed = false;
  $("ai-picks").hidden = true;
  $("duel-status").hidden = false;
  $("duel-status").textContent = "공식 대결을 불러오는 중입니다.";
  $("cart-feedback").hidden = true;
  updateJourney();
  try {
    const data = await api("/api/picks/round", { cache: "no-store" });
    const { round, closes_at } = data;
    const until = Date.parse(closes_at);
    if (!Number.isInteger(round) || !(until > Date.now()) || todayRound > round) throw new Error();
    const stored = loadTodayPicks();
    if (stored.round > round) throw new Error();
    const initial = !salesCloseMs;
    const changed = todayRound && todayRound < round;
    const carried = todayRound === null && stored.round === null && todayPicks.length > 0;
    if (initial) migrateCartConsent(stored.round, round);
    archivePrevious(round, stored);
    if (changed) {
      todayStatus(todayPending ? `제${todayRound}회 마감 전 변경 사항의 서버 저장을 확인하지 못했습니다.` : "");
      todayPicks = [];
      todayPending = false;
    }
    if (stored.round === round) {
      todayPicks = stored.picks;
      todayPending = stored.pending;
    }
    todayRound = round;
    salesCloseMs = until;
    roundConfirmed = true;
    if (changed && stored.round !== round) persistTodayPicks();
    renderAiPicks(data);
    if (carried) {
      todayPending = true;
      persistTodayPicks();
      todayStatus(`회차 정보가 없는 기기 보관본입니다. 제${round}회에 저장하려면 다시 시도를 누르세요.`, true);
    } else if (todayPending) {
      todayStatus("이 기기의 선택을 서버에 저장하지 못했습니다.", true);
    }
    if (todayPicks.length > TICKET_LIMIT) todayStatus("50개까지 저장할 수 있습니다. 선택한 조합을 줄여 주세요.");
    if (initial || changed) {
      $("cart-sync").hidden = true;
      const removing = readCartConsent();
      if (initial && (shareCart.checked || removing)) syncCart();
    }
    if (document.body.dataset.tab === "cart") renderCart();
    if (latestRound !== null) renderHeroUsers(latestRound, round);
    if (document.body.dataset.tab === "check" && shownDraw?.round === latestRound) {
      if (changed) loadDraw(null);
    }
  } catch {
    roundConfirmed = false;
    $("duel-status").textContent = "공식 대결을 불러오지 못했습니다. 나만의 조합은 계속 뽑을 수 있어요.";
    const retry = el("button", "link-btn", "다시 시도");
    retry.type = "button";
    retry.onclick = refreshOpenRound;
    $("duel-status").append(" ", retry);
  } finally {
    roundLoading = false;
    updateJourney();
    const delay = salesReady() ? Math.min(salesCloseMs - Date.now() + 100, 7 * 86400000) : 60000;
    roundTimer = setTimeout(refreshOpenRound, delay);
  }
}

function updateJourney() {
  const ready = salesReady();
  shareCart.disabled = !ready;
  const count = todayPicks.length;
  const deadline = ready ? new Date(salesCloseMs).toLocaleDateString("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric",
  }) + " 20시 마감" : "";
  $("round-name").textContent = ready ? `제${todayRound}회 · ${deadline}` :
    roundLoading ? "번호 선택 회차 확인 중" : "현재 회차를 확인할 수 없습니다";
  $("round-guide").textContent = !ready ? "회차를 확인한 뒤 오늘의 번호를 선택할 수 있어요." :
    todayPending ? `오늘의 번호 ${count}개 · 서버 저장 확인 필요` :
    count ? `오늘의 번호 ${count}개 · 추첨 후 확인 탭에서 비교하세요.` :
    cart.length ? `장바구니 ${cart.length}개 중 오늘의 번호를 골라보세요.` : "조합을 담고 오늘의 번호로 선택하세요.";
  $("round-action").hidden = roundLoading || (ready && !cart.length && !count && !todayPending);
  $("round-action").textContent = !ready ? "다시 시도" : todayPending ? "저장 확인" : count ? "내 번호 보기" : "선택하기";
  $("cart-round").textContent = ready ? `제${todayRound}회 · 오늘의 번호 ${count}개` : $("round-name").textContent;
  $("cart-guide").textContent = ready ? `최대 50개 · ${deadline}` : $("round-guide").textContent;
  $("cart-action").textContent = !ready ? "다시 시도" : cart.length ? "담은 조합 보기" : "번호 생성";
  $("cart-action").disabled = roundLoading;
  const waiting = latestRound !== null && todayRound > latestRound + 1;
  $("pending-round").hidden = !ready || (!count && !waiting);
  $("pending-round").textContent = [
    waiting ? `제${todayRound - 1}회 마감 · 추첨 결과 대기` : "",
    count ? `제${todayRound}회 오늘의 번호 ${count}개 · 추첨 전` : "",
  ].filter(Boolean).join(" / ");
  $("next-pick").textContent = ready ? `제${todayRound}회 번호 고르기 →` : "번호 생성으로 →";
}
function openCart() {
  if (todayPending) showTab("cart");
  else showTab("cart", { target: todayPicks.length ? "today-heading" : "cart-heading" });
}
$("round-action").onclick = () => salesReady() ? openCart() : refreshOpenRound();
$("cart-action").onclick = () => !salesReady() ? refreshOpenRound() : cart.length ? reveal($("cart-heading")) : showTab("generate");
$("next-pick").onclick = () => showTab("generate");
$("jump-ai").onclick = () => reveal($("ai-area"));
$("jump-personal").onclick = () => reveal($("personal"));

function isFavorite(numbers) {
  const key = comboKey(numbers);
  return favorites.some(f => comboKey(f) === key);
}
function toggleFavorite(numbers) {
  const key = comboKey(numbers);
  favorites = isFavorite(numbers) ? favorites.filter(f => comboKey(f) !== key) : [...favorites, sortNums(numbers)];
  storageSet(FAV_KEY, JSON.stringify(favorites));
}
function favoriteButton(numbers) {
  const on = isFavorite(numbers);
  const btn = el("button", "small-btn fav-btn" + (on ? " active" : ""), on ? "★" : "☆");
  btn.type = "button";
  btn.title = on ? "즐겨찾기 해제" : "즐겨찾기";
  btn.setAttribute("aria-label", btn.title);
  btn.setAttribute("aria-pressed", String(on));
  btn.addEventListener("click", () => {
    toggleFavorite(numbers);
    renderCart();
  });
  return btn;
}

/* 접어 둔 내용을 여닫는 버튼. noun이 "설명"이면 "설명 보기 / 설명 닫기". */
function detailsToggle(details, noun, onChange) {
  const toggle = el("button", "details-toggle");
  toggle.type = "button";
  const sync = () => {
    toggle.textContent = `${noun} ${details.hidden ? "보기" : "닫기"}`;
    toggle.setAttribute("aria-expanded", String(!details.hidden));
  };
  toggle.addEventListener("click", () => {
    details.hidden = !details.hidden;
    sync();
    if (onChange) onChange(!details.hidden);
  });
  sync();
  return toggle;
}
function isTodayPick(numbers) {
  const key = comboKey(numbers);
  return todayPicks.some(p => comboKey(p) === key);
}
function toggleTodayPick(numbers) {
  if (!salesReady()) {
    showCartFeedback("회차를 다시 확인한 뒤 선택해 주세요.");
    refreshIfClosed();
    return false;
  }
  const adding = !isTodayPick(numbers);
  if (adding && todayPicks.length >= TICKET_LIMIT) {
    showCartFeedback("오늘의 번호는 50개까지 선택할 수 있습니다.");
    return false;
  }
  if (adding) todayPicks.push(sortNums(numbers));
  else todayPicks = todayPicks.filter(p => comboKey(p) !== comboKey(numbers));
  todayPending = true;
  if (todayPicks.length > TICKET_LIMIT) {
    persistTodayPicks();
    todayStatus("50개까지 저장할 수 있습니다. 선택한 조합을 줄여 주세요.");
  } else pushTodayPicks();
  updateJourney();
  return adding;
}

let feedbackTimer;
function showCartFeedback(message, numbers, retry = false) {
  const box = $("cart-feedback");
  const register = $("register-pick");
  const round = todayRound;
  $("cart-message").textContent = message;
  $("retry-pick").hidden = !retry;
  $("view-cart").hidden = document.body.dataset.tab === "cart";
  register.hidden = $("register-info").hidden = !numbers || !salesReady() || isTodayPick(numbers);
  register.textContent = `${round}회 오늘의 번호로`;
  register.setAttribute("aria-describedby", "register-info");
  register.onclick = () => {
    if (register.hidden || !numbers || isTodayPick(numbers)) return;
    if (round !== todayRound || !salesReady()) {
      showCartFeedback("회차가 바뀌었습니다. 장바구니에서 다시 선택하세요.");
      refreshIfClosed();
      return;
    }
    if (toggleTodayPick(numbers)) showCartFeedback(`${round}회 오늘의 번호로 선택했습니다.`);
  };
  box.hidden = false;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    if (!box.matches(":hover, :focus-within")) box.hidden = true;
  }, 7500);
}
$("view-cart").onclick = openCart;
document.addEventListener("pointerdown", event => {
  if (!event.target.closest("#cart-feedback")) $("cart-feedback").hidden = true;
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") $("cart-feedback").hidden = true;
});

function updateCartBtn(btn) {
  const inCart = findCartIndex(btn.dataset.numbers.split(",").map(Number)) !== -1;
  btn.textContent = inCart ? "담기 취소" : "담기";
  btn.classList.toggle("active", inCart);
  btn.setAttribute("aria-pressed", String(inCart));
  btn.setAttribute("aria-label", btn.dataset.numbers + " " + (inCart ? "장바구니에서 빼기" : "장바구니에 담기"));
}
function toggleCombo(numbers) {
  const idx = findCartIndex(numbers);
  if (idx === -1) cart.push(sortNums(numbers));
  else cart.splice(idx, 1);
  if (document.body.dataset.tab !== "cart" || isTodayPick(numbers)) {
    showCartFeedback(idx < 0 ? "장바구니에 담았습니다." : isTodayPick(numbers)
      ? "장바구니에서만 뺐습니다. 오늘의 번호는 유지됩니다." : "장바구니에서 뺐습니다.", idx < 0 ? numbers : null);
  }
  persistCart();
}
cartBadge.textContent = cart.length;

// inFavorites: 즐겨찾기 목록에 그리는 카드(삭제 버튼 없음)
function buildCartCard(numbers, inFavorites = false) {
  const isToday = isTodayPick(numbers);
  const card = el("div", "card result-card");
  card.style.setProperty("--cat", "var(--neutral)");

  const headerRow = el("div", "card-header-row");
  headerRow.appendChild(el("div", "combo-title", inFavorites ? "즐겨찾는 번호" : isToday ? "오늘의 번호" : "담은 조합"));
  const actions = el("div", "card-actions");

  const todayBtn = el("button", "small-btn" + (isToday ? " active" : ""), isToday ? "오늘의 번호 해제" : "오늘의 번호로");
  todayBtn.type = "button";
  todayBtn.addEventListener("click", () => {
    const added = toggleTodayPick(numbers);
    renderCart();
    // 넣었으면 위쪽 로또 용지 이미지로 데려간다
    if (added) $("today-pick").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  });
  const copyBtn = el("button", "small-btn", "복사");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", () => copyText(numbers.join(", "), copyBtn, "복사됨!", "복사"));
  const removeBtn = el("button", "small-btn", "삭제");
  removeBtn.type = "button";
  removeBtn.addEventListener("click", () => {
    toggleCombo(numbers);
    renderCart();
  });
  actions.append(todayBtn, favoriteButton(numbers), copyBtn);
  if (!inFavorites) actions.appendChild(removeBtn);
  headerRow.appendChild(actions);
  card.appendChild(headerRow);

  const balls = el("div", "balls");
  numbers.forEach(n => balls.appendChild(ball(n, ballColorClass(n))));
  card.appendChild(balls);
  return card;
}

function renderCart() {
  updateJourney();
  const list = $("cart-list");
  $("cart-heading").textContent = `담은 조합 ${cart.length}개`;
  list.replaceChildren();
  if (cart.length === 0) {
    list.appendChild(el("p", "empty-msg", "아직 담은 조합이 없습니다. 번호 생성 탭에서 조합을 담아보세요."));
  } else {
    [...cart].reverse().forEach(numbers => list.appendChild(buildCartCard(numbers)));
  }
  $("fav-list").replaceChildren(...(favorites.length
    ? favorites.map(numbers => buildCartCard(numbers, true))
    : [el("p", "empty-msg", "담은 조합의 ☆를 누르면 여기에 보관됩니다. 회차가 바뀌어도 지워지지 않습니다.")]));

  renderTodayPicks();
}

// 같은 기기에서 탭을 오갈 때 이전 화면이 다른 탭의 선택과 동의를 덮지 않게 한다.
window.addEventListener("storage", event => {
  if (event.key === SHARE_CART_KEY) {
    readCartConsent();
    $("cart-sync").hidden = true;
  } else if (event.key === CART_KEY) {
    cart = loadCart();
    cartBadge.textContent = cart.length;
    document.querySelectorAll(".cart-btn[data-numbers]").forEach(updateCartBtn);
    $("cart-feedback").hidden = true;
  } else if (event.key === TODAY_KEY) {
    const stored = loadTodayPicks();
    if (stored.round !== todayRound) {
      if (stored.round > todayRound) refreshOpenRound();
      return;
    }
    todayPicks = stored.picks;
    todayPending = stored.pending;
    todayStatus(todayPending ? "다른 탭에서 저장을 요청했습니다." : "", todayPending);
    $("cart-feedback").hidden = true;
  } else if (event.key === FAV_KEY) {
    favorites = validPicks(loadJson(FAV_KEY, []));
  } else return;
  updateJourney();
  if (document.body.dataset.tab === "cart") renderCart();
});

/* ---------- 오늘의 나의 번호 (여러 개) ---------- */
const historyCache = new Map(); // comboKey -> /api/history 결과 한 건
let historyMeta = null; // { total_draws, latest }

async function ensureHistory(picks) {
  const missing = picks.filter(p => !historyCache.has(comboKey(p)));
  if (!missing.length) return;
  for (let start = 0; start < missing.length; start += TICKET_LIMIT) {
    const data = await api("/api/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickets: missing.slice(start, start + TICKET_LIMIT) }),
    });
    historyMeta = { total_draws: data.total_draws, latest: data.latest };
    data.results.forEach(r => historyCache.set(comboKey(r.numbers), r));
  }
}

function comboTraits(numbers) {
  const sum = numbers.reduce((a, b) => a + b, 0);
  const odd = numbers.filter(n => n % 2).length;
  const consecutive = numbers.slice(1).filter((n, i) => n - numbers[i] === 1).length;
  const bands = [0, 0, 0, 0, 0];
  numbers.forEach(n => { bands[Math.floor(n / 10)] += 1; });
  const bandNames = ["1~9", "10번대", "20번대", "30번대", "40번대"];
  const bandText = bands.map((c, i) => (c ? `${bandNames[i]} ${c}개` : null)).filter(Boolean).join(" · ");
  return { sum, odd, consecutive, bandText };
}

function buildTodayCard(numbers, index) {
  const card = el("div", "card result-card today-card");
  card.style.setProperty("--cat", "var(--accent)");

  const headerRow = el("div", "card-header-row");
  headerRow.appendChild(el("div", "combo-title", `오늘의 번호 ${index + 1}`));
  const actions = el("div", "card-actions");
  const copyBtn = el("button", "small-btn", "복사");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", () => copyText(numbers.join(", "), copyBtn, "복사됨!", "복사"));
  const removeBtn = el("button", "small-btn", "빼기");
  removeBtn.type = "button";
  removeBtn.addEventListener("click", () => {
    toggleTodayPick(numbers);
    renderCart();
  });
  actions.append(copyBtn, removeBtn);
  headerRow.appendChild(actions);
  card.appendChild(headerRow);

  const balls = el("div", "balls");
  numbers.forEach(n => balls.appendChild(ball(n, ballColorClass(n))));
  card.appendChild(balls);

  const key = comboKey(numbers);
  const details = el("div", "today-details");
  details.append(...todaySummaryNodes(numbers));
  details.hidden = !openTodayDesc.has(key);
  card.append(detailsToggle(details, "설명", open => (open ? openTodayDesc.add(key) : openTodayDesc.delete(key))), details);
  return card;
}
const openTodayDesc = new Set(); // 역대 기록을 받아 다시 그려도 펼친 설명은 펼친 채로

/* ---------- 로또 용지 이미지: 오늘의 번호를 용지에 마킹한 모습 (1장에 A~E 5게임) ---------- */
const SLIP = { cw: 13, ch: 19, gx: 3, gy: 4, pad: 8, labelH: 18, gap: 8, margin: 12, headH: 30 };
function slipSvg(games, round, sheetNo, sheets) {
  const { cw, ch, gx, gy, pad, labelH, gap, margin, headH } = SLIP;
  const panelW = pad * 2 + 7 * cw + 6 * gx;
  const panelH = labelH + pad * 2 + 7 * ch + 6 * gy;
  const W = margin * 2 + 5 * panelW + 4 * gap;
  const H = headH + panelH + margin;
  const title = `${round ? round + "회 · " : ""}오늘의 번호${sheets > 1 ? ` (${sheetNo}/${sheets})` : ""}`;
  const parts = [
    `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" class="slip-paper"/>`,
    `<text x="${margin}" y="20" class="slip-title">${title}</text>`,
    `<text x="${W - margin}" y="20" text-anchor="end" class="slip-note">참고용 이미지 · 실제 구매 용지가 아닙니다</text>`,
  ];
  "ABCDE".split("").forEach((letter, g) => {
    const x0 = margin + g * (panelW + gap);
    const picked = new Set(games[g] || []);
    parts.push(`<rect x="${x0}" y="${headH}" width="${panelW}" height="${panelH}" rx="6" class="slip-panel"/>`);
    parts.push(`<text x="${x0 + panelW / 2}" y="${headH + 13}" text-anchor="middle" class="slip-game">${letter}</text>`);
    for (let n = 1; n <= 45; n++) {
      const x = x0 + pad + ((n - 1) % 7) * (cw + gx);
      const y = headH + labelH + pad + Math.floor((n - 1) / 7) * (ch + gy);
      const on = picked.has(n) ? " on" : "";
      parts.push(`<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="2" class="slip-cell${on}"/>`);
      parts.push(`<text x="${x + cw / 2}" y="${y + ch / 2 + 3.5}" text-anchor="middle" class="slip-num${on}">${n}</text>`);
    }
  });
  const label = `${title}: ` + games.map((g, i) => `${"ABCDE"[i]} ${g.join(", ")}`).join(" / ");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}">${parts.join("")}</svg>`;
}
function buildSlips(picks, round) {
  const wrap = el("div", "slips");
  const sheets = Math.ceil(picks.length / 5);
  for (let s = 0; s < sheets; s++) {
    const slip = el("div", "slip");
    slip.innerHTML = slipSvg(picks.slice(s * 5, s * 5 + 5), round, s + 1, sheets); // 숫자와 고정 문구만 들어간다
    wrap.appendChild(slip);
  }
  return wrap;
}

/* 오늘의 번호 설명(태그 + 문장). 화면 카드와 PDF 인쇄본이 같이 쓴다. */
function todaySummary(numbers) {
  const t = comboTraits(numbers);
  const tags = [
    `합계 ${t.sum}${t.sum >= 100 && t.sum <= 170 ? " (평균권)" : ""}`,
    `홀${t.odd}:짝${6 - t.odd}`,
    t.consecutive ? `연속번호 ${t.consecutive}쌍` : "연속번호 없음",
  ];
  const lines = [`번호대: ${t.bandText}`];
  const history = historyCache.get(comboKey(numbers));
  if (!history || !historyMeta) return { tags, lines, loading: true };

  const wins = [1, 2, 3, 4, 5].filter(r => history.ranks[r]).map(r => `${r}등 ${history.ranks[r]}번`);
  lines.push(`역대 ${fmtInt(historyMeta.total_draws)}회에 매번 이 번호를 샀다면 ` +
    (wins.length ? wins.join(" · ") + " 당첨" : "5등 이상은 한 번도 없음"));
  const rounds = history.best_rounds.map(r => `${r}회`).join(", ");
  const more = history.best_match_count > history.best_rounds.length ? " 등" : "";
  lines.push(`가장 많이 맞았을 때 ${history.best_match}개 일치` +
    (history.best_match_count > 1 ? ` (${history.best_match_count}번: ${rounds}${more})` : ` (${rounds})`));
  lines.push(history.latest_overlap
    ? `직전 ${historyMeta.latest.round}회 당첨번호와 ${history.latest_overlap}개 겹침`
    : `직전 ${historyMeta.latest.round}회 당첨번호와 겹치는 번호 없음`);
  return { tags, lines, loading: false };
}

function todaySummaryNodes(numbers) {
  const summary = todaySummary(numbers);
  const tags = el("div", "tag-row today-tags");
  summary.tags.forEach(text => tags.appendChild(el("span", "pill-tag", text)));
  const desc = el("ul", "today-desc");
  summary.lines.forEach(text => desc.appendChild(el("li", null, text)));
  if (summary.loading) desc.appendChild(el("li", "muted", "역대 기록을 불러오는 중입니다..."));
  return [tags, desc];
}

/* ---------- 오늘의 번호 PDF 저장 (브라우저 인쇄 → "PDF로 저장") ---------- */
function todayDateLabel() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

async function preparePrintSheet() {
  await ensureHistory(todayPicks);
  document.querySelector(".print-sheet")?.remove();

  const sheet = el("div", "print-sheet");
  sheet.appendChild(el("h1", null, "오늘의 나의 로또 번호"));
  const basis = historyMeta ? ` · ${historyMeta.latest.round}회(${historyMeta.latest.draw_date})까지 기준` : "";
  sheet.appendChild(el("p", "print-meta", `${todayDateLabel()} 작성 · ${todayPicks.length}개 조합${basis}`));

  todayPicks.forEach((numbers, i) => {
    const item = el("section", "print-item");
    const head = el("div", "print-item-head");
    head.appendChild(el("span", "print-index", `${i + 1}`));
    const balls = el("div", "balls");
    numbers.forEach(n => balls.appendChild(ball(n, ballColorClass(n))));
    head.appendChild(balls);
    item.appendChild(head);
    item.append(...todaySummaryNodes(numbers));
    sheet.appendChild(item);
  });

  sheet.appendChild(el("p", "print-note",
    "로또는 무작위 추첨이라 과거 기록은 다음 회차 당첨 확률에 영향을 주지 않습니다. 모든 조합의 당첨 확률은 같습니다."));
  document.body.appendChild(sheet);
  return sheet;
}

async function saveTodayPdf(btn) {
  btn.disabled = true;
  try {
    await preparePrintSheet();
  } catch (err) {
    alert("PDF 준비 실패: " + err.message);
    btn.disabled = false;
    return;
  }
  // 인쇄 창의 "PDF로 저장" 기본 파일 이름은 문서 제목을 따른다.
  const prevTitle = document.title;
  document.title = `오늘의 로또 번호 ${todayDateLabel()}`;
  document.body.classList.add("printing");
  const cleanup = () => {
    document.body.classList.remove("printing");
    document.title = prevTitle;
    document.querySelector(".print-sheet")?.remove();
    btn.disabled = false;
  };
  window.addEventListener("afterprint", cleanup, { once: true });
  window.print();
}

let todayRenderId = 0;
async function renderTodayPicks() {
  const todayEl = $("today-pick");
  todayEl.replaceChildren();
  if (!todayPicks.length) {
    todayEl.appendChild(el("p", "empty-msg", '담은 조합에서 "오늘의 번호로"를 눌러 원하는 만큼 골라보세요.'));
    return;
  }

  const head = el("div", "today-head");
  head.appendChild(el("span", "muted", `${todayRound ? todayRound + "회 · " : ""}${todayPicks.length}개 선택됨`));
  const copyAll = el("button", "small-btn", "전체 복사");
  copyAll.type = "button";
  copyAll.addEventListener("click", () => copyText(
    todayPicks.map((p, i) => `${i + 1}) ${p.join(", ")}`).join("\n"), copyAll, "복사됨!", "전체 복사"));
  const pdfBtn = el("button", "small-btn", "PDF로 저장");
  pdfBtn.type = "button";
  pdfBtn.addEventListener("click", () => saveTodayPdf(pdfBtn));
  const headActions = el("div", "card-actions");
  headActions.append(copyAll, pdfBtn);
  head.appendChild(headActions);
  todayEl.appendChild(head);
  const paper = el("details", "slip-preview");
  paper.append(el("summary", null, "로또 용지로 보기"), buildSlips(todayPicks, todayRound));
  todayEl.appendChild(paper);

  const list = el("div", "stack");
  const draw = () => list.replaceChildren(...todayPicks.map((p, i) => buildTodayCard(p, i)));
  draw();
  todayEl.appendChild(list);

  const renderId = ++todayRenderId;
  try {
    await ensureHistory(todayPicks);
    if (renderId === todayRenderId) draw();
  } catch (err) {
    if (renderId === todayRenderId) list.appendChild(el("p", "form-error", "역대 기록을 불러오지 못했습니다: " + err.message));
  }
}
tabLoaders.cart = renderCart;

/* ---------- 번호 생성: 담기·복사 ---------- */
function comboActions(numbers) {
  const actions = el("div", "card-actions");
  const cartBtn = el("button", "small-btn cart-btn");
  cartBtn.type = "button";
  cartBtn.dataset.numbers = numbers.join(",");
  cartBtn.addEventListener("click", () => toggleCombo(numbers));
  updateCartBtn(cartBtn);
  const copyBtn = el("button", "small-btn", "복사");
  copyBtn.type = "button";
  copyBtn.addEventListener("click", () => copyText(numbers.join(", "), copyBtn, "복사됨!", "복사"));
  actions.append(cartBtn, copyBtn);
  return actions;
}

/* ---------- 회차별 AI 추천과 결과 ---------- */
function aiLine(pick) {
  const row = el("div", "ai-line");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", pick.model + " 추천 번호");
  const balls = el("div", "balls");
  for (const n of pick.numbers) {
    const hit = !pick.matched || pick.matched.includes(n);
    balls.appendChild(ball(n, "small " + (hit ? ballColorClass(n) : "miss") + (n === pick.pin ? " pinned" : "")));
  }
  row.append(el("strong", "ai-model", pick.model), balls);
  if (pick.matched) {
    const score = el("div", "ai-score", `${pick.matched.length}개 일치` + (pick.bonus_matched ? " + 보너스" : ""));
    score.appendChild(el("span", "rank-badge" + (pick.rank ? " win" : ""), pick.rank_label));
    row.appendChild(score);
  } else {
    row.appendChild(comboActions(pick.numbers));
  }
  return row;
}

let officialNumbers = [];
function renderAiPicks({ round, closes_at, ai_picks: picks }) {
  officialNumbers = (picks || []).map(p => p.numbers);
  $("duel-status").hidden = true;
  $("duel-guide").hidden = !picks?.length;
  if (!picks?.length) {
    $("ai-title").textContent = `제${round}회는 공식 대결이 없습니다`;
    $("ai-close").textContent = "";
    $("ai-close").removeAttribute("datetime");
    $("ai-lines").replaceChildren(el("p", "hint", "아래에서 두 AI의 규칙으로 나만의 조합을 뽑아 보세요."));
    $("ai-reasons").replaceChildren();
    $("ai-picks").querySelector(".ai-reasons").hidden = true;
    $("ai-picks").hidden = false;
    return;
  }
  $("ai-picks").querySelector(".ai-reasons").hidden = false;
  $("ai-title").textContent = `제${round}회 공식 대결`;
  const close = $("ai-close");
  close.dateTime = closes_at;
  close.textContent = new Date(closes_at).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", hour12: false,
  }) + " 마감";
  $("ai-lines").replaceChildren(...picks.map(aiLine));
  $("ai-reasons").replaceChildren(...picks.map(pick => {
    const reason = el("p", "hint");
    reason.append(el("strong", null, pick.model + " "), pick.reason);
    return reason;
  }));
  $("ai-picks").hidden = false;
}

// 마감과 화면 갱신 사이에 누른 옛 조합이 다음 회차로 들어가지 않게 한다.
$("ai-lines").addEventListener("click", event => {
  if (Date.now() >= salesCloseMs) {
    event.stopPropagation();
    refreshIfClosed();
  }
}, true);

/* ---------- 개인용 스타일 추첨 ---------- */
const personalPin = $("personal-pin");
const personalError = $("personal-error");
const personalLines = $("personal-lines");
const recentPersonal = [];
personalPin.addEventListener("input", () => {
  personalPin.removeAttribute("aria-invalid");
  personalError.textContent = "";
});
function drawPersonal(style) {
  const value = personalPin.value.trim();
  if (value && (!/^\d{1,2}$/.test(value) || Number(value) < 1 || Number(value) > 45)) {
    personalPin.setAttribute("aria-invalid", "true");
    personalError.textContent = "1~45 중 하나를 입력하거나 빈칸으로 두세요.";
    personalPin.focus();
    return;
  }
  const pin = value ? Number(value) : null;
  let numbers;
  try {
    numbers = PersonalPicks.draw(style, pin, [...officialNumbers, ...recentPersonal]);
  } catch {
    personalError.textContent = "조합을 뽑지 못했습니다. 페이지를 새로고침해 주세요.";
    return;
  }
  personalError.textContent = "";
  personalPin.removeAttribute("aria-invalid");
  recentPersonal.unshift(numbers);
  if (recentPersonal.length > 12) recentPersonal.pop();
  const result = el("div", "personal-result");
  result.dataset.model = style;
  const rule = style === "Claude"
    ? "홀짝이 번갈아 나오고 이웃한 수는 3 이상 차이 나요."
    : "다섯 색을 모두 쓰고 끝자리가 여섯 개 다 달라요.";
  result.append(aiLine({ model: style, numbers, pin }),
    el("p", "hint", (pin ? `${pin}번 고정 · ` : "") + rule));
  personalLines.querySelector(`[data-model="${style}"]`)?.remove();
  personalLines.prepend(result);
  const nav = window.matchMedia("(max-width: 720px)").matches ? document.querySelector(".tabs").offsetHeight : 0;
  if (result.getBoundingClientRect().bottom > window.innerHeight - nav) {
    $("personal").scrollIntoView({ block: "start" });
  }
}
document.querySelectorAll(".personal-actions button").forEach(button => {
  button.onclick = () => drawPersonal(button.dataset.style);
});

function renderAiResults({ round, ai_results: results = [] }) {
  $("ai-results").hidden = false;
  $("ai-result-title").textContent = results.length ? `제${round}회 · 내 번호와 공식 대결 비교` : `제${round}회 · 내 번호`;
  $("ai-checked").replaceChildren(...results.map(aiLine));
  $("my-comparison").replaceChildren();
}

/* ---------- AI 역대 당첨 성적표 ---------- */
function renderScoreboard({ rounds, models, history }) {
  const box = $("ai-scoreboard");
  box.replaceChildren(el("p", "hint", rounds
    ? `공식 번호를 공개한 ${fmtInt(rounds)}개 회차를 비교했습니다. 모델별로 회차당 한 조합씩입니다.`
    : "집계 0회 · 첫 추천 회차의 추첨 결과가 반영되면 성적이 표시됩니다."));
  const table = el("table", "ai-totals");
  table.setAttribute("aria-label", "모델별 추천 번호 누적 성적");
  const header = table.createTHead().insertRow();
  for (const label of ["기록", ...models.map(m => m.model)]) {
    const cell = el("th", null, label);
    cell.scope = "col";
    header.appendChild(cell);
  }
  const body = table.createTBody();
  function metric(label, value) {
    const row = body.insertRow();
    const title = el("th", null, label);
    title.scope = "row";
    row.appendChild(title);
    for (const model of models) row.appendChild(el("td", null, value(model)));
  }
  metric("당첨 횟수", m => `${fmtInt(m.wins)}회`);
  metric("최고 등수", m => m.best_rank ? m.best_rank + "등" : "—");
  metric("평균 일치", m => rounds ? (m.matches / rounds).toFixed(2) + "개" : "—");
  box.appendChild(table);
  if (!rounds) return;
  for (let rank = 1; rank <= 5; rank++) metric(rank + "등", m => fmtInt(m.ranks[rank]) + "회");
  box.appendChild(el("p", "hint", "평균 일치 개수에서 보너스 번호는 제외합니다. 당첨 횟수는 추천 조합을 대조한 결과로, 실제 구매와는 무관합니다."));
  box.appendChild(el("h3", "chart-title", "회차별 성적"));
  for (const draw of history) {
    const entry = el("details", "ai-history");
    const title = el("summary", null, `제${draw.round}회`);
    const labels = draw.ai_results.map(r => r.model + " " + (r.rank ? r.rank_label : r.matched.length + "개 일치"));
    title.appendChild(el("span", null, labels.join(" · ")));
    entry.append(title, el("p", "hint", draw.draw_date + " 추첨"), ...draw.ai_results.map(aiLine));
    box.appendChild(entry);
  }
}

let scoreRequest = 0;
async function loadScoreboard() {
  if (!$("ai-record").open) return;
  const request = ++scoreRequest;
  const box = $("ai-scoreboard");
  box.replaceChildren(el("p", "hint", "성적을 불러오는 중입니다."));
  try {
    const data = await api("/api/ai-scoreboard", { cache: "no-store" });
    if (request === scoreRequest) renderScoreboard(data);
  } catch {
    if (request !== scoreRequest) return;
    const retry = el("button", "link-btn", "다시 시도");
    retry.type = "button";
    retry.addEventListener("click", loadScoreboard);
    box.replaceChildren(el("p", "hint", "성적표를 불러오지 못했습니다."), retry);
  }
}
$("ai-record").addEventListener("toggle", loadScoreboard);
tabLoaders.generate = loadScoreboard;

/* ---------- 번호 생성: 조합 카드 ---------- */
function buildComboCard(combo, titleText, cat, indexTag) {
  const card = el("div", "card result-card");
  card.style.setProperty("--cat", cat.color);

  const headerRow = el("div", "card-header-row");
  headerRow.append(el("div", "combo-title", titleText), comboActions(combo.numbers));
  card.appendChild(headerRow);

  const tagRow = el("div", "tag-row");
  tagRow.appendChild(el("span", "pill-tag", cat.tag));
  if (indexTag) tagRow.appendChild(el("span", "pill-tag", indexTag));
  const sum = combo.numbers.reduce((a, b) => a + b, 0);
  const odd = combo.numbers.filter(n => n % 2).length;
  tagRow.appendChild(el("span", "pill-tag", `합계 ${sum}`));
  tagRow.appendChild(el("span", "pill-tag", `홀${odd}:짝${6 - odd}`));
  card.appendChild(tagRow);

  const balls = el("div", "balls");
  const table = el("table");
  combo.detail.forEach(item => {
    const pinned = item.source.includes("고정수");
    const node = ball(item.number, ballColorClass(item.number) + (pinned ? " pinned" : ""));
    if (pinned) node.title = "고정수";
    balls.appendChild(node);
    const ratioLabel = item.source.includes("최근") ? "최근 100회 출현비율" : "역대 출현비율";
    const row = el("tr");
    row.append(
      el("td", "num", item.number),
      el("td", null, item.source),
      el("td", null, `${ratioLabel} ${(item.ratio * 100).toFixed(1)}%`),
    );
    table.appendChild(row);
  });
  card.appendChild(balls);

  // 번호별 근거 표와 특징은 기본으로 접어두고 버튼으로 펼친다.
  const details = el("div", "combo-details");
  details.hidden = true;
  details.appendChild(table);
  if (combo.traits) {
    const traitsEl = el("div", "traits", "특징: " + combo.traits.join(", "));
    traitsEl.appendChild(el("div", "disclaimer",
      "이 조합은 당첨 확률을 높이지 않습니다. 모든 조합의 당첨 확률은 동일합니다. " +
      "다만 다른 사람이 이 조합을 고를 가능성이 낮아서, 당첨 시 상금을 나눠 가질 인원이 줄어들 수 있습니다."));
    details.appendChild(traitsEl);
  }
  card.append(detailsToggle(details, "세부정보"), details);
  return card;
}

const resultsEl = $("results");
// 새로 생성하면 이전 결과는 지우고 이번 결과만 보여준다 (남길 조합은 장바구니에 담는다).
function showResultCards(cards) {
  cards.forEach((card, c) => {
    card.classList.add("roll-in");
    card.querySelectorAll(".balls .ball").forEach((node, i) => node.style.setProperty("--i", i + Math.min(c, 4) * 2));
  });
  resultsEl.replaceChildren(...cards);
  $("result-count").textContent = `생성된 조합 ${cards.length}개`;
  $("generate-again").hidden = false;
  reveal($("results-heading"));
}

/* ---------- 번호 생성: 세부 조건 ---------- */
const pickerState = new Map(); // number -> "pinned" | "pool" | "excluded"
const PICKER_LABEL = { pinned: "고정", pool: "후보", excluded: "제외" };
const numPicker = $("num-picker");
const oddSelect = $("odd-select");
const sumMinInput = $("sum-min");
const sumMaxInput = $("sum-max");

for (let n = 1; n <= 45; n++) {
  const btn = el("button", null, n);
  btn.type = "button";
  btn.dataset.n = n;
  btn.setAttribute("aria-label", `${n}번`);
  btn.addEventListener("click", () => cyclePicker(n, btn));
  numPicker.appendChild(btn);
}

function numbersIn(state) {
  return sortNums([...pickerState].filter(([, s]) => s === state).map(([n]) => n));
}
const pinnedNumbers = () => numbersIn("pinned");
const poolNumbers = () => numbersIn("pool");
const excludedNumbers = () => numbersIn("excluded");

function cyclePicker(n, btn) {
  const current = pickerState.get(n);
  let next;
  // 해제 → 고정 → 후보 → 제외 → 해제 (고정수가 이미 5개면 고정은 건너뜀)
  if (!current) next = pinnedNumbers().length >= 5 ? "pool" : "pinned";
  else if (current === "pinned") next = "pool";
  else if (current === "pool") next = "excluded";
  else next = null;
  if (next) pickerState.set(n, next);
  else pickerState.delete(n);
  if (next) btn.dataset.state = next;
  else delete btn.dataset.state;
  btn.setAttribute("aria-label", `${n}번 ${PICKER_LABEL[next] || "선택 안 함"}`);
  updateOptionsSummary();
}

$("picker-reset").addEventListener("click", () => {
  pickerState.clear();
  numPicker.querySelectorAll("button").forEach(btn => {
    delete btn.dataset.state;
    btn.setAttribute("aria-label", `${btn.dataset.n}번`);
  });
  updateOptionsSummary();
});

function readConstraints() {
  const params = new URLSearchParams();
  const include = pinnedNumbers();
  const exclude = excludedNumbers();
  const pool = poolNumbers();
  if (include.length) params.set("include", include.join(","));
  if (pool.length) params.set("pool", pool.join(","));
  if (exclude.length) params.set("exclude", exclude.join(","));
  if (oddSelect.value !== "") params.set("odd", oddSelect.value);
  if (sumMinInput.value !== "") params.set("sum_min", sumMinInput.value);
  if (sumMaxInput.value !== "") params.set("sum_max", sumMaxInput.value);
  return params;
}

function updateOptionsSummary() {
  const parts = [];
  const include = pinnedNumbers();
  const exclude = excludedNumbers();
  const pool = poolNumbers();
  if (include.length) parts.push(`고정 ${include.join(", ")}`);
  if (pool.length) parts.push(`후보 ${pool.length}개`);
  if (exclude.length) parts.push(`제외 ${exclude.length}개`);
  if (oddSelect.value !== "") parts.push(oddSelect.selectedOptions[0].textContent.replace(/\s/g, ""));
  if (sumMinInput.value !== "" || sumMaxInput.value !== "") {
    parts.push(`합계 ${sumMinInput.value || 21}~${sumMaxInput.value || 255}`);
  }
  const text = parts.length ? parts.join(" · ") : "없음";
  $("options-summary").textContent = text;
  $("bt-custom-summary").textContent = text;
}
[oddSelect, sumMinInput, sumMaxInput].forEach(input => input.addEventListener("input", updateOptionsSummary));

/* ---------- 번호 생성: 요청 ---------- */
const chipRow = $("chip-row");
const ruleRowsEl = $("rule-rows");
const addRowBtn = $("add-row");
const MAX_RULE_ROWS = 5;
const COUNT_OPTIONS = [1, 3, 5, 10];
const ctaBtn = $("cta-btn");
const genError = $("gen-error");
let busy = false;

async function withBusy(fn, source) {
  if (busy) return;
  busy = true;
  const error = source === ctaBtn ? genError : $("quick-error");
  const retry = $("generate-again");
  const repeat = document.activeElement === retry;
  const controls = [...chipRow.querySelectorAll(".chip"), ctaBtn, retry];
  genError.textContent = $("quick-error").textContent = "";
  controls.forEach(node => { node.disabled = true; });
  const button = repeat ? retry : source;
  const label = button.textContent;
  button.textContent = "생성 중…";
  try {
    await fn();
    retry.onclick = () => withBusy(fn, source);
  } catch (err) {
    error.textContent = err.message + (retry.hidden ? "" : " 기존 조합을 유지했습니다.");
    error.scrollIntoView({ block: "center" });
  } finally {
    busy = false;
    button.textContent = label;
    controls.forEach(node => { node.disabled = false; });
  }
}

async function fetchCategoryCards(cat, count, params) {
  const query = new URLSearchParams(params);
  query.set("rule", cat.id);
  query.set("count", count);
  const data = await api("/api/generate?" + query);
  return data.combinations.map((combo, idx) =>
    buildComboCard(combo, cat.name, cat, count > 1 ? `조합 ${idx + 1}` : null));
}

/* requests: [{ cat, count }] — 모든 줄을 생성한 뒤 한 번에 보여준다. 하나라도 실패하면 이전 결과를 유지한다. */
function generateCategories(requests, params, source = ctaBtn) {
  return withBusy(async () => {
    const groups = await Promise.all(requests.map(({ cat, count }) => fetchCategoryCards(cat, count, params)));
    showResultCards(groups.flat());
  }, source);
}

const heroChip = el("button", "chip hero", "6가지 방식으로 한 조합씩 생성");
heroChip.type = "button";
heroChip.addEventListener("click", () => withBusy(async () => {
  const data = await api("/api/weekly");
  showResultCards(data.picks.map(combo => buildComboCard(combo, combo.label, categoryById(combo.slot_rule), null)));
}, heroChip));
chipRow.appendChild(heroChip);

const infoList = $("info-list");
const weeklyInfo = el("div", "info-item");
weeklyInfo.append(el("strong", null, "6가지 방식으로 한 조합씩 생성"), el("p", null, "아래 방식으로 총 6개를 만듭니다. 누를 때마다 새 조합이 나옵니다."));
infoList.appendChild(weeklyInfo);
CATEGORIES.forEach(cat => {
  const chip = el("button", "chip", cat.shortName);
  chip.type = "button";
  chip.style.setProperty("--c", cat.color);
  chip.addEventListener("click", () => generateCategories([{ cat, count: 1 }], {}, chip));
  chipRow.appendChild(chip);

  const info = el("div", "info-item");
  const dot = el("span", "dot");
  dot.style.background = cat.color;
  info.append(dot, el("strong", null, cat.name), el("span", "pill-tag", cat.tag), el("p", null, cat.desc));
  infoList.appendChild(info);
});
infoList.appendChild(el("p", "hint", "어느 모드든 당첨 확률은 똑같습니다. 번호를 고르는 방식만 다릅니다."));

/* ---------- 직접 설정: 카테고리 줄 (최대 5줄) ---------- */
function ruleRows() {
  return [...ruleRowsEl.querySelectorAll(".rule-row")];
}

function refreshRuleRows() {
  const rows = ruleRows();
  rows.forEach((row, idx) => {
    row.querySelector(".remove-row-btn").disabled = rows.length === 1;
    row.querySelector(".cat-select").setAttribute("aria-label", `카테고리 ${idx + 1}`);
    row.querySelector(".count-select").setAttribute("aria-label", `카테고리 ${idx + 1} 생성 개수`);
  });
  addRowBtn.hidden = rows.length >= MAX_RULE_ROWS;
  $("row-count").textContent = `(${rows.length}/${MAX_RULE_ROWS})`;
}

function addRuleRow() {
  if (ruleRows().length >= MAX_RULE_ROWS) return;
  // 새 줄은 아직 고르지 않은 카테고리로 시작한다.
  const used = new Set(ruleRows().map(row => row.querySelector(".cat-select").value));
  const next = CATEGORIES.find(c => !used.has(c.id)) || CATEGORIES[0];

  const row = el("div", "rule-row");
  const catSel = el("select", "cat-select");
  catSel.setAttribute("aria-label", "생성 방식");
  CATEGORIES.forEach(cat => {
    const opt = el("option", null, cat.name);
    opt.value = cat.id;
    catSel.appendChild(opt);
  });
  catSel.value = next.id;
  const countSel = el("select", "count-select");
  countSel.setAttribute("aria-label", "생성 개수");
  COUNT_OPTIONS.forEach(n => {
    const opt = el("option", null, `${n}개`);
    opt.value = n;
    countSel.appendChild(opt);
  });
  countSel.value = "5";
  const removeBtn = el("button", "remove-row-btn", "×");
  removeBtn.type = "button";
  removeBtn.setAttribute("aria-label", "이 카테고리 빼기");
  removeBtn.addEventListener("click", () => {
    row.remove();
    refreshRuleRows();
  });
  const desc = el("p", "rule-desc", next.desc);
  catSel.addEventListener("change", () => { desc.textContent = categoryById(catSel.value).desc; });
  row.append(catSel, countSel, removeBtn, desc);
  ruleRowsEl.appendChild(row);
  refreshRuleRows();
}

addRowBtn.addEventListener("click", addRuleRow);
addRuleRow();

ctaBtn.addEventListener("click", () => {
  const requests = ruleRows().map(row => ({
    cat: categoryById(row.querySelector(".cat-select").value),
    count: parseInt(row.querySelector(".count-select").value, 10),
  }));
  generateCategories(requests, readConstraints());
});

/* ---------- 당첨 확인 ---------- */
let latestRound = null;
let shownDraw = null;
const drawRoundInput = $("draw-round");
const checkError = $("check-error");
const checkResults = $("check-results");

function winsText(ranks) {
  const parts = [1, 2, 3, 4, 5].filter(r => ranks[r]).map(r => `${r}등 ${fmtInt(ranks[r])}개`);
  return parts.length ? parts.join(" · ") : "당첨된 조합 없음";
}

let picksResultReq = 0;
async function loadPicksResult(round) {
  const box = $("picks-result");
  const req = ++picksResultReq;
  let data;
  try {
    data = await api(`/api/picks/results?round=${round}`);
  } catch {
    if (req === picksResultReq) box.hidden = true; // 집계 저장소가 없으면 카드를 숨긴다
    return;
  }
  if (req !== picksResultReq) return;
  box.replaceChildren(el("h3", "chart-title", `${round}회 이용자 당첨 결과`));
  if (!data.combos) {
    box.appendChild(el("p", "muted", "이 회차에 집계된 조합이 없습니다."));
  } else {
    box.appendChild(el("p", "picks-line", `참여 기기 ${fmtInt(data.participants)}대 · 오늘의 번호와 장바구니 총 ${fmtInt(data.combos)}개 조합`));
    if (!data.announced) {
      box.appendChild(el("p", "muted", "당첨 발표 뒤에 결과가 게시됩니다."));
    } else {
      const row = el("div", "tag-row");
      [1, 2, 3, 4, 5].forEach(r => row.appendChild(el("span", "pill-tag" + (data.ranks[r] ? " hit" : ""), `${r}등 ${fmtInt(data.ranks[r])}개`)));
      box.appendChild(row);
    }
  }
  box.hidden = false;
}

function renderDraw(draw) {
  resetChecks();
  shownDraw = draw;
  $("draw-error").textContent = "";
  $("picks-result").hidden = true;
  $("draw-label").textContent = draw.round === latestRound ? "최신 추첨 결과" : "지난 회차";
  $("draw-latest").textContent = draw.round === latestRound ? "결과 새로고침" : "최신 회차로";
  renderAiResults(draw);
  loadPicksResult(draw.round);
  drawRoundInput.value = draw.round;
  $("draw-date").textContent = draw.draw_date;
  const balls = $("draw-balls");
  balls.replaceChildren();
  draw.numbers.forEach(n => balls.appendChild(ball(n, ballColorClass(n))));
  balls.appendChild(el("span", "plus", "+"));
  const bonus = ball(draw.bonus, ballColorClass(draw.bonus));
  bonus.title = "보너스 번호";
  bonus.setAttribute("aria-label", `보너스 ${draw.bonus}`);
  balls.appendChild(bonus);
  $("draw-prev").disabled = draw.round <= 1;
  $("draw-next").disabled = latestRound !== null && draw.round >= latestRound;
  updateJourney();
  if (document.body.dataset.tab === "check") compareMine(draw);
}

let drawRequest = 0;
let checkRequest = 0;
let mineRequest = 0;
let minePromise;
function resetChecks() {
  checkRequest++;
  mineRequest++;
  minePromise = null;
  checkError.textContent = "";
  checkResults.replaceChildren(el("p", "empty-msg", "직접 입력한 번호나 저장한 조합을 확인하세요."));
}
async function loadDraw(round) {
  const request = ++drawRequest;
  resetChecks();
  $("draw-error").textContent = "";
  $("draw-label").textContent = "결과를 불러오는 중…";
  $("draw-card").setAttribute("aria-busy", "true");
  $("ai-results").hidden = $("picks-result").hidden = true;
  $("draw-balls").replaceChildren();
  $("draw-date").textContent = "";
  picksResultReq++;
  try {
    const draw = await api(round ? `/api/draws/${round}` : "/api/draws/latest", { cache: "no-store" });
    if (request !== drawRequest) return;
    if (draw.round > latestRound) {
      latestRound = draw.round;
      renderHero(draw);
      if (todayRound) renderHeroUsers(draw.round, todayRound);
      if (!salesReady()) refreshOpenRound();
    }
    renderDraw(draw);
  } catch (err) {
    if (request !== drawRequest) return;
    if (shownDraw) renderDraw(shownDraw);
    else $("draw-label").textContent = "조회 실패";
    $("draw-error").textContent = err.message;
  } finally {
    if (request === drawRequest) $("draw-card").removeAttribute("aria-busy");
  }
}
$("draw-latest").onclick = () => loadDraw(null);
$("draw-prev").addEventListener("click", () => shownDraw && loadDraw(shownDraw.round - 1));
$("draw-next").addEventListener("click", () => shownDraw && loadDraw(shownDraw.round + 1));
drawRoundInput.addEventListener("change", () => {
  const round = Number(drawRoundInput.value);
  if (Number.isInteger(round) && round >= 1) loadDraw(round);
  else {
    if (shownDraw) drawRoundInput.value = shownDraw.round;
    $("draw-error").textContent = "1 이상의 정수로 회차를 입력하세요.";
  }
});

function parseTicket(text) {
  const value = text.trim();
  const parts = /^\d{12}$/.test(value) ? value.match(/../g) : value.split(/[\s,]+/).filter(Boolean);
  const numbers = parts.map(Number);
  if (parts.length !== 6 || parts.some(s => !/^\d{1,2}$/.test(s)) || numbers.some(n => n < 1 || n > 45)) {
    throw new Error("1~45 사이 번호 6개를 입력해주세요.");
  }
  if (new Set(numbers).size !== 6) throw new Error("중복된 번호가 있습니다.");
  return numbers;
}

async function compareTickets(tickets, round, current) {
  const results = [];
  for (let start = 0; start < tickets.length; start += TICKET_LIMIT) {
    if (!current()) return null;
    const part = await api("/api/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickets: tickets.slice(start, start + TICKET_LIMIT), round }),
    });
    if (!current()) return null;
    if (part.draw.round !== round) throw new Error("회차가 일치하지 않습니다. 새로고침해 주세요.");
    results.push(...part.results);
  }
  return results;
}

async function readMine(round, current) {
  const previous = loadJson(PREVIOUS_KEY, null);
  const local = todayRound === round ? { picks: todayPicks, pending: todayPending }
    : previous?.round === round ? previous : null;
  let numbers, fallback = false;
  try {
    const saved = await api("/api/picks/mine", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId(), round }),
    });
    if (saved.round !== round) throw new Error("회차가 일치하지 않습니다.");
    numbers = saved.numbers;
  } catch (err) {
    if (!local) throw err;
    fallback = true;
  }
  if (local && (fallback || local.pending || (!numbers.length && local.picks?.length))) {
    numbers = validPicks(local.picks);
    fallback = true;
  }
  return { results: await compareTickets(numbers, round, current), fallback };
}

async function compareMine(draw) {
  const req = ++mineRequest;
  const current = () => req === mineRequest && shownDraw === draw;
  const box = $("my-comparison");
  box.replaceChildren(el("p", "hint", "저장한 번호를 확인하고 있습니다."));
  const query = minePromise = readMine(draw.round, current);
  try {
    const { results, fallback } = await query;
    if (!current() || !results) return;
    if (!results.length) {
      box.replaceChildren(el("p", "hint", firstNote(fallback) + "이 회차에 선택한 오늘의 번호가 없습니다."));
      return;
    }
    const best = results.reduce((a, b) => {
      const difference = (a.rank || 6) - (b.rank || 6);
      if (difference) return difference < 0 ? a : b;
      return a.matched.length >= b.matched.length ? a : b;
    });
    const line = aiLine({ ...best, model: "내 번호" });
    line.setAttribute("aria-label", "내 번호 중 최고 기록");
    const all = el("button", "link-btn", "전체 결과 보기");
    all.type = "button";
    all.onclick = () => runCheck("mine");
    const note = el("p", "hint", firstNote(fallback) + `내 ${results.length}개 조합 중 최고 기록 · `);
    note.append(all);
    box.replaceChildren(note, line);
  } catch {
    if (!current()) return;
    minePromise = null;
    const retry = el("button", "link-btn", "다시 확인");
    retry.type = "button";
    retry.onclick = () => compareMine(draw);
    box.replaceChildren(el("p", "hint", "이 기기의 저장 기록을 불러오지 못했습니다."), retry);
  }
}
function firstNote(fallback) {
  return fallback ? "이 기기 보관본 기준 · " : "";
}

async function runCheck(kind) {
  const draw = shownDraw;
  if (!draw || $("draw-card").hasAttribute("aria-busy")) {
    checkError.textContent = "추첨 결과를 불러온 뒤 다시 확인해 주세요.";
    return;
  }
  const request = ++checkRequest;
  const current = () => request === checkRequest && shownDraw === draw;
  checkError.textContent = "";
  checkResults.replaceChildren(el("p", "empty-msg", `${draw.round}회 결과와 비교 중…`));
  try {
    let results, title;
    if (kind === "mine") {
      const mine = await (minePromise || readMine(draw.round, current));
      results = mine.results;
      title = firstNote(mine.fallback) + "내 오늘의 번호";
      if (!results?.length) throw new Error(`${draw.round}회에 선택한 오늘의 번호가 없습니다.`);
    } else {
      const tickets = kind === "manual" ? [parseTicket($("manual-input").value)] : cart.slice();
      if (!tickets.length) throw new Error("장바구니가 비어 있습니다. 생성 탭에서 조합을 담아보세요.");
      title = kind === "manual" ? "직접 입력" : "장바구니 가상 대조";
      results = await compareTickets(tickets, draw.round, current);
    }
    if (!current() || !results) return;
    displayChecks({ draw, results }, title, kind);
    if (document.body.dataset.tab === "check") reveal(checkResults);
  } catch (err) {
    if (!current()) return;
    checkResults.replaceChildren();
    checkError.textContent = err.message;
  }
}

function displayChecks(data, title, kind) {
  const winning = new Set(data.draw.numbers);
  const wins = data.results.filter(r => r.rank).length;
  checkResults.replaceChildren(el("p", "empty-msg",
    `${title} · ${data.draw.round}회 기준 · ${data.results.length}개 중 ${wins}개가 1~5등에 해당`));
  if (kind === "cart") checkResults.append(el("p", "hint", "회차와 관계없이 현재 장바구니를 대입한 결과입니다. 실제 당첨 기록에 포함되지 않습니다."));

  data.results.forEach(result => {
    const card = el("div", "card");
    const header = el("div", "card-header-row");
    header.appendChild(el("div", "combo-title", `${result.matched.length}개 일치`));
    header.appendChild(el("span", "rank-badge" + (result.rank ? " win" : ""), result.rank_label));
    card.appendChild(header);
    const balls = el("div", "balls");
    result.numbers.forEach(n => balls.appendChild(ball(n, winning.has(n) ? ballColorClass(n) : "miss")));
    card.appendChild(balls);
    if (result.bonus_matched) {
      card.appendChild(el("p", "check-meta", `보너스 번호 ${data.draw.bonus} 포함`));
    }
    checkResults.appendChild(card);
  });
  if (kind === "manual" && wins && document.body.dataset.tab === "check") celebrate();
}

const BALL_COLORS = ["#fbc400", "#69c8f2", "#ff7272", "#b0b0b0", "#b0d840"];
function celebrate() {
  import("https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.4/+esm")
    .then(m => m.default({ particleCount: 120, spread: 75, origin: { y: 0.35 }, colors: BALL_COLORS, disableForReducedMotion: true }))
    .catch(() => { /* 꽃가루는 장식이라 못 불러와도 무시 */ });
}

$("manual-check").onclick = () => runCheck("manual");
$("manual-input").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) runCheck("manual");
});
$("cart-check").onclick = () => runCheck("cart");
$("today-check").onclick = () => runCheck("mine");
tabLoaders.check = () => {
  if (!shownDraw || (shownDraw.round === latestRound && todayRound > latestRound + 1)) loadDraw(null);
  else if (!$("draw-card").hasAttribute("aria-busy")) compareMine(shownDraw);
};

/* ---------- 차트 공통 ---------- */
function niceScale(max, tickCount = 4) {
  if (max <= 0) return { max: 1, step: 1 };
  const rough = max / tickCount;
  const mag = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  return { max: Math.ceil(max / step) * step, step };
}

/* 세로 막대 차트. items: [{ value, color, xLabel, tipTitle, tipSub }] */
function columnChart(container, { items, ref, yFormat = fmtInt, ariaLabel }) {
  const rawMax = Math.max(...items.map(i => i.value), ref ? ref.value : 0);
  const { max, step } = niceScale(rawMax);
  const pct = v => (v / max) * 100;

  const chart = el("div", "col-chart");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", ariaLabel);
  const yAxis = el("div", "y-axis");
  const plot = el("div", "plot");
  for (let v = 0; v <= max + step / 2; v += step) {
    const tick = el("span", null, yFormat(v));
    tick.style.bottom = pct(v) + "%";
    yAxis.appendChild(tick);
    if (v > 0) {
      const line = el("div", "gridline");
      line.style.bottom = pct(v) + "%";
      plot.appendChild(line);
    }
  }

  const cols = el("div", "cols");
  items.forEach(item => {
    const col = el("button", "col");
    col.type = "button";
    col.setAttribute("aria-label", `${item.tipTitle}, ${item.tipSub}`);
    const bar = el("span", "bar");
    bar.style.setProperty("--h", pct(item.value) + "%");
    if (item.color) bar.style.setProperty("--c", item.color);
    col.appendChild(bar);
    attachTooltip(col, item.tipTitle, item.tipSub);
    cols.appendChild(col);
  });
  plot.appendChild(cols);

  if (ref) {
    const line = el("div", "ref-line");
    line.style.bottom = pct(ref.value) + "%";
    plot.appendChild(line);
    if (ref.label) {
      const label = el("span", "ref-label", ref.label);
      label.style.bottom = pct(ref.value) + "%";
      plot.appendChild(label);
    }
  }

  const xAxis = el("div", "x-axis");
  items.forEach(item => xAxis.appendChild(el("span", null, item.xLabel || "")));

  chart.append(yAxis, plot, xAxis);
  container.replaceChildren(chart);
}

function tableView(container, headers, rows, numericFrom = 1) {
  const details = el("details", "table-view");
  details.appendChild(el("summary", null, "표로 보기"));
  const wrap = el("div", "table-wrap");
  const table = el("table");
  const head = el("tr");
  headers.forEach((h, i) => head.appendChild(el("th", i >= numericFrom ? "num-col" : null, h)));
  table.appendChild(head);
  rows.forEach(cells => {
    const tr = el("tr");
    cells.forEach((c, i) => tr.appendChild(el("td", i >= numericFrom ? "num-col" : "strong", c)));
    table.appendChild(tr);
  });
  wrap.appendChild(table);
  details.appendChild(wrap);
  container.appendChild(details);
}

/* ---------- 통계 ---------- */
let statsWindow = 0;
let statsLoadedWindow = null;
let statsRequest = 0;
const statsBody = $("stats-body");

function tile(label, value, note) {
  const node = el("div", "tile");
  node.append(el("div", "tile-label", label), el("div", "tile-value", value));
  if (note) node.appendChild(el("div", "tile-note", note));
  return node;
}

function renderStats(data) {
  const scope = data.window ? `최근 ${data.total_draws}회` : "전체";
  const byCount = [...data.numbers].sort((a, b) => b.count - a.count || a.number - b.number);
  const top = byCount[0];
  const coldest = [...data.numbers].sort((a, b) => (b.gap ?? -1) - (a.gap ?? -1))[0];
  $("stat-tiles").replaceChildren(
    tile("분석 회차", `${fmtInt(data.total_draws)}회`, `${data.first_round}회 ~ ${data.latest_round}회`),
    tile("최다 출현 번호", `${top.number}번`, `${scope} ${fmtInt(top.count)}회`),
    tile("최장 미출현 번호", `${coldest.number}번`, `${coldest.gap}회째 안 나옴`),
  );

  // 번호별 출현: 상위 15 / 하위 15 / 그 외를 색으로 구분 (생성 규칙의 고·저빈도 그룹과 같은 기준)
  const highSet = new Set(byCount.slice(0, 15).map(n => n.number));
  const lowSet = new Set(byCount.slice(-15).map(n => n.number));
  const expected = data.total_draws * data.expected_ratio;
  $("freq-sub").textContent =
    `${scope} 기준 · 점선은 모든 번호가 똑같이 나왔을 때의 기대값(${expected.toFixed(1)}회)입니다`;
  const legend = $("freq-legend");
  legend.replaceChildren();
  [["var(--high)", "상위 15개"], ["var(--low)", "하위 15개"], ["var(--other)", "그 외"]].forEach(([color, label]) => {
    const key = el("i");
    key.style.background = color;
    const item = el("span");
    item.append(key, document.createTextNode(label));
    legend.appendChild(item);
  });
  const lineKey = el("span");
  lineKey.append(el("i", "line"), document.createTextNode("기대값"));
  legend.appendChild(lineKey);

  const freqEl = $("chart-freq");
  columnChart(freqEl, {
    ariaLabel: `${scope} 번호별 출현 횟수 막대 차트`,
    ref: { value: expected },
    items: data.numbers.map(n => ({
      value: n.count,
      color: highSet.has(n.number) ? "var(--high)" : lowSet.has(n.number) ? "var(--low)" : "var(--other)",
      xLabel: n.number === 1 || n.number % 5 === 0 ? String(n.number) : "",
      tipTitle: `${n.number}번 · ${fmtInt(n.count)}회`,
      tipSub: `출현율 ${(n.ratio * 100).toFixed(1)}% · 마지막 ${n.last_round ?? "-"}회`,
    })),
  });
  tableView(freqEl, ["번호", "출현", "출현율", "마지막 출현", "미출현"],
    data.numbers.map(n => [
      `${n.number}`, fmtInt(n.count), `${(n.ratio * 100).toFixed(1)}%`,
      n.last_round ? `${n.last_round}회` : "-", n.gap !== null ? `${n.gap}회` : "-",
    ]));

  const oddEl = $("chart-odd");
  columnChart(oddEl, {
    ariaLabel: "홀수 개수별 회차 수 막대 차트",
    items: data.odd_even.map(o => ({
      value: o.count,
      xLabel: `${o.odd}:${o.even}`,
      tipTitle: `${fmtInt(o.count)}회`,
      tipSub: `홀${o.odd} : 짝${o.even} · ${(o.count / data.total_draws * 100).toFixed(1)}%`,
    })),
  });
  tableView(oddEl, ["홀:짝", "회차 수", "비율"],
    data.odd_even.map(o => [`${o.odd}:${o.even}`, fmtInt(o.count), `${(o.count / data.total_draws * 100).toFixed(1)}%`]));

  const rangeEl = $("chart-range");
  const pctFmt = v => `${Math.round(v * 100)}%`;
  columnChart(rangeEl, {
    ariaLabel: "번호 구간별 출현 비율 막대 차트",
    yFormat: pctFmt,
    items: data.ranges.map(r => ({
      value: r.share,
      xLabel: r.label,
      tipTitle: `${(r.share * 100).toFixed(1)}%`,
      tipSub: `${r.label} · 기대 ${(r.expected_share * 100).toFixed(1)}%`,
    })),
  });
  // 구간마다 기대 비율이 다르므로 막대별 기준선을 그린다.
  const { max: rangeMax } = niceScale(Math.max(...data.ranges.map(r => r.share)));
  rangeEl.querySelectorAll(".col").forEach((col, i) => {
    const mark = el("span", "ref-line");
    mark.style.bottom = (data.ranges[i].expected_share / rangeMax) * 100 + "%";
    mark.style.left = "15%";
    mark.style.right = "15%";
    col.style.position = "relative";
    col.appendChild(mark);
  });
  tableView(rangeEl, ["구간", "출현 횟수", "비율", "기대 비율"],
    data.ranges.map(r => [r.label, fmtInt(r.count), `${(r.share * 100).toFixed(1)}%`, `${(r.expected_share * 100).toFixed(1)}%`]));

  const sumEl = $("chart-sum");
  columnChart(sumEl, {
    ariaLabel: "당첨번호 합계 구간별 회차 수 막대 차트",
    items: data.sums.map((s, i) => ({
      value: s.count,
      xLabel: i % 2 === 0 ? String(s.from) : "",
      tipTitle: `${fmtInt(s.count)}회`,
      tipSub: `합계 ${s.label}`,
    })),
  });
  tableView(sumEl, ["합계 구간", "회차 수"], data.sums.map(s => [s.label, fmtInt(s.count)]));
}

async function renderRecentDraws() {
  const box = $("recent-draws");
  if (box.childElementCount) return;
  const data = await api("/api/draws?limit=10");
  data.draws.forEach(draw => {
    const row = el("div", "recent-row");
    row.appendChild(el("span", "round", `${draw.round}회`));
    const balls = el("div", "balls");
    draw.numbers.forEach(n => balls.appendChild(ball(n, "small " + ballColorClass(n))));
    balls.appendChild(el("span", "plus", "+"));
    balls.appendChild(ball(draw.bonus, "small " + ballColorClass(draw.bonus)));
    row.appendChild(balls);
    box.appendChild(row);
  });
}

async function loadStats() {
  if (statsLoadedWindow === statsWindow) return;
  const requestId = ++statsRequest;
  statsBody.classList.add("loading");
  try {
    const data = await api(`/api/stats?window=${statsWindow}`);
    if (requestId !== statsRequest) return;
    renderStats(data);
    statsLoadedWindow = statsWindow;
    await renderRecentDraws();
  } catch (err) {
    alert("통계 불러오기 실패: " + err.message);
  } finally {
    if (requestId === statsRequest) statsBody.classList.remove("loading");
  }
}

document.querySelectorAll("#window-filter button").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#window-filter button").forEach(b => b.setAttribute("aria-checked", String(b === btn)));
    statsWindow = parseInt(btn.dataset.window, 10);
    loadStats();
  });
});
tabLoaders.stats = loadStats;

/* ---------- 구매 시뮬레이션 ---------- */
const SIM_ROUNDS = 10;
const simRoundsEl = $("sim-rounds");
const simOutput = $("sim-output");
const simRerun = $("sim-rerun");
let simData = null;
let simRound = null;

function fmtExpected(v) {
  if (v < 0.01) return "≈0";
  if (v < 10) return v.toFixed(2);
  return fmtInt(Math.round(v));
}

function fmtChance(p) {
  const pct = p * 100;
  return pct < 1 ? `${pct.toPrecision(2)}%` : `${pct.toFixed(1)}%`;
}

function simTable(headers) {
  const wrap = el("div", "table-wrap");
  wrap.style.marginTop = "0.75rem";
  const table = el("table", "sim-table");
  const head = el("tr");
  headers.forEach((h, i) => head.appendChild(el("th", i ? "num-col" : null, h)));
  table.appendChild(head);
  wrap.appendChild(table);
  return { wrap, table };
}

// 1~3등이 실제로 나온 칸은 강조한다 (기댓값 표는 강조하지 않음).
function rankCells(tr, ranks, format = fmtInt) {
  [1, 2, 3, 4, 5].forEach(rank => {
    const v = ranks[rank];
    const cls = "num-col" + (format === fmtInt && v > 0 && rank <= 3 ? " hit" : "");
    tr.appendChild(el("td", cls, format(v)));
  });
}

function amountCell(amount, sub) {
  const cell = el("td", "strong nowrap", fmtAmount(amount));
  cell.appendChild(el("span", "sim-sub", sub));
  return cell;
}

function renderSimRounds() {
  simRoundsEl.replaceChildren();
  // 최신 회차가 앞에 오도록
  [...simData.draws].reverse().forEach(draw => {
    const btn = el("button", null, `${draw.round}회`);
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(draw.round === simRound));
    btn.addEventListener("click", () => {
      simRound = draw.round;
      renderSimulation();
    });
    simRoundsEl.appendChild(btn);
  });
}

function renderSimulation() {
  renderSimRounds();
  const draw = simData.draws.find(d => d.round === simRound);
  simOutput.replaceChildren();

  const card = el("div", "card");
  const head = el("div", "sim-head");
  head.appendChild(el("h3", "chart-title", `${draw.round}회에 이만큼 샀다면`));
  head.appendChild(el("span", "muted", `${draw.draw_date} 추첨`));
  card.appendChild(head);
  const balls = el("div", "balls sim-balls");
  draw.numbers.forEach(n => balls.appendChild(ball(n, "small " + ballColorClass(n))));
  balls.appendChild(el("span", "plus", "+"));
  balls.appendChild(ball(draw.bonus, "small " + ballColorClass(draw.bonus)));
  card.appendChild(balls);

  const { wrap, table } = simTable(["구매 개수", "1등", "2등", "3등", "4등", "5등"]);
  simData.results.forEach(r => {
    const row = r.per_round.find(pr => pr.round === simRound);
    const tr = el("tr");
    tr.appendChild(amountCell(r.amount, fmtWon(r.cost_per_round)));
    rankCells(tr, row.ranks);
    table.appendChild(tr);
  });
  card.appendChild(wrap);
  card.appendChild(el("p", "hint",
    "1,000개까지는 무작위 번호를 실제로 하나씩 뽑아 맞춰봤고, 1만 개부터는 무작위 번호를 그만큼 샀을 때의 " +
    "등수별 개수를 확률분포에서 바로 뽑았습니다. 하나씩 뽑은 것과 통계적으로 같은 결과입니다."));

  // 이론 기댓값은 접어둔다. 무작위 번호의 등수 확률은 회차와 상관없이 같다.
  const expected = el("div", "combo-details");
  expected.hidden = true;
  const exp = simTable(["구매 개수", "1등", "2등", "3등", "4등", "5등"]);
  simData.results.forEach(r => {
    const tr = el("tr");
    const perRound = {};
    Object.entries(r.expected).forEach(([rank, v]) => { perRound[rank] = v / simData.draws.length; });
    tr.appendChild(amountCell(r.amount, `1등 확률 ${fmtChance(r.first_prize_chance)}`));
    rankCells(tr, perRound, fmtExpected);
    exp.table.appendChild(tr);
  });
  expected.appendChild(exp.wrap);
  expected.appendChild(el("p", "hint",
    "한 회차에 그만큼 샀을 때 평균적으로 기대되는 당첨 개수입니다. \"1등 확률\"은 1등이 1개라도 나올 확률입니다."));
  const toggle = el("button", "details-toggle", "이론 기댓값 보기");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => {
    expected.hidden = !expected.hidden;
    toggle.textContent = expected.hidden ? "이론 기댓값 보기" : "이론 기댓값 닫기";
    toggle.setAttribute("aria-expanded", String(!expected.hidden));
  });
  card.append(toggle, expected);
  simOutput.appendChild(card);
}

async function loadSimulation() {
  simRerun.disabled = true;
  $("sim-error").textContent = "";
  try {
    simData = await api(`/api/simulate?rounds=${SIM_ROUNDS}`);
    const rounds = simData.draws.map(d => d.round);
    if (!rounds.includes(simRound)) simRound = rounds[rounds.length - 1];
    renderSimulation();
  } catch (err) {
    $("sim-error").textContent = err.message;
  } finally {
    simRerun.disabled = false;
  }
}

simRerun.addEventListener("click", loadSimulation);
tabLoaders.simulate = () => { if (!simData) loadSimulation(); };

/* ---------- 백테스트 ---------- */
const btOutput = $("bt-output");
const btRun = $("bt-run");

function ruleLabel(rule) {
  if (rule === "custom") return "내 세부 조건";
  return rule === "random" ? RANDOM_LABEL : categoryById(rule).shortName;
}

function renderBacktest(data) {
  btOutput.replaceChildren();
  const totalTickets = data.rounds * data.tickets_per_round;

  const summary = el("div", "card");
  summary.appendChild(el("h3", "chart-title", "규칙별 평균 일치 개수"));
  summary.appendChild(el("p", "chart-sub",
    `${data.from_round}회 ~ ${data.to_round}회 (${data.rounds}회) · 규칙마다 회차당 ${data.tickets_per_round}개씩 총 ${fmtInt(totalTickets)}개 조합 · ` +
    `점선은 이론 기댓값 ${data.expected.avg_matches.toFixed(2)}개`));

  const chart = el("div", "hbar-chart");
  const max = Math.max(...data.results.map(r => r.avg_matches), data.expected.avg_matches) * 1.1;
  data.results.forEach(r => {
    const row = el("div", "hbar-row");
    row.tabIndex = 0;
    row.appendChild(el("span", "hbar-label", ruleLabel(r.rule)));
    const track = el("div", "hbar-track");
    const bar = el("div", "bar");
    bar.style.setProperty("--w", (r.avg_matches / max) * 100 + "%");
    bar.style.setProperty("--c", r.rule === "random" ? "var(--other)" : r.rule === "custom" ? "var(--accent)" : "var(--low)");
    const ref = el("span", "ref-line");
    ref.style.setProperty("--ref", (data.expected.avg_matches / max) * 100 + "%");
    track.append(bar, ref);
    row.appendChild(track);
    row.appendChild(el("span", "hbar-value", r.avg_matches.toFixed(2)));
    attachTooltip(row, `평균 ${r.avg_matches.toFixed(3)}개 일치`,
      `${ruleLabel(r.rule)} · 5등 이상 ${r.wins}회 (기대 ${data.expected.wins.toFixed(1)}회)`);
    chart.appendChild(row);
  });
  summary.appendChild(chart);
  btOutput.appendChild(summary);

  const tableCard = el("div", "card");
  tableCard.appendChild(el("h3", "chart-title", "등수별 당첨 횟수"));
  tableCard.appendChild(el("p", "chart-sub",
    "기댓값 행은 완전 무작위로 샀을 때 같은 장수에서 기대되는 평균 당첨 횟수입니다."));
  const wrap = el("div", "table-wrap");
  wrap.style.marginTop = "0.75rem";
  const table = el("table");
  const head = el("tr");
  ["규칙", "평균 일치", "5등", "4등", "3등", "2등", "1등", "당첨 합계"].forEach((h, i) =>
    head.appendChild(el("th", i ? "num-col" : null, h)));
  table.appendChild(head);
  const addRow = (label, avg, ranks, wins, digits) => {
    const tr = el("tr");
    tr.appendChild(el("td", "strong nowrap", label));
    tr.appendChild(el("td", "num-col", avg.toFixed(2)));
    [5, 4, 3, 2, 1].forEach(rank => {
      const v = ranks[rank];
      tr.appendChild(el("td", "num-col", digits ? (v < 0.01 ? "≈0" : v.toFixed(2)) : fmtInt(v)));
    });
    tr.appendChild(el("td", "num-col strong", digits ? wins.toFixed(1) : fmtInt(wins)));
    table.appendChild(tr);
  };
  data.results.forEach(r => addRow(ruleLabel(r.rule), r.avg_matches, r.ranks, r.wins, false));
  addRow("이론 기댓값", data.expected.avg_matches, data.expected.ranks, data.expected.wins, true);
  wrap.appendChild(table);
  tableCard.appendChild(wrap);
  tableCard.appendChild(el("p", "hint",
    "5등 이상 당첨 횟수가 규칙마다 조금씩 다른 것은 표본이 작아서 생기는 우연한 차이입니다. " +
    "검증 회차를 늘리거나 다시 실행하면 순위가 쉽게 바뀝니다."));
  btOutput.appendChild(tableCard);
}

btRun.addEventListener("click", async () => {
  btRun.disabled = true;
  $("bt-error").textContent = "";
  const previous = [...btOutput.childNodes];
  btOutput.replaceChildren(el("p", "spinner-note", "과거 회차를 하나씩 재현하는 중입니다..."));
  try {
    const rounds = $("bt-rounds").value;
    const tickets = $("bt-tickets").value;
    const query = $("bt-custom").checked ? readConstraints() : new URLSearchParams();
    query.set("rounds", rounds);
    query.set("tickets", tickets);
    renderBacktest(await api(`/api/backtest?${query}`));
  } catch (err) {
    btOutput.replaceChildren(...previous);
    $("bt-error").textContent = err.message;
  } finally {
    btRun.disabled = false;
  }
});

/* ---------- 맨 위 최신 당첨 번호 + 다음 추첨까지 ---------- */
const DRAW_AT = 6 * 1440 + 20 * 60 + 35; // 매주 토요일 20:35(KST), 일요일 0시부터 센 분
const WEEK = 7 * 1440;
const WEEKDAYS = "일월화수목금토";

/* latest: {round, draw_date "YYYY-MM-DD"} → 다음 추첨까지 남은 시간 문구.
   이번 주 추첨이 끝났는데 결과가 아직 없으면 반영 대기로 안내한다. */
function drawStatus(latest, nowMs = Date.now()) {
  const kst = new Date(nowMs + 9 * 3600e3); // UTC 값으로 읽으면 KST 시각
  const minsIntoWeek = kst.getUTCDay() * 1440 + kst.getUTCHours() * 60 + kst.getUTCMinutes();
  let left = DRAW_AT - minsIntoWeek;
  if (left <= 0) left += WEEK;
  const lastDrawMs = nowMs + (left - WEEK) * 60e3;
  const lastDrawDate = new Date(lastDrawMs + 9 * 3600e3).toISOString().slice(0, 10);
  const next = latest.round + 1;
  if (latest.draw_date < lastDrawDate) return `${next}회 추첨이 끝났습니다. 결과를 반영하는 중입니다.`;
  const d = Math.floor(left / 1440), h = Math.floor((left % 1440) / 60), m = left % 60;
  const span = d ? `${d}일 ${h}시간` : h ? `${h}시간 ${m}분` : `${m}분`;
  return `${next}회 추첨까지 ${span}`;
}

let heroTimer;
function renderHero(latest) {
  const [y, mo, da] = latest.draw_date.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, mo - 1, da)).getUTCDay()];
  $("data-status").textContent = `제${latest.round}회 당첨 번호`;
  $("hero-date").dateTime = latest.draw_date;
  $("hero-date").textContent = `${mo}월 ${da}일 ${weekday}요일`;
  $("hero-check").hidden = false;
  $("hero-check").textContent = "당첨 확인 →";
  $("hero-check").onclick = () => {
    showTab("check", { target: "draw-card" });
    if (shownDraw?.round !== latestRound) loadDraw(null);
  };
  const balls = $("hero-balls");
  balls.replaceChildren(...latest.numbers.map(n => ball(n, ballColorClass(n))));
  balls.appendChild(el("span", "plus", "+"));
  const bonus = ball(latest.bonus, ballColorClass(latest.bonus) + " bonus");
  bonus.setAttribute("aria-label", `보너스 ${latest.bonus}`);
  balls.appendChild(bonus);
  const tick = () => { $("hero-next").textContent = drawStatus(latest); };
  tick();
  clearInterval(heroTimer);
  heroTimer = setInterval(tick, 60e3);
}

async function renderHeroUsers(lastRound, openRound) {
  try {
    const [last, open] = await Promise.all([
      api(`/api/picks/results?round=${lastRound}`),
      api(`/api/picks/results?round=${openRound}`),
    ]);
    if (lastRound !== latestRound || openRound !== todayRound) return;
    const won = last.announced && [1, 2, 3, 4, 5].find(r => last.ranks[r]);
    $("hero-win").hidden = !won;
    if (won) {
      $("hero-win-title").textContent = `제${last.round}회 이용자 저장 조합 대조`;
      $("hero-win-detail").textContent = `${fmtInt(last.combos)}개 중 ${winsText(last.ranks)} · 구매 여부 미확인`;
    }
    const parts = [];
    if (!won && last.combos && last.announced) parts.push(`지난 ${last.round}회 이용자 당첨: ${winsText(last.ranks)}`);
    if (open.combos) parts.push(`${open.round}회 이용자 조합 ${fmtInt(open.combos)}개 집계 중`);
    $("hero-users").textContent = parts.join(" · ");
    $("hero-users").hidden = !parts.length;
  } catch { /* 집계 저장소가 없으면 조용히 숨긴다 */ }
}

/* ---------- 당첨 명예의 전당 ---------- */
const consent = $("public-consent");
const reported = $("prize-news").cloneNode(true);
reported.removeAttribute("id");
function honorsApi(path, body = {}, method = "POST") {
  return api("/api/honors/" + path, {
    method, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId(), ...body }),
  });
}

function prizeLine(entry) {
  return (entry.code ? entry.code + "님 · " : "") + entry.rank + "등 " + fmtInt(entry.count) + "개";
}

async function loadHonors() {
  const list = $("honors-list");
  try {
    const { history } = await api("/api/honors");
    list.replaceChildren();
    const totals = {};
    const news = [];
    for (const h of history) {
      for (const [rank, count] of Object.entries(h.ranks)) totals[rank] = (totals[rank] || 0) + count;
      const block = el("article", "honor-row");
      block.append(el("strong", null, "제" + h.round + "회 · 자동 대조"), el("p", null, winsText(h.ranks)));
      for (const e of h.entries) {
        const verified = e.status === "verified";
        const line = el("p", null, prizeLine(e));
        if (verified) line.append(" ", el("span", "pill-tag hit", "구매 인증 1건"));
        block.append(line);
        if (h === history[0] || verified) news.push({
          round: h.round, title: "축하합니다! 제" + h.round + "회 " + e.rank + "등 당첨!",
          detail: e.code + "님 · " + (verified ? "구매 인증" : "저장 조합 자동 대조"),
        });
      }
      list.append(block);
    }
    if (history.length) list.prepend(el("p", "hint", "누적 자동 대조 · " + winsText(totals)));
    const report = { round: 1255, title: reported.firstElementChild.textContent, detail: reported.lastElementChild.textContent };
    news.push(report);
    news.sort((a, b) => b.round - a.round);
    const banner = $("prize-news");
    let index = 0;
    const draw = () => {
      banner.firstElementChild.textContent = news[index].title;
      banner.children[1].textContent = news[index].detail;
    };
    draw();
    banner.querySelector("button")?.remove();
    if (news.length > 1) {
      const next = el("button", "small-btn", "다음 소식");
      next.type = "button";
      next.onclick = () => { index = (index + 1) % news.length; draw(); };
      banner.append(next);
    }
  } catch {
    list.replaceChildren(el("p", "hint", "자동 대조 기록을 불러오지 못했습니다."));
  }
  list.append(reported);
}

function proofForm(round, rank) {
  const form = el("form", "proof-form");
  const input = el("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  input.required = true;
  input.setAttribute("aria-label", round + "회 " + rank + "등 인증 사진");
  const submit = el("button", "small-btn", "인증 사진 제출");
  submit.type = "submit";
  const message = el("span", "hint");
  message.setAttribute("role", "status");
  form.append(input, submit, message);
  form.onsubmit = async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const file = input.files[0];
      if (file.size > 12000000) throw new Error("12MB 이하의 사진을 선택해 주세요.");
      const img = await createImageBitmap(file);
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
      const canvas = el("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      img.close();
      const photo = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
      await honorsApi("proof", { round, rank, photo });
      form.replaceWith(el("p", "hint", "사진 검토 중"));
    } catch (err) {
      message.textContent = "제출 실패 · " + err.message;
      submit.disabled = false;
    }
  };
  return form;
}

async function loadMine() {
  const status = $("public-status");
  try {
    const { code, history } = await honorsApi("mine");
    consent.checked = !!code;
    consent.disabled = false;
    status.textContent = code ? "내 공개 코드 · " + code : "현재 비공개입니다.";
    $("proof-info").hidden = !code || !history.length;
    const list = $("my-list");
    list.replaceChildren();
    if (!history.length) list.append(el("p", "hint", "아직 당첨된 저장 조합이 없습니다."));
    for (const h of history) {
      const row = el("article", "honor-row");
      row.append(el("strong", null, "제" + h.round + "회 · 자동 대조"));
      for (const e of h.entries) {
        row.append(el("p", null, prizeLine(e)));
        if (e.status) row.append(el("span", "pill-tag", { pending: "사진 검토 중", verified: "구매 인증", rejected: "인증 반려" }[e.status]));
        if (code && (!e.status || e.status === "rejected")) row.append(proofForm(h.round, e.rank));
      }
      list.append(row);
    }
    const key = "lotto_personal_win_seen";
    const fresh = history.filter(h => h.round > Number(storageGet(key)));
    const popup = $("personal-win");
    if (fresh.length && !popup.open) {
      $("personal-summary").replaceChildren(...fresh.map(h => el("p", null, h.round + "회 · " + winsText(h.ranks))));
      popup.showModal();
      storageSet(key, String(fresh[0].round));
      celebrate();
    }
  } catch {
    status.textContent = "내 기록을 불러오지 못했습니다. 새로고침해 주세요.";
  }
}

consent.onchange = async () => {
  consent.disabled = true;
  try {
    await honorsApi("visibility", { enabled: consent.checked }, "PUT");
    await Promise.all([loadMine(), loadHonors()]);
  } catch {
    consent.checked = !consent.checked;
    consent.disabled = false;
    $("public-status").textContent = "공개 설정을 변경하지 못했습니다.";
  }
};
loadHonors();
loadMine();

/* ---------- 초기화 ---------- */
(async function init() {
  try {
    const latest = await api("/api/draws/latest");
    latestRound = latest.round;
    renderHero(latest);
    renderDraw(latest);
    refreshOpenRound();
  } catch {
    $("data-status").textContent = "당첨 번호를 불러오지 못했습니다.";
    $("hero-check").hidden = false;
    $("hero-check").textContent = "다시 시도";
    $("hero-check").onclick = () => loadDraw(null);
    refreshOpenRound();
  } finally {
    $("connecting").hidden = true;
  }
  const isTab = name => tabButtons.some(b => b.dataset.tab === name);
  // 앱·사이트를 새로 열면 항상 번호 생성부터. 주소에 탭이 있을 때(새로고침, 공유 링크)만 그 탭을 연다.
  const hashTab = location.hash.slice(1);
  showTab(isTab(hashTab) ? hashTab : "generate", { initial: true });
})();
