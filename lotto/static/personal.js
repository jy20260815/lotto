"use strict";

// 개인용 추첨은 이 브라우저 안에서만 처리한다. 공식 대결 데이터와는 별개다.
const PersonalPicks = (() => {
  const range = (start, stop) => Array.from({ length: stop - start }, (_, i) => start + i);
  const asc = (a, b) => a - b;
  const choose = (items, random) => items[Math.floor(random() * items.length)];

  // 화면의 공 색상과 같은 구간이다. 40번대부터 뽑으면 끝자리 후보가 항상 남는다.
  function fiveColors(pin, random) {
    const result = pin === null ? [] : [pin];
    const bands = [0, 1, 2, 3, 4, Math.floor(random() * 5)];
    if (pin !== null) bands.splice(bands.indexOf(Math.floor(pin / 10)), 1);
    bands.sort((a, b) => b - a);
    for (const band of bands) {
      const pool = range(Math.max(1, band * 10), Math.min(46, band * 10 + 10));
      result.push(choose(pool.filter(n => !result.some(x => x % 10 === n % 10)), random));
    }
    return result.sort(asc);
  }

  function sample(pool, count, random) {
    for (let i = 0; i < count; i++) {
      const j = i + Math.floor(random() * (pool.length - i));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, count).sort(asc);
  }

  // 오름차순인 여섯 c에 2*c + (i+1) + 시작값을 적용하면 간격은 항상 3 이상의 홀수다.
  function rhythm(pin, random) {
    let shift, values;
    if (pin === null) {
      shift = Math.floor(random() * 2);
      values = sample(range(0, 20), 6, random);
    } else {
      // 고정수 양쪽에 나머지 번호가 들어갈 수 있는 자리만 고른다.
      const slots = range(0, 6).filter(i => 1 + 3 * i <= pin && pin <= 45 - 3 * (5 - i));
      const slot = choose(slots, random);
      shift = (pin - slot - 1) % 2;
      const center = (pin - slot - 1 - shift) / 2;
      values = [
        ...sample(range(0, center), slot, random),
        center,
        ...sample(range(center + 1, 20), 5 - slot, random),
      ];
    }
    return values.map((c, i) => 2 * c + i + 1 + shift);
  }

  function draw(style, pin = null, excluded = [], random = Math.random) {
    if (pin !== null && (!Number.isInteger(pin) || pin < 1 || pin > 45)) {
      throw new RangeError("1부터 45까지의 정수 하나를 입력하세요.");
    }
    const generate = style === "GPT" ? fiveColors : style === "Claude" ? rhythm : null;
    if (!generate) throw new Error("스타일을 선택하세요.");
    const seen = new Set(excluded.map(numbers => numbers.join(",")));
    for (let i = 0; i < 32; i++) {
      const numbers = generate(pin, random);
      if (!seen.has(numbers.join(","))) return numbers;
    }
    throw new Error("새로운 조합을 뽑지 못했습니다. 한 번 더 눌러 주세요.");
  }
  return { draw };
})();

if (typeof module !== "undefined") module.exports = PersonalPicks;
