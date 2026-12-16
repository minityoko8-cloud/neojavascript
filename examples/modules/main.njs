// 複数ファイルの例: node neojs.js examples/modules/main.njs
import { User, 紹介, Role } from "./models.njs"

// JavaScript のモジュールには declare module で型を付けられる
declare module "path" {
  fn basename(p: string): string
  fn extname(p: string): string
}
import { basename, extname } from "path"

let u: User = { id: 1, name: "太郎", age: 20 }
print(紹介(u), Role.Admin)
print(basename("/home/taro/memo.txt"), extname("memo.txt"))
