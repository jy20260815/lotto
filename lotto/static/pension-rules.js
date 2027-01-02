"use strict";

const PensionRules = (() => {
  const GROUPS = [1, 2, 3, 4, 5];
  const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const RANKS = ["1등", "2등", "보너스", "3등", "4등", "5등", "6등", "7등", "낙첨"];
  const sixDigits = value => typeof value === "string" && /^[0-9]{6}$/.test(value);
  const valid = ticket => GROUPS.includes(ticket?.group) && sixDigits(ticket.number);

  function judge(ticket, draw) {
    if (!valid(ticket) || !valid(draw) || !sixDigits(draw.bonus)) {
      throw new RangeError("조와 여섯 자리 번호, 보너스 번호를 확인하세요.");
    }
    let matched = 0;
    while (matched < 6 && ticket.number[5 - matched] === draw.number[5 - matched]) matched++;
    const bonus = ticket.number === draw.bonus;
    let order = 9 - matched;
    if (matched === 6) order = ticket.group === draw.group ? 1 : 2;
    else if (bonus) order = 3;
    return { rank: RANKS[order - 1], matched, bonus, order };
  }

  function draw({ style = "random", group = 0, mask = "??????", count = 1, exclude = [] } = {}, random = Math.random) {
    if (!["random", "GPT", "Claude"].includes(style)) throw new RangeError("뽑기 방식을 확인하세요.");
    if (group !== 0 && group !== "all" && !GROUPS.includes(group)) {
      throw new RangeError("자동, 1~5조 또는 모든 조를 선택하세요.");
    }
    if (typeof mask !== "string" || !/^[0-9?]{6}$/.test(mask)) {
      throw new RangeError("번호 여섯 자리에 숫자 또는 ?를 입력하세요.");
    }
    if (!Number.isInteger(count) || count < 1 || count > 10) throw new RangeError("생성 개수는 1~10개로 선택하세요.");
    if (!Array.isArray(exclude) || !exclude.every(valid)) throw new RangeError("제외할 번호를 확인하세요.");

    // 첫 칸은 조, 뒤 여섯 칸은 번호다. 모든 조 세트는 가상의 0조 한 장으로 센다.
    const all = group === "all";
    const groups = group === 0 ? GROUPS : [all ? 0 : group];
    const choices = [groups, ...Array.from(mask, ch => ch === "?" ? DIGITS : [Number(ch)])];
    const target = style === "Claude" ? 3 : 0;
    function change(i, digit) {
      if (i === 0 || style === "random") return 0;
      if (style === "Claude") return digit % 2;
      return i <= 3 ? digit : -digit;
    }

    // 같은 위치와 누적값이면 남은 경우의 수가 같다. 500만 장을 나열하지 않는다.
    const memo = choices.map(() => new Map());
    function ways(i, value) {
      if (i === choices.length) return Number(value === target);
      if (!memo[i].has(value)) {
        let n = 0;
        for (const digit of choices[i]) n += ways(i + 1, value + change(i, digit));
        memo[i].set(value, n);
      }
      return memo[i].get(value);
    }

    // 제외한 번호와 이미 뽑은 번호를 접두사별로 한 번씩만 집계한다.
    const taken = new Map();
    let available = ways(0, 0);
    function reserve(key) {
      if (taken.has(key)) return;
      for (let end = 1; end <= key.length; end++) {
        const prefix = key.slice(0, end);
        taken.set(prefix, (taken.get(prefix) || 0) + 1);
      }
      available--;
    }
    for (const ticket of exclude) {
      const digits = [all ? 0 : ticket.group, ...Array.from(ticket.number, Number)];
      if (digits.every((digit, i) => choices[i].includes(digit)) &&
          digits.reduce((value, digit, i) => value + change(i, digit), 0) === target) {
        reserve(digits.join(""));
      }
    }
    if (available < count) {
      throw new RangeError("조건에 맞는 조합이 부족합니다. 고정한 자리를 줄이거나 생성 개수를 낮춰 주세요.");
    }

    // 남은 조합 중 임의 순번을 정하고, 각 자리별로 그 순번이 속하는 구간을 찾는다.
    const tickets = [];
    for (let n = 0; n < count; n++) {
      let index = Math.floor(random() * available);
      if (!(index >= 0 && index < available)) throw new RangeError("다시 뽑아 주세요.");
      let key = "", value = 0;
      for (let i = 0; i < choices.length; i++) {
        for (const digit of choices[i]) {
          const next = value + change(i, digit);
          const size = ways(i + 1, next) - (taken.get(key + digit) || 0);
          if (index < size) {
            key += digit;
            value = next;
            break;
          }
          index -= size;
        }
      }
      reserve(key);
      for (const g of all ? GROUPS : [Number(key[0])]) tickets.push({ group: g, number: key.slice(1) });
    }
    return tickets;
  }

  function stats(draws) {
    const positions = Array.from({ length: 6 }, () => Array(10).fill(0));
    const groups = Array(5).fill(0);
    let repeats = 0;
    for (const draw of draws) {
      if (!valid(draw)) throw new RangeError("통계에 사용할 당첨번호를 확인하세요.");
      groups[draw.group - 1]++;
      for (let i = 0; i < 6; i++) positions[i][Number(draw.number[i])]++;
      if (new Set(draw.number).size < 6) repeats++;
    }
    return { positions, groups, repeats };
  }

  return { valid, judge, draw, stats };
})();

if (typeof module !== "undefined") module.exports = PensionRules;
