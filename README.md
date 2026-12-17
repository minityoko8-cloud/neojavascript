# NeoJavascript 0.2

**English summary** — NeoJavascript is a small, statically-typed language that compiles to JavaScript.
Its goal is a language where *doing something dangerous requires an explicit reason and permission*:
type inference with discriminated unions and exhaustive `match`, `Result` and `?`, `untrusted<T>` / `validate<T>()` for outside data, branded types,
`secret<T>` values that never leak into logs, auto-escaping `html"..."` and parameterized `sql"..."` templates,
capabilities (`requires Network`), `unsafe` blocks, and an `--audit` mode.
It ships as a single file (`neojs.js`) that runs on Node.js and in the browser, with a formatter, doc generator, test runner, coverage, Language Server and a VS Code extension.
The documentation below is in Japanese. Status: experimental (0.2) — not for production use yet.

```sh
git clone <this repository> && cd <repository>
node neojs.js examples/01-ようこそ.njs
```

---

静的型付きで、JavaScript に変換して動く小さな言語です。**まだ実験段階(0.2)なので、本番での利用は想定していません。**

## はじめかた

Node.js 18 以上があれば、インストールは要りません。`neojs.js` 1ファイルで動きます。

```sh
git clone <このリポジトリ>
cd <リポジトリ名>
node neojs.js examples/01-ようこそ.njs
```

安全機能は必要になったときに少しずつ覚えれば大丈夫です([学ぶ順番](docs/学ぶ順番.md))。

`npm link` すると、どこからでも `neojs` コマンドで使えます。ブラウザで試すなら `playground.html` を開いてください(インターネット接続は不要です)。

## 安全性の考え方

安全性を5つの柱で考えています。

| 分野 | 防ぎたい問題 | 機能 |
|---|---|---|
| 型安全性 | 型の間違い | 静的型チェック、`unknown`、厳格モード |
| データ安全性 | 不正な外部データ | `untrusted<T>`、`validate<T>()`、`parse<T>()`、型付き HTTP |
| 状態の安全性 | 意図しない変更 | `readonly`、`frozen`、`with`、`track` |
| セキュリティ | 情報漏洩・注入攻撃 | `secret<T>`、`html"..."`、`sql"..."`、`unsafe`、`--audit` |
| 実行の安全性 | 非同期エラー・リソース枯渇 | `Result`、`timeout`、`retry`、`limit`、`using`、`defer` |
| 権限 | 予期しないアクセス | `capability`、`requires`、`test ... deny`、`--deps` |

目指しているのは「危険なことをするには、明示的な理由と許可が必要な言語」です。

## コマンド

```
node neojs.js program.njs              型チェックして実行
node neojs.js program.njs --check      型チェックだけ
node neojs.js program.njs --emit       変換後の JavaScript を表示
node neojs.js program.njs --no-check   型チェックを飛ばして実行
node neojs.js [ファイルかフォルダ] --test           test "..." { } を実行
node neojs.js ファイルかフォルダ --format [--write|--check]  整形(--write で上書き、--check は確認だけ)
node neojs.js program.njs --doc        /// のコメントから API ドキュメント(Markdown)
node neojs.js ファイルかフォルダ --watch          保存するたびに型チェック(変わったところだけ)
node neojs.js [ファイルかフォルダ] --test --coverage  テストとカバレッジ
node neojs.js [ファイルかフォルダ] --audit          セキュリティ監査
node neojs.js program.njs --strict     厳格モード(// neojs: strict と書いても同じ)
node neojs.js program.njs --emit --sourcemap   ソースマップつきで出力
node neojs.js --lsp                    エディタ用の Language Server
node neojs.js [フォルダ] --deps        依存パッケージの監査
node neojs.js lib.njs --api-check [--save]   公開 API の互換性チェック
node neojs.js program.njs --secure / --deterministic   保証レベル
node test.js / node test-lsp.js        処理系のテスト(242 件 / 16 件)
node build.js                          src/ を結合して neojs.js を作り直す
```

`examples/` にサンプルがあります(`02-エラーの例.njs` はわざと間違えた例です)。VS Code 拡張は `editors/vscode/` にあります。

## エラーメッセージ

型の間違いは実行前に見つかり、原因と修正候補を表示します。

```
main.njs:8:11
 8 | calculate(price)
   |           ^^^^^
     calculate() の引数 price には number 型が必要ですが、string 型になっています
     原因: 関数 calculate の引数 price は number 型です
     修正候補:
       calculate(Number(price))
       calculate(parseFloat(price))
```

プレイグラウンドでは、修正候補をボタン1つで適用できます。黄色の「警告」(非推奨の関数、到達しないコード、await していない Promise など)は実行を止めません。

## 型

| 書き方 | 意味 |
|---|---|
| `number` `string` `boolean` `void` `any` | 基本の型(`any` は型チェックをしない) |
| `unknown` | 何かわからない値。`is` や `validate<T>()` で確かめるまで使えない |
| `never` | 決して返らない(必ず throw する関数など) |
| `"ok"` `404` `true` | リテラル型 |
| `string[]` / `readonly string[]` | 配列 / 変更できない配列 |
| `string?` | string か null |
| `number \| string` | どちらか(先頭に `\|` を置いて縦に並べてもよい) |
| `{ readonly id: number, name?: string }` | オブジェクト(`readonly` は変更不可、`?` は省略可能) |
| `(number, string) => boolean` | 関数 |
| `Promise<T>` / `Result<T, E>` | 非同期の結果 / 成功か失敗か |
| `type User = { ... }` / `type Pair<A, B> = { ... }` | 型に名前を付ける(ジェネリックも可) |
| `fn first<T>(xs: T[]): T?` | ジェネリクス |
| `enum Color { Red, Green }` | 列挙型(`Color.Red` は `"Red"`) |
| `type UserId = number & Brand<"UserId">` | Branded 型(`UserId(42)` で作る。ただの `number` や別の Branded 型とは混ざらない) |

### 判別可能な Union 型と網羅性チェック

```
type Shape =
  | { kind: "circle", r: number }
  | { kind: "rect", w: number, h: number }

fn area(s: Shape): number = match s {
  { kind: "circle", r } => r * r * 3.14
  { kind: "rect", w, h } => w * h
}
```

分岐が足りないとエラーになります。`"loading" | "success" | "error"` のようなリテラル型、`boolean`、`enum`、`Result` でも同じです。

```
match の分岐が不完全です。不足しているケース: "error"
```

match のパターン: `_`、`名前`(値を取り出す)、`名前: 型`、`"ok"`、`1..10`、`Color.Red`、`{ kind: "ok", value }`、`{ age: 20..=29 }`、`Ok(v)`、`Err(e)`、`|` で並べる、`if 条件` のガード。

### 型ガード(型の絞り込み)

```
if v is string { v.length }        // is で確かめる(実行時にも本当に確かめる)
if x == null { return }            // この後の x は null ではない
if s.kind == "circle" { s.r }      // 判別子を比べると、その種類に絞り込まれる
assert(user != null)               // この後の user は null ではない
x != null && x.length > 0          // && の右側でも絞り込まれる
```

### 配列アクセスの安全性

`xs[i]` の型は `要素の型?` です(範囲外なら undefined になるため)。`xs[i] ?? 0`、`xs[i]?.name`、`xs[i]!`(null なら実行時エラー)などで扱います。`for x in xs` の `x` は null になりません。

`xs[-1]`(後ろから)、`xs[1..4]`、`xs[..2]`、`xs[3..]`、`xs[1..=2]`(切り出し)も使えます。

### Result と `?`

```
fn readAge(text: string): Result<number, string> {
  let age = parseInt(text)
  if isNaN(age) { return Err("数字ではありません") }
  Ok(age)
}
fn nextAge(text: string): Result<number, string> {
  let age = readAge(text)?      // エラーならそのまま返す。成功なら中身を取り出す
  Ok(age + 1)
}
```

`?` は `T?`(null になりうる値)にも使えます。その場合は null を返します。

関数の外(ファイルの一番外側)で `?` を使うと、Err や null だったときにその場所でプログラムを止めます。`test` の中では、そのテストが失敗します。

```
let user = parse<User>(jsonText)?   // 形が違えば「? を付けた値がエラーだったので止めました: …」で止まる
```

### 外から来たデータの検証

```
type User = { name: string, age: number }
let r = parse<User>(jsonText)          // JSON を読んで検証 → Result<User, string>
let r2 = validate<User>(data)          // 値を検証 → Result<User, string>
if data is User { ... }                // その場で確かめる
```

検証は型定義から自動で作られ、`値.age は number のはずですが、"20"(string) です` のように場所まで教えてくれます。`JSON.parse()` の結果は `unknown` 型なので、確かめずには使えません。

### async / await

```
async fn load(id: number): Promise<User> { ... }
let u = await load(1)
```

`await` の付け忘れ(`Promise<User>` を `User` として使う)はエラーになり、`await load(1)` を修正候補として出します。結果を使わずに Promise を捨てると警告が出ます。トップレベルでも `await` が使えます。

## 文法早見表

| NeoJavascript | 意味 |
|---|---|
| `"こんにちは {name}"` / `'{そのまま}'` | 文字列埋め込み / 埋め込みなし |
| `"""` 複数行 `"""` | 共通のインデントを取り除いた複数行の文字列 |
| `fn add(a: number, b: number): number { a + b }` | 関数。最後の式が戻り値 |
| `fn sq(x: number) = x * x` | 1行関数 |
| `fn f(a, b = 1, ...rest: number[])` | 初期値・可変長引数 |
| `let s = if ok { "A" } else { "B" }` | if を式として使う |
| `when { x < 0 => "負", else => "正" }` | 条件で値を選ぶ |
| `for x in xs { }` / `for i, x in xs { }` | 繰り返し(番号・キーつきも可) |
| `xs \|> map(f) \|> sum()` | パイプ(`sum(map(xs, f))` と同じ) |
| `a == b` | 常に厳密比較(`===`)。型が違えばエラー |
| `a?.b?.f()` / `x ?? 0` / `x ??= 1` | null 安全 |
| `let { name, age = 20, id: userId, ...rest } = user` | 分割代入(初期値・名前の変更・残り) |
| `defer 式` / `defer { ... }` | 関数を抜けるときに必ず実行 |
| `throw Error("...")` / `assert(条件, "説明")` / `todo()` | 例外・前提条件・まだ書いていない所 |
| `@deprecated("代わりに g を")` | 使うと警告が出る |

## 開発を便利にする機能

### テスト

```
test "足し算" {
  assertEqual(add(1, 2), 3)
}
```

`node neojs.js ファイル --test` で実行します(フォルダを渡すと中のファイルをすべて、何も渡さないと今いるフォルダ)。テストのときは、ファイルの一番外側の式(`print(...)` など)は実行されません。`assertEqual`(中身まで比べる)、`assert`、`assertThrows` が使え、失敗すると「期待」と「実際」と場所を表示します。テストの中では `await` も使えます。

### dbg()

```
let names = users |> filter(x => x.age >= 20) |> map(x => x.name) |> dbg() |> join(", ")
```

```
[dbg] users |> filter(x => x.age >= 20) |> map(x => x.name)
  value: ["太郎", "花子"]
  type: string[]
  location: main.njs:4
```

受け取った値をそのまま返すので、パイプの途中に挟めます。

### with(一部だけ変えたコピー)

```
let updated = user with { age: 21, profile.city: "東京" }
```

元のオブジェクトは変わりません。ネストしたプロパティも書けて、プロパティ名や型の間違いはエラーになります。readonly のプロパティも、新しいコピーの中なら変えられます。

### @derive

```
@derive(Debug, Clone, Equal)
type User = { id: number, name: string }

user.debug()        // User { id: 1, name: "太郎" }
user.clone()        // 中まで複製
user.equals(other)  // 中まで比べる
```

### html と sql のテンプレート

```
let page = html"<li>{name}</li>"                    // 埋め込んだ値は自動でエスケープ
let list = html"<ul>{items |> map(x => html"<li>{x}</li>")}</ul>"
let q = sql"SELECT * FROM users WHERE id = {id} AND city IN ({cities})"
// q.text = "... id = $1 AND city IN ($2, $3)"、q.values = [id, ...cities]
```

- html: 文字列・数値と、`html"..."` で作った値だけを埋め込めます。タグの閉じ忘れや閉じる順番の間違いはエラーになります。信頼できる HTML をそのまま入れるときは `rawHtml(s)` を使います。
- sql: 埋め込んだ値はすべてパラメータになるので、SQL インジェクションを防げます。

### 環境変数の型付き読み込み

```
let config = env({
  PORT: number = 3000
  HOST: string = "localhost"
  DEBUG: boolean = false
  MODE: "development" | "production" = "development"
  API_KEY: string?                 // なくてもよい
})
```

文字列の環境変数を型に合わせて変換し、できなければ起動時にまとめて報告します(`環境変数 PORT の値 "abc" を number に変換できません`)。boolean は true/false、1/0、yes/no、on/off を受け付けます。

### 非同期の便利関数

```
let r = await parallel({ user: getUser(1), posts: getPosts(1) })  // r.user と r.posts に型が付く
let data = await timeout(fetchData(), 5000)                        // 5 秒で打ち切り
let res = await retry(3, () => fetchData(), 500)                   // 3 回まで、500ms 待って再挑戦
let safe = await catchingAsync(() => fetchData())                  // 例外を Result にする
```

### その他

- `Result` を返す関数を呼んで結果を使わないと、警告が出ます(エラーの見落とし防止)。
- `catching(() => ...)` / `catchingAsync(() => ...)` で、例外を `Result` に変えられます。

## 開発ツール

### フォーマッター

`node neojs.js ファイルかフォルダ --format --write` で整形します。インデント・空白・空行をそろえ、改行の位置とコメントはそのまま残します。整形の前後で変換結果の JavaScript が同じになることを毎回確かめるので、整形でプログラムの意味が変わることはありません。

### ドキュメント生成

```
/// ID からユーザーを探す
/// @param id ユーザーID
/// @returns 見つかったユーザー
/// @example
/// let u = findUser(users, 1)
export fn findUser(users: User[], id: number): User? = ...
```

`node neojs.js ファイル --doc` で Markdown の API ドキュメントを出力します。型は書いていなくても推論した結果が載ります。`@deprecated` も反映されます。

### Language Server(LSP)と VS Code 拡張

`node neojs.js --lsp` でエディタとつなぎます。次の機能があります。

- 入力中の型エラー・警告の表示
- 補完(`.` の後のプロパティ・メソッドも)
- ホバーでの型と `///` の説明
- 定義へジャンプ、参照の検索、名前の一括変更
- クイックフィックス(修正候補の適用)、整形、アウトライン

VS Code 拡張は `editors/vscode/` にあり、できあがった `neojavascript-0.2.0.vsix` を「VSIX からのインストール」で入れられます。LSP に対応した他のエディタ(Neovim など)でも、`node neojs.js --lsp` を言語サーバーとして登録すれば使えます。

## 権限と保証レベル

### Capability(権限)

```
capability FileRead { paths: ["./data/"] }
capability Network { hosts: ["api.example.com"] }

fn loadData(): Result<string, string> requires FileRead, Network { ... }
```

- 権限は `FileRead`・`FileWrite`・`Network`・`Env`・`Process`・`Time`・`Random` の7種類です。標準ライブラリ(`neo:fs`・`neo:http`・`neo:process`)、`fetch`、`env()`、`now()`、`Math.random()` が、どの権限を使うかを知っています。
- `capability` を書いたファイル(と secure モード)では、名前のある関数は `requires` に書いた権限しか使えません。書いていない関数から権限の必要な処理を呼ぶとエラーになります。アロー関数は外側の関数と同じ権限です。
- パス・ホスト・環境変数名の範囲は、実行時にも確かめます(範囲外は「FileRead の権限の範囲外です: b.txt」)。
- `test "..." deny Network { }` は、その権限を使うと失敗するテストです(Security Test)。
- `declare fn` にも `requires` を書けます。外部の JavaScript 関数の権限を宣言できます。

### 保証レベル

ファイルの先頭に書きます(コマンドの `--strict`・`--secure`・`--deterministic` でも同じ)。

| レベル | 内容 |
|---|---|
| `// neojs: strict` | 処理していない Result、`any`、外の値への `as` をエラーに |
| `// neojs: secure` | strict に加えて、権限のチェック、`as` は unsafe の中だけ、型のない外部モジュールは禁止 |
| `// neojs: audited` | secure に加えて、警告と監査の指摘(要対応・確認)がすべて解消されていないとビルドできない |
| `// neojs: deterministic` | `now()`・`Math.random()`・ネットワークを使えない(同じ入力なら同じ結果) |

**保証の範囲**: 型チェックを通ったコードについて、型の食い違い・未検証の外部データの使用・secret の流出・(secure)宣言していない権限の使用や型の決めつけがないことを確かめます。`unsafe` の中、`declare` で書いた外部の型が正しいか、JavaScript ライブラリ・npm パッケージ・実行環境・標準ライブラリ自体の不具合、論理的な誤りは保証しません。「監査済み」は「脆弱性がない」という意味ではありません(`--audit` の最後にも表示します)。

### そのほか

- **型の偽装**: secure では `as` を `unsafe { }` の中だけに限ります。`--audit` は、実行時に検証した値(`validate`・`is`)と、`as` による決めつけを分けて報告します。
- **キャンセル安全性**: `timeout(signal => work(signal), 5.seconds)` は、時間切れのとき中断を伝え、相手の後始末(defer・using)が終わるまで待ってからエラーにします(`graceMs` 以内に止まらなければ、そう報告します)。Promise をそのまま渡した場合は「止まっていない可能性がある」と伝えます。
- **並行性**: async 関数の中で、await の後に関数の外の変数やオブジェクトを書き換えると警告します。
- **依存パッケージ**(`--deps`): lockfile の有無、バージョンの固定、integrity ハッシュ、install script、公式以外の取得元、package.json にない import、型のない import を調べます。脆弱性データベースとの照合は `npm audit` を使ってください。
- **時間の型**: `30.seconds`・`500.ms`・`2.hours`(`Duration`)と `now()`(`Instant`)。`Instant + Duration`、`Instant - Instant`、`Duration / Duration` などだけを許し、数値との取り違えをエラーにします。実行時はミリ秒の数値です。
- **Typestate**: ジェネリックな型定義は型引数も区別するので、`Conn<"open">` と `Conn<"closed">` を取り違えるとエラーになります。
- **API 互換性**(`--api-check`): `--save` で保存した公開 API と比べ、削除・変更を報告します。
- **注釈**: `@mustUse`(戻り値を捨てるとエラー)、`@pure`(出力・外の書き換え・権限を使う処理を禁止)、`@experimental`(使うと警告)、`@deprecatedSince("0.3")`。

## 安全機能

それぞれの機能が「何を保証し、何を保証しないか」の詳しい仕様は [docs/安全性の仕様.md](docs/安全性の仕様.md) にまとめています。

### secret<T>(機密情報)

```
type User = { name: string, password: secret<string> }
let u: User = { name: "太郎", password: "hunter2" }   // 自動で secret に包まれる
print(u)                    // { name: "太郎", password: [SECRET] }
hash(u.password)            // SHA-256
secretEquals(a, b)          // 時間で中身が推測されない比較
unsafe { reveal(u.password) }   // 中身は unsafe の中でだけ取り出せる
```

文字列への埋め込み、`+`、`==`、`html`・`sql` への埋め込みはエラーになります。表示・JSON・ログでは `[SECRET]` になります。`validate<T>()` で外から読んだデータも、`secret` の場所は自動で包まれます。`redact<T>` は同じ意味の別名です。

### untrusted<T>(検証していない値)

`let name: untrusted<string> = request.body.name` のように受け取った値は、`validate<string>(name)?` や `if name is string` で確かめるまで `string` として使えません。`html` と `sql` には(エスケープ・パラメータ化されるので)そのまま埋め込めます。

### frozen・track

```
let config = frozen { db: { port: 5432 } }           // 中まで変更できない(型でも実行時にも)
let r = track user with { age: 21, city: "大阪" }    // r.value と r.changes
print(showChanges(r.changes))                        // age: 20 -> 21 ...
applyChanges(r.value, r.changes, "undo")             // 元に戻す(redo も可)
diff(before, after)                                  // 2つの値の違い
```

### limit

```
limit { iterations: 10000, time: 5000 } { processData() }
```

ループと関数呼び出しの回数(再帰も含む)と実行時間に上限を付け、超えたら例外にします。`catching()` で `Result` にできます。外部の JavaScript 関数の中までは止められません([制限できる範囲](docs/安全性の仕様.md#3-limit-の保証範囲))。

### unsafe と @unsafe

`globalThis`・`process`・`require` や、`any` の値の `.constructor`・`__proto__` のように、権限のチェックを迂回できてしまうものも `unsafe { }` の中でだけ使えます。`secure` では、`declare module` で型を書いた JavaScript の関数が、宣言どおりの値を返すかを実行時にも確かめます([詳しく](docs/安全性の仕様.md#6-権限の迂回とjavascript-との境界))。

危険な操作は `unsafe { }` の中でだけ使えます。組み込みでは `reveal()`・`rawHtml()`・`declassify()` が対象で、自分の関数や `declare fn` にも `@unsafe` を付けられます。

`reveal()` で取り出した値は、`unsafe { }` の外へ持ち出せません(外の変数への代入、`return`、`print`、`throw` などはエラー)。関数に引数として渡すのは OK です。どうしても外へ出すときは `declassify(値)` で明示します。

```
unsafe {
  connect({ user: "app", password: reveal(password) })   // OK: 関数に渡して使う
  leaked = reveal(password)                               // エラー: unsafe の外の変数に入れている
}
```

### 厳格モード

`--strict` か、ファイルの先頭に `// neojs: strict` と書くと、次をエラーにします: 処理していない `Result`、`any` の注釈、外から来た値への `as`。

### セキュリティ監査(--audit)

機密情報らしい名前のプロパティが `string` のまま、文字列で組み立てた SQL、処理していない `Result`、`as`、`any`、型のない外部モジュール、`declare` した外部関数、`unsafe` と `reveal` の使用箇所を、重要度(要対応・確認・参考)つきで一覧にします。要対応があると終了コードが 1 になります。

### そのほかの安全性の見直し(0.2)

- **html**: 埋め込む場所を調べ、URL 属性(`href` など)では `javascript:` を無効化、属性値は引用符で囲むことを必須に、`<script>`・`<style>`・イベント属性(`onclick` など)・`style` 属性への埋め込みはエラーにします。
- **sql**: 識別子は `sqlIdent("users.name")` で(不正な文字は拒否)、方言は `sqlFor(q, "mysql")` で変換。空の配列を `IN` に使うとエラー。文字列で SQL を組み立てると警告。
- **validate**: 再帰する型(`type Tree = { children: Tree[] }`)と、循環参照するデータに対応。
- **timeout**: `timeout(signal => work(signal), 5000)` のように関数で渡すと、タイムアウトしたときに AbortSignal で処理そのものに中断を伝えます。`sleep(ms, signal)` も中断できます。
- **retry**: `retry(3, f, { waitMs: 500, backoff: 2, retryIf: m => m.includes("一時的") })` で、再試行するエラーを限定し、間隔を伸ばせます。
- **defer**: 例外が起きても、1つの defer が失敗しても、残りを必ず実行します。async 関数の中では defer の中でも `await` できます。
- **clone() / equals()**: 循環参照、Date、Map、Set に対応。

## 0.2 で入った開発機能

- **--watch**: 保存するたびに型チェックします。ファイルごとに結果を覚えておき、変わったファイルと、公開している型が変わったときだけ import している側をチェックし直します(増分型チェック)。LSP も同じように、入力が落ち着いてから解析し、import しているファイルも更新します。
- **using / await using**: `using f = openFile(p)` で、ブロックを抜けると(例外でも)自動で `dispose()` / `close()`(`Symbol.dispose` にも対応)。
- **型付き HTTP クライアント**: `import { http, createHttp } from "neo:http"`、`await http.get<User>(url)` は `Result<User, HttpError>`。レスポンスは実行時にも `User` か検証し、タイムアウトや HTTP エラーも `Err` になります。
- **標準ライブラリのモジュール**: `neo:array`(groupBy・sortBy・unique・chunk・zip・range ほか)、`neo:result`、`neo:async`、`neo:http`、`neo:fs`、`neo:sql`、`neo:html`、`neo:process`。`print`・`map`・`Ok` などよく使うものは、今まで通り import なしで使えます(プレリュード)。
- **カバレッジ**: `--test --coverage` で文・分岐・関数の割合と、実行されなかった行を表示します。
- **ソースマップ**: 実行時エラーは .njs のファイルと行で表示します(`場所: main.njs:12`)。`--emit --sourcemap` でソースマップつきの JavaScript を出力します。

## JavaScript との連携

```
declare module "fs" {
  fn readFileSync(path: string, encoding: string): string
}
import { readFileSync } from "fs"           // 型つきで使える
import lodash from "lodash"                  // 型情報がなければ any(警告が出る)
import { User } from "./models.njs"          // 自分の .njs ファイル
declare fn encodeURIComponent(s: string): string
```

- `export fn` / `export let` / `export type` / `export enum` で公開し、`import` で読み込みます。コマンド版では、import しているファイルもまとめて型チェックし、1つの JavaScript にまとめます。
- npm パッケージなど普通の JavaScript は `require` で読み込まれます。型は `declare module` で書けて、書かなければ `any` になります。
- `any` は何でも通しますが、`unknown` は確かめるまで使えません。外から来るデータには `unknown` と `validate<T>()` を使うのが安全です。
- `--no-check` を付けると型チェックをせずに変換します。

## 標準関数

`print` `map` `filter` `reduce` `sum` `len` `join` `Ok` `Err` `assert` `assertEqual` `assertThrows` `todo` `dbg` `sleep` `validate` `parse` `parallel` `timeout` `retry` `catching` `catchingAsync` `rawHtml`
配列・文字列・数値・Promise の主なメソッド、`Math`、`JSON`、`Promise.all` にも型が付いています。

## ファイル構成

| ファイル | 中身 |
|---|---|
| `src/01-lexer.js` | 字句解析(""" 文字列、文字列埋め込みを含む) |
| `src/02-parser.js` | 構文解析(パターン、型の構文、import など) |
| `src/03-types.js` | 型の表現(Union、リテラル型、型変数) |
| `src/04-builtins.js` | 組み込みの関数・メソッドの型 |
| `src/05-checker.js` | 型チェック(推論、絞り込み、網羅性、修正候補) |
| `src/06-codegen.js` | JavaScript の生成と実行時の検証コード |
| `src/07-tools.js` | フォーマッターとドキュメント生成 |
| `src/08-lsp.js` | エディタ用の解析と LSP サーバー |
| `src/09-cli.js` | 複数ファイルのまとめと、コマンドライン |
| `editors/vscode/` | VS Code 拡張 |

## 開発に参加する

`src/` を直したら `node build.js` で `neojs.js` と `playground.html` を作り直し、`npm test` で確かめてください。次の4つが動きます。

| テスト | 内容 |
|---|---|
| `node test.js` | 機能のテストと、変換結果の回帰テスト |
| `node test-lsp.js` | エディタ支援(LSP) |
| `node test-security.js` | 敵対的テスト: 悪意ある入力・循環参照・非同期・JS との境界・権限の迂回・secret の漏洩・コンパイラへの攻撃 |
| `node test-fuzz.js` | ファズテスト: 壊したプログラムで、コンパイラ・整形・LSP が内部エラーを起こさないか(`node test-fuzz.js 50000 7` で回数と乱数の種を指定) |

変換結果が意図して変わったときは `node test.js --update` で回帰テストのスナップショットを更新します。GitHub Actions でも同じテストが動きます。

セキュリティ上の問題を見つけたときは [SECURITY.md](SECURITY.md) を見てください。

## ライセンス

[Apache License 2.0](LICENSE)。Copyright 2026 minityoko8-cloud.

「JavaScript」は Oracle Corporation の米国およびその他の国における商標です。NeoJavascript は Oracle や ECMA International とは関係のない個人のプロジェクトです。
