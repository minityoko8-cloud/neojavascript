// 新機能のテスト(test.js から読み込まれます)
'use strict';

const ok = [
  // ── 判別可能な Union と match ──
  ['判別Union + match', `type Result2 =
  | { kind: "ok", value: number }
  | { kind: "error", message: string }
fn show(r: Result2): string {
  match r {
    { kind: "ok", value } => "成功: {value}"
    { kind: "error", message } => "失敗: {message}"
  }
}
print(show({ kind: "ok", value: 1 }), show({ kind: "error", message: "x" }))`, '成功: 1 失敗: x'],
  ['文字列リテラルの網羅', `type Status = "loading" | "success" | "error"
fn message(s: Status): string = match s {
  "loading" => "読み込み中"
  "success" => "完了"
  "error" => "失敗"
}
print(message("error"))`, '失敗'],
  ['boolean の網羅', 'fn f(b: boolean) = match b { true => 1, false => 0 }\nprint(f(true))', '1'],
  ['パターンの範囲とガード', `type U = { name: string, age: number }
fn f(u: U) = match u {
  { name, age: 20..=29 } => "{name}さんは20代"
  { name, age } if age >= 30 => "{name}さんは30以上"
  _ => "その他"
}
print(f({ name: "A", age: 25 }), f({ name: "B", age: 40 }), f({ name: "C", age: 5 }))`, 'Aさんは20代 Bさんは30以上 その他'],
  ['型で分けるパターン', 'fn f(v: number | string) = match v { n: number => n * 2, s: string => s.length }\nprint(f(4), f("abc"))', '8 3'],
  ['取り出しパターン', 'let n = 5\nprint(match n { 0 => "zero", x => "other {x}" })', 'other 5'],
  // ── 型ガード ──
  ['is で絞り込み', 'fn f(v: number | string): number = if v is string { v.length } else { v * 2 }\nprint(f("ab"), f(3))', '2 6'],
  ['判別子の比較で絞り込み', `type S = { kind: "c", r: number } | { kind: "r", w: number, h: number }
fn area(s: S): number {
  if s.kind == "c" { return s.r * s.r * 3 }
  s.w * s.h
}
print(area({ kind: "c", r: 1 }), area({ kind: "r", w: 2, h: 3 }))`, '3 6'],
  ['null チェックで絞り込み', 'fn f(s: string?): number {\n  if s == null { return 0 }\n  s.length\n}\nprint(f(null), f("abc"))', '0 3'],
  ['&& の右側で絞り込み', 'fn f(s: string?): boolean = s != null && s.length > 2\nprint(f("abcd"), f(null))', 'true false'],
  ['assert で絞り込み', 'fn f(s: string?): number {\n  assert(s != null, "必要")\n  s.length\n}\nprint(f("ab"))', '2'],
  ['プロパティの絞り込み', 'type U = { addr?: { city: string } }\nfn f(u: U): string {\n  if u.addr != null { return u.addr.city }\n  "なし"\n}\nprint(f({ addr: { city: "東京" } }), f({}))', '東京 なし'],
  ['unknown を is で確かめる', 'type P = { x: number, y: number }\nlet d = JSON.parse(\'{"x":1,"y":2}\')\nif d is P { print(d.x + d.y) }', '3'],
  // ── readonly ──
  ['readonly(読むのは OK)', 'type User = { readonly id: number, name: string }\nlet u: User = { id: 1, name: "太郎" }\nu.name = "次郎"\nprint(u.id, u.name)', '1 次郎'],
  ['readonly 配列のコピー', 'let xs: readonly number[] = [3, 1, 2]\nlet ys = [...xs]\nys.sort()\nprint(ys, xs.length)', '[ 1, 2, 3 ] 3'],
  // ── 配列アクセス ──
  ['範囲外は null として扱う', 'let xs = [1, 2, 3]\nprint(xs[10] ?? -1, xs[0] ?? -1)', '-1 1'],
  ['負の添字とスライス', 'let xs = [1, 2, 3, 4, 5]\nprint(xs[-1], xs[1..4], xs[..2], xs[3..], xs[1..=2], "hello"[1..3])', '5 [ 2, 3, 4 ] [ 1, 2 ] [ 4, 5 ] [ 2, 3 ] el'],
  // ── Result と ? ──
  ['Result と ?', `fn readAge(text: string): Result<number, string> {
  let age = parseInt(text)
  if isNaN(age) || age < 0 {
    return Err("年齢が不正です: {text}")
  }
  Ok(age)
}
fn next(text: string): Result<number, string> {
  let age = readAge(text)?
  Ok(age + 1)
}
for t in ["20", "-1"] {
  print(match next(t) { Ok(v) => "OK {v}", Err(e) => "NG {e}" })
}`, 'OK 21\nNG 年齢が不正です: -1'],
  ['null に ?', 'fn first(xs: number[]): number? {\n  let x = xs[0]?\n  x * 10\n}\nprint(first([2]), first([]))', '20 null'],
  ['推論された Result', 'fn f(n: number) = if n > 0 { Ok(n) } else { Err("負") }\nprint(match f(1) { Ok(v) => v, Err(_) => 0 })', '1'],
  // ── 実行時の検証 ──
  ['validate', `type User = { name: string, age: number }
let good = validate<User>(JSON.parse('{"name":"A","age":3}'))
let bad = validate<User>(JSON.parse('{"name":"A","age":"3"}'))
print(match good { Ok(u) => u.name, Err(e) => e })
print(match bad { Ok(u) => u.name, Err(e) => e })`, 'A\n値.age は number のはずですが、"3"(string) です'],
  ['parse', 'type P = { x: number }\nprint(match parse<P[]>(\'[{"x":1}]\') { Ok(ps) => ps.length, Err(_) => -1 })\nprint(match parse<P>(\'{\') { Ok(_) => "?", Err(e) => e.slice(0, 13) })', '1\nJSON として読めません'],
  // ── enum ──
  ['enum と網羅性', 'enum Color { Red, Green, Blue }\nfn ja(c: Color) = match c { Color.Red => "赤", Color.Green => "緑", Color.Blue => "青" }\nprint(ja(Color.Green), Color.Blue)', '緑 Blue'],
  ['値つき enum', 'enum Code { Ok = 200, NotFound = 404 }\nlet c: Code = Code.NotFound\nprint(c)', '404'],
  // ── when・文字列・分割代入 ──
  ['when', 'fn cat(age: number) = when {\n  age < 13 => "child"\n  age < 20 => "teenager"\n  else => "adult"\n}\nprint(cat(5), cat(15), cat(30))', 'child teenager adult'],
  ['複数行の文字列', 'let title = "見出し"\nlet html = """\n  <div>\n    <h1>{title}</h1>\n  </div>\n"""\nprint(html)', '<div>\n  <h1>見出し</h1>\n</div>'],
  ['分割代入の初期値と残り', 'type U = { name: string, age?: number, active: boolean }\nlet u: U = { name: "A", active: true }\nlet { name, age = 20, ...rest } = u\nlet a: number = age\nprint(name, a, rest)', 'A 20 { active: true }'],
  ['?. でメソッド', 'type U = { profile?: { name?: string } }\nlet u: U = { profile: { name: "taro" } }\nlet r = u.profile?.name?.toUpperCase()\nprint(r ?? "なし")', 'TARO'],
  // ── async / await ──
  ['async / await', 'async fn double(x: number): Promise<number> {\n  await sleep(1)\n  x * 2\n}\nlet n = await double(21)\nprint(n)', '42'],
  ['Promise.all', 'async fn f(x: number) = x + 1\nlet xs = await Promise.all([f(1), f(2)])\nprint(sum(xs))', '5'],
  ['async の中の match', 'async fn f(n: number): Promise<string> = match n { 0 => "zero", _ => "n={await Promise.resolve(n)}" }\nprint(await f(3))', 'n=3'],
  // ── defer・throw・never ──
  ['defer', 'fn work() {\n  defer print("後始末")\n  print("作業")\n}\nwork()', '作業\n後始末'],
  ['never と throw', 'fn fail(msg: string): never { throw Error(msg) }\nfn get(x: number?): number {\n  if x == null { fail("なし") }\n  x\n}\nprint(get(5))', '5'],
  // ── ジェネリクスの推論(関数合成)──
  ['関数合成(型を書く)', 'fn compose<A, B, C>(f: (A) => B, g: (B) => C): (A) => C = x => g(f(x))\nlet h = compose(n => n * 2, n => "#{n}")\nlet s: string = h(4)\nprint(s)', '#8'],
  ['関数合成(型を書かない)', 'fn compose(f, g) = x => g(f(x))\nlet h = compose((n: number) => n + 1, n => n * 10)\nlet k = compose((s: string) => s.length, n => n > 2)\nlet a: number = h(1)\nlet b: boolean = k("abc")\nprint(a, b)', '20 true'],
  ['let で作った関数もジェネリック', 'let id = x => x\nlet a: number = id(1)\nlet b: string = id("s")\nprint(a, b)', '1 s'],
  ['パイプの連鎖', 'let r = 1..=5 |> map(x => x * x) |> filter(x => x % 2 == 1) |> map(x => "{x}") |> join("+")\nlet s: string = r\nprint(s)', '1+9+25'],
  // ── JavaScript との互換性 ──
  ['declare で型を付ける', 'declare fn encodeURIComponent(s: string): string\nprint(encodeURIComponent("a b"))', 'a%20b'],
  ['declare module と import', 'declare module "path" {\n  fn basename(p: string): string\n  fn join(...parts: string[]): string\n}\nimport { basename } from "path"\nimport * as path from "path"\nprint(basename("/a/b.txt"), path.join("a", "b"))', 'b.txt a/b'],
  ['型のない npm は any', 'import { inspect } from "util"\nprint(inspect([1]))', '[ 1 ]'],
  ['any は自由、unknown は確かめる', 'let a: any = "x"\nlet n: number = a.length\nprint(n)', '1'],
  ['@deprecated は警告だけ', '@deprecated("新しい f2 を使ってください")\nfn f() = 1\nprint(f())', '1'],
];

const bad = [
  // ── 網羅性 ──
  ['分岐漏れ(文字列)', 'type Status = "loading" | "success" | "error"\nfn m(s: Status): string = match s {\n  "loading" => "a"\n  "success" => "b"\n}', '不足しているケース: "error"'],
  ['分岐漏れ(判別Union)', 'type R = { kind: "ok", v: number } | { kind: "err", m: string }\nfn f(r: R) = match r { { kind: "ok", v } => v }', '{ kind: "err", ... }'],
  ['分岐漏れ(boolean)', 'fn f(b: boolean) = match b { true => 1 }', '不足しているケース: false'],
  ['分岐漏れ(enum)', 'enum Color { Red, Green }\nfn f(c: Color) = match c { Color.Red => 1 }', '"Green"'],
  ['分岐漏れ(number)', 'fn f(n: number) = match n { 1 => "a" }', '不足しているケース: number'],
  ['分岐漏れ(Result)', 'fn f(r: Result<number, string>) = match r { Ok(v) => v }', '{ ok: false, ... }'],
  ['ありえないパターン', 'type S = "a" | "b"\nfn f(s: S) = match s { "a" => 1, "c" => 2, _ => 3 }', '常に false'],
  ['パターンのプロパティ間違い', 'type R = { kind: "ok", value: number }\nfn f(r: R) = match r { { kind: "ok", valeu } => valeu }', 'value のことですか'],
  // ── 判別Union ──
  ['リテラル型に違う文字列', 'type S = "a" | "b"\nlet s: S = "c"', 'S 型が必要ですが、"c" 型'],
  ['判別前のプロパティ', 'type R = { kind: "ok", value: number } | { kind: "err", message: string }\nfn f(r: R) = r.value', 'すべての場合にプロパティ value があるとは限りません'],
  ['比較の打ち間違い', 'type R = { kind: "ok" } | { kind: "err" }\nfn f(r: R) = r.kind == "okk"', '常に false'],
  // ── 型ガード ──
  ['絞り込みの外では使えない', 'fn f(v: number | string) = v.length', 'すべての場合にプロパティ length'],
  ['unknown はそのまま使えない', 'let d = JSON.parse(\'{}\')\nprint(d.name)', 'unknown 型の値のプロパティ name'],
  // ── readonly ──
  ['readonly の変更', 'type User = { readonly id: number, name: string }\nlet u: User = { id: 1, name: "a" }\nu.id = 2', 'id は readonly なので変更できません'],
  ['readonly 配列の push', 'let xs: readonly number[] = [1]\nxs.push(2)', 'readonly な配列には push は使えません'],
  ['readonly 配列の要素', 'let xs: readonly number[] = [1]\nxs[0] = 2', 'readonly な配列の要素は変更できません'],
  ['readonly 配列を普通の配列へ', 'fn f(xs: number[]) = xs\nlet ys: readonly number[] = [1]\nf(ys)', 'readonly の配列は'],
  // ── 配列アクセス ──
  ['範囲外かもしれない', 'let xs: number[] = [1, 2, 3]\nlet x: number = xs[10]', 'number? 型になっています'],
  ['範囲外かもしれない値のプロパティ', 'let xs = ["a"]\nprint(xs[0].length)', 'null かもしれない'],
  // ── Result と ? ──
  ['? の型が合わない', 'fn f(): Result<number, string> = Ok(1)\nfn g(): number {\n  let x = f()?\n  x\n}', '関数の戻り値の型 number に合いません'],
  ['? を数値に', 'let v = 3?', 'Result 型か、null になりうる値'],
  ['関数の外の ? の型', 'let r: Result<number, string> = Ok(1)\nlet v: string = r?', 'string 型が必要ですが、number 型'],
  ['? を普通の値に', 'fn f(x: number): number = x?', 'Result 型か、null になりうる値'],
  ['validate に型がない', 'let x = validate(1)', '確かめたい型を'],
  // ── async ──
  ['await の付け忘れ', 'async fn f(): Promise<number> = 1\nasync fn g() {\n  let n: number = f()\n}', 'await f()'],
  ['async でない関数で await', 'async fn f() = 1\nfn g() = await f()', 'async 関数の中でしか'],
  ['Promise の戻り値の書き方', 'async fn f(): number = 1', 'Promise<number> のように書いて'],
  // ── when・enum・その他 ──
  ['when に else がない', 'let x = when { 1 > 0 => "a" }', 'else => ... が必要'],
  ['enum に無い値', 'enum Color { Red }\nlet c: Color = "Blue"', 'Color 型が必要'],
  ['never の関数が戻る', 'fn f(): never { print(1) }', 'never'],
  ['分割代入のキー間違い', 'let { nmae } = { name: "a" }', 'name のことですか'],
  // ── 修正候補 ──
  ['修正候補(Number)', 'fn calculate(price: number) = price * 2\nlet price = "100"\ncalculate(price)', 'calculate(Number(price))'],
  ['修正候補(??)', 'let xs = [1]\nlet n: number = xs[0]', 'xs[0] ?? 0'],
  // ── モジュール ──
  ['declare module に無い名前', 'declare module "m" { fn a(): number }\nimport { b } from "m"', '"m" には b がありません'],
];

// 関数の外の ?
ok.push(
  ['関数の外の ?(成功)', 'type User = { name: string, password: secret<string> }\nlet user = parse<User>(\'{"name":"Taro","password":"x"}\')?\nprint(user.name, user)', 'Taro { name: \'Taro\', password: [SECRET] }'],
  ['関数の外の ?(null を外す)', 'let xs = [1, 2, 3]\nlet n: number = xs.find(x => x > 1)?\nprint(n + 1)', '3'],
);
// 実行すると止まるもの: [名前, ソース, エラーメッセージに含まれる文字列]
const stops = [
  ['関数の外の ? が Err', 'let r: Result<number, string> = Err("だめ")\nlet v = r?\nprint("ここには来ない")', 'エラーだったので止めました: だめ'],
  ['関数の外の ? が null', 'let n = [1].find(x => x > 5)?\nprint(n)', 'null だったので止めました'],
];

// ── 安全性の仕様の確認(secret の伝播・reveal の流れ・limit・validate)──
ok.push(
  ['secret: コピー・オブジェクト・配列・関数・クロージャ', 'let p: secret<string> = "abc"\nlet c = p\nfn id(x) = x\nlet f = () => p\nprint(c, { p: p }, [p], id(p), f())', "[SECRET] { p: [SECRET] } [ [SECRET] ] [SECRET] [SECRET]"],
  ['secret: JSON と例外', 'let p: secret<string> = "abc"\nprint(JSON.stringify({ p: p }))\nmatch catching(() => { throw Error(p) }) { Ok(_) => print("ok"), Err(e) => print(e) }', '{"p":"[SECRET]"}\n[SECRET]'],
  ['reveal: 関数に渡す・比較・secret に戻す・declassify', `let p: secret<string> = "abc"
fn use(s: string): number = s.length
let ok = false
let back: secret<string> = "x"
let n = 0
unsafe {
  let cfg = { pw: reveal(p) }
  n = use(cfg.pw)
  ok = reveal(p) == "abc"
  back = reveal(p).toUpperCase()
  n = n + reveal(p).length
  let first = declassify(reveal(p).slice(0, 1))
  ok = ok && first == "a"
}
fn token(): secret<string> {
  unsafe { return reveal(p) }
}
print(ok, n, back, token())`, 'true 6 [SECRET] [SECRET]'],
  ['limit: 再帰も止める', 'fn rec(n: number): number = if n == 0 { 0 } else { 1 + rec(n - 1) }\nmatch catching(() => limit { iterations: 100 } { rec(100000) }) { Ok(_) => print("ok"), Err(e) => print(e) }', '繰り返し・呼び出しの回数が上限(100 回)を超えました'],
  ['validate: __proto__ を拒否', 'type U = { name: string }\nprint(parse<U>(\'{"name":"x","__proto__":{"a":1}}\').ok, parse<U>(\'{"name":"x","extra":1}\').ok)', 'false true'],
  ['validate: 入れ子の constructor を拒否', 'type U = { inner: { a: number } }\nmatch parse<U>(\'{"inner":{"a":1,"constructor":{"prototype":{}}}}\') { Ok(_) => print("ok"), Err(e) => print(e) }', '値.inner に危険なキー constructor が含まれています'],
  ['validate: 継承したプロパティは無いとみなす', 'type T = { toString: string }\nmatch parse<T>(\'{}\') { Ok(_) => print("ok"), Err(e) => print(e) }', '値.toString がありません'],
);
stops.push(
  ['validate した関数の戻り値', 'type H = { run: (n: number) => string }\nlet o: unknown = { run: (n: number) => n * 2 }\nmatch validate<H>(o) { Ok(v) => print(v.run(1)), Err(e) => print(e) }', '戻り値 は string のはずですが', true],
);
ok.push(['validate した関数(正しい戻り値)', 'type H = { run: (n: number) => number }\nlet o: unknown = { run: (n: number) => n * 2 }\nmatch validate<H>(o) { Ok(v) => print(v.run(4)), Err(e) => print(e) }', '8']);
bad.push(
  ['reveal: 外の変数へ', 'let p: secret<string> = "abc"\nlet out = ""\nunsafe { out = reveal(p) }', '外の変数 out に入れています'],
  ['reveal: 外の配列へ', 'let p: secret<string> = "abc"\nlet xs = [""]\nunsafe {\n  let v = reveal(p)\n  xs[0] = v\n}', '外にある xs に入れています'],
  ['reveal: push で外へ', 'let p: secret<string> = "abc"\nlet log: string[] = []\nunsafe { log.push("pw=" + reveal(p)) }', 'log に .push() で入れています'],
  ['reveal: 関数から返す', 'let p: secret<string> = "abc"\nfn get(): string {\n  unsafe { return reveal(p) }\n}', '関数から返しています'],
  ['reveal: print', 'let p: secret<string> = "abc"\nunsafe { print(reveal(p)) }', 'print() に渡しています'],
  ['reveal: throw', 'let p: secret<string> = "abc"\nunsafe { throw reveal(p) }', 'throw しています'],
  ['reveal: html に埋め込む', 'let p: secret<string> = "abc"\nunsafe {\n  let h = html"<p>{reveal(p)}</p>"\n}', 'html"..." に埋め込んでいます'],
  ['reveal: クロージャで外へ', 'let p: secret<string> = "abc"\nlet keep = () => ""\nunsafe {\n  let s = reveal(p)\n  keep = () => s\n}', '外の変数 keep に入れています'],
  ['reveal: unsafe を含む関数を外へ', 'let p: secret<string> = "abc"\nlet f = () => { unsafe { return reveal(p) } }', 'unsafe { } の外へ持ち出しています'],
  ['declassify は unsafe の中だけ', 'let x = declassify(1)', 'unsafe { } の中でだけ'],
);

// ── Branded 型 ──
const BRAND = 'type UserId = number & Brand<"UserId">\ntype ProductId = number & Brand<"ProductId">\nfn getUser(id: UserId): string = "user{id}"\n';
ok.push(
  ['Brand: 作って使う', BRAND + 'let id = UserId(42)\nlet n: number = id\nprint(getUser(id), id + 1, n, id == UserId(42))', 'user42 43 42 true'],
  ['Brand: 配列と parse', BRAND + 'let ids: UserId[] = [UserId(1), UserId(2)]\nmatch parse<UserId>("5") { Ok(v) => print(getUser(v), ids), Err(e) => print(e) }', 'user5 [ 1, 2 ]'],
);
bad.push(
  ['Brand: 別の Brand', BRAND + 'getUser(ProductId(1))', 'UserId 型が必要ですが、ProductId 型'],
  ['Brand: ただの number', BRAND + 'getUser(42)', 'getUser(UserId(42))'],
  ['Brand: 別の Brand と比べる', BRAND + 'print(UserId(1) == ProductId(1))', '常に false'],
  ['Brand: & の誤用', 'type X = number & string', 'Brand<"名前"> の形でだけ'],
);

module.exports = { ok, bad, stops };

// ── 第3弾:開発を便利にする機能 ──
ok.push(
  ['with(ネスト)', 'type U = { name: string, p: { city: string, zip: string } }\nlet u: U = { name: "a", p: { city: "大阪", zip: "1" } }\nlet v = u with { name: "b", p.city: "東京" }\nprint(v.name, v.p.city, v.p.zip, u.p.city)', 'b 東京 1 大阪'],
  ['with は readonly も新しいコピーで変えられる', 'type U = { readonly id: number }\nlet u: U = { id: 1 }\nprint((u with { id: 2 }).id, u.id)', '2 1'],
  ['derive', '@derive(Debug, Clone, Equal)\ntype P = { x: number, tags: string[] }\nlet p: P = { x: 1, tags: ["a"] }\nlet q = p.clone()\nq.tags.push("b")\nprint(p.debug(), p.equals(q), p.equals(p.clone()))', 'P { x: 1, tags: ["a"] } false true'],
  ['html は自動でエスケープ', 'let name = "<b>"\nlet items = ["x", "y"]\nlet h = html"<p>{name}</p><ul>{items |> map(i => html"<li>{i}</li>")}</ul>"\nprint(h)', '<p>&lt;b&gt;</p><ul><li>x</li><li>y</li></ul>'],
  ['sql はパラメータにする', 'let id = 5\nlet q = sql"SELECT * FROM t WHERE id = {id} AND s IN ({["a", "b"]})"\nprint(q.text, q.values)', 'SELECT * FROM t WHERE id = $1 AND s IN ($2, $3) [ 5, \'a\', \'b\' ]'],
  ['env の初期値', 'let c = env({\n  NEOJS_TEST_PORT: number = 3000\n  NEOJS_TEST_MODE: "dev" | "prod" = "dev"\n  NEOJS_TEST_KEY: string?\n})\nprint(c.NEOJS_TEST_PORT + 1, c.NEOJS_TEST_MODE, c.NEOJS_TEST_KEY ?? "なし")', '3001 dev なし'],
  ['dbg', 'let n = [1, 2] |> map(x => x * 10) |> dbg() |> sum()\nprint(n)', '[dbg] [1, 2] |> map(x => x * 10)\n  value: [10, 20]\n  type: number[]\n  location: main.njs:1\n30'],
  ['parallel', 'async fn f(x: number) = x\nlet r = await parallel({ a: f(1), b: f(2) })\nlet s: number = r.a + r.b\nprint(s)', '3'],
  ['timeout と catchingAsync', 'let r = await catchingAsync(() => timeout(sleep(50), 5))\nprint(match r { Ok(_) => "間に合った", Err(e) => e.slice(0, 15) })', 'タイムアウトしました(5ms)'],
  ['catching', 'let r = catching(() => JSON.parse(\'{\'))\nprint(match r { Ok(_) => "ok", Err(_) => "読めない" })', '読めない'],
);
bad.push(
  ['with の打ち間違い', 'let u = { name: "a" }\nlet v = u with { nmae: "b" }', 'name のことですか'],
  ['with の型', 'let u = { age: 1 }\nlet v = u with { age: "2" }', 'age には number 型が必要'],
  ['with で null かもしれない所', 'type U = { p?: { c: string } }\nlet u: U = {}\nlet v = u with { p.c: "x" }', 'null かもしれない'],
  ['derive していないメソッド', '@derive(Debug)\ntype P = { x: number }\nlet p: P = { x: 1 }\np.equals(p)', 'プロパティ equals がありません'],
  ['ない derive', '@derive(Hash)\ntype P = { x: number }', '@derive(Hash) はありません'],
  ['html にオブジェクト', 'let u = { a: 1 }\nlet h = html"<p>{u}</p>"', 'html の中に { a: number } 型は埋め込めません'],
  ['html の閉じ忘れ', 'let h = html"<div><p>x</div>"', '先に <p> を閉じる'],
  ['env にオブジェクト型', 'let c = env({ X: { a: number } })', '環境変数の型には'],
  ['env の初期値の型', 'let c = env({ PORT: number = "80" })', '環境変数 PORT の初期値'],
  ['parallel に Promise でない値', 'let r = parallel({ a: 1 })', 'Promise を渡して'],
  ['関数の中の test', 'fn f() {\n  test "x" { }\n}', '一番外側'],
);

// ── 0.2:安全性・標準ライブラリ・境界条件 ──
const SEC = [
  // セキュリティ
  ['html: javascript: の URL を無効化', 'let u = "javascript:alert(1)"\nprint(html"<a href=\\"{u}\\">x</a>")', '<a href="about:invalid#unsafe-url">x</a>'],
  ['html: 属性の中の引用符', 'let t = "\\" onmouseover=\\"x"\nprint(html"<p title=\\"{t}\\">a</p>")', '<p title="&quot; onmouseover=&quot;x">a</p>'],
  ['html: 相対 URL はそのまま', 'let id = 5\nprint(html"<a href=\\"/u/{id}\\">x</a>")', '<a href="/u/5">x</a>'],
  ['sql: 識別子と方言', 'import { sqlIdent, sqlFor } from "neo:sql"\nlet c = sqlIdent("users.name")\nlet q = sql"SELECT {c} FROM t WHERE id IN ({[1, 2]})"\nprint(q.text)\nprint(sqlFor(q, "mysql").text)', 'SELECT "users"."name" FROM t WHERE id IN ($1, $2)\nSELECT `users`.`name` FROM t WHERE id IN (?, ?)'],
  ['sql: 識別子の不正な文字', 'import { sqlIdent } from "neo:sql"\nprint(catching(() => sqlIdent("a; DROP TABLE t")).ok)', 'false'],
  ['sql: 空の配列', 'let xs: number[] = []\nprint(catching(() => sql"SELECT 1 WHERE id IN ({xs})").ok)', 'false'],
  ['validate: 再帰する型', 'type T = { v: number, kids: T[] }\nprint(validate<T>(JSON.parse(\'{"v":1,"kids":[{"v":2,"kids":[]}]}\')).ok)\nprint(match validate<T>(JSON.parse(\'{"v":1,"kids":[{"v":"x","kids":[]}]}\')) { Ok(_) => "", Err(e) => e })', 'true\n値.kids[0].v は number のはずですが、"x"(string) です'],
  ['timeout は処理を止める', 'let steps = 0\nasync fn work(s: AbortSignal): Promise<void> {\n  while !s.aborted { await sleep(5)\n steps += 1 }\n}\nlet r = await catchingAsync(() => timeout(s => work(s), 30))\nawait sleep(30)\nlet at = steps\nawait sleep(30)\nprint(r.ok, steps == at)', 'false true'],
  ['retry は対象のエラーだけ', 'let n = 0\nlet r = await catchingAsync(() => retry(5, async () => {\n  n += 1\n  throw Error("致命的")\n}, { retryIf: m => m.includes("一時的") }))\nprint(n)', '1'],
  ['defer は失敗しても全部動く', 'fn f() {\n  defer print("1")\n  defer { throw Error("defer で失敗") }\n  defer print("3")\n}\nprint(catching(() => f()).ok)', '3\n1\nfalse'],
  ['async 関数の defer で await', 'async fn f(): Promise<void> {\n  defer { await sleep(1)\n print("後始末") }\n  print("本体")\n}\nawait f()', '本体\n後始末'],
  ['clone と循環参照', '@derive(Clone, Equal)\ntype N = { name: string, next: N? }\nlet a: N = { name: "a", next: null }\nlet b = a.clone()\nprint(b.equals(a), b.next ?? "なし")', 'true なし'],
  // secret / untrusted / frozen / track / limit
  ['secret は表示されない', 'type U = { name: string, pw: secret<string> }\nlet u: U = { name: "a", pw: "p" }\nprint(u.pw, JSON.stringify(u))', '[SECRET] {"name":"a","pw":"[SECRET]"}'],
  ['secret の比較とハッシュ', 'let a: secret<string> = "x"\nlet b: secret<string> = "x"\nprint(secretEquals(a, b), hash(a).slice(0, 8))', 'true 2d711642'],
  ['unsafe の中で reveal', 'let p: secret<string> = "abc"\nunsafe { print(reveal(p).length) }', '3'],
  ['validate は secret を包む', 'type L = { pw: secret<string> }\nlet r = validate<L>(JSON.parse(\'{"pw":"x"}\'))\nprint(match r { Ok(v) => JSON.stringify(v), Err(e) => e })', '{"pw":"[SECRET]"}'],
  ['untrusted を検証して使う', 'let s: untrusted<string> = JSON.parse(\'"abc"\')\nfn f(x: string) = x.length\nlet n = match validate<string>(s) { Ok(v) => f(v), Err(_) => 0 }\nprint(n, html"<b>{s}</b>")', '3 <b>abc</b>'],
  ['frozen は中まで変更できない', 'let c = frozen { db: { port: 1 } }\nlet d = c with { db.port: 2 }\nprint(c.db.port, d.db.port, Object.isFrozen(c.db))', '1 2 true'],
  ['track と元に戻す', 'let a = { n: 1, s: "x" }\nlet r = track a with { n: 2 }\nprint(showChanges(r.changes))\nprint(applyChanges(r.value, r.changes, "undo").n)', 'n: 1 -> 2\n1'],
  ['limit は無限ループを止める', 'let r = catching(() => limit { iterations: 100 } {\n  while true { }\n  0\n})\nprint(r.ok)', 'false'],
  ['limit の値', 'let v = limit { iterations: 1000 } { 1 + 2 }\nprint(v)', '3'],
  // using
  ['using は逆順に閉じる', 'fn res(n: string) = { close: () => print("close {n}") }\nfn f() {\n  using a = res("a")\n  using b = res("b")\n  print("body")\n}\nf()', 'body\nclose b\nclose a'],
  ['using は例外でも閉じる', 'fn res() = { dispose: () => print("dispose") }\nfn f() {\n  using r = res()\n  throw Error("x")\n}\nprint(catching(() => f()).ok)', 'dispose\nfalse'],
  // 標準ライブラリ
  ['neo:array', 'import { groupBy, sortBy, unique, chunk, zip } from "neo:array"\nlet g = groupBy(["a", "bb", "c"], s => "{s.length}")\nprint(g |> map(x => x.items.length), sortBy([3, 1, 2], x => x), unique([1, 1]), chunk([1, 2, 3], 2), zip([1], ["a"]))', '[ 2, 1 ] [ 1, 2, 3 ] [ 1 ] [ [ 1, 2 ], [ 3 ] ] [ { first: 1, second: \'a\' } ]'],
  ['neo:result', 'import { unwrapOr, mapResult } from "neo:result"\nlet r: Result<number, string> = Err("x")\nprint(unwrapOr(r, 0), unwrapOr(mapResult(Ok(2), n => n * 10), 0))', '0 20'],
  ['neo:fs と using', 'import { openFile, readText } from "neo:fs"\nlet p = "/tmp/neojs-using-test.txt"\nfn w() {\n  using f = openFile(p)\n  f.write("hi")\n}\nw()\nprint(match readText(p) { Ok(t) => t.slice(-2), Err(e) => e })', 'hi'],
  // 型推論の境界
  ['推論: 空配列をジェネリック関数に渡す', 'fn first<T>(xs: T[]): T? = xs[0]\nlet e = first([])\nprint(e ?? "空")', '空'],
  ['推論: 再帰する型の関数', 'type L = { v: number, next: L? }\nfn total(l: L?): number = if l == null { 0 } else { l.v + total(l.next) }\nprint(total({ v: 1, next: { v: 2, next: null } }))', '3'],
  ['推論: ユニオンの配列', 'let xs = [1, "a"]\nfn f(x: number | string) = "{x}"\nprint(xs |> map(f) |> join(""))', '1a'],
  ['推論: 高階関数の連鎖', 'fn twice(f) = x => f(f(x))\nlet add1 = (n: number) => n + 1\nlet r: number = twice(twice(add1))(0)\nprint(r)', '4'],
  ['推論: if 式の null', 'fn f(b: boolean) = if b { "x" } else { null }\nlet r: string? = f(false)\nprint(r ?? "null")', 'null'],
  // JavaScript との互換性
  ['JS: Math と JSON', 'print(Math.max(1, 3), JSON.stringify({ a: [1, 2] }))', '3 {"a":[1,2]}'],
  ['JS: 日本語の識別子とスプレッド', 'let 配列 = [1, 2]\nlet 合計 = Math.max(...配列)\nprint(合計)', '2'],
  ['JS: async の順番', 'async fn f(n: number): Promise<number> {\n  await sleep(10 - n)\n  print(n)\n  n\n}\nawait Promise.all([f(1), f(5)])', '5\n1'],
  ['JS: 厳密な比較', 'print(0 == 0, "1" == "1", null == null)', 'true true true'],
];
const SEC_BAD = [
  ['html: script の中', 'let x = "a"\nlet h = html"<script>var a = \\"{x}\\"</script>"', '<script> の中には'],
  ['html: イベント属性', 'let x = "a"\nlet h = html"<b onclick=\\"{x}\\">a</b>"', 'イベント属性 onclick'],
  ['html: 引用符のない属性', 'let x = "a"\nlet h = html"<b class={x}>a</b>"', '" " で囲んで'],
  ['html: style 属性', 'let x = "a"\nlet h = html"<b style=\\"{x}\\">a</b>"', 'style 属性'],
  ['SQL を文字列で組み立て(厳格)', '// neojs: strict\nlet id = 1\nlet q = "SELECT * FROM t WHERE id = {id}"\nfn f(): Result<number, string> = Ok(1)\nf()', 'Result を使っていません'],
  ['secret を文字列に埋め込む', 'let p: secret<string> = "x"\nprint("pw: {p}")', 'secret の値は文字列に埋め込めません'],
  ['secret を string として使う', 'let p: secret<string> = "x"\nlet s: string = p', 'reveal(p)'],
  ['secret を == で比べる', 'let p: secret<string> = "x"\nprint(p == p)', 'secretEquals'],
  ['reveal は unsafe の中だけ', 'let p: secret<string> = "x"\nprint(reveal(p))', 'unsafe { } の中でだけ'],
  ['@unsafe の関数', '@unsafe\nfn rawQuery(q: string) = q\nrawQuery("x")', 'unsafe { } の中でだけ'],
  ['untrusted をそのまま使う', 'let s: untrusted<string> = JSON.parse(\'"a"\')\nfn f(x: string) = x\nf(s)', 'validate<string>(s)?'],
  ['untrusted のプロパティ', 'let s: untrusted<string> = JSON.parse(\'"a"\')\nprint(s.length)', '検証していない値'],
  ['frozen は変更できない', 'let c = frozen { a: 1 }\nc.a = 2', 'readonly なので変更できません'],
  ['厳格モードの any', '// neojs: strict\nlet x: any = 1', '厳格モードでは any'],
  ['厳格モードの as', '// neojs: strict\nlet x = JSON.parse("1") as number', '厳格モードでは'],
  ['limit の書き方', 'let v = limit { memory: 1 } { 1 }', 'time(ミリ秒)と iterations'],
  ['track の書き方', 'let a = { n: 1 }\nlet r = track a', 'track 値 with'],
  ['using できない値', 'fn f() {\n  using x = 1\n}', 'dispose() か close()'],
  ['ない標準モジュール', 'import { x } from "neo:arrays"', 'neo:array のことですか'],
  ['http の型引数の場所', 'let r = [1].map<number>(x => x)', '型引数 <...> はここでは使えません'],
];
ok.push(...SEC);
bad.push(...SEC_BAD);

// ── 権限・保証レベル・時間・Typestate ──
ok.push(
  ['capability の範囲内', 'import { readText } from "neo:fs"\ncapability FileRead { paths: ["/tmp/"] }\nfn load(p: string): Result<string, string> requires FileRead = readText(p)\nprint(load("/tmp/neojs-using-test.txt").ok)', 'true'],
  ['capability の範囲外は実行時に拒否', 'import { readText } from "neo:fs"\ncapability FileRead { paths: ["/tmp/neojs-only/"] }\nfn load(p: string): Result<string, string> requires FileRead = readText(p)\nprint(catching(() => load("/etc/hostname")).ok)', 'false'],
  ['Duration と Instant', 'let d = 1.5.seconds + 500.ms\nlet start: Instant = now()\nlet end = start + d\nprint(d.toSeconds(), (end - start).toMillis(), end > start, (2.minutes / 30.seconds))', '2 2000 true 4'],
  ['sleep と timeout に Duration', 'await sleep(5.ms)\nlet r = await catchingAsync(() => timeout(sleep(50), 10.ms))\nprint(r.ok)', 'false'],
  ['timeout は後始末を待つ', 'let log: string[] = []\nasync fn work(s: AbortSignal): Promise<void> {\n  defer log.push("後始末")\n  await sleep(1000, s)\n}\nlet r = await catchingAsync(() => timeout(s => work(s), 10))\nprint(r.ok, log)', 'false [ \'後始末\' ]'],
  ['Typestate', 'type Conn<S> = { host: string }\nfn open(c: Conn<"closed">): Conn<"open"> = { host: c.host }\nfn send(c: Conn<"open">, m: string) = "{c.host}: {m}"\nlet c: Conn<"closed"> = { host: "db" }\nprint(send(open(c), "hi"))', 'db: hi'],
  ['@deprecatedSince と @experimental は警告だけ', '@deprecatedSince("0.3")\nfn a() = 1\n@experimental\nfn b() = 2\nprint(a() + b())', '3'],
  ['@pure', '@pure\nfn add(a: number, b: number) = a + b\nprint(add(1, 2))', '3'],
);
bad.push(
  ['secure: requires のない関数', '// neojs: secure\nimport { readText } from "neo:fs"\ncapability FileRead { paths: ["./"] }\nfn f() = readText("a")', 'FileRead の権限が必要です'],
  ['secure: 許可していない権限', '// neojs: secure\nfn f(): string requires Network = "x"', 'Network は capability で許可されていません'],
  ['secure: as', '// neojs: secure\nlet x = JSON.parse("1") as number', 'secure モードでは as は'],
  ['secure: 型のない import', '// neojs: secure\nimport { x } from "lodash"', '型のない "lodash"'],
  ['ない権限の名前', 'fn f() requires Netwrok = 1', 'Network のことですか'],
  ['test の deny で権限を使う', 'import { readText } from "neo:fs"\ncapability FileRead { paths: ["./"] }\ntest "x" deny FileRead {\n  readText("a")\n}', 'FileRead の権限が必要です'],
  ['決定的実行モード', '// neojs: deterministic\nlet t = now()', '決定的実行モードでは'],
  ['決定的実行モードの乱数', '// neojs: deterministic\nlet r = Math.random()', '決定的実行モードでは'],
  ['audited: 警告もエラーに', '// neojs: audited\nlet n = 0\nasync fn f(): Promise<void> {\n  await sleep(1)\n  n += 1\n}', '[audited]'],
  ['Duration と数値を足す', 'let x = 5 + 2.seconds', '5.seconds や 100.ms'],
  ['Instant どうしを足す', 'let a = now()\nlet b = a + a', 'Instant と Instant は + で'],
  ['Typestate の取り違え', 'type Conn<S> = { host: string }\nfn send(c: Conn<"open">) = c.host\nlet c: Conn<"closed"> = { host: "db" }\nsend(c)', 'Conn<"open"> 型が必要ですが、Conn<"closed"> 型'],
  ['@mustUse', '@mustUse\nfn calc() = 1\ncalc()', '戻り値は使ってください'],
  ['@pure で print', '@pure\nfn f(x: number) {\n  print(x)\n  x\n}', '@pure の関数では print'],
  ['@pure で外の変数', 'let total = 0\n@pure\nfn f(x: number) {\n  total += x\n  x\n}', '関数の外の total'],
);
