"use strict";

const PensionAnalysis = (() => {
  const styles = ["random", "GPT", "Claude"];
  const labels = ["무작위", "GPT", "Claude"];
  const ranks = ["1등", "2등", "보너스", "3등", "4등", "5등", "6등", "7등", "낙첨"];
  let draws = [];
  let signature, reportSpan, reportSeries;
  let reportRequest = 0;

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
      const cell = el("th");
      cell.scope = "row";
      cell.append(name);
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
  function detail(title, results, compare = false) {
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
        r.round, `${r.ticket.group}조 ${r.ticket.number}`,
        compare ? (r.bonus ? "보너스 " + r.draw.bonus : r.draw.group + "조 " + r.draw.number)
          : r.matched + "자리", r.rank,
      ]);
      const headings = compare ? ["회차", "예측", "당첨번호", "결과"] : ["회차", "조와 번호", "끝 일치", "결과"];
      content.replaceChildren(table(title, headings, rows));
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

  // 표에서 방식을 바꿀 때는 대조를 반복하거나 키보드 포커스를 옮기지 않는다.
  async function report(selected) {
    const request = ++reportRequest;
    const span = Number($("pt-report-span").value);
    const box = $("pt-report");
    const info = $("pt-breakdown");
    info.replaceChildren();
    if (draws.length <= span) {
      box.replaceChildren(el("p", "hint", "각 회차를 대조하려면 최소 " + (span + 1) + "회 자료가 필요합니다."));
      return;
    }
    if (span !== reportSpan) {
      reportSpan = null;
      box.replaceChildren(el("p", "hint", "각 추첨 직전 " + span + "회로 과거 성적을 계산하고 있어요."));
      const series = Object.fromEntries(PensionForecast.methods.map(m => [m.id, []]));
      try {
        let start = performance.now();
        for (const { draw, picks } of PensionForecast.walkForward(draws, span)) {
          for (const pick of picks) {
            const ticket = { group: pick.group, number: pick.number };
            series[pick.id].push({ draw, ...evaluate(ticket, draw) });
          }
          // 긴 이력은 나눠서 계산하고, 기간이나 데이터가 바뀌면 이전 계산은 버린다.
          if (performance.now() - start > 12) {
            await new Promise(resolve => setTimeout(resolve, 0));
            if (request !== reportRequest) return;
            start = performance.now();
          }
        }
      } catch {
        box.replaceChildren(el("p", "hint", "연속된 추첨 자료를 확인할 수 없습니다."));
        return;
      }
      reportSeries = series;
      reportSpan = span;
      const n = draws.length - span;
      const rows = PensionForecast.methods.map(method => {
        const scores = reportSeries[method.id];
        const won = scores.filter(r => r.order < 9).length;
        const best = scores.reduce((v, r) => Math.min(v, r.order), 9);
        const btn = el("button", "pt-report-method", method.label);
        btn.type = "button";
        btn.dataset.method = method.id;
        btn.setAttribute("aria-controls", "pt-breakdown");
        return [btn, won + "회", (100 * won / n).toFixed(2) + "%", best === 9 ? "—" : ranks[best - 1]];
      });
      const counts = table("통계 예측의 과거 성적", ["방식", "당첨", "당첨 비율", "최고"], rows);
      // 500만 장 중 끝 한 자리 일치 50만 장과, 끝자리가 다를 때만 보너스 5장을 더한다.
      const expected = draws.slice(span).reduce((sum, d) =>
        sum + (d.number[5] === d.bonus[5] ? .1 : .100001), 0);
      box.replaceChildren(el("strong", "", range(draws.slice(span)) + " · 방식별 " + fmtInt(n) + "장"),
        el("p", "hint", "무작위로 한 장씩 뽑았을 때 기대되는 당첨은 약 " + expected.toFixed(1) + "회예요. 방식 이름을 눌러 등수별 기록을 확인하세요."), counts);
    }
    for (const btn of box.querySelectorAll("button[data-method]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.method === selected));
    }
    const method = PensionForecast.methods.find(m => m.id === selected);
    const scores = reportSeries[selected];
    const breakdown = ranks.slice(0, -1).map(rank => {
      const count = scores.filter(r => r.rank === rank).length;
      return count ? rank + " " + count + "회" : "";
    }).filter(Boolean);
    info.append(el("strong", "", method.label + " · " + (breakdown.join(" · ") || "당첨 없음")),
      el("p", "hint", method.description), detail(method.label + " 회차별 대조", scores, true));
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
    reportRequest++;
    reportSpan = reportSeries = null;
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
  return { update, report };
})();
