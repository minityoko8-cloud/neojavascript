// NeoJavascript の安全性の5つの柱
//   型安全性・データ安全性・状態の安全性・セキュリティ・実行の安全性

// ── secret<T>: 機密情報はログにも画面にも出ない ──
type User = {
  name: string
  password: secret<string>
}
let taro: User = { name: "太郎", password: "hunter2" }
print(taro)                                   // password は [SECRET]
print("ハッシュ: {hash(taro.password).slice(0, 16)}…")
unsafe {
  // 中身を取り出すのは unsafe { } の中だけ
  print("文字数: {reveal(taro.password).length}")
}

// ── untrusted<T>: 外から来た値は、検証するまで使えない ──
let 入力: untrusted<string> = JSON.parse('"<b>山田</b>"')
print(html"<p>{入力}</p>")                    // html の中は自動でエスケープ
let 名前 = match validate<string>(入力) {
  Ok(v) => v
  Err(_) => "名無し"
}
print("検証済み: {名前.length} 文字")

// ── frozen と track: 意図しない変更を防ぎ、変更は記録する ──
let 設定 = frozen { db: { host: "localhost", port: 5432 } }
let 本番 = 設定 with { db.host: "db.example.com" }
print(設定.db.host, "→", 本番.db.host)

let 会員 = { name: "太郎", age: 20, city: "東京" }
let 結果 = track 会員 with { age: 21, city: "大阪" }
print(showChanges(結果.changes))
print("元に戻す:", applyChanges(結果.value, 結果.changes, "undo"))

// ── limit: 無限ループや重すぎる処理を止める ──
let 計算 = catching(() => limit { iterations: 10000, time: 1000 } {
  let n = 0
  while true { n += 1 }
  n
})
print(match 計算 { Ok(n) => "{n}", Err(e) => "止めました: {e}" })

// ── sql: 値は必ずパラメータに。文字列で組み立てると警告 ──
let id = 42
let q = sql"SELECT * FROM users WHERE id = {id}"
print(q.text, q.values)

// ── Branded 型: 同じ number でも、ユーザー ID と商品 ID を取り違えない ──
type UserId = number & Brand<"UserId">
type ProductId = number & Brand<"ProductId">
fn ユーザー名(id: UserId): string = "ユーザー{id}"
let uid = UserId(7)
print(ユーザー名(uid))
// ユーザー名(ProductId(7)) や ユーザー名(7) は型エラー
