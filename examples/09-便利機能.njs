// 毎日使うと便利な機能

// ── with: 元を変えずに、一部だけ変えたコピー ──
@derive(Debug, Clone, Equal)
type User = {
  readonly id: number
  name: string
  profile: { city: string, lang: string }
}
let taro: User = { id: 1, name: "太郎", profile: { city: "大阪", lang: "ja" } }
let moved = taro with { profile.city: "東京" }
print(taro.debug())
print(moved.debug())
print("同じ人?", taro.equals(moved))

// ── html: 埋め込んだ値は自動でエスケープ(タグの閉じ忘れもエラーに)──
let 入力 = "<img src=x onerror=alert(1)>"
let 一覧 = html"""
  <ul>
    <li>{入力}</li>
    {["a", "b"] |> map(x => html"<li>{x}</li>")}
  </ul>
"""
print(一覧)

// ── sql: 値はパラメータになるので、SQL インジェクションを防げる ──
let q = sql"SELECT * FROM users WHERE name = {入力} AND city IN ({["大阪", "東京"]})"
print(q.text, q.values)

// ── env: 環境変数を型つきで読む(ここでは初期値が使われます)──
let 設定 = env({
  PORT: number = 3000
  MODE: "development" | "production" = "development"
  API_KEY: string?
})
print("ポート {設定.PORT}、モード {設定.MODE}、キー {設定.API_KEY ?? "未設定"}")

// ── 非同期: 並列・タイムアウト・リトライ ──
async fn 取得(名前: string, ms: number): Promise<string> {
  await sleep(ms)
  "{名前}のデータ"
}
let 結果 = await parallel({ ユーザー: 取得("ユーザー", 100), 記事: 取得("記事", 150) })
print(結果.ユーザー, 結果.記事)

let 遅い = await catchingAsync(() => timeout(取得("遅い", 500), 200))
print(match 遅い { Ok(v) => v, Err(e) => "失敗: {e}" })

let 回数 = 0
let 成功 = await retry(3, async () => {
  回数 += 1
  if 回数 < 3 { throw Error("{回数}回目は失敗") }
  "{回数}回目で成功"
})
print(成功)
