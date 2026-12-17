// コンパイラのファズテスト: 正しいプログラムをランダムに壊して、
// 変換・整形・エディタ支援(LSP)が「内部エラー」で落ちないことを確かめる。
//   node test-fuzz.js            決まった乱数の種で 3000 回(CI 用)
//   node test-fuzz.js 20000 123  回数と種を指定
// 許されるのは、成功するか、NeoSyntaxError / NeoTypeError を出すことだけ。
const fs = require('fs');
const path = require('path');
const N = require('./neojs.js');
const { ok, bad } = require('./test-new.js');

const ITER = Number(process.argv[2] || 3000);
let seed = Number(process.argv[3] || 20261217) >>> 0;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (xs) => xs[Math.floor(rand() * xs.length)];

const corpus = [
  ...fs.readdirSync(path.join(__dirname, 'examples')).filter((f) => f.endsWith('.njs')).map((f) => fs.readFileSync(path.join(__dirname, 'examples', f), 'utf8')),
  ...ok.map((t) => t[1]), ...bad.map((t) => t[1]),
];
const PIECES = ['{', '}', '(', ')', '[', ']', '<', '>', '"', "'", '"""', '`', '?', '!', '?.', '|>', '=>', '..', '...', ',', ':', '.', '=', '+=', '&', '|', '@', '#',
  'fn', 'let', 'mut', 'if', 'else', 'match', 'when', 'for', 'in', 'while', 'return', 'async', 'await', 'unsafe', 'type', 'enum', 'import', 'export', 'test', 'defer', 'using',
  'limit', 'frozen', 'track', 'with', 'is', 'as', 'requires', 'capability', 'declare', 'module', 'secret<string>', 'Brand<"X">', 'Result<number, string>', 'reveal(', 'validate<',
  'html"', 'sql"', '{x}', '\n', ' ', '0', '-1', '1e309', 'NaN', 'null', 'true', '_', 'x', '__proto__', 'constructor', '\u0000', '\uD800', 'あ'];

function mutate(src) {
  let s = src;
  const n = 1 + Math.floor(rand() * 4);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(rand() * (s.length + 1));
    const b = Math.min(s.length, a + Math.floor(rand() * 40));
    switch (Math.floor(rand() * 5)) {
      case 0: s = s.slice(0, a) + s.slice(b); break;                                // 消す
      case 1: s = s.slice(0, a) + pick(PIECES) + s.slice(a); break;                   // 差し込む
      case 2: s = s.slice(0, a) + s.slice(a, b) + s.slice(a); break;                  // 繰り返す
      case 3: { const c = Math.floor(rand() * (s.length + 1)); s = s.slice(0, c) + s.slice(a, b) + s.slice(c); break; } // 別の場所へ写す
      default: s = s.slice(0, a); break;                                              // 途中で切る
    }
  }
  return (rand() < 0.15 ? '// neojs: secure\n' : '') + s;
}

const expected = (e) => e instanceof N.NeoSyntaxError || e instanceof N.NeoTypeError;
const failures = [];
const fail = (stage, src, e) => {
  if (failures.length < 20) failures.push({ stage, src, error: String(e && e.stack || e).split('\n').slice(0, 4).join('\n') });
};

const t0 = Date.now();
for (let i = 0; i < ITER; i++) {
  const src = mutate(pick(corpus));
  // 1. 変換(構文解析・型チェック・コード生成)
  let parsed = false;
  try { N.compileFull(src, { file: 'fuzz.njs' }); parsed = true; } catch (e) {
    if (!expected(e)) fail('compile', src, e);
    else if (e instanceof N.NeoTypeError) parsed = true;
  }
  // 2. 整形: 落ちない・2回かけても同じ・整形後も同じ意味で読める
  if (parsed) {
    try {
      const once = N.format(src);
      if (N.format(once) !== once) fail('format-idempotent', src, 'format(format(x)) !== format(x)');
      try { N.parse(once); } catch (e) { fail('format-reparse', src, e); }
    } catch (e) { if (!expected(e)) fail('format', src, e); }
  }
  // 3. エディタ支援: 何を渡しても例外を投げない
  try {
    const an = N.analyze(src);
    const pos = Math.floor(rand() * (src.length + 1));
    N.hoverAt(an, src, pos); N.declAt(an, pos); N.completionsAt(src, pos, an);
  } catch (e) { fail('lsp', src, e); }
}

const secs = ((Date.now() - t0) / 1000).toFixed(1);
if (failures.length) {
  const dir = path.join(__dirname, 'tests', 'fuzz-failures');
  fs.mkdirSync(dir, { recursive: true });
  failures.forEach((f, i) => fs.writeFileSync(path.join(dir, `${f.stage}-${i}.njs`), f.src));
  for (const f of failures.slice(0, 5)) console.log(`✗ [${f.stage}]\n${f.error}\n`);
  console.log(`ファズ: ${ITER} 回中、内部エラー ${failures.length} 件以上(${secs} 秒)。壊れた入力は tests/fuzz-failures/ に保存しました`);
  process.exit(1);
}
console.log(`ファズ: ${ITER} 回、内部エラーなし(${secs} 秒)`);
