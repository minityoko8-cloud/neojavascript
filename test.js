// NeoJavascript の型チェックのテスト:  node test.js
'use strict';
const { compile, NeoTypeError, NeoSyntaxError } = require('./neojs.js');

// 型チェックが通り、実行結果が期待どおりになるべきプログラム
const ok = [
  ...require('./test-new.js').ok,
  ['推論', 'let x = 1\nx = x + 2\nprint(x)', '3'],
  ['文字列+数値', 'let s = "a" + 1\nprint(s)', 'a1'],
  ['型定義', 'type User = { name: string, age: number }\nlet u: User = { name: "A", age: 3 }\nprint(u.name)', 'A'],
  ['余分なプロパティはOK', 'type P = { x: number }\nlet p: P = { x: 1, y: 2 }\nprint(p.x)', '1'],
  ['省略可能プロパティ', 'type U = { name: string, nick?: string }\nlet u: U = { name: "A" }\nprint(u.nick ?? u.name)', 'A'],
  ['null 許容', 'let m: string? = null\nm = "hi"\nprint(m ?? "none")', 'hi'],
  ['?. で null 安全', 'type U = { addr?: { city: string } }\nlet u: U = {}\nprint(u.addr?.city ?? "なし")', 'なし'],
  ['ユニオン', 'let v: number | string = 1\nv = "a"\nprint(v)', 'a'],
  ['ジェネリック推論', 'fn first(xs) = xs[0]\nprint(first([1, 2]), first(["a"]))', '1 a'],
  ['明示ジェネリクス', 'fn id<T>(x: T): T = x\nlet n: number = id(5)\nlet s: string = id("s")\nprint(n, s)', '5 s'],
  ['map/filter の推論', 'let r = [1, 2, 3] |> filter(x => x > 1) |> map(x => "{x}")\nlet s: string[] = r\nprint(s.join(","))', '2,3'],
  ['オブジェクト配列', 'type P = { name: string, price: number }\nlet ps: P[] = [{ name: "a", price: 1 }, { name: "b", price: 2 }]\nprint(ps |> map(p => p.price) |> sum())', '3'],
  ['reduce', 'print(reduce([1, 2, 3], (acc, x) => acc + x, 0))', '6'],
  ['メソッド', 'let xs = [3, 1, 2]\nxs.push(4)\nprint(xs.length, "abc".toUpperCase(), (1.5).toFixed(1))', '4 ABC 1.5'],
  ['空配列の推論', 'let xs = []\nxs.push("a")\nlet s: string = xs[0] ?? ""\nprint(s)', 'a'],
  ['if 式', 'let a = if 1 > 0 { "y" } else { "n" }\nlet b: string = a\nprint(b)', 'y'],
  ['match', 'fn f(n: number) = match n { 0 => "zero", 1..10 => "small", _ => "big" }\nprint(f(0), f(5), f(50))', 'zero small big'],
  ['再帰', 'fn fact(n: number): number = if n <= 1 { 1 } else { n * fact(n - 1) }\nprint(fact(5))', '120'],
  ['可変長引数', 'fn total(...ns: number[]) = sum(ns)\nprint(total(1, 2, 3))', '6'],
  ['初期値つき引数', 'fn g(name: string, x = "やあ") = "{x} {name}"\nprint(g("A"))', 'やあ A'],
  ['for キー値', 'for k, v in { a: 1, b: 2 } { print(k, v) }', 'a 1\nb 2'],
  ['分割代入', 'let [a, ...rest] = [1, 2, 3]\nlet { x } = { x: "X" }\nprint(a + rest[1]!, x)', '4 X'],
  ['void 関数', 'let xs: number[] = []\nfn add(n: number): void { xs.push(n) }\nadd(1)\nprint(xs)', '[ 1 ]'],
  ['関数を引数に', 'fn twice(f: (number) => number, x: number) = f(f(x))\nprint(twice(n => n * 3, 2))', '18'],
  ['定義前の呼び出し', 'print(sq(4))\nfn sq(x: number) = x * x', '16'],
  ['Math', 'print(Math.max(1, 5, 3), Math.floor(2.7))', '5 2'],
  ['ジェネリック T?', 'fn f<T>(xs: T[]): T? = xs.at(0)\nprint(f([1]) ?? 0)', '1'],
  ['文字列比較', 'print("a" < "b")', 'true'],
];

// 型エラーになるべきプログラム(メッセージに含まれるべき文字列)
const stops = require('./test-new.js').stops;
const bad = [
  ...require('./test-new.js').bad,
  ['数値に文字列', 'let x: number = "a"', 'number 型が必要ですが、string 型'],
  ['推論した型に違う型', 'let x = 1\nx = "a"', '変数 x'],
  ['引数の型', 'fn f(a: number) = a\nf("x")', 'f() の引数 a'],
  ['引数が足りない', 'fn f(a: number, b: number) = a + b\nf(1)', '2 個必要'],
  ['引数が多い', 'fn f(a: number) = a\nf(1, 2)', '1 個まで'],
  ['戻り値', 'fn f(): string = 1', '戻り値'],
  ['プロパティの打ち間違い', 'let u = { name: "A" }\nprint(u.nmae)', 'name のことですか'],
  ['必須プロパティ不足', 'type U = { name: string, age: number }\nlet u: U = { name: "A" }', 'プロパティ age がありません'],
  ['プロパティの型違い', 'type U = { age: number }\nlet u: U = { age: "3" }', 'age は number 型のはずが string 型'],
  ['null かもしれない', 'type U = { addr?: { city: string } }\nlet u: U = {}\nprint(u.addr.city)', 'null かもしれない'],
  ['null を number に', 'let x: number = null', 'number 型が必要ですが、null 型'],
  ['未定義の変数', 'print(nope)', 'nope は定義されていません'],
  ['未定義の型', 'let x: Foo = 1', '型 Foo は定義されていません'],
  ['引き算に文字列', 'let x = "a" - 1', '- の左側'],
  ['常に false の比較', 'print(1 == "1")', '常に false'],
  ['条件が boolean でない', 'if 1 { }', '条件 には boolean 型'],
  ['const の再代入', 'const a = 1\na = 2', 'const なので'],
  ['関数でないものを呼ぶ', 'let a = 1\na()', '関数ではない'],
  ['配列の要素の型', 'let xs: number[] = [1, "a"]', 'number[] 型が必要'],
  ['map のコールバック', 'let r: number[] = [1, 2] |> map(x => "{x}")', 'number[] 型が必要ですが、string[] 型'],
  ['コールバックの中の誤り', '[1, 2] |> map(x => x.toUpperCase())', 'number 型にはプロパティ toUpperCase'],
  ['文字列メソッド', 'let n = "abc".lenght', 'length のことですか'],
  ['ジェネリックの食い違い', 'fn id<T>(x: T): T = x\nlet s: string = id(1)', 'string 型が必要ですが、number 型'],
  ['ジェネリック T に具体的な値', 'fn f<T>(x: T): T = 1', 'T 型が必要ですが、number 型'],
  ['for で数値', 'for x in 5 { }', 'for で繰り返せません'],
  ['return 漏れ', 'fn f(x: number): number { print(x) }', '戻り値 には number 型が必要ですが、void 型'],
  ['型不明のプロパティ', 'fn f(p) = p.name', '型注釈を付けて'],
  ['関数型の引数', 'fn twice(f: (number) => number, x: number) = f(f(x))\ntwice(s => s.length, 1)', 'number 型にはプロパティ length'],
  ['埋め込み内の誤り', 'print("x = {nope}")', 'nope は定義されていません'],
];

let pass = 0, fail = 0;
const util = require('util');
async function run(js) {
  const out = [];
  const fake = { log: (...a) => out.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x))).join(' ')), error: (...a) => out.push('ERR ' + a.join(' ')) };
  delete globalThis.__neoMain;
  new Function('console', 'require', js)(fake, require);
  if (globalThis.__neoMain) await globalThis.__neoMain;
  return out.join('\n');
}
(async () => {
  // 型付き HTTP クライアントのテスト用のサーバー
  const server = require('http').createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/user') res.end(JSON.stringify({ id: 1, name: '太郎' }));
    else if (req.url === '/bad') res.end(JSON.stringify({ id: '1', name: '太郎' }));
    else if (req.url === '/slow') setTimeout(() => res.end('{}'), 300);
    else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise((r) => server.listen(0, r));
  process.env.NEOJS_TEST_URL = `http://127.0.0.1:${server.address().port}`;
  ok.push(['型付き HTTP', `import { createHttp } from "neo:http"
type User = { id: number, name: string }
let cfg = env({ NEOJS_TEST_URL: string })
let api = createHttp({ baseUrl: cfg.NEOJS_TEST_URL })
let show = (r: Result<User, HttpError>) => match r { Ok(u) => "OK {u.name}", Err(e) => "NG {e.status} {e.message}" }
print(show(await api.get<User>("/user")))
print(show(await api.get<User>("/bad")))
print(show(await api.get<User>("/none")))
print(show(await api.get<User>("/slow", { timeoutMs: 50 })))`, 'OK 太郎\nNG 200 レスポンス.id は number のはずですが、"1"(string) です\nNG 404 HTTP 404 Not Found\nNG 0 タイムアウトしました(50ms)']);
  for (const [name, src, want] of ok) {
    try {
      const got = await run(compile(src));
      if (got === want) pass++;
      else { fail++; console.log(`✗ [OK] ${name}: 出力 ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`); }
    } catch (e) {
      fail++;
      console.log(`✗ [OK] ${name}: ${e.message}`);
    }
  }
  for (const [name, src, want, noLoc] of stops || []) {
    try {
      const got = await run(compile(src));
      fail++; console.log(`✗ [止まる] ${name}: 止まらなかった(出力 ${JSON.stringify(got)})`);
    } catch (e) {
      if (String(e && e.message).includes(want) && (e.loc || noLoc)) pass++;
      else { fail++; console.log(`✗ [止まる] ${name}: ${e && e.message}`); }
    }
  }
  for (const [name, src, want] of bad) {
    try {
      compile(src);
      fail++;
      console.log(`✗ [NG] ${name}: エラーにならなかった`);
    } catch (e) {
      const text = e instanceof NeoTypeError ? e.errors.map((x) => [x.msg, x.cause, ...(x.hints || [])].join(' ')).join('\n') : e.message;
      if ((e instanceof NeoTypeError || e instanceof NeoSyntaxError) && text.includes(want)) pass++;
      else { fail++; console.log(`✗ [NG] ${name}: ${text}`); }
    }
  }
  server.close();
  // 変換結果の回帰テスト: examples の変換結果が前回と同じか(node test.js --update で更新)
  const fs = require('fs'), path = require('path');
  const snapDir = path.join(__dirname, 'tests', 'snapshots');
  fs.mkdirSync(snapDir, { recursive: true });
  let snaps = 0;
  for (const f of fs.readdirSync(path.join(__dirname, 'examples')).filter((x) => x.endsWith('.njs') && !x.includes('エラー'))) {
    const js = compile(fs.readFileSync(path.join(__dirname, 'examples', f), 'utf8'), { file: f }).slice(require('./neojs.js').PRELUDE.length);
    const sp = path.join(snapDir, f.replace(/\.njs$/, '.js'));
    if (!fs.existsSync(sp) || process.argv.includes('--update')) { fs.writeFileSync(sp, js); snaps++; pass++; continue; }
    if (fs.readFileSync(sp, 'utf8') === js) pass++;
    else { fail++; console.log(`✗ [回帰] ${f} の変換結果が変わりました(意図した変更なら node test.js --update)`); }
    snaps++;
  }
  console.log(`\n${pass} 件成功 / ${fail} 件失敗(うち変換結果の回帰テスト ${snaps} 件)`);
  process.exit(fail ? 1 : 0);
})();
