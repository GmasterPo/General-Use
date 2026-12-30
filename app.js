(() => {
  "use strict";

  const STORAGE_ENTRIES = "timeclock.entries.v1";
  const STORAGE_SETTINGS = "timeclock.settings.v1";
  const DAY_MS = 86400000;

  const $ = (id) => document.getElementById(id);

  const els = {
    clockNow: $("clock-now"),
    statusText: $("status-text"),
    elapsed: $("elapsed"),
    since: $("since"),
    clockIn: $("clock-in"),
    clockOut: $("clock-out"),
    toggleSettings: $("toggle-settings"),
    settingsForm: $("settings-form"),
    periodType: $("period-type"),
    anchorRow: $("anchor-row"),
    anchorDate: $("anchor-date"),
    customRow: $("custom-row"),
    customDays: $("custom-days"),
    settingsHint: $("settings-hint"),
    periodRange: $("period-range"),
    periodHours: $("period-hours"),
    entries: $("entries"),
    noEntries: $("no-entries"),
    addPunch: $("add-punch"),
  };

  // ---------- storage ----------

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage can be full or blocked. The app still works for this session.
    }
  }

  // ---------- date helpers ----------

  const pad2 = (n) => String(n).padStart(2, "0");

  function toDateStr(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  // Day number for a YYYY-MM-DD string, counted in whole days from the epoch.
  function dayNumFromStr(str) {
    const [y, m, d] = str.split("-").map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
  }

  // Local midnight Date for a day number.
  function localMidnightFromDayNum(n) {
    const utc = new Date(n * DAY_MS);
    return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
  }

  function dayNumFromDate(d) {
    return dayNumFromStr(toDateStr(d));
  }

  const dayFmt = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const timeFmt = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

  const clockFmt = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });

  function formatDuration(ms) {
    const totalMinutes = Math.max(0, Math.floor(ms / 60000));
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${h}h ${pad2(m)}m`;
  }

  // ---------- state ----------

  let entries = loadJSON(STORAGE_ENTRIES, []);
  if (!Array.isArray(entries)) entries = [];

  const defaultSettings = {
    type: "weekly",
    anchor: toDateStr(new Date()),
    customDays: 14,
  };

  let settings = Object.assign({}, defaultSettings, loadJSON(STORAGE_SETTINGS, {}));

  // Id of the entry that is open in the inline edit form, or null.
  let editingId = null;
  let editFormShown = false;
  let addingPunch = false;
  let addFormShown = false;

  function makeId() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function closeForms() {
    editingId = null;
    editFormShown = false;
    addingPunch = false;
    addFormShown = false;
  }

  function saveEntries() {
    saveJSON(STORAGE_ENTRIES, entries);
  }

  function saveSettings() {
    saveJSON(STORAGE_SETTINGS, settings);
  }

  // ---------- pay period math ----------

  // Returns { startDay, endDay } day numbers (inclusive) for the period that holds `now`.
  function getPeriod(now) {
    const today = dayNumFromDate(now);

    if (settings.type === "semimonthly") {
      const y = now.getFullYear();
      const m = now.getMonth();
      const firstOfMonth = Math.floor(Date.UTC(y, m, 1) / DAY_MS);
      const sixteenth = Math.floor(Date.UTC(y, m, 16) / DAY_MS);
      const firstOfNext = Math.floor(Date.UTC(y, m + 1, 1) / DAY_MS);
      if (now.getDate() <= 15) {
        return { startDay: firstOfMonth, endDay: sixteenth - 1 };
      }
      return { startDay: sixteenth, endDay: firstOfNext - 1 };
    }

    if (settings.type === "monthly") {
      const y = now.getFullYear();
      const m = now.getMonth();
      const firstOfMonth = Math.floor(Date.UTC(y, m, 1) / DAY_MS);
      const firstOfNext = Math.floor(Date.UTC(y, m + 1, 1) / DAY_MS);
      return { startDay: firstOfMonth, endDay: firstOfNext - 1 };
    }

    let len = 7;
    if (settings.type === "biweekly") len = 14;
    if (settings.type === "custom") {
      len = Math.min(366, Math.max(1, Math.floor(Number(settings.customDays)) || 14));
    }

    const anchorDay = dayNumFromStr(settings.anchor || defaultSettings.anchor);
    const k = Math.floor((today - anchorDay) / len);
    const startDay = anchorDay + k * len;
    return { startDay, endDay: startDay + len - 1 };
  }

  function periodBounds(now) {
    const { startDay, endDay } = getPeriod(now);
    const start = localMidnightFromDayNum(startDay);
    const endExclusive = localMidnightFromDayNum(endDay + 1);
    return { startDay, endDay, start, endExclusive };
  }

  function entryDurationIn(entry, startMs, endMs, nowMs) {
    const inMs = Date.parse(entry.in);
    const outMs = entry.out ? Date.parse(entry.out) : nowMs;
    if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return 0;
    const overlapStart = Math.max(inMs, startMs);
    const overlapEnd = Math.min(outMs, endMs);
    return Math.max(0, overlapEnd - overlapStart);
  }

  // ---------- actions ----------

  function getActiveEntry() {
    return entries.find((e) => !e.out) || null;
  }

  function clockIn() {
    if (getActiveEntry()) return;
    closeForms();
    entries.push({ id: makeId(), in: new Date().toISOString(), out: null });
    saveEntries();
    render();
  }

  function clockOut() {
    const active = getActiveEntry();
    if (!active) return;
    closeForms();
    const out = new Date().toISOString();
    active.out = Date.parse(out) < Date.parse(active.in) ? active.in : out;
    saveEntries();
    render();
  }

  // ---------- settings UI ----------

  function syncSettingsUI() {
    const type = settings.type;
    els.periodType.value = type;
    els.anchorDate.value = settings.anchor;
    els.customDays.value = settings.customDays;
    els.anchorRow.hidden = type === "semimonthly" || type === "monthly";
    els.customRow.hidden = type !== "custom";

    let hint = "";
    if (type === "semimonthly") {
      hint = "Pay periods run from the 1st to the 15th, and from the 16th to the last day of the month.";
    } else if (type === "monthly") {
      hint = "Pay periods run from the 1st to the last day of each month.";
    } else if (type === "custom") {
      hint = "Periods repeat every set number of days, starting from the anchor date.";
    } else {
      hint = "Periods repeat from the anchor date. Change the date to move the period boundary.";
    }
    els.settingsHint.textContent = hint;
  }

  els.toggleSettings.addEventListener("click", () => {
    const open = els.settingsForm.hidden;
    els.settingsForm.hidden = !open;
    els.toggleSettings.setAttribute("aria-expanded", String(open));
    els.toggleSettings.textContent = open ? "Close" : "Settings";
  });

  els.periodType.addEventListener("change", () => {
    settings.type = els.periodType.value;
    saveSettings();
    syncSettingsUI();
    render();
  });

  els.anchorDate.addEventListener("change", () => {
    if (els.anchorDate.value) {
      settings.anchor = els.anchorDate.value;
      saveSettings();
      render();
    }
  });

  els.customDays.addEventListener("input", () => {
    const n = Math.floor(Number(els.customDays.value));
    if (Number.isFinite(n) && n >= 1 && n <= 366) {
      settings.customDays = n;
      saveSettings();
      render();
    }
  });

  els.clockIn.addEventListener("click", clockIn);
  els.clockOut.addEventListener("click", clockOut);

  // ---------- entry rows and edit form ----------

  function toLocalInputValue(iso) {
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function startEditing(id) {
    closeForms();
    editingId = id;
    render();
  }

  function startAdding() {
    closeForms();
    addingPunch = true;
    render();
  }

  function stopEditing() {
    closeForms();
    render();
  }

  function deleteEntry(id) {
    if (!window.confirm("Delete this punch entry?")) return;
    entries = entries.filter((x) => x.id !== id);
    if (editingId === id) closeForms();
    saveEntries();
    render();
  }

  els.addPunch.addEventListener("click", () => {
    if (addingPunch) {
      stopEditing();
    } else {
      startAdding();
    }
  });

  function buildEntryRow(entry, startMs, endMs, nowMs) {
    const li = document.createElement("li");
    li.className = "entry";

    const left = document.createElement("div");
    const dateEl = document.createElement("span");
    dateEl.className = "entry-date";
    dateEl.textContent = dayFmt.format(new Date(entry.in));
    const timesEl = document.createElement("span");
    timesEl.className = "entry-times";
    timesEl.textContent = entry.out
      ? `${timeFmt.format(new Date(entry.in))} – ${timeFmt.format(new Date(entry.out))}`
      : `${timeFmt.format(new Date(entry.in))} – now`;
    left.append(dateEl, timesEl);

    const right = document.createElement("div");
    right.className = "entry-right";

    const durEl = document.createElement("span");
    durEl.className = "entry-dur" + (entry.out ? "" : " open");
    durEl.textContent = formatDuration(entryDurationIn(entry, startMs, endMs, nowMs));

    const actions = document.createElement("div");
    actions.className = "entry-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "icon-btn";
    editBtn.textContent = "Edit";
    editBtn.setAttribute("aria-label", `Edit punch on ${dayFmt.format(new Date(entry.in))}`);
    editBtn.addEventListener("click", () => startEditing(entry.id));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "icon-btn danger";
    delBtn.textContent = "Delete";
    delBtn.setAttribute("aria-label", `Delete punch on ${dayFmt.format(new Date(entry.in))}`);
    delBtn.addEventListener("click", () => deleteEntry(entry.id));

    actions.append(editBtn, delBtn);
    right.append(durEl, actions);
    li.append(left, right);
    return li;
  }

  // Builds the form for one entry. Pass null to build the "Add punch" form.
  function buildEditRow(entry) {
    const isNew = entry === null;
    const key = isNew ? "new" : entry.id;

    const li = document.createElement("li");
    li.className = "entry editing";

    const form = document.createElement("form");
    form.className = "edit-form";
    form.noValidate = true;

    const inRow = document.createElement("div");
    inRow.className = "field-row";
    const inLabel = document.createElement("label");
    inLabel.textContent = "Clock in";
    const inInput = document.createElement("input");
    inInput.type = "datetime-local";
    inInput.className = "edit-in";
    inInput.value = isNew ? "" : toLocalInputValue(entry.in);
    inLabel.htmlFor = inInput.id = `edit-in-${key}`;
    inRow.append(inLabel, inInput);

    const outRow = document.createElement("div");
    outRow.className = "field-row";
    const outLabel = document.createElement("label");
    outLabel.textContent = "Clock out";
    const outInput = document.createElement("input");
    outInput.type = "datetime-local";
    outInput.className = "edit-out";
    outInput.value = isNew || !entry.out ? "" : toLocalInputValue(entry.out);
    outLabel.htmlFor = outInput.id = `edit-out-${key}`;
    outRow.append(outLabel, outInput);

    const hint = document.createElement("p");
    hint.className = "muted small";
    hint.textContent = isNew
      ? "Enter the clock-in and clock-out times of the shift you forgot to punch."
      : "Leave Clock out empty to keep this punch open. Only one punch can be open at a time.";

    const error = document.createElement("p");
    error.className = "edit-error";
    error.hidden = true;

    const actions = document.createElement("div");
    actions.className = "edit-actions";

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "btn save";
    saveBtn.textContent = isNew ? "Add punch" : "Save";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn cancel";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", stopEditing);

    actions.append(saveBtn, cancelBtn);
    form.append(inRow, outRow, hint, error, actions);

    const showError = (msg) => {
      error.textContent = msg;
      error.hidden = false;
    };

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      error.hidden = true;
      if (!inInput.value) {
        showError("Enter a clock-in time.");
        return;
      }
      const inMs = new Date(inInput.value).getTime();
      if (!Number.isFinite(inMs)) {
        showError("Enter a valid clock-in time.");
        return;
      }
      if (isNew && !outInput.value) {
        showError("Enter a clock-out time.");
        return;
      }
      let outMs = null;
      if (outInput.value) {
        outMs = new Date(outInput.value).getTime();
        if (!Number.isFinite(outMs)) {
          showError("Enter a valid clock-out time.");
          return;
        }
        if (outMs < inMs) {
          showError("Clock out must be at or after clock in.");
          return;
        }
      } else if (entries.some((x) => (isNew || x.id !== entry.id) && !x.out)) {
        showError("Another punch is still open. Clock it out first.");
        return;
      }

      const inIso = new Date(inMs).toISOString();
      const outIso = outMs === null ? null : new Date(outMs).toISOString();
      if (isNew) {
        entries.push({ id: makeId(), in: inIso, out: outIso });
      } else {
        entry.in = inIso;
        entry.out = outIso;
      }
      saveEntries();
      closeForms();
      render();
    });

    li.append(form);
    return li;
  }

  function renderEntries(inPeriod, startMs, endMs, nowMs) {
    els.entries.textContent = "";
    editFormShown = false;
    addFormShown = false;
    if (addingPunch) {
      els.entries.append(buildEditRow(null));
      addFormShown = true;
    }
    for (const entry of inPeriod) {
      if (!addingPunch && entry.id === editingId) {
        els.entries.append(buildEditRow(entry));
        editFormShown = true;
      } else {
        els.entries.append(buildEntryRow(entry, startMs, endMs, nowMs));
      }
    }
    els.noEntries.hidden = inPeriod.length > 0 || addingPunch;
    els.addPunch.setAttribute("aria-expanded", String(addingPunch));
    if (editFormShown || addFormShown) {
      const first = els.entries.querySelector(".edit-in");
      if (first) first.focus();
    }
  }

  // ---------- render ----------

  function render() {
    const now = new Date();
    const nowMs = now.getTime();

    els.clockNow.textContent = clockFmt.format(now);

    const active = getActiveEntry();
    if (active) {
      els.statusText.textContent = "Clocked in";
      els.statusText.classList.add("is-in");
      els.elapsed.textContent = formatDuration(nowMs - Date.parse(active.in));
      els.since.textContent = `Since ${timeFmt.format(new Date(active.in))}`;
      els.clockIn.disabled = true;
      els.clockOut.disabled = false;
    } else {
      els.statusText.textContent = "Not clocked in";
      els.statusText.classList.remove("is-in");
      els.elapsed.textContent = "0h 00m";
      els.since.textContent = "";
      els.clockIn.disabled = false;
      els.clockOut.disabled = true;
    }

    const { startDay, endDay, start, endExclusive } = periodBounds(now);
    const startLabel = dayFmt.format(localMidnightFromDayNum(startDay));
    const endLabel = dayFmt.format(localMidnightFromDayNum(endDay));
    els.periodRange.textContent = `${startLabel} – ${endLabel}`;

    const startMs = start.getTime();
    const endMs = endExclusive.getTime();

    let totalMs = 0;
    const inPeriod = [];
    for (const entry of entries) {
      const inMs = Date.parse(entry.in);
      const outMs = entry.out ? Date.parse(entry.out) : nowMs;
      if (outMs < startMs || inMs >= endMs) continue;
      totalMs += entryDurationIn(entry, startMs, endMs, nowMs);
      inPeriod.push(entry);
    }
    els.periodHours.textContent = formatDuration(totalMs);

    inPeriod.sort((a, b) => Date.parse(b.in) - Date.parse(a.in));

    // Skip the list while an entry form is open, so the form does not lose
    // focus or typed values when the timer repaints every second.
    const editOpen = editingId !== null && editFormShown;
    const addOpen = addingPunch && addFormShown;
    if (!editOpen && !addOpen) {
      renderEntries(inPeriod, startMs, endMs, nowMs);
    }

    document.title = active
      ? `Time Clock – ${els.elapsed.textContent}`
      : "Time Clock";
  }

  // ---------- start ----------

  syncSettingsUI();
  render();
  setInterval(render, 1000);
})();
