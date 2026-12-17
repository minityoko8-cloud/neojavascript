# セキュリティについて / Security Policy

## 対象のバージョン / Supported versions

NeoJavascript はまだ実験段階(0.2)です。修正は最新版にだけ入れます。
NeoJavascript is experimental (0.2). Only the latest version receives fixes.

## 問題の報告 / Reporting a vulnerability

セキュリティ上の問題(たとえば `html"..."` のエスケープ漏れ、`sql"..."` で値がパラメータにならない、`secret<T>` が出力に出てしまう、権限チェックをすり抜けられる、など)を見つけたら、公開の Issue ではなく、このリポジトリの **Security タブ → Report a vulnerability** から非公開で知らせてください。

Please report security issues privately via **Security → Report a vulnerability** in this repository, not in a public issue.

再現できる最小の `.njs` コードと、期待した結果・実際の結果を書いてもらえると助かります。個人のプロジェクトなので、返事や修正に時間がかかることがあります。

## 保証の範囲 / What NeoJavascript does and does not guarantee

機能ごとの詳しい仕様(`secret<T>` の伝播、`reveal()` の追跡、`limit`・`validate<T>()` の限界)は [docs/安全性の仕様.md](docs/安全性の仕様.md) を見てください。

型チェックを通ったコードについて、NeoJavascript は次のことを確かめます。

- 型の食い違いがないこと
- 検証していない外部データ(`untrusted<T>` / `unknown`)をそのまま使っていないこと
- `secret<T>` の値が `print` や文字列・HTML・ログに出ないこと
- (`secure` / `audited` のとき)宣言していない権限を使っていないこと、型の決めつけ(`as`)がないこと

次のことは **保証しません**。

- `unsafe { }` の中のコード、`@unsafe` の関数
- `declare` で書いた外部の型が正しいこと
- JavaScript ライブラリ・npm パッケージ・Node.js やブラウザ・NeoJavascript の標準ライブラリ自体の不具合
- プログラムの論理的な誤り

**権限(capability)は、OS のサンドボックスではありません。** 変換後のプログラムは Node.js の権限でそのまま動きます。信頼できない `.njs` コードを実行しないでください。
「監査済み(`audited`)」は「脆弱性がない」という意味ではありません。

Capabilities are compile-time and runtime checks, **not an OS-level sandbox**: compiled programs run with the full privileges of Node.js. Do not run untrusted `.njs` code. "Audited" does not mean "free of vulnerabilities".
