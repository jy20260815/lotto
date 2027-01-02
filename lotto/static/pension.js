"use strict";

// 연금복권은 조와 앞자리 0을 포함한 문자열을 한 장으로 보관한다.
const PT = PensionRules;
const ticketId = t => t.group + ":" + t.number;
const ticketText = t => t.group + "조 " + t.number;
const MAX_PICKS = 50;
const storagePrefix = "pension720.";
const styles = { random: "무작위", GPT: "GPT 스타일", Claude: "Claude 스타일" };
const ranks = ["1등", "2등", "보너스", "3등", "4등", "5등", "6등", "7등", "낙첨"];
let data = { round: null, draws: [], picks: [], history: [] };
let loading = false, timer, noticeTimer;
let lastRequest, generated = [];
const ephemeral = new Map();
const ready = () => !!data.round && Date.parse(data.closes_at) > Date.now();
const contains = (list, t) => list.some(v => ticketId(t) === ticketId(v));
const selectedKey = round => "round." + round;
function readList(name) {
  if (ephemeral.has(name)) return ephemeral.get(name);
  try {
    const items = JSON.parse(storageGet(storagePrefix + name));
    return Array.isArray(items) ? items.filter(PT.valid) : [];
  } catch {
    return [];
  }
}
function writeList(name, items) {
  const tickets = items.map(({ group, number }) => ({ group, number }));
  if (storageSet(storagePrefix + name, JSON.stringify(tickets))) ephemeral.delete(name);
  else ephemeral.set(name, tickets);
}
const myNumbers = (round = data.round) => readList(selectedKey(round));
const formatDay = iso => {
  const [, month, day] = iso.slice(0, 10).split("-");
  return Number(month) + "월 " + Number(day) + "일";
};
function button(text, run, cls = "small-btn") {
  const btn = el("button", cls, text);
  btn.type = "button";
  btn.onclick = run;
  return btn;
}

function toast(text, ticket) {
  const box = $("cart-feedback");
  const round = data.round;
  $("pt-toast").textContent = ephemeral.size ? "기기 저장 불가 · 화면을 닫기 전에 복사해 주세요." : text;
  $("pt-basket").hidden = document.body.dataset.tab === "cart";
  $("pt-choose").hidden = !ticket || !ready() || contains(myNumbers(), ticket);
  $("pt-choose").textContent = round + "회 오늘의 번호로";
  $("pt-choose").onclick = () => saveTickets([ticket], round);
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    if (!box.matches(":hover, :focus-within")) box.hidden = true;
  }, 8000);
}
$("pt-close").onclick = () => { $("cart-feedback").hidden = true; };
$("pt-basket").onclick = $("pt-mine").onclick = () => showTab("cart");
$("pt-return").onclick = () => showTab("generate");
$("pt-jump").onclick = () => reveal($("pt-ai"));
$("pt-custom").onclick = () => reveal($("pt-custom-title"));
document.addEventListener("keydown", e => {
  if (e.key === "Escape") $("cart-feedback").hidden = true;
});
document.addEventListener("pointerdown", e => {
  if (!e.target.closest("#cart-feedback")) $("cart-feedback").hidden = true;
});

function saveTickets(items, round, remove = false) {
  if (round !== data.round || !ready()) {
    if (!ready()) refresh();
    toast("회차가 바뀌었습니다. 새 회차를 확인한 다음 다시 선택하세요.");
    return;
  }
  const current = myNumbers(round);
  const next = remove ? current.filter(t => !contains(items, t))
    : current.concat(items.filter(t => !contains(current, t)));
  if (next.length > MAX_PICKS) return toast("오늘의 번호는 회차당 50장까지 선택할 수 있어요.");
  writeList(selectedKey(round), next);
  updateSaved();
  toast(round + "회 오늘의 번호 " + next.length + "장" + (remove ? " · 선택 해제" : " 저장"));
}

function toggleList(key, t) {
  const items = readList(key);
  const exists = contains(items, t);
  const list = exists ? items.filter(v => ticketId(v) !== ticketId(t)) : [t, ...items];
  writeList(key, list);
  updateSaved();
  if (key === "cart") {
    const note = contains(myNumbers(), t) ? " 오늘의 번호는 유지됩니다." : "";
    toast(exists ? "장바구니에서 뺐습니다." + note : "장바구니에 담았습니다.", exists ? null : t);
  } else {
    toast(exists ? "즐겨찾기에서 뺐습니다." : "즐겨찾기에 추가했습니다.");
  }
}

function digits(t, { bonus = false, result, mask } = {}) {
  const row = el("div", "pt-number");
  const label = bonus ? "보너스" : t.group + "조";
  row.setAttribute("role", "img");
  row.setAttribute("aria-label", label + " " + t.number.split("").join(" "));
  row.append(el("strong", "pt-group" + (bonus ? " bonus" : ""), label));
  Array.from(t.number).forEach((digit, i) => {
    const cls = result ? (result.bonus || i >= 6 - result.matched ? "hit" : "miss")
      : mask && mask[i] !== "?" ? "fixed" : "";
    row.append(el("span", "pt-digit " + cls, digit));
  });
  return row;
}

function copyButton(list, label = "복사") {
  const btn = button(label, () => copyText(list.map(ticketText).join("\n"), btn, "복사됨", label));
  return btn;
}
function ticketCard(t, { title, result, source, mask, reason } = {}) {
  const node = el("article", "pt-entry");
  const row = el("div", "pt-row");
  const actions = el("div", "pt-actions");
  row.append(el("strong", "", title || "내 번호"), actions);
  if (result) {
    actions.append(el("strong", "pt-grade" + (result.order < 9 ? " won" : ""), result.rank));
  } else {
    const round = data.round;
    if (source === "today") {
      actions.append(copyButton([t]), button("해제", () => saveTickets([t], round, true)));
    } else {
      if (source === "cart" || source === "fav") {
        const isMine = contains(myNumbers(), t);
        const select = button(isMine ? "선택 해제" : "오늘의 번호로", () => saveTickets([t], round, isMine));
        select.disabled = !ready();
        select.classList.toggle("active", isMine);
        actions.append(select);
      }
      const basket = button("", () => toggleList("cart", t));
      basket.dataset.basket = ticketId(t);
      actions.append(basket, copyButton([t]));
    }
  }
  node.append(row, digits(t, { result, mask }));
  if (result) {
    const info = result.bonus ? "보너스 여섯 자리 일치" : result.matched === 6 ?
      "여섯 자리 일치 · " + (result.order === 1 ? "조 일치" : "조 다름") :
      result.matched ? "끝에서 " + result.matched + "자리 연속 일치" : "끝자리 불일치";
    node.append(el("p", "hint", info));
  }
  if (reason) node.append(el("p", "hint", reason));
  if (source === "cart" || source === "fav") {
    const starred = contains(readList("fav"), t);
    node.append(button(starred ? "★ 즐겨찾기 해제" : "☆ 즐겨찾기", () => toggleList("fav", t), "link-btn"));
  }
  return node;
}
function updateBasketButtons() {
  const items = new Set(readList("cart").map(ticketId));
  $("cart-badge").textContent = items.size;
  document.querySelectorAll("[data-basket]").forEach(btn => {
    const included = items.has(btn.dataset.basket);
    btn.textContent = included ? "담기 취소" : "담기";
    btn.classList.toggle("active", included);
    btn.setAttribute("aria-pressed", String(included));
  });
}

function updateSaved() {
  const selected = myNumbers();
  $("pt-open").textContent = ready() ? "제" + data.round + "회 · " + formatDay(data.closes_at) + " 목요일" : "번호 선택 회차 확인 필요";
  $("pt-guide").textContent = ready() ? "인터넷 판매 17시 마감 · 19시 05분경 추첨" : "회차 확인 전에는 기기에서만 번호를 뽑고 담을 수 있어요.";
  $("pt-mine").textContent = "내 번호 " + selected.length + "장";
  if (document.body.dataset.tab === "cart") renderCart();
  if (document.body.dataset.tab === "check") {
    renderPending();
    renderComparison();
  }
  updateBasketButtons();
}

function renderCart() {
  const round = data.round;
  const items = readList("cart");
  const mine = myNumbers();
  const fav = readList("fav");
  $("pt-my-title").textContent = (round ? "제" + round + "회 " : "") + "오늘의 번호 " + mine.length + "장";
  $("pt-cart-title").textContent = "담은 조합 " + items.length + "장";
  $("pt-save-all").hidden = !items.length || !ready();
  $("pt-save-all").onclick = () => saveTickets(items, round);
  $("pt-my-actions").hidden = !mine.length;
  $("pt-my-copy").onclick = () => copyText(mine.map(ticketText).join("\n"), $("pt-my-copy"), "복사됨", "전체 복사");
  $("pt-my-print").onclick = () => {
    $("pt-paper").replaceChildren(el("h1", "", "AI 복권 연구소 · 연금복권720+ 제" + round + "회"),
      el("p", "print-note", "저장한 조합입니다. 구매한 복권은 별도로 확인하세요."),
      ...mine.map(t => el("p", "print-item", ticketText(t))));
    document.body.classList.add("printing");
    window.print();
  };
  const list = (id, tickets, source, title, empty) => {
    $(id).replaceChildren(...(tickets.length ? tickets.map((t, i) =>
      ticketCard(t, { source, title: title + " " + (i+1) })) : [el("p", "pt-empty", empty)]));
  };
  list("pt-my-list", mine, "today", "선택", "담은 조합에서 ‘오늘의 번호로’를 눌러 주세요.");
  list("pt-cart-list", items, "cart", "담은 조합", "번호를 만들고 담으면 여기에 표시됩니다.");
  list("pt-fav-list", fav, "fav", "즐겨찾기", "자주 쓰는 번호는 ☆로 표시해 두세요.");
  updateBasketButtons();
}
window.addEventListener("afterprint", () => document.body.classList.remove("printing"));
window.addEventListener("storage", event => {
  if (!event.key || event.key.startsWith(storagePrefix)) {
    $("cart-feedback").hidden = true;
    if (!event.key || event.key.startsWith(storagePrefix + "round.")) {
      renderHero();
      for (const option of picker.options) {
        if (!event.key || event.key === storagePrefix + selectedKey(option.value)) {
          option.textContent = roundLabel(data.draws.find(d => d.round === Number(option.value)));
        }
      }
    }
    updateSaved();
  }
});
tabLoaders.cart = renderCart;

// 고정 칸에는 0도 입력할 수 있다. 붙여넣기와 키보드 이동을 함께 지원한다.
const fields = Array.from({ length: 6 }, (_, i) => {
  const input = el("input");
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  input.placeholder = "·";
  input.setAttribute("aria-label", (i + 1) + "번째 숫자" + (i === 5 ? " (끝자리)" : ""));
  input.setAttribute("aria-describedby", "pt-mask-help");
  input.addEventListener("focus", () => input.select());
  input.addEventListener("input", () => {
    const value = input.value;
    if (!/^\d*$/.test(value) || value.length > 6 - i) {
      input.setAttribute("aria-invalid", "true");
      input.select();
      showMaskError();
      return;
    }
    $("pt-error").textContent = "";
    input.removeAttribute("aria-invalid");
    Array.from(value).forEach((n, j) => {
      fields[i+j].value = n;
      fields[i+j].removeAttribute("aria-invalid");
    });
    updateCount();
    if (value && i + value.length < 6) fields[i+value.length].focus();
  });
  input.addEventListener("keydown", event => {
    if ((event.key === "Backspace" && !input.value || event.key === "ArrowLeft") && i > 0) {
      event.preventDefault();
      fields[i-1].focus();
    } else if (event.key === "ArrowRight" && i < 5) {
      event.preventDefault();
      fields[i+1].focus();
    }
  });
  $("pt-mask").append(input);
  return input;
});
$("pt-reset").onclick = () => {
  fields.forEach(field => { field.value = ""; field.removeAttribute("aria-invalid"); });
  $("pt-error").textContent = "";
  updateCount();
  fields[0].focus();
};
function showMaskError() {
  $("pt-error").textContent = "한 칸에 0~9 중 하나를 넣거나 첫 칸에 여섯 자리를 붙여 넣으세요.";
}
function updateCount() {
  const all = $("pt-group").value === "all";
  const count = Number($("pt-count").value);
  const fixed = fields.filter(f => f.value).length;
  const label = fixed === 6 ? "입력한 번호로 " : fixed ? "고정한 자리로 " : "무작위 ";
  $("pt-create").textContent = all ? "모든 조 " + count + "세트 · " + count * 5 + "장 만들기" : label + count + "장 만들기";
  $("pt-mask-help").textContent = all ? "한 세트에 같은 여섯 자리로 1~5조를 한 장씩 만들어요." :
    "원하는 칸에 숫자를 넣으세요. 빈칸은 자동으로 채워요.";
}
$("pt-group").onchange = $("pt-count").onchange = updateCount;

function makeTickets(style, repeat = false) {
  const invalid = fields.find(f => !/^\d?$/.test(f.value));
  if (!repeat && invalid) {
    invalid.focus();
    showMaskError();
    return;
  }
  const value = $("pt-group").value;
  const options = repeat ? lastRequest : {
    style, mask: fields.map(f => f.value || "?").join(""),
    group: value === "all" ? value : Number(value), count: Number($("pt-count").value),
  };
  $("pt-error").textContent = "";
  try {
    // 사용자 지정 조건이 유일한 번호라면 그대로 보여 준다.
    const avoid = [...data.picks, ...generated];
    let result;
    try { result = PT.draw({ ...options, exclude: avoid }); }
    catch (err) {
      if (!(err instanceof RangeError)) throw err;
      result = PT.draw(options);
    }
    generated = result;
    lastRequest = options;
    const fixed = !options.mask.includes("?");
    $("pt-again").hidden = fixed && (options.group !== 0 || options.count === 5);
    $("pt-created-title").textContent = (fixed ? "직접 입력" : styles[options.style]) + " " + result.length + "장";
    $("pt-output").replaceChildren(...result.map((t, i) => ticketCard(t, {
      title: options.group === "all" ? (Math.floor(i / 5) + 1) + "세트" : "조합 " + (i+1),
      mask: options.mask,
    })));
    $("pt-created").hidden = false;
    $("pt-add-all").hidden = $("pt-copy-all").hidden = result.length === 1;
    updateBasketButtons();
    $("pt-created-title").focus({preventScroll:true});
    $("pt-created").scrollIntoView({ block: "start" });
  } catch (error) {
    $("pt-error").textContent = error.message + (generated.length ? " 기존 조합을 유지했어요." : "");
    $("pt-error").scrollIntoView({ block: "nearest" });
  }
}
$("pt-builder").onsubmit = e => { e.preventDefault(); makeTickets("random"); };
document.querySelectorAll("[data-style]").forEach(b => {
  b.onclick = () => makeTickets(b.dataset.style);
});
$("pt-again").onclick = () => makeTickets(lastRequest.style, true);
function addToBasket(items) {
  const cart = readList("cart");
  const unique = Array.from(new Map(items.map(t => [ticketId(t), t])).values());
  const fresh = unique.filter(t => !contains(cart, t));
  if (!fresh.length) return toast("이미 모두 담겨 있습니다.");
  writeList("cart", [...fresh, ...cart]);
  updateSaved();
  toast(fresh.length + "장을 장바구니에 담았습니다.");
}
$("pt-add-all").onclick = () => addToBasket(generated);
$("pt-copy-all").onclick = () => copyText(generated.map(ticketText).join("\n"), $("pt-copy-all"), "복사됨", "전체 복사");

// 현재 판매 회차 직전까지 결과가 모두 있어야 과거 검증과 같은 조건이 된다.
const forecastSpan = $("pt-forecast-span");
let forecastMethod = "mix";
const methodButtons = PensionForecast.methods.map(method => {
  const choice = button(method.label, () => {
    forecastMethod = method.id;
    renderForecast();
  }, "pt-method");
  choice.dataset.method = method.id;
  choice.setAttribute("aria-controls", "pt-prediction");
  choice.title = method.description;
  return choice;
});
$("pt-methods").append(...methodButtons);

function renderForecast() {
  const span = Number(forecastSpan.value);
  const rows = data.draws.slice(-span);
  const result = $("pt-prediction");
  const other = $("pt-alternatives");
  const compare = $("pt-compare-methods");
  const round = data.round;
  const last = rows.at(-1)?.round;
  let picks = [], unavailable = "";
  if (!ready()) unavailable = "판매 회차를 확인한 뒤 예측을 보여 드립니다.";
  else if (last && last < round - 1) unavailable = (round - 1) + "회 결과가 반영되면 " + round + "회 예측이 열립니다.";
  else if (rows.length < span) unavailable = "이 방식은 추첨 결과가 " + span + "회 이상 필요해요.";
  else if (last !== round - 1) unavailable = "직전 회차 자료를 확인할 수 없습니다.";
  else {
    try { picks = PensionForecast.predict(rows); }
    catch { unavailable = "추첨 기록이 올바르지 않아 예측을 만들 수 없습니다."; }
  }
  $("pt-source").textContent = unavailable ? "통계 예측 대기" : rows[0].round + "~" + last + "회 본번호 기준";
  for (const choice of methodButtons) {
    choice.disabled = !!unavailable;
    choice.setAttribute("aria-pressed", String(choice.dataset.method === forecastMethod));
  }
  other.replaceChildren();
  if (unavailable) other.hidden = true;
  compare.hidden = !!unavailable;
  compare.setAttribute("aria-expanded", String(!other.hidden));
  compare.textContent = other.hidden ? "7가지 번호 비교" : "비교 접기";
  if (unavailable) {
    result.replaceChildren(el("p", "pt-empty", unavailable));
    return;
  }
  const method = PensionForecast.methods.find(m => m.id === forecastMethod);
  const pick = picks.find(p => p.id === method.id);
  const card = ticketCard(pick, {
    title: round + "회 · " + method.label, reason: pick.reason,
  });
  if (pick.evidence) {
    const row = el("div", "pt-evidence");
    row.setAttribute("aria-label", pick.metric);
    row.setAttribute("role", "group");
    pick.evidence.forEach((value, i) => {
      const cell = el("span", "", value);
      cell.setAttribute("aria-label", (i ? i + "번째 " + pick.number[i - 1] : pick.group + "조") + " " + value);
      row.append(cell);
    });
    card.querySelector(".pt-number").after(row);
  }
  result.replaceChildren(card);
  if (!other.hidden) {
    for (const m of PensionForecast.methods) {
      const t = picks.find(p => p.id === m.id);
      const line = el("div", "pt-compare-line");
      const basket = button("", () => toggleList("cart", t));
      basket.dataset.basket = ticketId(t);
      basket.setAttribute("aria-description", m.label + " " + ticketText(t));
      line.append(el("strong", "", m.label), el("span", "", ticketText(t)), basket);
      other.append(line);
    }
    const count = new Set(picks.map(ticketId)).size;
    const add = button("중복 없이 " + count + "장 담기", () => {
      if (!ready() || data.round !== round) return renderForecast();
      addToBasket(picks);
    }, "cta-btn");
    other.append(add);
  }
  updateBasketButtons();
}
forecastSpan.onchange = renderForecast;
$("pt-compare-methods").onclick = () => {
  $("pt-alternatives").hidden = !$("pt-alternatives").hidden;
  renderForecast();
};
$("pt-open-report").onclick = () => showTab("backtest", { target: "pt-report-title" });
$("pt-return-forecast").onclick = () => showTab("generate", { target: "pt-forecast-title" });
tabLoaders.backtest = () => {
  $("pt-report-span").value = forecastSpan.value;
  PensionAnalysis.report(forecastMethod);
};
$("pt-report-span").onchange = () => {
  forecastSpan.value = $("pt-report-span").value;
  renderForecast();
  PensionAnalysis.report(forecastMethod);
};
$("pt-report").addEventListener("click", event => {
  const choice = event.target.closest("button[data-method]");
  if (!choice) return;
  forecastMethod = choice.dataset.method;
  renderForecast();
  PensionAnalysis.report(forecastMethod);
});

// 발표된 회차에만 점수를 매긴다. 개인용 뽑기와 모의 대조는 이 목록에 들어가지 않는다.
function resultsFor(tickets, draw) {
  return tickets.map(ticket => ({ ticket, result: PT.judge(ticket, draw) }));
}
function scoredCards(items) {
  return items.map(({ ticket, result }, i) => ticketCard(ticket, { title: ticket.model || "내 번호 " + (i+1), result }));
}
function renderDuel() {
  const box = $("pt-official");
  $("pt-ai-round").textContent = ready() ? "제" + data.round + "회 공식 대결" : "";
  box.replaceChildren();
  if (ready()) {
    for (const pick of data.picks) {
      box.append(ticketCard(pick, { title: pick.model, reason: pick.reason }));
    }
    if (!data.picks.length) box.append(el("p", "pt-empty", "이번 회차에는 공식 번호가 없습니다."));
    else if (data.picks.length === 1) box.append(el("p", "pt-empty", "Claude 추천이 아직 없습니다. 두 모델이 모두 참여한 회차만 집계합니다."));
  } else box.append(el("p", "pt-empty", "회차를 확인한 후 공식 번호를 보여 드립니다."));
  const scores = $("pt-scores");
  scores.replaceChildren();
  if (!data.history.length) {
    scores.append(el("p", "hint", "집계 0회 · 두 모델이 모두 참여한 회차의 추첨 결과가 나오면 집계합니다."));
    return;
  }
  const byRound = new Map(data.draws.map(d => [d.round, d]));
  const records = data.history.map(h => ({ round: h.round, rows: resultsFor(h.picks, byRound.get(h.round)) }));
  const table = el("table", "ai-totals");
  table.setAttribute("aria-label", "연금복권 공식 대결 성적");
  const models = ["GPT", "Claude"];
  const all = models.map(m => records.map(r => r.rows.find(v => v.ticket.model === m).result));
  const header = table.createTHead().insertRow();
  for (const title of ["기록", ...models]) header.append(el("th", "", title));
  const body = table.createTBody();
  function metric(name, value) {
    const row = body.insertRow();
    row.append(el("th", "", name), ...all.map(items => el("td", "", value(items))));
  }
  metric("당첨 횟수", items => items.filter(v => v.order < 9).length + "회");
  metric("최고 등위", items => {
    const best = Math.min(...items.map(v => v.order));
    return best === 9 ? "—" : ranks[best-1];
  });
  metric("평균 일치", items => (items.reduce((s, v) => s + v.matched, 0) / items.length).toFixed(2) + "자리");
  for (const rank of ranks.slice(0, -1)) metric(rank, items => items.filter(v => v.rank === rank).length + "회");
  scores.append(el("p", "hint", "공식 " + records.length + "회 · 본번호 끝에서부터 연속으로 맞은 자리 수를 비교합니다."), table);
  for (const record of records) {
    const entry = el("details", "ai-history");
    const label = record.rows.map(r => r.ticket.model + " " + r.result.rank).join(" · ");
    entry.append(el("summary", "", record.round + "회 · " + label), ...scoredCards(record.rows));
    scores.append(entry);
  }
}

function winningBlock(draw) {
  const block = el("div", "pt-winning");
  block.append(digits(draw), digits({ number: draw.bonus }, { bonus: true }));
  return block;
}
function renderHero() {
  const latest = data.draws.at(-1);
  $("pt-latest").textContent = latest ? "제" + latest.round + "회 당첨 번호" : "연금복권720+";
  $("pt-date").textContent = latest ? formatDay(latest.draw_date) + " 목요일" : "";
  $("pt-winning").replaceChildren(latest ? winningBlock(latest) : el("p", "", "추첨 결과를 확인할 수 없습니다."));
  const pending = latest && data.round > latest.round + 1;
  const mine = latest ? resultsFor(myNumbers(latest.round), latest) : [];
  const best = mine.length ? Math.min(...mine.map(v => v.result.order)) : 9;
  $("pt-next").textContent = pending ? (data.round - 1) + "회 마감 · 결과 반영 대기" :
    mine.length ? "내 번호 " + mine.length + "장 · " + (best === 9 ? "낙첨" : "최고 " + ranks[best-1]) :
    latest ? "1등 본번호 · 보너스는 모든 조" : "매주 목요일 추첨";
  $("hero-check").disabled = !latest;
}

const picker = $("pt-round");
const currentDraw = () => data.draws.find(d => d.round === Number(picker.value));
function roundLabel(draw) {
  const count = myNumbers(draw.round).length;
  return "제" + draw.round + "회 · " + draw.draw_date + (count ? " · 내 " + count + "장" : "");
}
function renderComparison() {
  const draw = currentDraw();
  const box = $("pt-compare");
  const virtual = $("pt-virtual-results");
  virtual.replaceChildren();
  box.replaceChildren();
  if (!draw) {
    $("pt-compare-title").textContent = "내 번호와 공식 대결";
    return;
  }
  const mine = resultsFor(myNumbers(draw.round), draw);
  const official = data.history.find(h => h.round === draw.round)
    || data.unscored?.find(h => h.round === draw.round);
  const picks = official ? resultsFor(official.picks, draw) : [];
  $("pt-compare-title").textContent = "제" + draw.round + "회 · 내 번호와 공식 대결";
  if (mine.length) {
    mine.sort((a,b) => a.result.order - b.result.order || b.result.matched - a.result.matched);
    box.append(el("p", "hint", "내 번호 " + mine.length + "장 중 최고 기록"), ...scoredCards(mine.slice(0,1)));
    if (mine.length > 1) {
      const rest = el("details", "card pt-record");
      rest.append(el("summary", "", "나머지 " + (mine.length-1) + "장 보기"), ...scoredCards(mine).slice(1));
      box.append(rest);
    }
  } else box.append(el("p", "pt-empty", "이 기기에 저장한 " + draw.round + "회 번호가 없습니다."));
  if (picks.length === 1) box.append(el("p", "hint", "단독 추천입니다. 공식 대결 성적표에서 제외됩니다."));
  if (picks.length) box.append(...scoredCards(picks));
  else box.append(el("p", "hint", "이 회차에 집계된 공식 대결이 없습니다."));
  if ($("pt-virtual").open) {
    const cart = readList("cart");
    virtual.append(el("p", "hint", cart.length ?
      draw.round + "회에 대입한 가상 결과입니다. 실제 당첨 기록에 포함되지 않습니다." : "장바구니에 담은 조합이 없습니다."),
      ...scoredCards(resultsFor(cart, draw)));
  }
}
function clearManual() {
  $("pt-manual-results").replaceChildren();
  $("pt-manual-error").textContent = "";
}
$("pt-manual").oninput = clearManual;
function renderCheck() {
  const draw = currentDraw();
  clearManual();
  $("pt-prev").disabled = !draw || picker.selectedIndex === picker.options.length-1;
  $("pt-next-round").disabled = !draw || picker.selectedIndex === 0;
  $("pt-drawn").replaceChildren(draw ? winningBlock(draw) : el("p", "hint", "표시할 추첨 결과가 없습니다."));
  renderPending();
  renderComparison();
}
function renderPending() {
  const pending = [];
  const waiting = $("pt-waiting");
  waiting.replaceChildren();
  const last = data.draws.at(-1)?.round ?? data.round;
  for (let closed = data.round - 1; closed > last; closed--) {
    const mine = myNumbers(closed);
    const picks = data.unscored?.find(h => h.round === closed)?.picks || [];
    pending.push("제" + closed + "회 내 번호 " + mine.length + "장 · 결과 대기");
    if (mine.length || picks.length) {
      const entry = el("details", "card pt-record");
      entry.append(el("summary", "", closed + "회 마감 번호 보기"));
      for (const t of [...picks, ...mine]) {
        entry.append(el("p", "hint", (t.model || "내 번호") + " · " + ticketText(t)));
      }
      waiting.append(entry);
    }
  }
  if (ready()) pending.push("제" + data.round + "회 내 번호 " + myNumbers().length + "장 · 추첨 전");
  $("pt-pending").textContent = pending.join(" / ");
}
picker.onchange = renderCheck;
$("pt-prev").onclick = () => { picker.selectedIndex++; renderCheck(); };
$("pt-next-round").onclick = () => { picker.selectedIndex--; renderCheck(); };
$("pt-virtual").ontoggle = renderComparison;
$("pt-manual").onsubmit = event => {
  event.preventDefault();
  const draw = currentDraw();
  const value = $("pt-manual-number").value.trim();
  const group = $("pt-manual-group").value;
  const results = $("pt-manual-results");
  results.replaceChildren();
  if (!draw || !/^\d{6}$/.test(value)) {
    $("pt-manual-error").textContent = draw ? "앞의 0을 포함해 숫자 여섯 자리를 입력하세요." : "추첨 결과를 먼저 확인하세요.";
    return;
  }
  $("pt-manual-error").textContent = "";
  const groups = group === "all" ? [1,2,3,4,5] : [Number(group)];
  const tickets = groups.map(group => ({ group, number: value }));
  results.append(el("p", "hint", "제" + draw.round + "회 직접 입력 대조"), ...scoredCards(resultsFor(tickets, draw)));
};
tabLoaders.check = renderCheck;
$("hero-check").onclick = () => {
  picker.selectedIndex = 0;
  showTab("check");
};

function paint({ latest = false } = {}) {
  const previous = picker.value;
  picker.replaceChildren(...data.draws.slice().reverse().map(d => {
    const opt = el("option", "", roundLabel(d));
    opt.value = d.round;
    return opt;
  }));
  if (!latest && data.draws.some(d => String(d.round) === previous)) picker.value = previous;
  picker.disabled = !data.draws.length;
  renderHero();
  renderDuel();
  renderCheck();
  renderForecast();
  PensionAnalysis.update(data.draws);
  if (document.body.dataset.tab === "backtest") tabLoaders.backtest();
  updateSaved();
}
async function refresh(options = {}) {
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  const expired = data.round && !ready();
  if (expired) {
    $("cart-feedback").hidden = true;
    $("pt-official").replaceChildren();
    renderForecast();
    updateSaved();
  }
  $("pt-refresh").disabled = true;
  $("pt-retry").disabled = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let failed = false;
  try {
    const payload = await api("/api/pension", {cache: "no-store", signal: controller.signal});
    if (!Number.isInteger(payload.round) || !(Date.parse(payload.closes_at) > Date.now())
        || !Array.isArray(payload.draws) || !Array.isArray(payload.picks)
        || !Array.isArray(payload.history) || data.round > payload.round) throw new Error();
    const latest = options.latest || currentDraw()?.round === data.draws.at(-1)?.round;
    if (options.latest || JSON.stringify(payload) !== JSON.stringify(data)) {
      data = payload;
      paint({latest});
    }
    $("pt-notice").hidden = !!data.draws.length;
    $("pt-notice-text").textContent = "추첨 결과를 확인할 수 없습니다. 번호 만들기는 계속 사용할 수 있어요.";
  } catch {
    failed = true;
    if (!ready()) {
      data = {...data, round:null, picks:[]};
      paint();
    }
    $("pt-notice").hidden = false;
    $("pt-notice-text").textContent = "최신 회차를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.";
  } finally {
    clearTimeout(timeout);
    loading = false;
    $("pt-refresh").disabled = false;
    $("pt-retry").disabled = false;
    $("connecting").hidden = true;
    const awaiting = data.draws.at(-1)?.round < data.round - 1;
    const delay = ready() ? Date.parse(data.closes_at) - Date.now() + 150 : 60000;
    timer = setTimeout(refresh, Math.min(delay, failed ? 60000 : awaiting ? 300000 : 3600000));
  }
}
$("pt-refresh").onclick = $("pt-retry").onclick = () => refresh({latest:true});
function resume() {
  if (!ready() || data.draws.at(-1)?.round < data.round - 1) refresh();
  else updateSaved();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) resume(); });
window.addEventListener("pageshow", event => { if (event.persisted) resume(); });
const initialTab = location.hash.slice(1);
showTab(tabButtons.some(b => b.dataset.tab === initialTab) ? initialTab : "generate", {initial:true});
refresh();
