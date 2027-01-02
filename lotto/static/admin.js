(() => {
  "use strict";

  const byId = id => document.getElementById(id);
  const choices = [...document.querySelectorAll("[data-product]")];
  const field = byId("code");
  const lock = byId("lock");
  const list = byId("list");
  const notice = byId("notice");
  const submit = byId("submit");
  if (!window.isSecureContext) {
    submit.disabled = field.disabled = true;
    notice.textContent = "HTTPS 또는 이 PC의 로컬 주소에서 열어 주세요.";
    return;
  }
  let snapshot = null;
  let pending = null;
  let timer;
  let expires = 0;

  const koreanDay = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", weekday: "short" });
  function date(iso, withTime = false) {
    const day = koreanDay.format(new Date(iso));
    return iso.slice(0, 10).replaceAll("-", ".") + " (" + day + ")" + (withTime ? " " + iso.slice(11, 16) : "");
  }
  function node(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function ticket(pick) {
    const line = node("span", "line");
    const label = node("span", "model " + (pick.model === "GPT" ? "gpt" : "claude"), pick.model);
    const values = node("span", "numbers");
    if (pick.numbers) {
      for (const n of pick.numbers) values.append(node("span", "ball b" + Math.floor(n / 10), n));
    } else {
      values.append(node("span", "group", pick.group + "조"));
      for (const digit of pick.number) values.append(node("span", "digit", digit));
    }
    line.append(label, values);
    return line;
  }

  function roundRow(row) {
    const info = node("span", "round");
    info.append(node("strong", "", row.round + "회"), node("span", "", date(row.closes_at)));
    if (row.picks.length !== 2) {
      const empty = node("div", "empty");
      empty.append(info, node("span", "", "보충 대기 중"));
      return empty;
    }
    const details = node("details", "entry");
    const summary = node("summary", "");
    summary.append(info, ...row.picks.map(ticket));
    const toggle = node("span", "chevron");
    toggle.setAttribute("aria-hidden", "true");
    summary.append(toggle, node("span", "sr", "선정 이유"));
    const more = node("div", "more");
    more.append(node("p", "opens", date(row.opens_at, true) + " 공개 예정"));
    for (const pick of row.picks) {
      const reason = node("p", "reason");
      reason.append(node("b", "", pick.model), node("span", "", pick.reason));
      more.append(reason);
    }
    details.append(summary, more);
    return details;
  }

  function choose(product) {
    if (!snapshot) return;
    for (const button of choices) {
      button.setAttribute("aria-pressed", String(button.dataset.product === product));
    }
    const { rounds } = snapshot.products[product];
    byId("range").textContent = rounds[0].round + " ~ " + rounds.at(-1).round + "회";
    list.dataset.view = product;
    list.replaceChildren(...rounds.map(roundRow));
  }

  function clearView(message) {
    pending?.abort();
    pending = null;
    clearTimeout(timer);
    expires = 0;
    snapshot = null;
    list.replaceChildren();
    byId("range").textContent = "";
    byId("as-of").textContent = "";
    choices.forEach(b => { b.querySelector("small").textContent = ""; });
    byId("vault").hidden = true;
    lock.hidden = true;
    byId("gate").hidden = false;
    field.value = "";
    field.disabled = submit.disabled = false;
    notice.textContent = message;
    window.scrollTo(0, 0);
  }

  function seal() {
    if (snapshot || pending) clearView("보관함을 잠갔습니다. 코드를 다시 입력해 주세요.");
    field.value = "";
  }

  function show(data) {
    snapshot = data;
    byId("as-of").textContent = date(data.as_of, true) + " 기준";
    for (const button of choices) {
      const { rounds } = data.products[button.dataset.product];
      const count = rounds.filter(r => r.picks.length === 2).length;
      button.querySelector("small").textContent = count + " / " + rounds.length + "회 준비";
    }
    choose("lotto");
    byId("gate").hidden = true;
    lock.hidden = byId("vault").hidden = false;
    byId("title").focus();
    const boundary = Math.min(...Object.values(data.products).map(p => Date.parse(p.closes_at)));
    const lifetime = Math.min(300000, Math.max(0, boundary - Date.parse(data.as_of)));
    expires = Date.now() + lifetime;
    timer = setTimeout(seal, lifetime);
  }

  byId("sign-in").addEventListener("submit", async event => {
    event.preventDefault();
    if (pending || snapshot) return;
    const request = new AbortController();
    pending = request;
    const timeout = setTimeout(() => request.abort(), 20000);
    try {
      const response = fetch("/admin/reserve", {
        method: "POST",
        headers: { Authorization: "Bearer " + field.value.trim().replace(/[ -]/g, "") },
        credentials: "omit", cache: "no-store", redirect: "error", signal: request.signal
      });
      field.value = "";
      submit.disabled = field.disabled = true;
      notice.textContent = "접속 코드를 확인하고 있습니다.";
      const res = await response;
      if (pending !== request) return;
      if (!res.ok) {
        const messages = {
          401: "접속 코드를 확인해 주세요.",
          429: "요청이 많습니다. 1분 후 다시 시도해 주세요.",
          503: "보관함을 준비하지 못했습니다. 관리자 설정과 추천 기록을 확인해 주세요."
        };
        clearView(messages[res.status] || "보관함을 열 수 없습니다.");
        field.focus();
        return;
      }
      const data = await res.json();
      if (pending === request && !document.hidden) show(data);
    } catch {
      if (pending === request) clearView("연결을 확인하고 다시 시도해 주세요.");
    } finally {
      clearTimeout(timeout);
      if (pending === request) pending = null;
    }
  });

  choices.forEach(button => button.addEventListener("click", () => choose(button.dataset.product)));
  lock.addEventListener("click", () => { seal(); field.focus(); });
  document.addEventListener("visibilitychange", () => { if (document.hidden) seal(); });
  window.addEventListener("pagehide", seal);
  window.addEventListener("pageshow", event => { if (event.persisted) seal(); });
  window.addEventListener("focus", () => { if (expires && Date.now() >= expires) seal(); });
})();
