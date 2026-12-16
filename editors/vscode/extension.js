// NeoJavascript の VS Code 拡張: neojs.js --lsp を起動してエディタとつなぐ
'use strict';
const vscode = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');

let client;

function activate(context) {
  const configured = vscode.workspace.getConfiguration('neojs').get('compilerPath');
  const server = configured || context.asAbsolutePath('neojs.js');
  const run = { module: server, args: ['--lsp'], transport: TransportKind.stdio };
  client = new LanguageClient(
    'neojs',
    'NeoJavascript',
    { run, debug: run },
    {
      documentSelector: [
        { scheme: 'file', language: 'neojs' },
        { scheme: 'untitled', language: 'neojs' },
      ],
    },
  );
  client.start();
  context.subscriptions.push({ dispose: () => client && client.stop() });
}

function deactivate() {
  return client ? client.stop() : undefined;
}

module.exports = { activate, deactivate };
