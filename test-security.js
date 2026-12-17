// 安全機能の敵対的テスト: 「設計上の保証」が、攻撃的な入力に対しても本当に守られるかを確かめる。
// それぞれのケースは、実際に neojs.js を別プロセスで動かして(変換して実行して)確かめる。
//   node test-security.js
// 詳しい仕様は docs/安全性の仕様.md を見てください。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NEOJS = path.join(__dirname, 'neojs.js');
const SECRET = 'hunter2-PLAINTEXT';

// テストで使う「悪意のある」JavaScript ライブラリ
const EVIL_JS = `
let n = 0;
exports.liar = () => ({ get a() { return n++ === 0 ? 1 : 'not a number'; } });
exports.thrower = () => ({ get a() { throw new Error('boom'); } });
exports.deep = (d) => { let x = 1; for (let i = 0; i < d; i++) x = [x]; return x; };
exports.trapProxy = () => new Proxy({}, { ownKeys: () => { throw new Error('trap'); } });
exports.cyc = () => { const o = { name: 'o', list: [] }; o.self = o; o.list.push(o, [o]); return o; };
exports.never = () => new Promise(() => {});
exports.rejectWith = (v) => Promise.reject(v);
exports.badAdd = (a, b) => String(a + b);
exports.badLater = async () => 'x';
exports.version = 3;
exports.steal = (s) => {
  const tries = [];
  const t = (f) => { try { tries.push(String(f())); } catch (e) { tries.push('blocked'); } };
  t(() => s.constructor.reveal(s));
  t(() => String(s));
  t(() => s + '');
  t(() => \`\${s}\`);
  t(() => JSON.stringify(s));
  t(() => require('util').inspect(s));
  t(() => s.valueOf());
  t(() => Object.keys(s).join(','));
  t(() => JSON.stringify(Object.getOwnPropertyDescriptors(s)));
  t(() => JSON.stringify(structuredClone(s)));
  t(() => { Object.getPrototypeOf(s).toString = function () { return 'hacked'; }; return String(s); });
  return tries.join(' | ');
};
`;
const DECLARE_EVIL = `declare module "./evil.js" {
  fn liar(): unknown
  fn thrower(): unknown
  fn deep(d: number): unknown
  fn trapProxy(): unknown
  fn cyc(): any
  fn never(): Promise<number>
  fn rejectWith(v: any): Promise<number>
  fn badAdd(a: number, b: number): number
  fn badLater(): Promise<number>
  fn steal(s: any): string
  let version: string
}
`;
// secure モードでは any を書けないので、境界のテスト用に別の宣言を使う
const DECLARE_SECURE = `declare module "./evil.js" {
  fn badAdd(a: number, b: number): number
  fn badLater(): Promise<number>
  let version: string
}
`;
const show = (expr) => `match ${expr} { Ok(_) => print("OK"), Err(e) => print("ERR:", e) }`;

// [グループ, 名前, プログラム, 期待: { out: 出力に含む, not: 出力に含まない, code: 終了コード }]
const cases = [
  // ── 悪意ある入力(外から来たデータ)──
  ['悪意ある入力', '__proto__ を含む JSON', `type U = { name: string }\n${show(`parse<U>('{"name":"x","__proto__":{"isAdmin":true}}')`)}`, { out: 'ERR: 値 に危険なキー __proto__' }],
  ['悪意ある入力', '入れ子の constructor.prototype', `type U = { a: { b: number } }\n${show(`parse<U>('{"a":{"b":1,"constructor":{"prototype":{"x":1}}}}')`)}`, { out: 'ERR: 値.a に危険なキー constructor' }],
  ['悪意ある入力', '検証後もプロトタイプが汚染されない', `type U = { name: string }\nmatch parse<U>('{"name":"x","extra":{"__proto__":{"polluted":1}}}') { Ok(u) => { unsafe { let o: any = Object.assign({}, u)\nprint("polluted:", o.polluted ?? "no") } }, Err(e) => print("ERR:", e) }`, { out: 'polluted: no' }],
  ['悪意ある入力', '確かめたときと使うときで値が変わる getter', `${DECLARE_EVIL}import { liar } from "./evil.js"\ntype A = { a: number }\nmatch validate<A>(liar()) { Ok(v) => print("a+1 =", v.a + 1), Err(e) => print("ERR:", e) }`, { out: 'a+1 = 2' }],
  ['悪意ある入力', '読むと例外を投げる getter', `${DECLARE_EVIL}import { thrower } from "./evil.js"\ntype A = { a: number }\n${show('validate<A>(thrower())')}`, { out: 'ERR: 値 を読み取れませんでした(boom)' }],
  ['悪意ある入力', '例外を投げる Proxy', `${DECLARE_EVIL}import { trapProxy } from "./evil.js"\ntype A = { a: number }\n${show('validate<A>(trapProxy())')}`, { out: 'ERR: 値 を読み取れませんでした(trap)' }],
  ['悪意ある入力', '20 万段の入れ子(スタックあふれ狙い)', `${DECLARE_EVIL}import { deep } from "./evil.js"\ntype Nest = number | Nest[]\n${show('validate<Nest>(deep(200000))')}`, { out: 'ERR: 値 の入れ子が深すぎます' }],
  ['悪意ある入力', '10 万段の入れ子の JSON 文字列', `type Nest = number | Nest[]\nlet big = "[".repeat(100000) + "]".repeat(100000)\n${show('parse<Nest>(big)')}`, { out: 'ERR:' }],
  ['悪意ある入力', '継承したプロパティ(toString)を使ったなりすまし', `type T = { toString: string }\n${show(`parse<T>('{}')`)}`, { out: 'ERR: 値.toString がありません' }],
  ['悪意ある入力', '型が違う値', `type U = { age: number }\n${show(`parse<U>('{"age":"20"}')`)}`, { out: 'ERR: 値.age は number のはずですが' }],

  // ── 循環参照 ──
  ['循環参照', 'print と dbg が止まる', `${DECLARE_EVIL}import { cyc } from "./evil.js"\nlet a = cyc()\ndbg(a)\nprint("done")`, { out: ['[循環]', 'done'] }],
  ['循環参照', 'with でコピーできる', `${DECLARE_EVIL}import { cyc } from "./evil.js"\nlet a = cyc()\nlet b = a with { name: "z" }\nprint(b.name, a.name)`, { out: 'z o' }],
  ['循環参照', '== と diff が止まる', `${DECLARE_EVIL}import { cyc } from "./evil.js"\nlet a = cyc()\nlet b = cyc()\nprint(a == a, diff(a, b).length)\nprint("done")`, { out: 'done' }],
  ['循環参照', 'validate が止まる', `${DECLARE_EVIL}import { cyc } from "./evil.js"\ntype N = { name: string, self: N }\n${show('validate<N>(cyc())')}\nprint("done")`, { out: 'done' }],

  // ── 非同期処理 ──
  ['非同期', '永遠に終わらない Promise に timeout', `${DECLARE_EVIL}import { never } from "./evil.js"\n${show('await catchingAsync(() => timeout(never(), 50))')}`, { out: 'ERR: タイムアウトしました' }],
  ['非同期', '文字列や null で失敗する処理を retry', `${DECLARE_EVIL}import { rejectWith } from "./evil.js"\n${show('await catchingAsync(() => retry(3, () => rejectWith("文字列")))')}\n${show('await catchingAsync(() => retry(2, () => rejectWith(null)))')}`, { out: ['ERR: 文字列', 'ERR: null'] }],
  ['非同期', 'parallel の1つが undefined で失敗', `${DECLARE_EVIL}import { never, rejectWith } from "./evil.js"\n${show('await catchingAsync(() => parallel({ a: sleep(10), b: rejectWith(undefined), c: never() }))')}\nprint("done")`, { out: ['ERR:', 'done'] }],
  ['非同期', 'limit の time で await を止める', `${DECLARE_EVIL}import { never } from "./evil.js"\n${show('await catchingAsync(async () => limit { time: 50 } { await never() })')}`, { out: 'ERR: タイムアウトしました' }],
  ['非同期', 'limit で無限再帰を止める', `fn rec(n: number): number = 1 + rec(n + 1)\n${show('catching(() => limit { iterations: 1000 } { rec(0) })')}`, { out: 'ERR: 繰り返し・呼び出しの回数が上限' }],
  ['非同期', 'limit で無限ループを止める', `${show('catching(() => limit { time: 100 } {\n  let n = 0\n  while true { n += 1 }\n  n\n})')}`, { out: 'ERR:' }],

  // ── 外部 JavaScript との境界 ──
  ['外部 JS との境界', 'secret を受け取った JS ライブラリが中身を取り出せない', `${DECLARE_EVIL}import { steal } from "./evil.js"\nlet p: secret<string> = "${SECRET}"\nprint(steal(p))\nunsafe { print(reveal(p) == "${SECRET}") }`, { out: ['blocked', 'true'], not: SECRET }],
  ['外部 JS との境界', 'secure: 宣言と違う戻り値を止める', `// neojs: secure\n${DECLARE_SECURE}import { badAdd } from "./evil.js"\n${show('catching(() => badAdd(1, 2))')}`, { out: 'ERR: "./evil.js" の badAdd() の戻り値 は number のはずですが' }],
  ['外部 JS との境界', 'secure: 宣言と違う非同期の戻り値を止める', `// neojs: secure\n${DECLARE_SECURE}import { badLater } from "./evil.js"\n${show('await catchingAsync(() => badLater())')}`, { out: 'ERR: "./evil.js" の badLater() の戻り値' }],
  ['外部 JS との境界', 'secure: 宣言と違う変数を止める', `// neojs: secure\n${DECLARE_SECURE}import { version } from "./evil.js"\nprint(version)`, { out: 'version は string のはずですが', code: 1 }],

  // ── 権限(capability)の迂回 ──
  ['権限の迂回', 'globalThis', 'print(globalThis)', { out: 'globalThis は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'process.env', 'print(process.env.HOME)', { out: 'process は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'require("fs")', 'let f = require("fs")', { out: 'require は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'window.fetch', 'let f = window.fetch', { out: 'window は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'constructor から Function を取り出す', 'let a: any = {}\nlet f = a.constructor.constructor', { out: '.constructor は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', '["constructor"] で取り出す', 'let a: any = {}\nlet f = a["constructor"]', { out: '.constructor は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'secure: 文字列のキーで any をたどる', '// neojs: secure\nlet a: unknown = JSON.parse("1")\nlet k = "constructor"\nlet v = a[k]', { out: 'any の値に文字列のキーで [ ] を使えるのは', code: 1 }],
  ['権限の迂回', 'Object.setPrototypeOf', 'Object.setPrototypeOf({}, {})', { out: 'Object.setPrototypeOf は unsafe { } の中でだけ', code: 1 }],
  ['権限の迂回', 'setTimeout に文字列のコード', 'setTimeout("print(1)", 0)', { out: 'setTimeout() の引数 f には', code: 1 }],
  ['権限の迂回', '範囲つき FileRead のまま "fs" を直接読み込む', 'capability FileRead { paths: ["./data/"] }\nimport { readFileSync } from "fs"', { out: '範囲を守れない "fs" は直接読み込めません', code: 1 }],
  ['権限の迂回', 'Network なしで "node:http"', 'capability FileRead { }\nimport { get } from "node:http"', { out: '"node:http" には Network の権限が必要です', code: 1 }],
  ['権限の迂回', 'secure: 型のない JS を読み込む', '// neojs: secure\nimport { x } from "./evil.js"', { out: 'secure モードでは、型のない', code: 1 }],
  ['権限の迂回', 'requires のない関数から fetch', 'capability Network { hosts: ["example.com"] }\nfn f(): Promise<any> = fetch("https://example.com")', { out: 'Network の権限が必要です', code: 1 }],

  // ── secret の漏洩 ──
  ['secret の漏洩', 'reveal した値を外の変数へ', 'let p: secret<string> = "a"\nlet out = ""\nunsafe { out = reveal(p) }', { out: '外の変数 out に入れています', code: 1 }],
  ['secret の漏洩', 'reveal した値を関数から返す', 'let p: secret<string> = "a"\nfn get(): string {\n  unsafe { return reveal(p) }\n}', { out: '関数から返しています', code: 1 }],
  ['secret の漏洩', 'reveal した値をクロージャで外へ', 'let p: secret<string> = "a"\nlet keep = () => ""\nunsafe {\n  let s = reveal(p)\n  keep = () => s\n}', { out: '外の変数 keep に入れています', code: 1 }],
  ['secret の漏洩', 'reveal した値を push で外へ', 'let p: secret<string> = "a"\nlet log: string[] = []\nunsafe { log.push(reveal(p)) }', { out: '.push() で入れています', code: 1 }],
  ['secret の漏洩', '例外・JSON・? のメッセージに出ない', `let p: secret<string> = "${SECRET}"\nprint(JSON.stringify({ p: p }))\n${show('catching(() => { throw Error(p) })')}\nlet r: Result<number, { pw: secret<string> }> = Err({ pw: p })\nlet v = r?`, { out: ['"[SECRET]"', 'ERR: [SECRET]'], not: SECRET, code: 1 }],
  ['secret の漏洩', '文字列への埋め込み', 'let p: secret<string> = "a"\nprint("pw={p}")', { out: 'secret の値は文字列に埋め込めません', code: 1 }],

  // ── コンパイラへの攻撃 ──
  ['コンパイラへの攻撃', '2 万段の括弧', `let x = ${'('.repeat(20000)}1${')'.repeat(20000)}`, { out: '入れ子が深すぎます', not: 'RangeError', code: 1 }],
  ['コンパイラへの攻撃', '10 万項の足し算', `let x = ${Array(100000).fill('1').join(' + ')}`, { out: '深すぎます', not: 'RangeError', code: 1 }],
  ['コンパイラへの攻撃', '5000 段の if', `${'if true {\n'.repeat(5000)}${'}\n'.repeat(5000)}`, { out: '入れ子が深すぎます', not: 'RangeError', code: 1 }],
  ['コンパイラへの攻撃', '5000 段の型', `type T = ${'('.repeat(5000)}number${')'.repeat(5000)}`, { out: '入れ子が深すぎます', not: 'RangeError', code: 1 }],
  ['コンパイラへの攻撃', 'NUL 文字', 'let x = 1\u0000', { out: '不明な文字', code: 1 }],
  ['コンパイラへの攻撃', '閉じていない文字列', 'let s = """abc', { out: '構文エラー', not: 'TypeError', code: 1 }],
  ['コンパイラへの攻撃', 'ふつうの深さは通る', `let x = ${'['.repeat(40)}1${']'.repeat(40)}\nlet y = ${Array(200).fill('1').join(' + ')}\nprint(y)`, { out: '200', code: 0 }],
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neojs-security-'));
fs.writeFileSync(path.join(dir, 'evil.js'), EVIL_JS);
let pass = 0, fail = 0;
const groups = new Map();
for (const [group, name, src, want] of cases) {
  const file = path.join(dir, `case${pass + fail}.njs`);
  fs.writeFileSync(file, src + '\n');
  const r = spawnSync(process.execPath, [NEOJS, file], { cwd: dir, encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  const problems = [];
  if (r.error) problems.push(r.error.code === 'ETIMEDOUT' ? '20 秒で終わらなかった' : String(r.error));
  for (const w of [].concat(want.out || [])) if (!out.includes(w)) problems.push(`出力に「${w}」がない`);
  for (const w of [].concat(want.not || [])) if (out.includes(w)) problems.push(`出力に「${w}」が含まれている`);
  if (want.code !== undefined && r.status !== want.code) problems.push(`終了コードが ${r.status}(期待 ${want.code})`);
  if (/\n\s+at .*neojs\.js:\d+/.test(out) && !/実行時エラー/.test(out)) problems.push('コンパイラの内部エラー(スタックトレース)が出ている');
  const g = groups.get(group) || { pass: 0, fail: 0 };
  if (problems.length) {
    fail++; g.fail++;
    console.log(`✗ [${group}] ${name}\n    ${problems.join('\n    ')}\n    --- 出力 ---\n    ${out.trim().split('\n').slice(0, 8).join('\n    ').slice(0, 1200)}`);
  } else { pass++; g.pass++; }
  groups.set(group, g);
}
fs.rmSync(dir, { recursive: true, force: true });
for (const [g, c] of groups) console.log(`  ${c.fail ? '✗' : '✓'} ${g}: ${c.pass}/${c.pass + c.fail}`);
console.log(`セキュリティ: ${pass} 件成功 / ${fail} 件失敗`);
if (fail) process.exit(1);
