{
  function 紹介(u) {
    return `${u.name}さん(${u.age}歳)`;
  }
  let taro = { id: 1, name: "太郎", age: 20 };
  print(紹介(taro));
  print(taro.email ?? "メール未登録");
  let 区分 = (taro.age < 13 ? "子ども" : taro.age < 20 ? "10代" : "大人");
  print(`区分: ${区分}`);
  let 偶数の二乗 = map(filter(__range(1, 10, true), (x) => (x % 2) === 0), (x) => x ** 2);
  print(偶数の二乗, `最後: ${偶数の二乗.at(-1)}`, `途中: ${偶数の二乗.slice(1, 3)}`);
  let カード = `┌──────────┐\n│ ${taro.name} │\n└──────────┘`;
  print(カード);
  let jiro = { id: 2, name: "次郎", age: 20 };
  print(紹介(jiro));
}
