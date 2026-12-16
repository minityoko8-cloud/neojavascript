// async / await: 非同期処理も型で守る

type 天気 = { 都市: string, 気温: number }

async fn 天気を取得(都市: string): Promise<天気> {
  await sleep(300)                    // 通信のかわり
  let 気温 = match 都市 { "東京" => 18, "大阪" => 21, _ => 9 }
  { 都市, 気温 }
}

async fn 報告(都市一覧: string[]): Promise<void> {
  defer print("--- 報告おわり ---")  // 関数を抜けるときに必ず実行
  // 3つ同時に取得して、全部そろうまで待つ
  let 結果 = await Promise.all(都市一覧 |> map(c => 天気を取得(c)))
  for w in 結果 {
    print("{w.都市}: {w.気温}℃")
  }
}

print("取得中…")
await 報告(["東京", "大阪", "札幌"])

// ↓ await を消すと「Promise<天気> 型になっています」と教えてくれます
let 東京: 天気 = await 天気を取得("東京")
print("東京は {東京.気温}℃")
