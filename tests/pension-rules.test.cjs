"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { valid, judge, draw, stats } = require("../lotto/static/pension-rules.js");

const ticket = (group, number) => ({ group, number });
const result = { round: 1, draw_date: "2020-05-07", group: 4, number: "012345", bonus: "992345" };
const lowest = () => 0;
const highest = () => 1 - Number.EPSILON;

test("앞자리 0과 반복 숫자는 유지하고 조 번호, 자릿수, ASCII 숫자를 구분한다", () => {
  for (const t of [ticket(1, "000000"), ticket(2, "010101"), ticket(5, "999999")]) {
    assert.equal(valid(t), true);
  }
  for (const t of [undefined, null, {}, 0, ticket(0, "012345"), ticket(6, "012345"),
    ticket("1", "123456"), ticket(1, "00000"), ticket(2, 123456), ticket(3, "1234567"),
    ticket(4, "01234 "), ticket(4, "１２３４５６"), ticket(5, "012345\n")]) {
    assert.equal(valid(t), false);
    assert.throws(() => judge(t, result), RangeError);
  }
  assert.throws(() => judge(ticket(1, "012345"), { ...result, bonus: "12345" }), RangeError);
});

test("본번호 오른쪽부터 연속 일치한 자리수, 조, 보너스로 모든 등위를 판정한다", () => {
  for (const [group, number, rank, matched, order] of [
    [4, "012345", "1등", 6, 1], [5, "012345", "2등", 6, 2],
    [1, "992345", "보너스", 4, 3], [4, "992345", "보너스", 4, 3],
    [4, "912345", "3등", 5, 4], [4, "092345", "4등", 4, 5],
    [3, "019345", "5등", 3, 6], [5, "012945", "6등", 2, 7],
    [4, "012395", "7등", 1, 8], [4, "012349", "낙첨", 0, 9],
  ]) {
    assert.deepEqual(judge(ticket(group, number), result), { rank, matched, bonus: rank === "보너스", order });
  }
  const bonus = "000000";
  assert.deepEqual(judge(ticket(2, bonus), { ...result, bonus }), { rank: "보너스", matched: 0, bonus: true, order: 3 });
});

test("자동 조와 고정 조 모두 난수가 같아도 중복 없이 생성한다", () => {
  assert.deepEqual(draw({}, lowest), [ticket(1, "000000")]);
  assert.deepEqual(draw({}, highest), [ticket(5, "999999")]);
  assert.deepEqual(draw({ mask: "012345", count: 5 }, lowest), [1, 2, 3, 4, 5].map(g => ticket(g, "012345")));
  const exclude = Object.freeze([ticket(1, "012345"), ticket(1, "012345"), ticket(4, "111111")]);
  assert.deepEqual(draw({ mask: "012345", count: 4, exclude }, highest), [5, 4, 3, 2].map(g => ticket(g, "012345")));
  assert.throws(() => draw({ group: 1, mask: "012345", exclude }), /부족/);
  assert.throws(() => draw({ mask: "012345", count: 5, exclude }), /부족/);
});

test("모든 조에서 한 조가 제외되면 그 번호 전체를 생략하고 세트별로 1~5조를 돌려준다", () => {
  const opts = { group: "all", mask: "01234?", count: 9, exclude: [ticket(5, "012340"), ticket(3, "012340")] };
  const list = draw(opts, lowest);
  assert.equal(list.length, 45);
  list.forEach((t, i) => assert.deepEqual(t, ticket(i % 5 + 1, "01234" + (Math.floor(i / 5) + 1))));
  const enough = { ...opts, count: 10, exclude: [] };
  assert.equal(draw(enough, highest).length, 50);
  assert.throws(() => draw({ ...opts, count: 10 }, () => assert.fail("생성 전 검사 필요")), /부족/);
});

test("각 스타일이 마스크를 지키고 가능한 조합을 한 번씩만 뽑는다", () => {
  for (const style of ["random", "Claude", "GPT"]) {
    for (const random of [lowest, () => .49, highest]) {
      let calls = 0;
      const list = draw({ style, mask: "??0?31", group: 3, count: 10 }, () => { calls++; return random(); });
      assert.equal(calls, 10);
      assert.equal(new Set(list.map(t => t.number)).size, 10);
      for (const t of list) {
        assert.ok(valid(t) && t.group === 3 && /^..0.31$/.test(t.number));
        const [a, b, c, d, e, f] = Array.from(t.number, Number);
        if (style === "GPT") assert.equal(a + b + c, d + e + f);
        if (style === "Claude") assert.equal([a, b, c, d, e, f].filter(n => n % 2).length, 3);
      }
    }
  }
});

test("제약과 제외를 적용한 후보가 한 장뿐일 때도 재시도 없이 찾는다", () => {
  const gpt = { style: "GPT", group: 3, mask: "00000?" };
  assert.deepEqual(draw(gpt, highest), [ticket(3, "000000")]);
  assert.throws(() => draw({ ...gpt, mask: "99900?" }), /부족/);
  const claude = { style: "Claude", group: 1, mask: "12340?" };
  const exclude = [1, 3, 7, 9, 4].map(d => ticket(1, "12340" + d));
  assert.deepEqual(draw({ ...claude, exclude }, lowest), [ticket(1, "123405")]);
  assert.throws(() => draw({ ...claude, mask: "1111??" }), /부족/);
  assert.throws(() => draw({ ...claude, exclude, count: 2 }), /부족/);
});

test("선택한 번호의 순번은 실제로 가능한 번호의 사전순과 일치한다", () => {
  for (const style of ["random", "Claude", "GPT"]) {
    const mask = "4?230?";
    const allowed = [];
    for (let a = 0; a < 10; a++) {
      for (let b = 0; b < 10; b++) {
        if (style === "GPT" && 4 + a + 2 !== 3 + b) continue;
        if (style === "Claude" && a % 2 + b % 2 + 1 !== 3) continue;
        allowed.push(ticket(1, "4" + a + "230" + b));
      }
    }
    assert.ok(allowed.length > 3);
    const exclude = allowed.slice(1, 3);
    allowed.splice(1, 2);
    allowed.forEach((t, i) => {
      const generated = draw({ style, group: 1, mask, exclude }, () => (i + .5) / allowed.length);
      assert.deepEqual(generated, [t]);
    });
  }
});

test("잘못된 조건을 자동으로 완화하지 않는다", () => {
  for (const options of [{ style: "other" }, { group: "5" }, { group: -1 }, { group: 6 },
    { count: 0 }, { count: 11 }, { count: 1.5 }, { mask: "12345" }, { mask: "12345*" },
    { exclude: [ticket(1, "1234")] }]) {
    assert.throws(() => draw(options), RangeError);
  }
});

test("보너스는 빼고 본번호의 자리별 빈도와 조, 숫자가 반복된 회차를 센다", () => {
  const rows = [result, ticket(5, "111111"), ticket(1, "001234"), ticket(1, "901234")];
  const summary = stats(rows);
  assert.deepEqual(summary.groups, [2, 0, 0, 1, 1]);
  assert.equal(summary.repeats, 2);
  assert.equal(summary.positions.length, 6);
  summary.positions.forEach((freq, i) => {
    assert.equal(freq.length, 10);
    freq.forEach((count, d) => assert.equal(count, rows.filter(t => t.number[i] === String(d)).length));
  });
  assert.equal(stats([]).repeats, 0);
});
