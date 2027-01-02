"use strict";

// 지난 당첨번호를 정해진 기준으로 세어 방식마다 한 장을 고른다. 기준이 같으면 결과도 항상 같다.
// 추첨은 회차마다 독립이므로 어떤 방식도 당첨 확률을 바꾸지 않는다.
const PensionForecast = (() => {
  const SIZES = [20, 50, 100];
  const GROUPS = [1, 2, 3, 4, 5];
  const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  // 0번 칸은 조, 1~6번 칸은 번호 여섯 자리다.
  const CHOICES = [GROUPS, ...Array(6).fill(DIGITS)];
  const TAILS = DIGITS.flatMap(a => DIGITS.map(b => [a, b]));
  const PAIRS = [1, 2, 3, 4, 5].flatMap(i => [2, 3, 4, 5, 6].filter(j => j > i).map(j => [i, j]));

  const methods = Object.freeze([
    { id: "mix", label: "종합", description: "다른 여섯 방식이 자리마다 한 표씩 내고, 가장 많은 표를 받은 숫자를 골라요. 표가 같으면 더 최근에 나온 숫자예요." },
    { id: "hot", label: "고빈도", description: "조와 자리마다 가장 많이 나온 숫자를 골라요. 횟수가 같으면 작은 수예요." },
    { id: "cold", label: "저빈도", description: "조와 자리마다 가장 적게 나온 숫자를 골라요. 안 나온 숫자도 포함하고, 횟수가 같으면 작은 수예요." },
    { id: "trend", label: "최근 흐름", description: "기간을 절반으로 나눠, 앞 절반보다 최근 절반에 가장 많이 늘어난 숫자를 골라요." },
    { id: "gap", label: "미출현", description: "기간 안에 나온 적 있는 숫자 가운데, 마지막으로 나온 지 가장 오래된 숫자를 골라요." },
    { id: "repeat", label: "반복수", description: "한 번호 안에서 숫자가 자주 같았던 두 자리부터 짝지어, 가장 많이 겹친 숫자로 세 쌍을 만들어요." },
    { id: "tail", label: "끝자리", description: "가장 많이 나온 끝 두 자리에서 시작해, 바로 앞에 자주 붙은 숫자를 한 칸씩 이어요." },
  ].map(method => Object.freeze(method)));

  function read(rows) {
    if (!Array.isArray(rows) || !SIZES.includes(rows.length)) {
      throw new RangeError("직전 20회, 50회, 100회 중 한 묶음이 필요합니다.");
    }
    return Array.from(rows, (row, t) => {
      if (!Number.isSafeInteger(row?.round) || row.round < 1 || row.round !== rows[0].round + t) {
        throw new RangeError("회차는 오래된 순서로 빠짐없이 이어져야 합니다.");
      }
      if (!GROUPS.includes(row.group) || typeof row.number !== "string" || !/^[0-9]{6}$/.test(row.number)) {
        throw new RangeError(`제${row.round}회의 조와 여섯 자리 번호를 확인하세요.`);
      }
      return [row.group, ...Array.from(row.number, Number)];
    });
  }

  // 항목별로 나온 횟수(count)와 마지막으로 나온 순번(last)을 한 번에 센다.
  function tally(table, keysOf) {
    const seen = new Map();
    table.forEach((row, t) => {
      for (const parts of keysOf(row, t)) {
        const key = parts.join();
        const item = seen.get(key) || { count: 0, last: -1 };
        item.count++;
        item.last = t;
        seen.set(key, item);
      }
    });
    return (...parts) => seen.get(parts.join()) || { count: 0, last: -1 };
  }

  // 앞 기준부터 큰 쪽을 고르고, 모든 기준이 같으면 목록에서 앞선 것(작은 수)을 남긴다.
  function best(options, ...scores) {
    return options.reduce((top, option) => {
      for (const score of scores) {
        const diff = score(option) - score(top);
        if (diff) return diff > 0 ? option : top;
      }
      return top;
    });
  }

  function predict(rows) {
    const table = read(rows);
    const size = table.length, half = size / 2;
    const byCell = row => row.map((value, c) => [c, value]);
    const cells = tally(table, byCell);
    const recent = tally(table.slice(half), byCell);
    const each = rule => CHOICES.map((options, c) => rule(options, c));
    // 아래 방식들은 횟수가 같으면 더 최근에 나온 쪽을 고른다.
    const most = (options, find, ...ties) => best(options, x => find(x).count, x => find(x).last, ...ties);

    const hot = each((options, c) => best(options, v => cells(c, v).count));
    const cold = each((options, c) => best(options, v => -cells(c, v).count));
    const times = (c, v) => `${cells(c, v).count}번`;

    const growth = (c, v) => 2 * recent(c, v).count - cells(c, v).count;
    const trend = each((options, c) => best(options, v => growth(c, v), v => cells(c, v).last));
    const change = (c, v) => `${cells(c, v).count - recent(c, v).count}→${recent(c, v).count}`;

    // 한 번도 안 나온 숫자까지 넣으면 저빈도와 거의 같아지므로 나온 적 있는 숫자만 비교한다.
    const gap = each((options, c) => best(options.filter(v => cells(c, v).count), v => -cells(c, v).last));
    const rest = (c, v) => `${size - 1 - cells(c, v).last}회`;

    // 자리 짝은 숫자를 가리지 않고 겹친 횟수로 먼저 정한다. 숫자까지 나눠 세면 20회에서는 대부분 1번뿐이다.
    const overlaps = tally(table, row => PAIRS.filter(([i, j]) => row[i] === row[j]));
    const doubles = tally(table, row => PAIRS.filter(([i, j]) => row[i] === row[j]).map(([i, j]) => [i, j, row[i]]));
    const runs = tally(table, (row, t) => t && row[0] === table[t - 1][0] ? [[row[0]]] : []);
    const repeat = [most(GROUPS, g => runs(g), g => cells(0, g).count)];
    const pairs = [];
    for (let left = PAIRS; left.length;) {
      const [i, j] = most(left, pair => overlaps(...pair));
      // 겹친 적이 없는 짝은 두 자리의 출현 횟수를 더해 비교한다.
      repeat[i] = repeat[j] = most(DIGITS, v => doubles(i, j, v), v => cells(i, v).count + cells(j, v).count);
      pairs.push([i, j]);
      left = left.filter(pair => !pair.includes(i) && !pair.includes(j));
    }
    const run = runs(repeat[0]).count;

    // 끝 두 자리를 정한 뒤 왼쪽으로 한 칸씩, 오른쪽 숫자와 가장 자주 이어진 숫자를 붙인다.
    const ends = tally(table, row => [[row[5], row[6]]]);
    const links = tally(table, row => [1, 2, 3, 4].map(c => [c, row[c], row[c + 1]]));
    const endGroups = tally(table, row => [[row[0], row[6]]]);
    const tail = Array(7);
    [tail[5], tail[6]] = most(TAILS, ([a, b]) => ends(a, b));
    for (let c = 4; c > 0; c--) tail[c] = most(DIGITS, v => links(c, v, tail[c + 1]));
    tail[0] = most(GROUPS, g => endGroups(g, tail[6]));

    const ballots = [hot, cold, trend, gap, repeat, tail];
    const votes = (c, v) => ballots.filter(pick => pick[c] === v).length;
    const mix = each((options, c) => best(options, v => votes(c, v), v => cells(c, v).last));

    // 조와 각 숫자 아래에 표시하는 수치는 그 칸에서 선택한 값에 대한 근거다.
    const explanations = {
      mix: [mix, "여섯 방식의 득표수", (c, v) => votes(c, v) + "표",
        "나머지 여섯 방식에서 각 칸에 가장 많이 뽑힌 숫자예요. 동점이면 더 최근에 나온 숫자를 골라요."],
      hot: [hot, "출현 횟수", times,
        "각 칸에서 가장 많이 나온 숫자예요. 횟수가 같으면 작은 수를 골라요."],
      cold: [cold, "출현 횟수", times,
        "각 칸에서 가장 적게 나온 숫자예요. 한 번도 나오지 않은 수를 포함하고, 동률이면 작은 수를 골라요."],
      trend: [trend, "앞 절반에서 뒤 절반으로 출현 횟수 변화", change,
        "앞 " + half + "회와 최근 " + half + "회의 출현 횟수를 비교해 각 칸에서 가장 많이 늘어난 숫자를 골랐어요."],
      gap: [gap, "마지막 출현 이후 지난 회차 수", rest,
        "기간 안에 한 번이라도 나온 숫자 중에서 각 칸에 가장 오랫동안 나오지 않은 숫자예요."],
    };
    const result = (id, pick, reason) => ({ id, group: pick[0], number: pick.slice(1).join(""), reason });
    const pairNote = pairs.map(([i, j]) => i + "·" + j + "번째 " + overlaps(i, j).count + "회").join(", ");
    const groupNote = run ? repeat[0] + "조는 연속으로 나온 횟수가 " + run + "회로 가장 많았어요."
      : "연속으로 나온 조가 없어 최다 출현 조를 골랐어요.";
    const lastTwo = tail.slice(-2).join("");
    return [
      ...Object.entries(explanations).map(([id, [pick, metric, note, reason]]) => ({
        ...result(id, pick, reason), metric, evidence: pick.map((v, c) => note(c, v)),
      })),
      result("repeat", repeat, "두 칸의 숫자가 같았던 횟수로 짝을 지었어요. " + pairNote + ". " + groupNote),
      result("tail", tail, "가장 자주 나온 끝 두 자리 " + lastTwo + "(" + ends(tail[5], tail[6]).count
        + "회)부터 시작해, 오른쪽 숫자와 자주 이어진 수를 왼쪽으로 한 칸씩 붙였어요."),
    ];
  }

  // 매 추첨의 예측에는 반드시 그 회차 직전까지의 본번호만 넣는다. 최신 결과부터 돌려준다.
  function* walkForward(rows, span) {
    if (!Array.isArray(rows) || !SIZES.includes(span)) throw new RangeError("예측 기간을 확인하세요.");
    for (let i = rows.length - 1; i >= span; i--) {
      const draw = rows[i];
      if (draw?.round !== rows[i - 1]?.round + 1) throw new RangeError("추첨 기록이 이어지지 않습니다.");
      const picks = predict(rows.slice(i - span, i));
      yield { draw, picks };
    }
  }

  return { methods, predict, walkForward };
})();

if (typeof module !== "undefined") module.exports = PensionForecast;
