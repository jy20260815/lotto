"use strict";

const THEME_KEY = "lotto_theme";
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

function fmtInt(n) {
  return n.toLocaleString("ko-KR");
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
    showHelp("설치가 완료되었습니다", ["홈 화면에 생긴 <b>AI 복권 연구소</b> 아이콘으로 여세요."]);
  } else {
    showHelp("설치가 거의 끝났습니다", ["홈 화면에 <b>AI 복권 연구소</b> 아이콘이 생기면 설치가 끝난 것입니다."]);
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
    "<b>설치</b>를 고르면 홈 화면에 AI 복권 연구소 앱이 생깁니다.",
    "이미 설치했다면 홈 화면의 <b>AI 복권 연구소</b> 아이콘으로 여세요.",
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
    showHelp("AI 복권 연구소 앱 설치", ["아래 <b>지금 설치</b>를 누르고, 뜨는 창에서 <b>설치</b>를 누르세요."]);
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
  if ($("cart-feedback")) $("cart-feedback").hidden = true;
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
