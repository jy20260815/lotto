"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { draw } = require("../lotto/static/personal.js");

function validate(style, numbers, pin = null) {
  assert.equal(numbers.length, 6);
  assert.ok(numbers.every((n, i) => Number.isInteger(n) && n > 0 && n <= 45 && (!i || numbers[i - 1] < n)));
  if (pin !== null) assert.ok(numbers.includes(pin));
  if (style === "Claude") {
    assert.ok(numbers.slice(1).every((n, i) => n - numbers[i] >= 3 && (n - numbers[i]) % 2 === 1));
  } else {
    assert.equal(new Set(numbers.map(n => Math.floor(n / 10))).size, 5);
    assert.equal(new Set(numbers.map(n => n % 10)).size, 6);
  }
}

test("두 스타일 모두 고정수 1~45와 경계 난수를 지원한다", () => {
  for (const style of ["GPT", "Claude"]) {
    for (let n = 0; n <= 45; n++) {
      const pin = n || null;
      for (const value of [0, .2, .4, .5, .6, .8, .999999]) {
        validate(style, draw(style, pin, [], () => value), pin);
      }
    }
  }
});

test("고정수 없는 홀짝 리듬의 77,520개 조합이 모두 유효하고 서로 다르다", () => {
  const all = new Set();
  function visit(choices, start) {
    if (choices.length === 6) {
      // 부분 셔플에서 오름차순으로 각 인덱스를 선택하는 난수열이다.
      const fractions = choices.map((n, i) => (n - i + .5) / (20 - i));
      for (const first of [.25, .75]) {
        const random = [first, ...fractions];
        const result = draw("Claude", null, [], () => random.shift());
        validate("Claude", result);
        all.add(result.join(","));
      }
      return;
    }
    for (let n = start; n <= 14 + choices.length; n++) visit([...choices, n], n + 1);
  }
  visit([], 0);
  assert.equal(all.size, 77520);
  assert.ok(all.has("1,4,7,10,13,16") && all.has("30,33,36,39,42,45"));
});

test("공식 번호와 최근 조합을 건너뛰고 기존 번호를 바꾸지 않는다", () => {
  for (const style of ["Claude", "GPT"]) {
    const first = Object.freeze(draw(style, null, [], () => 0));
    const second = Object.freeze(draw(style, null, [], () => .5));
    const excluded = Object.freeze([first, second]);
    let calls = 0;
    const result = draw(style, null, excluded, () => [0, .5, .9][Math.floor(calls++ / 7)]);
    validate(style, result);
    assert.notDeepEqual(result, first);
    assert.notDeepEqual(result, second);
    assert.throws(() => draw(style, null, excluded, () => 0));
  }
});

test("범위를 벗어난 값과 잘못된 스타일을 거절한다", () => {
  for (const value of [-1, 0, 46, 1.5, true, "3", NaN]) {
    assert.throws(() => draw("GPT", value), RangeError);
  }
  assert.throws(() => draw("random"));
});
