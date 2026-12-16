// test "名前" { ... } で、このファイルのテストを書けます。
// 「テスト」ボタン(またはコマンドで node neojs.js ファイル --test)で実行します。

/// 税込みの値段(小数点以下は切り捨て)
fn 税込(値段: number): number = Math.floor(値段 * 1.1)

@derive(Debug, Equal)
type 商品 = { 名前: string, 値段: number }

test "税込みの計算" {
  assertEqual(税込(100), 110)
  assertEqual(税込(99), 108)
}

test "with で値段だけ変える" {
  let a: 商品 = { 名前: "りんご", 値段: 100 }
  let b = a with { 値段: 税込(a.値段) }
  assertEqual(b.値段, 110)
  assert(!a.equals(b), "元の商品は変わらない")
}

test "わざと失敗するテスト" {
  assertEqual([1, 2, 3] |> map(x => x * 2), [2, 4, 5])
}

// 実行ボタンでは、ここが動きます(テストのときは、一番外側の print などは動きません)。
// dbg() は値をそのまま返すので、パイプの途中に挟めます。
print("合計: {[120, 80, 1200] |> map(税込) |> dbg() |> sum()}円")
