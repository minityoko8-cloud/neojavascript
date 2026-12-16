export type User = {
  readonly id: number
  name: string
  age: number
}
export fn 紹介(u: User): string = "{u.name}({u.age}歳)"
export enum Role { Admin, Member }
