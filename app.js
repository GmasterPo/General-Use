(() => {
  "use strict";

  const STORAGE_ENTRIES = "timeclock.entries.v1";
  const STORAGE_SETTINGS = "timeclock.settings.v1";
  const SYNC_TABLE = "time_entries";
  const DAY_MS = 86400000;
  const MAX_BREAK_MINUTES = 1440;
  const MAX_NOTE_LENGTH = 200;

  // Column names used in time_clock.time_entries. If the table uses other
  // names, change them here and nowhere else.
  const ENTRY_COLUMNS = {
    id: "id",
    userId: "user_id",
    clockIn: "clock_in",
    clockOut: "clock_out",
    periodStart: "pay_period_start",
    periodEnd: "pay_period_end",
    notes: "notes",
    updatedAt: "updated_at",
  };

  // The time_entries table has no break column, so the unpaid break travels
  // inside notes as a short prefix: "[[break:30]] note text".
  const BREAK_PREFIX_RE = /^\[\[break:(\d+)\]\] ?/;

  const $ = (id) => document.getElementById(id);

  const els = {
    clockNow: $("clock-now"),
    accountStatus: $("account-status"),
    syncStatus: $("sync-status"),
    signIn: $("sign-in"),
    signOut: $("sign-out"),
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

  function dayStrFromNum(n) {
    const d = new Date(n * DAY_MS);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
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

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function makeId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function closeForms() {
    editingId = null;
    editFormShown = false;
    addingPunch = false;
    addFormShown = false;
  }

  function saveEntries() {
    saveJSON(STORAGE_ENTRIES, entries);
    noteLocalChange();
  }

  function saveSettings() {
    saveJSON(STORAGE_SETTINGS, settings);
    noteLocalChange();
  }

  // ---------- break and note helpers ----------

  function getBreakMinutes(entry) {
    const n = Number(entry.breakMinutes);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(n);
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

  // Pay period start and end dates (YYYY-MM-DD) that hold this entry's clock-in.
  function payPeriodFor(entry) {
    const inDate = new Date(entry.in);
    const { startDay, endDay } = getPeriod(inDate);
    return { start: dayStrFromNum(startDay), end: dayStrFromNum(endDay) };
  }

  // Worked time of one entry inside [startMs, endMs), with the unpaid break removed.
  function entryDurationIn(entry, startMs, endMs, nowMs) {
    const inMs = Date.parse(entry.in);
    const outMs = entry.out ? Date.parse(entry.out) : nowMs;
    if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return 0;
    const gross = Math.max(0, outMs - inMs);
    const overlapStart = Math.max(inMs, startMs);
    const overlapEnd = Math.min(outMs, endMs);
    const overlap = overlapEnd - overlapStart;
    if (overlap <= 0 || gross <= 0) return 0;
    const breakMs = Math.min(getBreakMinutes(entry) * 60000, gross);
    // Remove the break in proportion to the part of the shift inside the period.
    return Math.max(0, overlap - breakMs * (overlap / gross));
  }

  // ---------- actions ----------

  function getActiveEntry() {
    return entries.find((e) => !e.out) || null;
  }

  function clockIn() {
    if (getActiveEntry()) return;
    closeForms();
    entries.push({
      id: makeId(),
      in: new Date().toISOString(),
      out: null,
      breakMinutes: 0,
      note: "",
    });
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
    deleteRemoteEntry(id);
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

    const breakMinutes = getBreakMinutes(entry);
    if (breakMinutes > 0) {
      const breakEl = document.createElement("span");
      breakEl.className = "entry-meta";
      breakEl.textContent = `Unpaid break: ${breakMinutes} min`;
      left.append(breakEl);
    }
    if (entry.note) {
      const noteEl = document.createElement("span");
      noteEl.className = "entry-meta entry-note";
      noteEl.textContent = `Note: ${entry.note}`;
      left.append(noteEl);
    }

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

    const breakRow = document.createElement("div");
    breakRow.className = "field-row";
    const breakLabel = document.createElement("label");
    breakLabel.textContent = "Unpaid break (minutes, optional)";
    const breakInput = document.createElement("input");
    breakInput.type = "number";
    breakInput.className = "edit-break";
    breakInput.min = "0";
    breakInput.max = String(MAX_BREAK_MINUTES);
    breakInput.step = "1";
    breakInput.inputMode = "numeric";
    breakInput.placeholder = "0";
    breakInput.value = isNew || !getBreakMinutes(entry) ? "" : String(getBreakMinutes(entry));
    breakLabel.htmlFor = breakInput.id = `edit-break-${key}`;
    breakRow.append(breakLabel, breakInput);

    const noteRow = document.createElement("div");
    noteRow.className = "field-row";
    const noteLabel = document.createElement("label");
    noteLabel.textContent = "Note (optional)";
    const noteInput = document.createElement("input");
    noteInput.type = "text";
    noteInput.className = "edit-note";
    noteInput.maxLength = MAX_NOTE_LENGTH;
    noteInput.placeholder = "Why this punch was corrected";
    noteInput.value = isNew ? "" : entry.note || "";
    noteLabel.htmlFor = noteInput.id = `edit-note-${key}`;
    noteRow.append(noteLabel, noteInput);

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
    form.append(inRow, outRow, breakRow, noteRow, hint, error, actions);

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

      const breakRaw = breakInput.value.trim();
      let breakMinutes = 0;
      if (breakRaw !== "") {
        breakMinutes = Number(breakRaw);
        if (!Number.isFinite(breakMinutes) || !Number.isInteger(breakMinutes) || breakMinutes < 0) {
          showError("Break must be a whole number of minutes, 0 or more.");
          return;
        }
        if (breakMinutes > MAX_BREAK_MINUTES) {
          showError(`Break cannot be more than ${MAX_BREAK_MINUTES} minutes.`);
          return;
        }
        if (outMs !== null && breakMinutes * 60000 > outMs - inMs) {
          showError("Break cannot be longer than the time between clock in and clock out.");
          return;
        }
      }
      const note = noteInput.value.trim().slice(0, MAX_NOTE_LENGTH);

      const inIso = new Date(inMs).toISOString();
      const outIso = outMs === null ? null : new Date(outMs).toISOString();
      if (isNew) {
        entries.push({ id: makeId(), in: inIso, out: outIso, breakMinutes, note });
      } else {
        entry.in = inIso;
        entry.out = outIso;
        entry.breakMinutes = breakMinutes;
        entry.note = note;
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

  // ---------- cloud sync (Supabase Auth + time_clock.time_entries) ----------

  const cloudConfig = window.TIMECLOCK_CONFIG || {};
  let syncClient = null;
  if (cloudConfig.supabaseUrl && cloudConfig.supabaseAnonKey && window.supabase && window.supabase.createClient) {
    try {
      syncClient = window.supabase.createClient(cloudConfig.supabaseUrl, cloudConfig.supabaseAnonKey, {
        db: { schema: "time_clock" },
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      });
    } catch {
      syncClient = null;
    }
  }

  let currentUser = null;
  let pendingPush = false;
  let pushing = false;
  let pushTimer = null;
  let syncMessage = "";

  function setSyncMessage(msg) {
    syncMessage = msg;
    renderAccount();
  }

  function renderAccount() {
    if (!syncClient) {
      els.accountStatus.textContent = "Sign-in is not set up yet. Punches stay on this device.";
      els.signIn.hidden = true;
      els.signOut.hidden = true;
      els.syncStatus.hidden = true;
      return;
    }
    if (currentUser) {
      els.accountStatus.textContent = `Signed in as ${currentUser.email || "your Google account"}`;
      els.signIn.hidden = true;
      els.signOut.hidden = false;
      els.syncStatus.hidden = !syncMessage;
      els.syncStatus.textContent = syncMessage;
    } else {
      els.accountStatus.textContent = "Saved on this device only. Sign in to sync punches across devices.";
      els.signIn.hidden = false;
      els.signOut.hidden = true;
      els.syncStatus.hidden = true;
    }
  }

  function rowToEntry(row) {
    let notes = row[ENTRY_COLUMNS.notes] || "";
    let breakMinutes = 0;
    const match = notes.match(BREAK_PREFIX_RE);
    if (match) {
      breakMinutes = Number(match[1]) || 0;
      notes = notes.slice(match[0].length);
    }
    return {
      id: row[ENTRY_COLUMNS.id],
      in: row[ENTRY_COLUMNS.clockIn],
      out: row[ENTRY_COLUMNS.clockOut] || null,
      breakMinutes,
      note: notes,
    };
  }

  function entryToRow(entry, userId) {
    const period = payPeriodFor(entry);
    const breakMinutes = getBreakMinutes(entry);
    const note = (entry.note || "").trim();
    const notes = breakMinutes > 0 ? `[[break:${breakMinutes}]] ${note}`.trim() : note;
    return {
      [ENTRY_COLUMNS.id]: entry.id,
      [ENTRY_COLUMNS.userId]: userId,
      [ENTRY_COLUMNS.clockIn]: entry.in,
      [ENTRY_COLUMNS.clockOut]: entry.out || null,
      [ENTRY_COLUMNS.periodStart]: period.start,
      [ENTRY_COLUMNS.periodEnd]: period.end,
      [ENTRY_COLUMNS.notes]: notes,
      [ENTRY_COLUMNS.updatedAt]: new Date().toISOString(),
    };
  }

  // Replace local data with the cloud copy. Does not mark a change to push.
  function adoptRemote(remoteEntries) {
    entries = remoteEntries;
    saveJSON(STORAGE_ENTRIES, entries);
    closeForms();
    render();
  }

  function noteLocalChange() {
    if (!currentUser) return;
    pendingPush = true;
    setSyncMessage("Saving to your account…");
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushState();
    }, 600);
  }

  // Upload every local entry to time_clock.time_entries. The upsert also refreshes
  // the pay period dates of each entry when the pay period settings change.
  async function pushState() {
    if (!currentUser || !syncClient) return;
    if (pushing) {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        pushState();
      }, 600);
      return;
    }
    pushing = true;
    const user = currentUser;
    try {
      for (const entry of entries) {
        if (!UUID_RE.test(entry.id)) entry.id = makeId();
      }
      if (entries.length > 0) {
        const rows = entries.map((entry) => entryToRow(entry, user.id));
        const { error } = await syncClient
          .from(SYNC_TABLE)
          .upsert(rows, { onConflict: ENTRY_COLUMNS.id });
        if (error) throw error;
      }
      saveJSON(STORAGE_ENTRIES, entries);
      if (currentUser && currentUser.id === user.id) {
        pendingPush = false;
        setSyncMessage("Synced");
      }
    } catch {
      if (currentUser && currentUser.id === user.id) {
        setSyncMessage("Sync failed. Changes are saved on this device.");
      }
    } finally {
      pushing = false;
    }
  }

  async function deleteRemoteEntry(id) {
    if (!currentUser || !syncClient || !UUID_RE.test(id)) return;
    const user = currentUser;
    try {
      const { error } = await syncClient
        .from(SYNC_TABLE)
        .delete()
        .eq(ENTRY_COLUMNS.id, id)
        .eq(ENTRY_COLUMNS.userId, user.id);
      if (error) throw error;
    } catch {
      setSyncMessage("Could not delete the punch from the cloud.");
    }
  }

  // mergeLocal is true on sign-in: keep punches from this device, give them real
  // ids, and add the rows that only exist in the cloud. Later pulls take the
  // cloud rows as the source of truth.
  async function pullState(mergeLocal) {
    if (!currentUser || !syncClient || pushing) return;
    const user = currentUser;
    setSyncMessage("Checking for changes…");
    try {
      const { data, error } = await syncClient
        .from(SYNC_TABLE)
        .select("*")
        .eq(ENTRY_COLUMNS.userId, user.id)
        .order(ENTRY_COLUMNS.clockIn, { ascending: true });
      if (error) throw error;
      if (!currentUser || currentUser.id !== user.id) return;
      const remote = (data || []).map(rowToEntry);
      if (mergeLocal || pendingPush) {
        const remoteIds = new Set(remote.map((e) => e.id));
        const localOnly = entries.filter((e) => !remoteIds.has(e.id));
        entries = remote.concat(localOnly);
        saveJSON(STORAGE_ENTRIES, entries);
        render();
        await pushState();
      } else {
        adoptRemote(remote);
        setSyncMessage("Synced");
      }
    } catch {
      setSyncMessage("Could not reach the cloud. Changes are saved on this device.");
    }
  }

  async function applyUser(user, allowPull) {
    if (!user) {
      currentUser = null;
      pendingPush = false;
      clearTimeout(pushTimer);
      renderAccount();
      return;
    }
    const changed = !currentUser || currentUser.id !== user.id;
    currentUser = user;
    renderAccount();
    if (changed && allowPull) {
      pendingPush = false;
      await pullState(true);
    }
  }

  if (syncClient) {
    syncClient.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        setTimeout(() => {
          applyUser(null, false);
        }, 0);
        return;
      }
      if ((event === "SIGNED_IN" || event === "INITIAL_SESSION") && session && session.user) {
        const user = session.user;
        setTimeout(() => {
          applyUser(user, true);
        }, 0);
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && currentUser) {
        pullState(false);
      }
    });
  }

  els.signIn.addEventListener("click", async () => {
    if (!syncClient) return;
    try {
      const { error } = await syncClient.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: window.location.origin + window.location.pathname },
      });
      if (error) setSyncMessage("Google sign-in could not start.");
    } catch {
      setSyncMessage("Google sign-in could not start.");
    }
  });

  els.signOut.addEventListener("click", async () => {
    if (!syncClient) return;
    try {
      await syncClient.auth.signOut();
    } catch {
      setSyncMessage("Sign-out failed. Try again.");
    }
  });

  // ---------- render ----------

  function render() {
    const now = new Date();
    const nowMs = now.getTime();

    els.clockNow.textContent = clockFmt.format(now);

    const active = getActiveEntry();
    if (active) {
      els.statusText.textContent = "Clocked in";
      els.statusText.classList.add("is-in");
      const activeMs = Math.max(
        0,
        entryDurationIn(active, Date.parse(active.in), nowMs + 1000, nowMs)
      );
      els.elapsed.textContent = formatDuration(activeMs);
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
  renderAccount();
  render();
  setInterval(render, 1000);
})();
