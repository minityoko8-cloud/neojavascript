{
  let taro = { name: "太郎", password: __secret("hunter2") };
  print(taro);
  print(`ハッシュ: ${hash(taro.password).slice(0, 16)}…`);
  {
    print(`文字数: ${reveal(taro.password).length}`);
  }
  let 入力 = JSON.parse("\"<b>山田</b>\"");
  print(__html(["<p>", "</p>"], [入力], ["text"]));
  let 名前 = ((__v) => {
    if (__v != null && typeof __v === "object" && __v.ok === true) {
      const v = __v.value;
      return v;
    }
    if (__v != null && typeof __v === "object" && __v.ok === false) {
      return "名無し";
    }
    throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
  })(__validate({k:"string"}, 入力));
  print(`検証済み: ${名前.length} 文字`);
  let 設定 = __freeze({ db: { host: "localhost", port: 5432 } });
  let 本番 = ({ ...設定, db: { ...設定.db, host: "db.example.com" } });
  print(設定.db.host, "→", 本番.db.host);
  let 会員 = { name: "太郎", age: 20, city: "東京" };
  let 結果 = ((__t) => { const __n = ({ ...__t, age: 21, city: "大阪" }); return { value: __n, changes: diff(__t, __n) }; })(会員);
  print(showChanges(結果.changes));
  print("元に戻す:", applyChanges(結果.value, 結果.changes, "undo"));
  let 計算 = catching(() => {
    __tick();
    return __limit({ iterations: 10000, time: 1000 }, () => {
      let n = 0;
      while (true) {
        __tick();
        n += 1;
      }
      return n;
    });
  });
  print(((__v) => {
    if (__v != null && typeof __v === "object" && __v.ok === true) {
      const n = __v.value;
      return `${n}`;
    }
    if (__v != null && typeof __v === "object" && __v.ok === false) {
      const e = __v.error;
      return `止めました: ${e}`;
    }
    throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
  })(計算));
  let id = 42;
  let q = __sql(["SELECT * FROM users WHERE id = ", ""], [id]);
  print(q.text, q.values);
  const UserId = (value) => value;
  const ProductId = (value) => value;
  function ユーザー名(id) {
    __tick();
    return `ユーザー${id}`;
  }
  let uid = UserId(7);
  print(ユーザー名(uid));
}
