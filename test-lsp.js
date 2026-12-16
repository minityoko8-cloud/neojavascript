// LSP サーバーのテスト(エディタの代わりにメッセージを送る):  node test-lsp.js
'use strict';
const { spawn } = require('child_process');
const path = require('path');

const srv = spawn(process.execPath, [path.join(__dirname, 'neojs.js'), '--lsp']);
let buf = Buffer.alloc(0), nextId = 1;
const waiting = new Map(), notes = [];
srv.stdout.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const sep = buf.indexOf('\r\n\r\n');
    if (sep < 0) return;
    const len = Number(buf.slice(0, sep).toString().match(/Content-Length: (\d+)/)[1]);
    if (buf.length < sep + 4 + len) return;
    const msg = JSON.parse(buf.slice(sep + 4, sep + 4 + len).toString('utf8'));
    buf = buf.slice(sep + 4 + len);
    if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    else notes.push(msg);
  }
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
const write = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m })); srv.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); srv.stdin.write(b); };
const request = (method, params) => new Promise((res) => { const id = nextId++; waiting.set(id, res); write({ id, method, params }); });
const notify = (method, params) => write({ method, params });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const uri = 'file:///tmp/lsp-test.njs';
const text = `type User = { name: string, age: number }
/// あいさつを作る
fn greet(u: User): string = "やあ {u.name}"
let taro: User = { name: "太郎", age: "20" }
print(greet(taro))
print(taro.nmae)
`;
// 行と文字の位置
const pos = (needle, delta = 0, from = 0) => {
  const off = text.indexOf(needle, from) + delta;
  const before = text.slice(0, off);
  return { line: before.split('\n').length - 1, character: off - before.lastIndexOf('\n') - 1 };
};

let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`✗ ${name}`, detail === undefined ? '' : JSON.stringify(detail, null, 1)); } };

(async () => {
  const init = await request('initialize', { capabilities: {} });
  check('initialize', init.result.capabilities.hoverProvider === true);
  notify('initialized', {});
  notify('textDocument/didOpen', { textDocument: { uri, languageId: 'neojs', version: 1, text } });
  await wait(300);
  const diag = notes.find((n) => n.method === 'textDocument/publishDiagnostics');
  const msgs = diag ? diag.params.diagnostics.map((d) => d.message) : [];
  check('診断: 型の間違い', msgs.some((m) => m.includes('User 型が必要ですが') && m.includes('age は number 型のはずが')), msgs);
  check('診断: プロパティ名の候補', msgs.some((m) => m.includes('name のことですか')), msgs);
  check('診断の位置', diag && diag.params.diagnostics.some((d) => d.range.start.line === 3), diag && diag.params.diagnostics.map((d) => d.range));

  const hover = await request('textDocument/hover', { textDocument: { uri }, position: pos('greet(taro)', 1) });
  const hv = hover.result && hover.result.contents.value;
  check('ホバー: 関数の型と説明', hv && hv.includes('(u: User) => string') && hv.includes('あいさつを作る'), hv);
  const hover2 = await request('textDocument/hover', { textDocument: { uri }, position: pos('u.name', 3) });
  check('ホバー: プロパティの型', hover2.result && hover2.result.contents.value.includes('string'), hover2.result);

  const def = await request('textDocument/definition', { textDocument: { uri }, position: pos('greet(taro)', 1) });
  check('定義へジャンプ', def.result && def.result.range.start.line === 2, def.result);
  const defT = await request('textDocument/definition', { textDocument: { uri }, position: pos(': User', 3) });
  check('型の定義へジャンプ', defT.result && defT.result.range.start.line === 0, defT.result);

  const refs = await request('textDocument/references', { textDocument: { uri }, position: pos('let taro', 5) });
  check('参照(宣言と2か所)', refs.result && refs.result.length === 3, refs.result);

  const ren = await request('textDocument/rename', { textDocument: { uri }, position: pos('let taro', 5), newName: 'jiro' });
  const edits = ren.result && ren.result.changes[uri];
  check('名前の変更', edits && edits.length === 3 && edits.every((e) => e.newText === 'jiro'), edits);

  // 補完: 書きかけの "taro." の後
  const text2 = text + 'print(taro.)\n';
  notify('textDocument/didChange', { textDocument: { uri, version: 2 }, contentChanges: [{ text: text2 }] });
  await wait(200);
  const lines2 = text2.split('\n');
  const comp = await request('textDocument/completion', { textDocument: { uri }, position: { line: lines2.length - 2, character: 'print(taro.'.length } });
  const labels = (comp.result || []).map((c) => c.label);
  check('補完: プロパティ', labels.includes('name') && labels.includes('age'), labels);
  const comp2 = await request('textDocument/completion', { textDocument: { uri }, position: { line: 4, character: 'print(gr'.length } });
  check('補完: 名前', (comp2.result || []).some((c) => c.label === 'greet'), (comp2.result || []).map((c) => c.label).slice(0, 10));

  // クイックフィックス
  notify('textDocument/didChange', { textDocument: { uri, version: 3 }, contentChanges: [{ text }] });
  await wait(200);
  const ca = await request('textDocument/codeAction', { textDocument: { uri }, range: { start: pos('taro.nmae', 5), end: pos('taro.nmae', 9) }, context: { diagnostics: [] } });
  const titles = (ca.result || []).map((a) => a.title);
  check('クイックフィックス', titles.some((t) => t.includes('nmae → name')), titles);

  const fmt = await request('textDocument/formatting', { textDocument: { uri: 'file:///tmp/x.njs' }, options: {} });
  check('整形(開いていない文書)', Array.isArray(fmt.result), fmt);
  const messy = 'let  x=1\nfn f(a:number)=a*2\n';
  notify('textDocument/didOpen', { textDocument: { uri: 'file:///tmp/m.njs', languageId: 'neojs', version: 1, text: messy } });
  const fmt2 = await request('textDocument/formatting', { textDocument: { uri: 'file:///tmp/m.njs' }, options: {} });
  check('整形', fmt2.result && fmt2.result[0] && fmt2.result[0].newText === 'let x = 1\nfn f(a: number) = a * 2\n', fmt2.result);

  const sym = await request('textDocument/documentSymbol', { textDocument: { uri } });
  check('アウトライン', sym.result && sym.result.map((s) => s.name).join(',') === 'User,greet,taro', sym.result && sym.result.map((s) => s.name));

  await request('shutdown');
  notify('exit');
  console.log(`LSP: ${pass} 件成功 / ${fail} 件失敗`);
  process.exit(fail ? 1 : 0);
})();
