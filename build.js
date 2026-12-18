// src/ の部品を結合して neojs.js(Node.js でもブラウザでも動く1ファイル)を作る
//   node build.js
'use strict';
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, 'src');
const parts = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort();
const body = parts.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trimEnd()).join('\n');
fs.writeFileSync(path.join(__dirname, 'neojs.js'), '#!/usr/bin/env node\n' + body + '\n');
// VS Code 拡張にも同じものを入れる
const ext = path.join(__dirname, 'editors', 'vscode');
if (fs.existsSync(ext)) fs.copyFileSync(path.join(__dirname, 'neojs.js'), path.join(ext, 'neojs.js'));
// npm の bin として直接実行できるように
fs.chmodSync(path.join(__dirname, 'neojs.js'), 0o755);

// ブラウザで動く Playground(playground.html)も作り直す
const tpl = path.join(__dirname, 'playground.template.html');
if (fs.existsSync(tpl)) {
  const js = fs.readFileSync(path.join(__dirname, 'neojs.js'), 'utf8').replace(/^#!.*\n/, '').replace(/<\/script/g, '<\\/script');
  fs.writeFileSync(path.join(__dirname, 'playground.html'), fs.readFileSync(tpl, 'utf8').split('/*@@NEOJS@@*/').join(js));
}
console.log(`neojs.js を作りました(${parts.length} ファイル、${body.split('\n').length} 行)`);
