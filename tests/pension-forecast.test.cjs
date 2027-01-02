"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { methods, predict, walkForward } = require("../lotto/static/pension-forecast.js");
const { valid, judge } = require("../lotto/static/pension-rules.js");

// 매주 데이터가 추가되어도 같은 회차와 직전 기록만 사용한다.
const history = require("../data/pension_draws.json").filter(row => row.round <= 348);
const ids = ["mix", "hot", "cold", "trend", "gap", "repeat", "tail"];
const frozenRows = rows => Object.freeze(rows.map(row => Object.freeze({ ...row })));

function checkPredictions(picks) {
  assert.deepEqual(picks.map(pick => pick.id), ids);
  for (const pick of picks) {
    assert.ok(valid(pick), pick.id);
    assert.equal(typeof pick.reason, "string");
    assert.ok(pick.reason.trim(), pick.id);
  }
}

test("일곱 방식의 순서와 화면에 표시할 이름·설명을 제공한다", () => {
  assert.deepEqual(methods.map(method => method.id), ids);
  for (const { label, description } of methods) {
    assert.equal(typeof label, "string");
    assert.equal(typeof description, "string");
    assert.ok(label.trim() && description.trim());
  }
});

for (const size of [20, 50, 100]) {
  test(`직전 ${size}회의 입력을 변경하지 않고 보너스와 무관한 동일한 결과를 낸다`, () => {
    const rows = history.slice(-size);
    const before = structuredClone(rows);
    const first = predict(rows);
    checkPredictions(first);
    assert.deepEqual(rows, before);
    assert.deepEqual(predict(frozenRows(before)), first);
    const otherBonus = before.map(row => ({
      ...row, bonus: row.number === "000000" ? "999999" : "000000",
    }));
    assert.deepEqual(predict(frozenRows(otherBonus)), first);
  });
}

test("최다 출현은 조와 각 칸을 따로 세고 동률에서는 작은 값을 선택한다", () => {
  const rows = history.slice(0, 20).map((row, i) => ({
    ...row, group: i < 10 ? 5 : 3, number: i < 10 ? "912345" : "087654",
  }));
  const hot = predict(rows).find(pick => pick.id === "hot");
  assert.equal(hot.group, 3);
  assert.equal(hot.number, "012344");
});

test("최소 출현은 한 번도 등장하지 않은 조와 자리별 숫자도 후보에 포함한다", () => {
  const missing = "019237";
  const rows = history.slice(0, 20).map((row, i) => ({
    ...row,
    group: [1, 2, 4, 5][i % 4],
    number: Array.from(missing, digit => (Number(digit) + 1 + i % 9) % 10).join(""),
  }));
  const cold = predict(rows).find(pick => pick.id === "cold");
  assert.equal(cold.group, 3);
  assert.equal(cold.number, missing);
});

test("입력 범위, 회차 순서, 조와 여섯 자리 문자열이 잘못되면 예측을 중단한다", () => {
  const base = history.slice(0, 20);
  for (const rows of [null, {}, [], base.slice(1), history.slice(0, 21), history.slice(0, 101),
    base.slice().reverse(), [...base.slice(0, 19), history[20]]]) {
    assert.throws(() => predict(rows));
  }
  for (const patch of [
    { round: 9 }, { round: "10" }, { round: 10.5 },
    { group: 0 }, { group: 6 }, { group: 1.5 }, { group: "4" },
    { number: 123456 }, { number: "12345" }, { number: "1234567" },
    { number: "12345 " }, { number: "１２３４５６" },
  ]) {
    const rows = base.map((row, i) => i === 9 ? { ...row, ...patch } : row);
    assert.throws(() => predict(rows), JSON.stringify(patch));
  }
});

test("329~348회 기준 최다 출현 조합은 4조 158112다", () => {
  const hot = predict(history.slice(-20)).find(pick => pick.id === "hot");
  assert.equal(hot.group, 4);
  assert.equal(hot.number, "158112");
  assert.deepEqual(hot.evidence, ["8번", "4번", "5번", "5번", "5번", "4번", "5번"]);
});

test("종합은 나머지 여섯 방식의 조와 각 자리에 대한 득표수를 보여 준다", () => {
  const cells = t => [t.group, ...t.number];
  for (const size of [20, 50, 100]) {
    const [mix, ...others] = predict(history.slice(-size));
    cells(mix).forEach((value, i) => {
      const counts = new Map();
      for (const other of others) {
        const v = cells(other)[i];
        counts.set(v, (counts.get(v) || 0) + 1);
      }
      const max = Math.max(...counts.values());
      assert.equal(counts.get(value), max);
      assert.equal(mix.evidence[i], max + "표");
    });
  }
});

test("추첨할 회차와 이후 당첨번호가 달라져도 그 회차의 예측은 동일하다", () => {
  const changed = history.map(d => d.round < 347 ? d : { ...d, group: 1, number: "000000", bonus: "000001" });
  for (const span of [20, 50, 100]) {
    const expected = predict(history.slice(346 - span, 346));
    const [, prior] = walkForward(frozenRows(changed), span);
    assert.equal(prior.draw.round, 347);
    assert.deepEqual(prior.picks, expected);
  }
  assert.deepEqual([...walkForward(history.slice(0, 20), 20)], []);
  assert.throws(() => [...walkForward(history, 19)], RangeError);
  assert.throws(() => [...walkForward([...history.slice(0, 20), history[21]], 20)], RangeError);
});

test("방식별 동점과 자리 짝 규칙, 0으로 시작하는 끝자리 예측을 유지한다", () => {
  const expected = [
    ["4:119102", "4:158112", "1:813408", "2:114126", "3:242000", "4:191191", "3:919782"],
    ["4:191628", "4:631319", "1:873678", "3:198112", "3:847608", "4:331221", "2:194927"],
    ["4:311224", "3:634283", "1:373474", "4:321314", "3:843608", "4:661221", "2:015227"],
  ];
  [20, 50, 100].forEach((size, i) => {
    const picks = predict(history.slice(-size));
    assert.deepEqual(picks.map(t => t.group + ":" + t.number), expected[i]);
  });
});

test("21~348회 매 회차 직전 20회로 구한 최다 출현 조합의 실제 대조 결과를 재현한다", () => {
  assert.equal(history.length, 348);
  const counts = Array(7).fill(0);
  let bonuses = 0;
  let latest = 348;
  for (const { draw, picks: predictions } of walkForward(history, 20)) {
    assert.equal(draw.round, latest--);
    checkPredictions(predictions);
    const hot = predictions.find(pick => pick.id === "hot");
    const result = judge(hot, draw);
    counts[result.matched]++;
    if (result.bonus) bonuses++;
  }
  assert.equal(latest, 20);
  assert.deepEqual(counts, [301, 25, 2, 0, 0, 0, 0]);
  assert.equal(bonuses, 0);
});
