"use strict";

const PensionAnalysis = (() => {
  const styles = ["random", "GPT", "Claude"];
  const labels = ["무작위", "GPT", "Claude"];
  const ranks = ["1등", "2등", "보너스", "3등", "4등", "5등", "6등", "7등", "낙첨"];
  let draws = [];
  let signature;

  const recent = id => draws.slice(-Number($(id).value));
  const range = rows => `제${rows[0].round}~${rows.at(-1).round}회`;

  function table(title, headings, rows, className = "sim-table") {
    const wrap = el("div", "table-wrap");
    const node = el("table", className);
    node.setAttribute("aria-label", title);
    const header = node.createTHead().insertRow();
    for (const name of headings) {
      const cell = el("th", null, name);
      cell.scope = "col";
      header.append(cell);
    }
    const body = node.createTBody();
    for (const [name, ...values] of rows) {
      const row = body.insertRow();
      const cell = el("th", null, name);
      cell.scope = "row";
      row.append(cell);
      const highest = className === "pt-freq" ? Math.max(...values) : null;
      for (const value of values) row.append(el("td", value === highest ? "strong" : "", value));
    }
    wrap.append(node);
    return wrap;
  }

  function renderStats() {
    const rows = recent("pt-window");
    if (!rows.length) return;
    const { positions, groups, repeats } = PensionRules.stats(rows);
    const percent = n => (100 * n / rows.length).toFixed(1) + "%";
    const tiles = el("div", "tiles");
    for (const [name, count, note] of [
      ["집계 회차", rows.length, range(rows)],
      ["반복 숫자 포함", repeats, percent(repeats)],
      ["여섯 숫자 모두 다름", rows.length - repeats, percent(rows.length - repeats)],
    ]) {
      const tile = el("div", "tile");
      tile.append(el("div", "tile-label", name), el("div", "tile-value", fmtInt(count) + "회"),
        el("div", "tile-note", note));
      tiles.append(tile);
    }

    const digits = el("div", "card");
    digits.append(el("h3", "chart-title", "각 자리의 숫자별 출현 횟수"),
      el("p", "hint", "각 칸에서 0~9가 나올 확률은 각각 10%입니다. 각 줄에서 가장 자주 나온 숫자의 횟수를 굵게 표시합니다."),
      table("자리별 본번호 출현 횟수", ["칸", ...positions[0].keys()],
        positions.map((counts, i) => [i + 1, ...counts]), "pt-freq"));

    const groupCard = el("div", "card");
    const chart = el("div", "hbar-chart");
    groups.forEach((count, i) => {
      const row = el("div", "hbar-row");
      const track = el("div", "hbar-track");
      const bar = el("div", "bar");
      bar.style.setProperty("--w", count / Math.max(...groups) * 100 + "%");
      bar.style.setProperty("--c", "var(--accent)");
      track.append(bar);
      row.append(el("span", "hbar-label", `${i + 1}조 ${percent(count)}`), track,
        el("span", "hbar-value", fmtInt(count) + "회"));
      chart.append(row);
    });
    groupCard.append(el("h3", "chart-title", "1등 당첨 조 분포"), chart);
    $("pt-stats").replaceChildren(tiles, digits, groupCard,
      el("p", "hint", "보너스를 제외한 과거 추첨 결과입니다. 출현 빈도가 다음 회차 당첨 확률을 높이지 않습니다."));
  }

  function evaluate(ticket, draw) {
    return { round: draw.round, ticket, ...PensionRules.judge(ticket, draw) };
  }

  function summary(title, names, series) {
    const totals = series.map(results => {
      const counts = Array(ranks.length).fill(0);
      for (const result of results) counts[result.order - 1]++;
      return counts;
    });
    const rows = ranks.map((rank, i) => [rank, ...totals.map(counts => fmtInt(counts[i]))]);
    rows.unshift(["당첨 합계", ...totals.map(counts => fmtInt(series[0].length - counts.at(-1)))]);
    const card = el("div", "card");
    card.append(el("h3", "chart-title", title), table(title, ["결과", ...names], rows),
      el("p", "hint", "한 장당 가장 높은 등위 하나만 집계합니다. 다시 누르면 새 번호로 비교합니다."));
    return card;
  }

  // 가상 구매 1만 장도 한 번에 화면에 올리지 않고, 펼친 표의 현재 쪽만 그린다.
  function detail(title, results) {
    const box = el("details", "card pt-record");
    const content = el("div");
    const controls = el("div", "pt-actions");
    const prev = el("button", "small-btn", "이전");
    const next = el("button", "small-btn", "다음");
    const counter = el("span", "hint");
    prev.type = next.type = "button";
    const size = 20;
    const pages = Math.ceil(results.length / size);
    let page = 0;
    function render() {
      const rows = results.slice(page * size, (page + 1) * size).map(r => [
        r.round, `${r.ticket.group}조 ${r.ticket.number}`, r.matched + "자리", r.rank,
      ]);
      content.replaceChildren(table(title, ["회차", "조와 번호", "끝 일치", "결과"], rows));
      prev.disabled = page === 0;
      next.disabled = page === pages - 1;
      counter.textContent = `${page + 1} / ${pages}쪽`;
    }
    prev.onclick = () => { page--; render(); };
    next.onclick = () => { page++; render(); };
    box.ontoggle = () => { if (box.open && !content.firstChild) render(); };
    box.append(el("summary", null, title), content);
    if (pages > 1) {
      controls.append(prev, counter, next);
      box.append(controls);
    }
    return box;
  }

  function backtest() {
    const rows = recent("pt-back-window");
    if (!rows.length) return;
    const series = styles.map(style => rows.map(draw => evaluate(PensionRules.draw({ style })[0], draw)).reverse());
    $("pt-back-results").replaceChildren(
      summary(`${range(rows)} · 방식별 ${fmtInt(rows.length)}장`, labels, series),
      ...series.map((results, i) => detail(labels[i] + " 방식 회차별 결과", results)));
  }

  function simulate() {
    const draw = draws.find(item => item.round === Number($("pt-sim-round").value));
    const count = Number($("pt-sim-count").value);
    if (!draw || !Number.isInteger(count) || count < 1 || count > 10000) return;
    // 500만 장 중 일부만 Fisher–Yates로 섞고 바뀐 인덱스만 저장한다.
    const swaps = new Map();
    const results = [];
    for (let i = 0; i < count; i++) {
      const j = i + Math.floor(Math.random() * (5000000 - i));
      const value = swaps.get(j) ?? j;
      swaps.set(j, swaps.get(i) ?? i);
      const group = 1 + Math.floor(value / 1000000);
      const number = String(value % 1000000).padStart(6, "0");
      results.push(evaluate({ group, number }, draw));
    }
    results.sort((a, b) => a.order - b.order);
    $("pt-sim-results").replaceChildren(
      summary(`제${draw.round}회 가상 구매 · ${fmtInt(count)}장`, ["장수"], [results]),
      detail("전체 번호 보기 · 높은 등위순", results));
  }

  function update(items = []) {
    const key = JSON.stringify(items.map(d => [d.round, d.draw_date, d.group, d.number, d.bonus]));
    if (signature === key) return;
    signature = key;
    const picker = $("pt-sim-round");
    const selected = Number(picker.value);
    const latest = draws.at(-1)?.round;
    draws = items;
    picker.replaceChildren(...draws.slice().reverse().map(d => {
      const option = el("option", null, `제${d.round}회 · ${d.draw_date}`);
      option.value = d.round;
      return option;
    }));
    if (selected !== latest && draws.some(d => d.round === selected)) picker.value = selected;
    for (const id of ["pt-window", "pt-back-window", "pt-back-run", "pt-sim-round", "pt-sim-count", "pt-sim-run"]) {
      $(id).disabled = draws.length === 0;
    }
    for (const id of ["pt-stats", "pt-back-results", "pt-sim-results"]) {
      $(id).replaceChildren();
      if (!draws.length) $(id).append(el("p", "hint", "추첨 결과가 있어야 이용할 수 있습니다."));
    }
    renderStats();
  }

  $("pt-window").onchange = renderStats;
  $("pt-back-window").onchange = () => $("pt-back-results").replaceChildren();
  $("pt-back-run").onclick = backtest;
  $("pt-sim-round").onchange = $("pt-sim-count").onchange = () => $("pt-sim-results").replaceChildren();
  $("pt-sim-run").onclick = simulate;
  update();
  return { update };
})();
