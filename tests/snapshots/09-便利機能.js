globalThis.__neoMain = (async () => {
  let taro = { id: 1, name: "太郎", profile: { city: "大阪", lang: "ja" } };
  let moved = ({ ...taro, profile: { ...taro.profile, city: "東京" } });
  print(__debug(taro, "User"));
  print(__debug(moved, "User"));
  print("同じ人?", __equals(taro, moved));
  let 入力 = "<img src=x onerror=alert(1)>";
  let 一覧 = __html(["<ul>\n  <li>", "</li>\n  ", "\n</ul>"], [入力, map(["a", "b"], (x) => __html(["<li>", "</li>"], [x], ["text"]))], ["text","text"]);
  print(一覧);
  let q = __sql(["SELECT * FROM users WHERE name = ", " AND city IN (", ")"], [入力, ["大阪", "東京"]]);
  print(q.text, q.values);
  let 設定 = __env({ PORT: [{k:"number"}, 3000, true], MODE: [{k:"union",ts:[{k:"lit",v:"development"},{k:"lit",v:"production"}]}, "development", true], API_KEY: [{k:"union",ts:[{k:"string"},{k:"null"}]}, undefined, false] });
  print(`ポート ${設定.PORT}、モード ${設定.MODE}、キー ${設定.API_KEY ?? "未設定"}`);
  async function 取得(名前, ms) {
    await sleep(ms);
    return `${名前}のデータ`;
  }
  let 結果 = await parallel({ ユーザー: 取得("ユーザー", 100), 記事: 取得("記事", 150) });
  print(結果.ユーザー, 結果.記事);
  let 遅い = await catchingAsync(() => timeout(取得("遅い", 500), 200));
  print(((__v) => {
    if (__v != null && typeof __v === "object" && __v.ok === true) {
      const v = __v.value;
      return v;
    }
    if (__v != null && typeof __v === "object" && __v.ok === false) {
      const e = __v.error;
      return `失敗: ${e}`;
    }
    throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
  })(遅い));
  let 回数 = 0;
  let 成功 = await retry(3, async () => {
    回数 += 1;
    if (回数 < 3) {
      throw Error(`${回数}回目は失敗`);
    }
    return `${回数}回目で成功`;
  });
  print(成功);
})();
