// 型ガード: 条件で型を絞り込む

// is で型を確かめると、if の中ではその型として使える
fn 長さ(v: number | string): number {
  if v is string { return v.length }
  v                      // ここでは number だとわかっている
}
print(長さ("hello"), 長さ(42))

// null チェックの後は、null ではないと分かる
fn 頭文字(name: string?): string {
  if name == null { return "?" }
  name.slice(0, 1)
}
print(頭文字("太郎"), 頭文字(null))

// 判別子を比べると、その種類に絞り込まれる
type 結果 = { ok: true, data: string } | { ok: false, reason: string }
fn 説明(r: 結果): string {
  if r.ok == true { return "成功: {r.data}" }
  "失敗: {r.reason}"
}
print(説明({ ok: true, data: "保存しました" }))

// 外から来たデータ(JSON)は unknown 型。確かめるまで使えない
type 設定 = { theme: "light" | "dark", size: number }
let 生データ = JSON.parse('{"theme":"dark","size":14}')

if 生データ is 設定 {
  print("テーマ: {生データ.theme}, 文字サイズ: {生データ.size}")
}

// validate<型>() は、どこが違うかまで教えてくれる
let 検証 = validate<設定>(JSON.parse('{"theme":"blue","size":"14"}'))
print(match 検証 {
  Ok(s) => "OK: {s.theme}"
  Err(e) => "NG: {e}"
})
