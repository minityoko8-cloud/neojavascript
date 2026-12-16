{
  function 税込(値段) {
    return Math.floor(値段 * 1.1);
  }
  print(`合計: ${sum(dbg(map([120, 80, 1200], 税込), "number[]", "08-テストとdbg.njs:28", "[120, 80, 1200] |> map(税込)"))}円`);
}
