// ============================================================
// ДЕНЬГИ — сколько начислено за месяц, сколько выдано авансом и
// сколько осталось получить. Только для водителя и только про него.
//
// Считается ТЕМ ЖЕ способом, что строка человека во вкладке «Итого»
// в Табеле, чтобы цифры у водителя и у руководителя совпадали:
//   начислено = смены в Новосибирске + заработок в Досатуе (если есть)
//   аванс     = авансы, зачтённые ЗА этот месяц (а не по дате перевода)
//   остаток   = начислено − аванс
// Если в Табеле меняется расчёт — менять нужно и здесь.
// ============================================================

let myAdvances = []; // авансы этого водителя
let dosatuyByMonth = {}; // "2026-9" -> { at, total, trips, maintPay } — заработок в Досатуе
let monthFeed = null;
let myTripRates = TripRates.initial,
  myRatesReady = false;

function myTripPay(dates) {
  return dates.reduce((sum, day) => sum + TripRates.amount(day, myTripRates), 0);
}

function resetMoneyState() {
  myTripRates = TripRates.initial;
  myRatesReady = false;
  stopDosatuyMonth();
  myAdvances = [];
  dosatuyByMonth = {};
}

function subscribeMoney() {
  // Обновляем цены без повторной загрузки всех ТТН за месяц.
  unsubs.push(
    TripRates.ref(db).onSnapshot(
      { includeMetadataChanges: true },
      (snap) => {
        myRatesReady = false;
        try {
          if (snap.exists || !snap.metadata.fromCache) myTripRates = TripRates.read(snap);
          myRatesReady = !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
          for (const row of Object.values(dosatuyByMonth)) {
            if (!row.failed) row.total = myTripPay(row.dates) + row.maintPay;
          }
        } catch {
          /* Дожидаемся корректного расписания. */
        }
        if (currentTab === "money") softRender();
      },
      () => {
        myRatesReady = false;
        if (currentTab === "money") softRender();
      },
    ),
  );
  // отбор по своему uid обязателен — правила отдают водителю только его авансы
  unsubs.push(
    db
      .collection("tabelAdvances")
      .where("driverUid", "==", currentUser.uid)
      .onSnapshot(
        (snap) => {
          myAdvances = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((a) => !a.voided);
          softRender();
        },
        (err) => console.error("Авансы не загрузились", err),
      ),
  );
}

// как в Табеле: аванс относится к расчётному месяцу, а не к дате перевода
function advanceInSelectedMonth(a, year, month) {
  if (a.periodYear !== undefined && a.periodMonth !== undefined) {
    return a.periodYear === year && a.periodMonth === month;
  }
  return inSelectedMonth(a.date, year, month);
}

// Заработок этого же человека в Досатуе за месяц (если он ездит и там).
// Формулы повторяют dosatuy-ref.js в Табеле: рейс по дате ТТН, ТО 6 000 ₽
// на экипаж, ремонт — по цене из записи; на двоих делится пополам.
// Пока открыт расчёт, отмены и восстановления сразу меняют итог.
// За пределами этой вкладки история рейсов не читается.
function stopDosatuyMonth() {
  if (monthFeed) monthFeed.stop.forEach((stop) => stop());
  monthFeed = null;
}
function loadDosatuyMonth(year, month) {
  const key = year + "-" + month;
  if (!currentAccess || monthFeed?.key === key) return;
  stopDosatuyMonth();
  const feed = { key, stop: [] };
  monthFeed = feed;
  dosatuyByMonth = {};
  const prefix = year + "-" + pad2(month + 1) + "-";
  const me = nameKey(currentAccess.fullName),
    id = currentAccess.driverId;
  const mine = (name, ref) => (ref?.payrollId ? ref.payrollId === id : nameKey(name) === me);
  function update() {
    if (monthFeed !== feed || !feed.ttn || !feed.maint || feed.failed) return;
    const { ttn, maint } = feed;
    const dates = [];
    let maintPay = 0;
    ttn.forEach((d) => {
      if (!d.data().voided && mine(d.data().driverName, d.data().driverRef)) dates.push(d.data().ttnDate);
    });
    maint.forEach((d) => {
      const m = d.data();
      if (m.voided) return;
      const workers = [m.primaryWorker, m.secondaryWorker].filter(Boolean);
      const base = Number(m.repairPrice) > 0 ? Number(m.repairPrice) : 6000;
      workers.forEach((w, i) => {
        if (mine(w, i ? m.secondaryRef : m.primaryRef))
          maintPay += workers.length === 1 ? base : i ? Math.floor(base / 2) : Math.ceil(base / 2);
      });
    });
    dosatuyByMonth[key] = {
      at: Date.now(),
      dates,
      trips: dates.length,
      maintPay,
      total: myTripPay(dates) + maintPay,
      cached: ttn.metadata?.fromCache || maint.metadata?.fromCache,
    };
    softRender();
  }
  function listen(kind, col, field) {
    const stop = db
      .collection(col)
      .where(field, ">=", prefix + "01")
      .where(field, "<=", prefix + "31")
      .onSnapshot(
        { includeMetadataChanges: true },
        (snap) => {
          if (monthFeed !== feed) return;
          feed[kind] = snap;
          update();
        },
        () => {
          if (monthFeed !== feed) return;
          feed.failed = true;
          dosatuyByMonth[key] = { failed: true, trips: 0, maintPay: 0, total: 0 };
          softRender();
        },
      );
    feed.stop.push(stop);
  }
  listen("ttn", "ttnDocs", "ttnDate");
  listen("maint", "maintenanceDocs", "date");
}

function renderMoney() {
  app.innerHTML = "";
  const wrap = el("div", "space-y-3");
  const switcher = el("div", "card p-3");
  switcher.appendChild(monthSwitcher());
  wrap.appendChild(switcher);

  loadDosatuyMonth(selectedYear, selectedMonth);
  const dz = dosatuyByMonth[selectedYear + "-" + selectedMonth];
  const dosatuy = dz && !dz.failed ? dz.total : 0;

  if (!dz || dz.failed)
    wrap.appendChild(
      el(
        "div",
        "note note-gold",
        dz?.failed
          ? "Досатуй не загружен. Итог предварительный."
          : "Досатуй загружается. Итог предварительный.",
      ),
    );
  if (dz && !dz.failed && (dz.cached || !myRatesReady))
    wrap.appendChild(
      el("div", "note note-gold", "Данные Досатуя ещё не подтверждены. Итог предварительный."),
    );
  const t = driverMonthTotals();
  const advances = myAdvances
    .filter((a) => advanceInSelectedMonth(a, selectedYear, selectedMonth))
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const advanced = advances.reduce((s, a) => s + Number(a.amount || 0), 0);
  const earned = t.pay + dosatuy;
  const remain = earned - advanced;

  // расчётный лист: строки вычитаются сверху вниз, итог — крупно
  const sheet = el("div", "card overflow-hidden");
  sheet.id = "money-sheet";
  const line = (label, value, sub) => `
    <div class="flex items-baseline justify-between gap-3 px-4 py-3">
      <div class="min-w-0"><div class="t-strong">${label}</div>${sub ? `<div class="text-xs t-soft">${sub}</div>` : ""}</div>
      <div class="num font-semibold shrink-0">${value}</div>
    </div>`;
  const shiftsSub = t.count
    ? `${t.count} ${plural(t.count, "смена", "смены", "смен")}${t.hours ? ", " + fmtHours(t.hours) + " ч" : ""}`
    : "смен нет";
  let html = "";
  if (dosatuy) {
    html += line("Смены в Новосибирске", fmtMoney(t.pay), shiftsSub);
    html += `<hr class="hr" />`;
    html += line(
      "Досатуй",
      fmtMoney(dosatuy),
      `${dz.trips} ${plural(dz.trips, "рейс", "рейса", "рейсов")}${dz.maintPay ? ", ТО и ремонт " + fmtMoney(dz.maintPay) : ""}`,
    );
  } else {
    html += line("Начислено за смены", fmtMoney(t.pay), shiftsSub);
  }
  html += `<hr class="hr" />`;
  html += line(
    "Уже выплачено",
    advanced ? "− " + fmtMoney(advanced) : fmtMoney(0),
    advances.length
      ? `${advances.length} ${plural(advances.length, "перевод", "перевода", "переводов")}`
      : "выплат не было",
  );
  html += `
    <div class="px-4 py-4 flex items-end justify-between gap-3 border-t-2 ${remain < 0 ? "border-flare bg-flare/10" : "border-gold bg-gold/10"}">
      <div class="eyebrow ${remain < 0 ? "t-bad" : "t-gold"}">${remain < 0 ? "Переплата" : "Осталось получить"}</div>
      <div class="num font-bold text-[26px] leading-none ${remain < 0 ? "t-bad" : ""}">${fmtMoney(Math.abs(remain))}</div>
    </div>`;
  sheet.innerHTML = html;
  wrap.appendChild(sheet);

  // смены, которые ещё лежат на телефоне, в сумму не входят — предупреждаем
  const known = new Set(myShifts.map((s) => s.id));
  const unsent = myOutbox().filter(
    (q) =>
      q.mode === "create" &&
      !known.has(q.id) &&
      inSelectedMonth(q.fields.date, selectedYear, selectedMonth),
  ).length;
  if (unsent) {
    wrap.appendChild(
      el(
        "div",
        "note note-gold",
        `${unsent} ${plural(unsent, "смена ещё не отправлена", "смены ещё не отправлены", "смен ещё не отправлено")} и в сумму пока не ${plural(unsent, "вошла", "вошли", "вошло")}.`,
      ),
    );
  }

  wrap.appendChild(el("div", "eyebrow pt-2", `Выплаты за ${MONTHS_RU[selectedMonth].toLowerCase()}`));
  if (!advances.length) {
    wrap.appendChild(el("div", "card empty", "За этот месяц выплат не было."));
  } else {
    const card = el("div", "card rows");
    advances.forEach((a) => {
      const row = el("div", "px-4 py-3 flex items-center justify-between gap-3");
      row.innerHTML = `
        <div class="min-w-0">
          <div class="t-strong">${a.paymentKind === "salary" ? "Расчёт" : "Аванс"} · <span class="num">${a.date ? fmtRU(parseISO(a.date)) : "—"}</span></div>
          ${a.note ? `<div class="text-xs t-soft truncate">${escapeHtml(a.note)}</div>` : ""}
        </div>
        <div class="num font-semibold t-gold shrink-0">${fmtMoney(a.amount)}</div>`;
      card.appendChild(row);
    });
    wrap.appendChild(card);
  }

  wrap.appendChild(
    el(
      "div",
      "text-xs t-mute px-1",
      "Выплата учитывается за тот месяц, за который выдан, даже если деньги пришли позже. Расчёт ведёт руководитель; если сумма не сходится — напиши в чат.",
    ),
  );

  app.appendChild(wrap);
}
