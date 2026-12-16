// 危険なことをするには、明示的な理由と許可が必要
// ファイルの先頭に // neojs: secure と書くと、権限のチェックが厳しくなります

// ── 権限(capability)──
// このファイルが使ってよい権限と、その範囲
capability Network { hosts: ["api.example.com"] }

// 関数は、使う権限を requires で宣言する
fn 取得(path: string): Promise<any> requires Network = fetch("https://api.example.com{path}")

// requires のない関数から 取得() を呼ぶと、エラーになります(secure のとき)

// ── 時間の型: 秒とミリ秒、数値と時間を取り違えない ──
let 有効期間 = 30.minutes
let 待ち時間 = 1.5.seconds + 250.ms
print("有効期間 {有効期間.toMinutes()} 分、待ち時間 {待ち時間.toSeconds()} 秒")
print("30分は 10秒 の {有効期間 / 10.seconds} 倍")
// let だめ = 5 + 2.seconds   ← number と Duration は足せない

// ── Typestate: 状態を型で表す ──
type 接続<S> = { host: string }
fn 開く(c: 接続<"閉">): 接続<"開"> = { host: c.host }
fn 送る(c: 接続<"開">, データ: string) = "{c.host} へ送信: {データ}"
let c: 接続<"閉"> = { host: "db.local" }
print(送る(開く(c), "hello"))
// 送る(c, "hello")   ← 閉じた接続には送れない(コンパイルエラー)

// ── 注釈 ──
@pure                       // 副作用がない(出力・外の変数の書き換え・権限を使う処理は不可)
fn 税込(値段: number): number = Math.floor(値段 * 1.1)

@mustUse                    // 戻り値を捨てるとエラー
fn 検証(x: number): Result<number, string> = if x >= 0 { Ok(x) } else { Err("負の数") }

print(税込(1000), 検証(5))
