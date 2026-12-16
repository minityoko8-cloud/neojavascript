// NeoJavascript へようこそ。自由に書き換えてみてください。
// 型の間違いは、書いている途中に波線で教えてくれます。

type User = {
  readonly id: number   // readonly: あとから変更できない
  name: string
  age: number
  email?: string        // ? を付けると省略できる
}

fn 紹介(u: User): string = "{u.name}さん({u.age}歳)"

let taro: User = { id: 1, name: "太郎", age: 20 }
print(紹介(taro))
print(taro.email ?? "メール未登録")   // null 安全

// when: 条件で値を選ぶ
let 区分 = when {
  taro.age < 13 => "子ども"
  taro.age < 20 => "10代"
  else => "大人"
}
print("区分: {区分}")

// パイプ。x の型も推論される
let 偶数の二乗 = 1..=10
  |> filter(x => x % 2 == 0)
  |> map(x => x ** 2)
print(偶数の二乗, "最後: {偶数の二乗[-1]}", "途中: {偶数の二乗[1..3]}")

// 複数行の文字列(インデントは自動で取り除かれる)
let カード = """
  ┌──────────┐
  │ {taro.name} │
  └──────────┘
"""
print(カード)

// ↓ 試しに 20 を "20" に、name を nmae に変えてみてください
let jiro: User = { id: 2, name: "次郎", age: 20 }
print(紹介(jiro))
