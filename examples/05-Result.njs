// Result 型と ? 演算子: エラーを戻り値として扱う

fn 年齢を読む(text: string): Result<number, string> {
  let age = parseInt(text)
  if isNaN(age) { return Err("「{text}」は数字ではありません") }
  if age < 0 { return Err("年齢が負の数です") }
  Ok(age)
}

// ? はエラーなら呼び出し元にそのまま返し、成功なら中身を取り出す
fn 来年の年齢(text: string): Result<number, string> {
  let age = 年齢を読む(text)?
  Ok(age + 1)
}

for 入力 in ["20", "abc", "-3"] {
  let 表示 = match 来年の年齢(入力) {
    Ok(n) => "来年は {n} 歳"
    Err(e) => "エラー: {e}"
  }
  print(表示)
}

// JSON を型つきで読み込む
type 注文 = { 品名: string, 個数: number }
fn 合計個数(json: string): Result<number, string> {
  let 注文一覧 = parse<注文[]>(json)?
  Ok(注文一覧 |> map(x => x.個数) |> sum())
}
print(合計個数('[{"品名":"りんご","個数":3},{"品名":"みかん","個数":5}]'))
print(合計個数('[{"品名":"りんご","個数":"3"}]'))
