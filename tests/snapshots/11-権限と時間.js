__grant("Network", { hosts: ["api.example.com"] });
{
  function 取得(path) {
    return fetch(`https://api.example.com${path}`);
  }
  let 有効期間 = (30 * 60000);
  let 待ち時間 = (1.5 * 1000) + (250 * 1);
  print(`有効期間 ${__unit.toMinutes(有効期間)} 分、待ち時間 ${__unit.toSeconds(待ち時間)} 秒`);
  print(`30分は 10秒 の ${有効期間 / (10 * 1000)} 倍`);
  function 開く(c) {
    return { host: c.host };
  }
  function 送る(c, データ) {
    return `${c.host} へ送信: ${データ}`;
  }
  let c = { host: "db.local" };
  print(送る(開く(c), "hello"));
  function 税込(値段) {
    return Math.floor(値段 * 1.1);
  }
  function 検証(x) {
    return (x >= 0 ? Ok(x) : Err("負の数"));
  }
  print(税込(1000), 検証(5));
}
