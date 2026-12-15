// Один формат для Досатуя, Табеля, Смены и серверной сводки.
// Дата ТТН — календарный день. Время создания, загрузки и часовой пояс
// телефона не влияют на выбор ставки.
const TripRates = (() => {
  const initial = Object.freeze({ "2026-12-16": 9000 });
  const ref = db => db.collection("settings").doc("tripRates");
  function validDay(day) {
    if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
    const date = new Date(day + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
  }
  function read(snapshot) {
    if (!snapshot.exists) return initial;
    const { rates, version } = snapshot.data();
    if (version !== 1 || !rates || !Object.prototype.hasOwnProperty.call(rates, "2026-12-16")) throw Error("Тарифы недоступны");
    const sorted = {};
    for (const day of Object.keys(rates).sort()) {
      const price = rates[day];
      if (!validDay(day) || !Number.isSafeInteger(price) || price <= 0) throw Error("Ошибка в тарифах");
      sorted[day] = price;
    }
    return Object.freeze(sorted);
  }
  function amount(day, rates) {
    if (!day) return 0;
    let price = 6000;
    for (const start of Object.keys(rates)) {
      if (start > day) break;
      price = rates[start];
    }
    return price;
  }
  function today() {
    return new Date().toLocaleDateString("sv-SE", {timeZone: "Asia/Novosibirsk"});
  }
  return Object.freeze({ initial, ref, read, validDay, amount, today });
})();
if (typeof module !== "undefined" && module.exports) module.exports = TripRates;
