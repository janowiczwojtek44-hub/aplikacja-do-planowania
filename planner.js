/*
 * planner.js — czysta logika planera ucznia (bez DOM).
 * Działa w przeglądarce (window.Planner) i w Node (module.exports) — dzięki temu
 * można ją testować poleceniem `node --test`.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Planner = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Stałe
   * ------------------------------------------------------------------ */

  const KINDS = ['exam', 'quiz', 'event', 'habit', 'study'];
  const KIND_LABELS = {
    exam: 'Sprawdzian',
    quiz: 'Kartkówka',
    event: 'Wydarzenie',
    habit: 'Nawyk',
    study: 'Nauka',
  };
  /** Podpowiedź czasu nauki (min) wg trudności sprawdzianu 1–5. */
  const STUDY_HINT_MIN = [90, 150, 210, 300, 390];
  /** Stonowana paleta kolorów przedmiotów. */
  const PALETTE = ['#7d9e8a', '#6e8db8', '#c28a93', '#c4a061', '#958bbd', '#5f9e9c', '#bd7f63', '#8a8f6a'];
  const WEEKDAYS_SHORT = ['pn', 'wt', 'śr', 'cz', 'pt', 'so', 'nd'];
  const WEEKDAYS_LONG = ['poniedziałek', 'wtorek', 'środa', 'czwartek', 'piątek', 'sobota', 'niedziela'];
  const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];
  const MONTHS_GEN = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];

  const MIN_WINDOW = 30; // okna krótsze odrzucamy
  const MIN_SESSION = 20; // walidacja: 20–120 min
  const MAX_SESSION = 120;
  const MAX_HORIZON_DAYS = 30;
  const MAX_PER_EXAM_PER_DAY = 2;
  const REVIEW_MIN = 30;

  const DEFAULT_SETTINGS = {
    studyWindow: {
      weekday: { start: '15:30', end: '21:30' },
      weekend: { start: '09:00', end: '21:00' },
    },
    sessionLength: 50,
    dailyLimit: 180,
    breakMin: 10,
    bufferMin: 10,
    model: 'nvidia/nemotron-3.5-super-vl:free',
    theme: 'dark', // 'dark' | 'light' | 'system'
  };

  /* ------------------------------------------------------------------ *
   * Daty i godziny (zawsze czas lokalny, daty jako 'YYYY-MM-DD')
   * ------------------------------------------------------------------ */

  const pad = (n) => String(n).padStart(2, '0');

  function toISO(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function parseISO(s) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function isISODate(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && toISO(parseISO(s)) === s;
  }
  function addDays(iso, n) {
    const d = parseISO(iso);
    d.setDate(d.getDate() + n);
    return toISO(d);
  }
  /** Różnica w dniach b - a. */
  function diffDays(a, b) {
    return Math.round((parseISO(b) - parseISO(a)) / 86400000);
  }
  /** Dzień tygodnia: 0 = poniedziałek … 6 = niedziela. */
  function weekday(iso) {
    return (parseISO(iso).getDay() + 6) % 7;
  }
  function isWeekend(iso) {
    return weekday(iso) >= 5;
  }
  function startOfWeek(iso) {
    return addDays(iso, -weekday(iso));
  }
  function toMin(hhmm) {
    if (typeof hhmm !== 'string' || !/^\d{1,2}:\d{2}$/.test(hhmm)) return NaN;
    const [h, m] = hhmm.split(':').map(Number);
    if (h > 24 || m > 59) return NaN;
    return h * 60 + m;
  }
  function toHHMM(min) {
    min = Math.max(0, Math.min(24 * 60, Math.round(min)));
    return pad(Math.floor(min / 60)) + ':' + pad(min % 60);
  }
  function nowMinutes(date) {
    return date.getHours() * 60 + date.getMinutes();
  }
  function formatDuration(min) {
    min = Math.round(min);
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (!h) return m + ' min';
    if (!m) return h + ' h';
    return h + ' h ' + m + ' min';
  }
  function formatDateLong(iso) {
    const d = parseISO(iso);
    return WEEKDAYS_LONG[weekday(iso)] + ', ' + d.getDate() + ' ' + MONTHS_GEN[d.getMonth()];
  }
  function formatDateShort(iso) {
    const d = parseISO(iso);
    return d.getDate() + ' ' + MONTHS_GEN[d.getMonth()];
  }
  /** „dziś”, „jutro”, „za 3 dni”, „wczoraj”, „3 dni temu”. */
  function relativeDays(today, iso) {
    const n = diffDays(today, iso);
    if (n === 0) return 'dziś';
    if (n === 1) return 'jutro';
    if (n === 2) return 'pojutrze';
    if (n === -1) return 'wczoraj';
    if (n > 0) return 'za ' + n + ' ' + plural(n, 'dzień', 'dni', 'dni');
    return -n + ' ' + plural(-n, 'dzień', 'dni', 'dni') + ' temu';
  }
  /** Polska odmiana liczebników: 1 sesja, 2 sesje, 5 sesji. */
  function plural(n, one, few, many) {
    n = Math.abs(n);
    if (n === 1) return one;
    const d = n % 10;
    const t = n % 100;
    if (d >= 2 && d <= 4 && (t < 12 || t > 14)) return few;
    return many;
  }

  /* ------------------------------------------------------------------ *
   * Stan, identyfikatory, migracja
   * ------------------------------------------------------------------ */

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function emptyState() {
    return {
      version: 1,
      subjects: [],
      events: [],
      settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    };
  }

  /** Uzupełnia brakujące pola (np. po imporcie starszej kopii). Rzuca błąd przy złym formacie. */
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.events) || !Array.isArray(raw.subjects)) {
      throw new Error('Plik nie wygląda na kopię zapasową planera.');
    }
    const st = emptyState();
    st.subjects = raw.subjects
      .filter((s) => s && s.id && s.name)
      .map((s, i) => ({
        id: String(s.id),
        name: String(s.name),
        color: s.color || PALETTE[i % PALETTE.length],
        importance: clampInt(s.importance, 1, 5, 3),
        difficulty: clampInt(s.difficulty, 1, 5, 3),
      }));
    st.events = raw.events.filter((e) => e && e.id && KINDS.includes(e.kind) && isISODate(e.date)).map(normalizeEvent);
    const s = raw.settings || {};
    const d = DEFAULT_SETTINGS;
    const win = s.studyWindow || {};
    st.settings = {
      studyWindow: {
        weekday: { ...d.studyWindow.weekday, ...(win.weekday || {}) },
        weekend: { ...d.studyWindow.weekend, ...(win.weekend || {}) },
      },
      sessionLength: clampInt(s.sessionLength, 20, 120, d.sessionLength),
      dailyLimit: clampInt(s.dailyLimit, 30, 600, d.dailyLimit),
      breakMin: clampInt(s.breakMin, 0, 60, d.breakMin),
      bufferMin: clampInt(s.bufferMin, 0, 60, d.bufferMin),
      model: typeof s.model === 'string' && s.model.trim() ? s.model.trim() : d.model,
      theme: ['dark', 'light', 'system'].includes(s.theme) ? s.theme : d.theme,
    };
    return st;
  }

  function normalizeEvent(e) {
    const ev = {
      id: String(e.id),
      kind: e.kind,
      title: String(e.title || ''),
      subjectId: e.subjectId || null,
      date: e.date,
      allDay: !!e.allDay,
      start: e.start || null,
      end: e.end || null,
      note: e.note || '',
      repeat: null,
      exceptions: Array.isArray(e.exceptions) ? e.exceptions.filter(isISODate) : [],
    };
    if (e.repeat && Array.isArray(e.repeat.days) && e.repeat.days.length) {
      ev.repeat = {
        days: [...new Set(e.repeat.days.map(Number).filter((n) => n >= 0 && n <= 6))].sort(),
        until: isISODate(e.repeat.until) ? e.repeat.until : null,
      };
    }
    if (ev.kind === 'event' && e.blocksDay) ev.blocksDay = true;
    if (e.externalId) ev.externalId = String(e.externalId);
    if (ev.kind === 'exam' || ev.kind === 'quiz') {
      ev.difficulty = clampInt(e.difficulty, 1, 5, 3);
      ev.topics = String(e.topics || '');
      ev.studyMinutes = clampInt(e.studyMinutes, 0, 3000, STUDY_HINT_MIN[ev.difficulty - 1]);
      ev.repeat = null;
    }
    if (ev.kind === 'study') {
      ev.examId = e.examId || null;
      ev.auto = !!e.auto;
      ev.done = !!e.done;
      ev.focus = e.focus || '';
      ev.repeat = null;
    }
    if (ev.kind === 'habit') {
      ev.completions = Array.isArray(e.completions) ? [...new Set(e.completions.filter(isISODate))].sort() : [];
      if (!ev.repeat) ev.repeat = { days: [0, 1, 2, 3, 4, 5, 6], until: null };
    }
    return ev;
  }

  function clampInt(v, min, max, def) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return def;
    return Math.max(min, Math.min(max, n));
  }

  /* ------------------------------------------------------------------ *
   * Powtarzalność
   * ------------------------------------------------------------------ */

  /** Czy wydarzenie występuje w danym dniu (uwzględnia powtarzanie, datę końca i wyjątki). */
  function occursOn(ev, iso) {
    if (!ev.repeat) return ev.date === iso;
    if (iso < ev.date) return false;
    if (ev.repeat.until && iso > ev.repeat.until) return false;
    if (ev.exceptions && ev.exceptions.includes(iso)) return false;
    return ev.repeat.days.includes(weekday(iso));
  }

  /** Wystąpienia w danym dniu: [{ ev, date, startMin, endMin }]. */
  function occurrencesOn(events, iso) {
    const out = [];
    for (const ev of events) {
      if (!occursOn(ev, iso)) continue;
      out.push({
        ev,
        date: iso,
        startMin: ev.allDay ? null : toMin(ev.start),
        endMin: ev.allDay ? null : toMin(ev.end),
      });
    }
    out.sort((a, b) => (a.startMin ?? -1) - (b.startMin ?? -1));
    return out;
  }

  /** Wystąpienia w zakresie dat [from, to] włącznie. */
  function expandRange(events, from, to) {
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(...occurrencesOn(events, d));
    return out;
  }

  /** Usuwa jedno wystąpienie z serii („tylko ten dzień”) — zwraca nowe wydarzenie. */
  function skipOccurrence(ev, iso) {
    const exceptions = [...new Set([...(ev.exceptions || []), iso])].sort();
    return { ...ev, exceptions };
  }

  /* ------------------------------------------------------------------ *
   * Układ osi czasu: nakładające się bloki obok siebie
   * ------------------------------------------------------------------ */

  /**
   * items: [{ startMin, endMin, ... }] → te same obiekty z polami col i cols.
   * Grupuje nakładające się bloki w klastry i przydziela kolumny zachłannie.
   */
  function layoutDay(items) {
    const list = items
      .filter((i) => Number.isFinite(i.startMin) && Number.isFinite(i.endMin))
      .map((i) => ({ ...i, endMin: Math.max(i.endMin, i.startMin + 15) }))
      .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
    const out = [];
    let cluster = [];
    let colEnds = [];
    let clusterEnd = -1;
    const flush = () => {
      const cols = colEnds.length;
      for (const it of cluster) {
        it.cols = cols;
        // Blok rozciąga się w prawo, jeśli kolejne kolumny są wolne w jego czasie.
        it.span = 1;
        for (let c = it.col + 1; c < cols; c++) {
          if (cluster.some((o) => o.col === c && o.startMin < it.endMin && it.startMin < o.endMin)) break;
          it.span++;
        }
      }
      out.push(...cluster);
      cluster = [];
      colEnds = [];
    };
    for (const it of list) {
      if (cluster.length && it.startMin >= clusterEnd) flush();
      let col = colEnds.findIndex((end) => end <= it.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(it.endMin);
      } else colEnds[col] = it.endMin;
      it.col = col;
      cluster.push(it);
      clusterEnd = Math.max(cluster.length === 1 ? it.endMin : clusterEnd, it.endMin);
    }
    if (cluster.length) flush();
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Przedmioty, sprawdziany i potrzebny czas
   * ------------------------------------------------------------------ */

  function subjectById(state, id) {
    return state.subjects.find((s) => s.id === id) || null;
  }

  /**
   * Współczynnik przedmiotu: trudność podnosi mocniej, ważność słabiej.
   * Skala 3/3 = 1,0. Zakres ok. 0,64 – 1,36.
   */
  function subjectFactor(subject) {
    const diff = subject ? subject.difficulty : 3;
    const imp = subject ? subject.importance : 3;
    return 1 + 0.12 * (diff - 3) + 0.06 * (imp - 3);
  }

  function studyHint(difficulty) {
    return STUDY_HINT_MIN[clampInt(difficulty, 1, 5, 3) - 1];
  }

  /** Potrzebny czas = bazowy czas × współczynnik przedmiotu (zaokrąglony do 5 min). */
  function requiredMinutes(exam, subject) {
    const base = exam.studyMinutes ?? studyHint(exam.difficulty);
    return Math.round((base * subjectFactor(subject)) / 5) * 5;
  }

  function isTest(ev) {
    return ev.kind === 'exam' || ev.kind === 'quiz';
  }

  function sessionMinutes(ev) {
    if (ev.allDay) return 0;
    return Math.max(0, toMin(ev.end) - toMin(ev.start));
  }

  /** Zrobione minuty nauki dla sprawdzianu (tylko odhaczone sesje). */
  function doneMinutes(state, examId) {
    return state.events
      .filter((e) => e.kind === 'study' && e.examId === examId && e.done)
      .reduce((sum, e) => sum + sessionMinutes(e), 0);
  }

  /** Postęp sprawdzianu: { done, required, planned, pct }. */
  function examProgress(state, exam) {
    const required = requiredMinutes(exam, subjectById(state, exam.subjectId));
    const done = doneMinutes(state, exam.id);
    const planned = state.events
      .filter((e) => e.kind === 'study' && e.examId === exam.id && !e.done)
      .reduce((s, e) => s + sessionMinutes(e), 0);
    return { done, required, planned, pct: required ? Math.min(1, done / required) : 1 };
  }

  /** Nadchodzące sprawdziany/kartkówki (od dziś), posortowane po dacie i ważności. */
  function upcomingTests(state, today) {
    return state.events
      .filter((e) => isTest(e) && e.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date) || importanceOf(state, b) - importanceOf(state, a));
  }

  function importanceOf(state, ev) {
    const s = subjectById(state, ev.subjectId);
    return s ? s.importance : 3;
  }

  /* ------------------------------------------------------------------ *
   * Wolne okna
   * ------------------------------------------------------------------ */

  /** Czy sesja jest „wymienna” — automatyczna, niezrobiona, od dziś (zostanie zastąpiona nowym planem). */
  function isReplaceable(ev, today) {
    return ev.kind === 'study' && ev.auto && !ev.done && ev.date >= today;
  }

  /** Ustawienia trybu „Wyciśnij więcej czasu”: bez buforów, okna od 20 min, nauka do 1 h dłużej, limit +1 h. */
  const CRUNCH = { extraMinutes: 60, latest: 23 * 60 + 30, minWindow: 20, maxBreak: 5 };

  /** Ustawienia faktycznie użyte przez planer (z uwzględnieniem trybu „więcej czasu”). */
  function effectiveSettings(settings, crunch) {
    const s = settings || DEFAULT_SETTINGS;
    if (!crunch) return { ...s, minWindow: MIN_WINDOW, crunch: false };
    const ext = (w) => {
      const end = toMin(w.end);
      return { start: w.start, end: toHHMM(Math.max(end, Math.min(CRUNCH.latest, end + CRUNCH.extraMinutes))) };
    };
    return {
      ...s,
      studyWindow: { weekday: ext(s.studyWindow.weekday), weekend: ext(s.studyWindow.weekend) },
      bufferMin: 0,
      breakMin: Math.min(s.breakMin, CRUNCH.maxBreak),
      dailyLimit: s.dailyLimit + CRUNCH.extraMinutes,
      minWindow: CRUNCH.minWindow,
      crunch: true,
    };
  }

  /**
   * Oblicza wolne okna od dziś do ostatniego sprawdzianu (maks. 30 dni).
   * Odejmuje wydarzenia z godziną, nawyki, zrobione i ręczne sesje (z buforem),
   * uwzględnia okno nauki, bieżącą godzinę dziś i odrzuca okna < 30 min (w trybie „więcej czasu” < 20 min).
   *
   * @param {{ crunch?: boolean, to?: string }} [opts]
   * @returns {{ days: Array<{date, windows:[{start,end}], used:number, capacity:number}>, from, to, settings }}
   */
  function computeFreeWindows(state, now, opts) {
    opts = opts || {};
    const settings = effectiveSettings(state.settings, opts.crunch);
    const today = toISO(now);
    const tests = state.events.filter((e) => isTest(e) && e.date > today);
    const lastTest = tests.reduce((m, e) => (e.date > m ? e.date : m), today);
    const horizonEnd = addDays(today, MAX_HORIZON_DAYS - 1);
    let to = opts.to || addDays(lastTest, -1);
    if (to > horizonEnd) to = horizonEnd;
    const from = today;
    const buffer = settings.bufferMin ?? 10;
    const days = [];
    if (to < from) return { days, from, to, settings };

    const relevant = state.events.filter((e) => (!isReplaceable(e, today) && !isTest(e)) || (isTest(e) && !e.allDay));

    for (let d = from; d <= to; d = addDays(d, 1)) {
      const win = isWeekend(d) ? settings.studyWindow.weekend : settings.studyWindow.weekday;
      let start = toMin(win.start);
      const end = toMin(win.end);
      if (d === today) {
        const n = Math.ceil(nowMinutes(now) / 5) * 5;
        start = Math.max(start, n);
      }
      const occ = occurrencesOn(relevant, d);
      // Dzień zablokowany wydarzeniem całodniowym „zajęty cały dzień”.
      const blocked = occ.some((o) => o.ev.allDay && o.ev.blocksDay);
      // Minuty nauki już zajęte tego dnia (zrobione lub ręczne sesje) liczą się do limitu dziennego.
      const used = occ.filter((o) => o.ev.kind === 'study').reduce((s, o) => s + sessionMinutes(o.ev), 0);
      let free = blocked || !(end > start) ? [] : [{ start, end }];
      for (const o of occ) {
        if (o.ev.allDay || !Number.isFinite(o.startMin) || !Number.isFinite(o.endMin)) continue;
        free = subtract(free, o.startMin - buffer, o.endMin + buffer);
      }
      free = free.filter((w) => w.end - w.start >= settings.minWindow);
      days.push({ date: d, windows: free, used, capacity: Math.max(0, settings.dailyLimit - used) });
    }
    return { days, from, to, settings };
  }

  function subtract(windows, bs, be) {
    const out = [];
    for (const w of windows) {
      if (be <= w.start || bs >= w.end) {
        out.push(w);
        continue;
      }
      if (bs > w.start) out.push({ start: w.start, end: bs });
      if (be < w.end) out.push({ start: be, end: w.end });
    }
    return out;
  }

  /** Ile minut nauki realnie mieści się w dniu (okna ∩ limit dzienny). */
  function dayFreeMinutes(day) {
    return Math.min(day.capacity, day.windows.reduce((s, w) => s + (w.end - w.start), 0));
  }

  /* ------------------------------------------------------------------ *
   * Planer lokalny
   * ------------------------------------------------------------------ */

  /**
   * Główny planer (działa offline).
   * 1. Każdy sprawdzian najpierw dostaje krótką powtórkę (dzień przed, a gdy się nie da — najpóźniej, jak można),
   *    żeby żaden nie został bez nauki, gdy czasu jest mało.
   * 2. Potem sesje regularne, rozłożone równomiernie w dostępnych dniach;
   *    potrzebny czas rośnie z trudnością i ważnością przedmiotu.
   * W obu krokach ważniejsze przedmioty (przy remisie: sprawdzian przed kartkówką) wybierają okna pierwsze,
   * więc przy braku miejsca przycinane są sesje mniej ważnych. Maks. 2 sesje dziennie na sprawdzian.
   *
   * @param {{ crunch?: boolean, fixed?: Array<{examId,date,start,end,focus}> }} [opts]
   *   crunch — tryb „Wyciśnij więcej czasu”; fixed — sesje już ustalone (np. od AI), które planer tylko uzupełnia.
   * @returns {{ sessions, cuts, windows, exams, settings, stats }}
   */
  function planStudy(state, now, opts) {
    opts = opts || {};
    const today = toISO(now);
    const fw = computeFreeWindows(state, now, { crunch: opts.crunch });
    const settings = fw.settings;
    const L = settings.sessionLength;
    const brk = settings.breakMin;

    // Stan roboczy dni: kopie okien, pozostała pojemność, liczba sesji na sprawdzian.
    const dayMap = new Map();
    const freeBefore = new Map(); // początkowe wolne minuty dnia (do komunikatów)
    for (const d of fw.days) {
      dayMap.set(d.date, { date: d.date, windows: d.windows.map((w) => ({ ...w })), capacity: d.capacity, perExam: new Map() });
      freeBefore.set(d.date, dayFreeMinutes(d));
    }

    // Sesje ustalone z góry (np. od AI) zajmują miejsce przed resztą planu.
    const fixed = [];
    const fixedMin = new Map();
    for (const f of opts.fixed || []) {
      const day = dayMap.get(f.date);
      const a = toMin(f.start);
      const b = toMin(f.end);
      if (!day || !(b > a)) continue;
      day.windows = subtract(day.windows, a - brk, b + brk).filter((w) => w.end - w.start >= MIN_SESSION);
      day.capacity -= b - a;
      day.perExam.set(f.examId, (day.perExam.get(f.examId) || 0) + 1);
      fixedMin.set(f.examId, (fixedMin.get(f.examId) || 0) + (b - a));
      fixed.push({ examId: f.examId, date: f.date, startMin: a, endMin: b, minutes: b - a, focus: f.focus || '', type: f.type || 'study', source: f.source || 'ai' });
    }

    const plans = state.events
      .filter((e) => isTest(e) && e.date > today && diffDays(today, e.date) <= MAX_HORIZON_DAYS)
      .map((e) => {
        const subject = subjectById(state, e.subjectId);
        const required = requiredMinutes(e, subject);
        const done = doneMinutes(state, e.id);
        const manual = state.events
          .filter((s) => s.kind === 'study' && s.examId === e.id && !s.done && !s.auto && s.date >= today)
          .reduce((sum, s) => sum + sessionMinutes(s), 0);
        const need = Math.max(0, required - done - manual);
        const allowed = fw.days.map((d) => d.date).filter((d) => d < e.date);
        return {
          exam: e,
          subject,
          importance: subject ? subject.importance : 3,
          // przy tej samej ważności sprawdzian ma pierwszeństwo przed kartkówką
          priority: (subject ? subject.importance : 3) + (e.kind === 'exam' ? 0.5 : 0),
          difficulty: (subject ? subject.difficulty : 3) + (e.difficulty || 3),
          required,
          need,
          left: Math.max(0, need - (fixedMin.get(e.id) || 0)),
          allowed,
          freeBeforeExam: allowed.reduce((s, d) => s + (freeBefore.get(d) || 0), 0),
          topics: splitTopics(e.topics),
          placed: [],
        };
      })
      .filter((p) => p.need > 0);

    plans.sort(
      (a, b) => b.priority - a.priority || a.exam.date.localeCompare(b.exam.date) || b.difficulty - a.difficulty
    );

    // Krok 1: krótka powtórka dla każdego sprawdzianu.
    for (const p of plans) {
      if (!p.allowed.length || p.left <= 0) continue;
      const lastDay = p.allowed[p.allowed.length - 1];
      if (fixed.some((f) => f.examId === p.exam.id && f.date === lastDay)) continue; // AI już coś dała na ostatni dzień
      let len = Math.min(REVIEW_MIN, p.left);
      if (p.left - len > 0 && p.left - len < MIN_SESSION) len = p.left; // nie zostawiaj ogonka < 20 min
      len = Math.max(MIN_SESSION, Math.min(len, MAX_SESSION));
      const r = placeInDays([...p.allowed].reverse(), len, p.exam.id, true);
      if (r) {
        r.type = 'review';
        r.focus = 'Powtórka całości' + (p.topics.length ? ': ' + p.topics.slice(0, 3).join(', ') : '');
        p.placed.push(r);
        p.left -= r.minutes;
      }
    }

    // Krok 2: sesje regularne, rozłożone równomiernie.
    for (const p of plans) {
      if (!p.allowed.length || p.left < 5) continue;
      const regularDays = p.allowed.length > 1 ? p.allowed.slice(0, -1) : p.allowed;
      const n = Math.ceil(p.left / L);
      const size = Math.min(L, Math.max(MIN_SESSION, Math.ceil(p.left / n / 5) * 5));
      const sizes = [];
      let rest = p.left;
      for (let i = 0; i < n && rest > 0; i++) {
        const s = Math.min(size, rest);
        sizes.push(Math.max(MIN_SESSION, s));
        rest -= s;
      }
      sizes.forEach((sz, i) => {
        const ideal = Math.min(regularDays.length - 1, Math.floor(((i + 0.5) * regularDays.length) / sizes.length));
        const order = orderAround(regularDays, ideal);
        let s = placeInDays(order, sz, p.exam.id, false);
        if (!s) s = placeInDays(order, sz, p.exam.id, true); // krótsza sesja w mniejszym oknie
        if (!s) s = placeInDays([...p.allowed].reverse(), sz, p.exam.id, true); // ostatnia szansa: dzień przed
        if (s) {
          s.type = 'study';
          p.placed.push(s);
          p.left -= s.minutes;
        }
      });
      // Tematy przydzielamy chronologicznie.
      p.placed.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
      let t = 0;
      for (const s of p.placed) {
        if (s.type === 'review') continue;
        s.focus = p.topics.length ? p.topics[t++ % p.topics.length] : 'Nauka: ' + (p.exam.title || 'sprawdzian');
      }
    }

    // Co się nie zmieściło i dlaczego.
    const cuts = [];
    for (const p of plans) {
      const missing = p.left;
      if (missing < 5) continue;
      const competitors = plans.filter(
        (q) => q !== p && q.priority > p.priority && q.placed.length && q.placed.some((s) => s.date < p.exam.date)
      );
      cuts.push(makeCut(p, missing, !p.allowed.length ? 'none' : competitors.length ? 'priority' : 'time', competitors));
    }

    const sessions = [...fixed, ...plans.flatMap((p) => p.placed.map((s) => ({ ...s, source: 'algo' })))];
    sessions.sort((a, b) => a.date.localeCompare(b.date) || a.startMin - b.startMin);
    const needTotal = plans.reduce((s, p) => s + p.need, 0);
    const placedTotal = sessions.reduce((s, x) => s + x.minutes, 0);
    return {
      sessions: sessions.map(finalizeSession),
      cuts,
      windows: fw,
      settings,
      exams: plans.map((p) => ({ id: p.exam.id, need: p.need, required: p.required, freeBeforeExam: p.freeBeforeExam })),
      stats: { need: needTotal, placed: placedTotal, missing: cuts.reduce((s, c) => s + c.missingMinutes, 0) },
    };

    /** Szuka miejsca w kolejnych dniach; zwraca sesję albo null. */
    function placeInDays(days, size, examId, allowShrink) {
      for (const date of days) {
        const day = dayMap.get(date);
        if (!day) continue;
        const count = day.perExam.get(examId) || 0;
        if (count >= MAX_PER_EXAM_PER_DAY) continue;
        let len = Math.min(size, day.capacity);
        if (len < (allowShrink ? MIN_SESSION : size)) continue;
        // Najwcześniejsze okno, które mieści całą sesję („lepsze okna” dla wybierających pierwsze).
        let wi = day.windows.findIndex((w) => w.end - w.start >= len);
        if (wi === -1 && allowShrink) {
          let best = -1;
          day.windows.forEach((w, i) => {
            if (w.end - w.start >= MIN_SESSION && (best === -1 || w.end - w.start > day.windows[best].end - day.windows[best].start)) best = i;
          });
          if (best !== -1) {
            wi = best;
            len = Math.floor(Math.min(len, day.windows[best].end - day.windows[best].start) / 5) * 5;
            if (len < MIN_SESSION) wi = -1;
          }
        }
        if (wi === -1) continue;
        const w = day.windows[wi];
        const s = { examId, date, startMin: w.start, endMin: w.start + len, minutes: len };
        w.start += len + brk;
        if (w.end - w.start < MIN_SESSION) day.windows.splice(wi, 1);
        day.capacity -= len;
        day.perExam.set(examId, count + 1);
        return s;
      }
      return null;
    }
  }

  function makeCut(p, missing, reason, competitors) {
    const name = p.subject ? p.subject.name : p.exam.title || 'sprawdzian';
    let why;
    if (reason === 'priority') {
      const nameOf = (c) => (c.subject ? c.subject.name : c.exam.title);
      const more = competitors.filter((c) => c.importance > p.importance);
      why = more.length
        ? 'wolnego czasu było mało, a pierwszeństwo dostały ważniejsze przedmioty: ' + [...new Set(more.map(nameOf))].join(', ')
        : 'wolnego czasu było mało, a pierwszeństwo dostał sprawdzian (przed kartkówką): ' + [...new Set(competitors.map(nameOf))].join(', ');
    } else if (reason === 'time') {
      why = p.freeBeforeExam > 0
        ? 'przed terminem masz łącznie tylko ' + formatDuration(p.freeBeforeExam) + ' wolnego czasu na naukę'
        : 'przed terminem nie ma już wolnego czasu w oknie nauki';
    } else {
      why = 'nie ma już dnia przed terminem';
    }
    return {
      examId: p.exam.id,
      subject: name,
      title: p.exam.title,
      missingMinutes: Math.round(missing),
      reason,
      why,
      message: name + ': brakuje ' + formatDuration(missing) + ' — ' + why + '.',
    };
  }

  function finalizeSession(s) {
    return {
      examId: s.examId,
      date: s.date,
      start: toHHMM(s.startMin),
      end: toHHMM(s.endMin),
      minutes: s.endMin - s.startMin,
      focus: s.focus || '',
      type: s.type || 'study',
      source: s.source || 'algo',
    };
  }

  function splitTopics(str) {
    return String(str || '')
      .split(/[,;\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
  }

  /** Kolejność dni wokół indeksu idealnego: k, k+1, k-1, k+2, … */
  function orderAround(days, k) {
    const out = [days[k]];
    for (let d = 1; out.length < days.length; d++) {
      if (k + d < days.length) out.push(days[k + d]);
      if (k - d >= 0) out.push(days[k - d]);
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Walidacja sesji (np. z AI)
   * ------------------------------------------------------------------ */

  /**
   * Sprawdza każdą sesję: pola, sprawdzian, termin, długość 20–120 min,
   * zawieranie w wolnym oknie, brak nakładania i limit dzienny.
   * @returns {{ valid: Array, rejected: Array<{session, reason}> }}
   */
  function validateSessions(sessions, state, now, windows) {
    const today = toISO(now);
    const fw = windows || computeFreeWindows(state, now);
    const byDate = new Map(fw.days.map((d) => [d.date, d]));
    const valid = [];
    const rejected = [];
    const usedPerDay = new Map();
    const accepted = [];
    const reject = (session, reason) => rejected.push({ session, reason });

    if (!Array.isArray(sessions)) return { valid, rejected: [{ session: null, reason: 'brak listy sesji' }] };

    const list = sessions
      .filter((s) => s && typeof s === 'object')
      .map((s) => ({ ...s, startMin: toMin(s.start), endMin: toMin(s.end) }))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.startMin - b.startMin);

    for (const s of list) {
      const exam = state.events.find((e) => e.id === s.examId && isTest(e));
      if (!exam) { reject(s, 'nieznany sprawdzian'); continue; }
      if (!isISODate(s.date)) { reject(s, 'zła data'); continue; }
      if (!Number.isFinite(s.startMin) || !Number.isFinite(s.endMin)) { reject(s, 'zła godzina'); continue; }
      if (s.date < today) { reject(s, 'data w przeszłości'); continue; }
      if (s.date >= exam.date) { reject(s, 'nie wypada przed sprawdzianem'); continue; }
      const len = s.endMin - s.startMin;
      if (len < MIN_SESSION || len > MAX_SESSION) { reject(s, 'długość poza zakresem 20–120 min'); continue; }
      const day = byDate.get(s.date);
      const inWindow = day && day.windows.some((w) => s.startMin >= w.start && s.endMin <= w.end);
      if (!inWindow) { reject(s, 'poza wolnym oknem'); continue; }
      const overlaps = accepted.some((a) => a.date === s.date && s.startMin < a.endMin && a.startMin < s.endMin);
      if (overlaps) { reject(s, 'nakłada się na inną sesję'); continue; }
      const used = usedPerDay.get(s.date) || 0;
      if (used + len > day.capacity) { reject(s, 'przekracza limit dzienny'); continue; }
      const sameExam = accepted.filter((a) => a.date === s.date && a.examId === s.examId).length;
      if (sameExam >= MAX_PER_EXAM_PER_DAY) { reject(s, 'więcej niż 2 sesje dziennie na sprawdzian'); continue; }
      usedPerDay.set(s.date, used + len);
      accepted.push(s);
      valid.push({
        examId: s.examId,
        date: s.date,
        start: toHHMM(s.startMin),
        end: toHHMM(s.endMin),
        minutes: len,
        focus: String(s.focus || '').slice(0, 120),
        type: /powt/i.test(String(s.focus || '')) ? 'review' : 'study',
      });
    }
    return { valid, rejected };
  }

  /* ------------------------------------------------------------------ *
   * Zastosowanie planu w stanie
   * ------------------------------------------------------------------ */

  /** Zastępuje niezrobione automatyczne sesje (od dziś) nowym planem. Zwraca nowy stan. */
  function applyPlan(state, sessions, now) {
    const today = toISO(now);
    const kept = state.events.filter((e) => !isReplaceable(e, today));
    const added = sessions.map((s) => {
      const exam = state.events.find((e) => e.id === s.examId);
      return {
        id: uid('st'),
        kind: 'study',
        title: exam ? exam.title : 'Nauka',
        subjectId: exam ? exam.subjectId : null,
        date: s.date,
        allDay: false,
        start: s.start,
        end: s.end,
        note: '',
        repeat: null,
        exceptions: [],
        examId: s.examId,
        auto: true,
        done: false,
        focus: s.focus || '',
      };
    });
    return { ...state, events: [...kept, ...added] };
  }

  /* ------------------------------------------------------------------ *
   * Nawyki
   * ------------------------------------------------------------------ */

  function isHabitDone(habit, iso) {
    return (habit.completions || []).includes(iso);
  }

  function toggleHabit(habit, iso) {
    const set = new Set(habit.completions || []);
    if (set.has(iso)) set.delete(iso);
    else set.add(iso);
    return { ...habit, completions: [...set].sort() };
  }

  /**
   * Seria: ile zaplanowanych dni z rzędu zostało odhaczonych, licząc wstecz od dziś.
   * Dni bez nawyku nie przerywają serii. Dzisiejszy, jeszcze nieodhaczony dzień też nie przerywa.
   */
  function habitStreak(habit, today) {
    let streak = 0;
    let d = today;
    for (let i = 0; i < 400; i++) {
      if (d < habit.date) break;
      if (occursOn(habit, d)) {
        if (isHabitDone(habit, d)) streak++;
        else if (d !== today) break;
      }
      d = addDays(d, -1);
    }
    return streak;
  }

  /** Pasek tygodnia pn–ndz: [{ date, scheduled, done, isToday, future }]. */
  function habitWeek(habit, today) {
    const mon = startOfWeek(today);
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(mon, i);
      return {
        date,
        scheduled: occursOn(habit, date),
        done: isHabitDone(habit, date),
        isToday: date === today,
        future: date > today,
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Podsumowanie dnia
   * ------------------------------------------------------------------ */

  /** Zdanie podsumowania + postęp dnia (odhaczone sesje i nawyki / wszystkie). */
  function daySummary(state, iso, now) {
    const today = toISO(now);
    const occ = occurrencesOn(state.events, iso);
    const checkable = occ.filter((o) => o.ev.kind === 'habit' || o.ev.kind === 'study');
    const done = checkable.filter((o) => (o.ev.kind === 'habit' ? isHabitDone(o.ev, iso) : o.ev.done)).length;
    const studyMin = occ.filter((o) => o.ev.kind === 'study').reduce((s, o) => s + sessionMinutes(o.ev), 0);
    const testsToday = occ.filter((o) => isTest(o.ev));
    const parts = [];

    if (testsToday.length) {
      parts.push(testsToday.map((o) => KIND_LABELS[o.ev.kind].toLowerCase() + ': ' + (subjectName(state, o.ev) || o.ev.title)).join(', '));
    }
    if (studyMin) parts.push(formatDuration(studyMin) + ' nauki');
    const others = occ.filter((o) => o.ev.kind === 'event').length;
    if (others) parts.push(others + ' ' + plural(others, 'wydarzenie', 'wydarzenia', 'wydarzeń'));
    const habits = occ.filter((o) => o.ev.kind === 'habit').length;
    if (habits) parts.push(habits + ' ' + plural(habits, 'nawyk', 'nawyki', 'nawyków'));

    let text;
    if (!occ.length) text = iso === today ? 'Wolny dzień. Dobry moment, żeby zaplanować naukę.' : 'Nic nie zaplanowano.';
    else text = capitalize(parts.join(' · ')) + '.';

    if (iso >= today) {
      const next = state.events
        .filter((e) => isTest(e) && e.date > iso)
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      if (next && diffDays(iso, next.date) <= 7) {
        const who = subjectName(state, next) || next.title;
        text += ' ' + (who ? who + ': ' : '') + KIND_LABELS[next.kind].toLowerCase() + ' ' + relativeDays(iso, next.date) + '.';
      }
    }
    return { text, done, total: checkable.length, progress: checkable.length ? done / checkable.length : 0 };
  }

  function subjectName(state, ev) {
    const s = subjectById(state, ev.subjectId);
    return s ? s.name : '';
  }
  function capitalize(s) {
    return s ? s[0].toUpperCase() + s.slice(1) : s;
  }

  /* ------------------------------------------------------------------ *
   * Eksport do .ics
   * ------------------------------------------------------------------ */

  const ICS_DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

  function icsEscape(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  }
  function icsFold(line) {
    const out = [];
    while (line.length > 74) {
      out.push(line.slice(0, 74));
      line = ' ' + line.slice(74);
    }
    out.push(line);
    return out.join('\r\n');
  }
  const icsDate = (iso) => iso.replace(/-/g, '');
  const icsDateTime = (iso, hhmm) => icsDate(iso) + 'T' + hhmm.replace(':', '') + '00';

  /** Kalendarz iCalendar (czas „pływający”, lokalny). */
  function toICS(state, stamp) {
    const dtstamp = (stamp || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Planer ucznia//PL', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Planer ucznia'];
    for (const ev of state.events) {
      const subj = subjectName(state, ev);
      let summary = ev.title || subj || KIND_LABELS[ev.kind];
      if (isTest(ev)) summary = KIND_LABELS[ev.kind] + ': ' + summary;
      if (ev.kind === 'study') summary = 'Nauka: ' + (subj || ev.title) + (ev.focus ? ' — ' + ev.focus : '');
      const desc = [ev.note, ev.topics ? 'Tematy: ' + ev.topics : ''].filter(Boolean).join('\n');
      lines.push('BEGIN:VEVENT', 'UID:' + ev.id + '@planer-ucznia', 'DTSTAMP:' + dtstamp);
      if (ev.allDay || !ev.start) {
        lines.push('DTSTART;VALUE=DATE:' + icsDate(ev.date), 'DTEND;VALUE=DATE:' + icsDate(addDays(ev.date, 1)));
      } else {
        lines.push('DTSTART:' + icsDateTime(ev.date, ev.start), 'DTEND:' + icsDateTime(ev.date, ev.end || ev.start));
      }
      if (ev.repeat) {
        let rule = 'RRULE:FREQ=WEEKLY;BYDAY=' + ev.repeat.days.map((d) => ICS_DAYS[d]).join(',');
        if (ev.repeat.until) rule += ';UNTIL=' + icsDate(ev.repeat.until) + 'T235959';
        lines.push(rule);
        for (const ex of ev.exceptions || []) {
          lines.push(ev.allDay || !ev.start ? 'EXDATE;VALUE=DATE:' + icsDate(ex) : 'EXDATE:' + icsDateTime(ex, ev.start));
        }
      }
      lines.push(icsFold('SUMMARY:' + icsEscape(summary)));
      if (desc) lines.push(icsFold('DESCRIPTION:' + icsEscape(desc)));
      if (subj) lines.push(icsFold('CATEGORIES:' + icsEscape(subj)));
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  /* ------------------------------------------------------------------ *
   * AI: prompt, schemat odpowiedzi, tolerancyjne parsowanie
   * ------------------------------------------------------------------ */

  const AI_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['sessions', 'rationale'],
    properties: {
      sessions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['examId', 'date', 'start', 'end', 'focus'],
          properties: {
            examId: { type: 'string' },
            date: { type: 'string', description: 'YYYY-MM-DD' },
            start: { type: 'string', description: 'HH:MM' },
            end: { type: 'string', description: 'HH:MM' },
            focus: { type: 'string' },
          },
        },
      },
      rationale: { type: 'string', description: '1–2 zdania po polsku' },
    },
  };

  /** Buduje wiadomości dla modelu na podstawie planu z algorytmu i wolnych okien. */
  function buildAiMessages(state, now, draft, note) {
    const today = toISO(now);
    const s = draft.settings || state.settings;
    const fw = draft.windows;
    const exams = state.events
      .filter((e) => isTest(e) && e.date > today && diffDays(today, e.date) <= MAX_HORIZON_DAYS)
      .map((e) => {
        const subj = subjectById(state, e.subjectId);
        const info = draft.exams.find((x) => x.id === e.id);
        return {
          examId: e.id,
          kind: KIND_LABELS[e.kind],
          title: e.title,
          subject: subj ? subj.name : null,
          subjectImportance1to5: subj ? subj.importance : 3,
          subjectDifficulty1to5: subj ? subj.difficulty : 3,
          date: e.date,
          daysLeft: diffDays(today, e.date),
          examDifficulty1to5: e.difficulty,
          topics: splitTopics(e.topics),
          minutesStillNeeded: info ? info.need : 0,
          freeMinutesBeforeExam: info ? info.freeBeforeExam : 0,
        };
      });
    const payload = {
      today,
      nowTime: toHHMM(nowMinutes(now)),
      rules: {
        sessionMinutes: { min: MIN_SESSION, max: MAX_SESSION, preferred: s.sessionLength },
        dailyStudyLimitMinutes: s.dailyLimit,
        breakBetweenSessionsMinutes: s.breakMin,
        maxSessionsPerExamPerDay: MAX_PER_EXAM_PER_DAY,
      },
      subjects: state.subjects.map((x) => ({ name: x.name, importance1to5: x.importance, difficulty1to5: x.difficulty })),
      exams,
      freeWindows: fw.days
        .filter((d) => d.windows.length && d.capacity > 0)
        .map((d) => ({ date: d.date, remainingDailyMinutes: d.capacity, windows: d.windows.map((w) => toHHMM(w.start) + '-' + toHHMM(w.end)) })),
      draftPlan: draft.sessions.map(({ examId, date, start, end, focus }) => ({ examId, date, start, end, focus })),
      draftShortfalls: draft.cuts.map((c) => ({ examId: c.examId, missingMinutes: c.missingMinutes })),
      userNote: (note || '').slice(0, 500),
    };
    const system = [
      'Jesteś asystentem planującym naukę ucznia. Dostajesz gotowy plan z algorytmu (draftPlan) i masz go ulepszyć.',
      'Zasady bezwzględne (sesje, które je łamią, zostaną odrzucone):',
      '- każda sesja musi w całości mieścić się w jednym z freeWindows danego dnia,',
      '- sesje nie mogą się nakładać, zostaw przerwę breakBetweenSessionsMinutes,',
      '- sesja musi być przed datą sprawdzianu (date < exam.date), trwać 20–120 minut,',
      '- suma minut w dniu nie może przekroczyć remainingDailyMinutes,',
      '- maks. 2 sesje dziennie na jeden sprawdzian.',
      'Jak układać dobry plan:',
      '- najpierw każdy sprawdzian dostaje choć jedną sesję (min. 20 min), najlepiej krótką powtórkę dzień przed,',
      '- dopiero potem więcej czasu dla ważniejszych (subjectImportance1to5), trudniejszych i bliższych sprawdzianów; sprawdzian jest ważniejszy niż kartkówka,',
      '- gdy czasu brakuje (draftShortfalls), wykorzystaj wszystkie wolne okna — nie zostawiaj ich pustych; możesz skracać sesje do 20–30 min,',
      '- trudny materiał wcześniej w dniu, powtórki później; nie ucz się tego samego przedmiotu 2 razy pod rząd, jeśli jest alternatywa,',
      '- focus: konkretny temat z topics (do 60 znaków), bez powtarzania nazwy przedmiotu; dla ostatniej sesji przed sprawdzianem: powtórka całości,',
      '- uwaga ucznia (userNote) ma pierwszeństwo przed powyższymi wskazówkami (ale nie przed zasadami bezwzględnymi),',
      '- jeśli draftPlan jest już dobry, zwróć go z drobnymi poprawkami zamiast wymyślać od zera.',
      'Używaj tylko examId z listy exams. Godziny w formacie HH:MM, daty YYYY-MM-DD.',
      'Odpowiedz WYŁĄCZNIE jednym obiektem JSON bez komentarzy i bez ```:',
      '{"sessions":[{"examId":"...","date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","focus":"czego się uczyć"}],"rationale":"1–2 zdania po polsku, co zmieniłeś i dlaczego"}',
    ].join('\n');
    return [
      { role: 'system', content: system },
      { role: 'user', content: JSON.stringify(payload) },
    ];
  }

  /** Wyciąga pierwszy obiekt JSON z tekstu (usuwa ogrodzenia ```, tolerancyjnie). */
  function parseAiJson(text) {
    if (text && typeof text === 'object') return text;
    if (typeof text !== 'string') throw new Error('Pusta odpowiedź modelu.');
    let t = text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '').trim();
    try {
      return JSON.parse(t);
    } catch (_) {
      /* szukamy pierwszego zbalansowanego obiektu */
    }
    const start = t.indexOf('{');
    if (start === -1) throw new Error('Model nie zwrócił JSON.');
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          const chunk = t.slice(start, i + 1);
          try {
            return JSON.parse(chunk);
          } catch (_) {
            return JSON.parse(chunk.replace(/,\s*([}\]])/g, '$1')); // przecinki na końcu list
          }
        }
      }
    }
    throw new Error('Niepełny JSON w odpowiedzi modelu.');
  }

  /** Normalizuje odpowiedź AI do { sessions, rationale }. */
  function readAiPlan(obj) {
    const sessions = Array.isArray(obj) ? obj : Array.isArray(obj.sessions) ? obj.sessions : Array.isArray(obj.plan) ? obj.plan : [];
    const fixTime = (t) => (typeof t === 'string' && /^\d:\d{2}$/.test(t) ? '0' + t : t);
    return {
      sessions: sessions.map((s) => ({ ...s, examId: s && s.examId != null ? String(s.examId) : s && s.examId, start: fixTime(s && s.start), end: fixTime(s && s.end) })),
      rationale: typeof obj.rationale === 'string' ? obj.rationale.trim().slice(0, 400) : '',
    };
  }

  /** Czytelny komunikat dla błędów OpenRouter. */
  function aiErrorMessage(status, detail) {
    switch (status) {
      case 0:
        return 'Brak połączenia z internetem. Zostaje plan z algorytmu.';
      case 400:
        return 'Model odrzucił zapytanie' + (detail ? ' (' + detail + ')' : '') + '. Spróbuj innego modelu w ustawieniach.';
      case 401:
        return 'Nieprawidłowy klucz API. Sprawdź go w ustawieniach.';
      case 402:
        return 'Brak środków na koncie OpenRouter. Wybierz darmowy model (z „:free”) albo doładuj konto.';
      case 403:
        return 'Zapytanie zablokowane przez moderację modelu. Spróbuj innego modelu.';
      case 404:
        return 'Nie znaleziono modelu. Wpisz inny model albo „openrouter/free”.';
      case 408:
      case 'timeout':
        return 'Model nie odpowiedział na czas. Zostaje plan z algorytmu.';
      case 429:
        return 'Limit zapytań wyczerpany (darmowe modele mają dzienny limit). Spróbuj później — zostaje plan z algorytmu.';
      case 502:
      case 503:
        return 'Model jest chwilowo niedostępny. Spróbuj za chwilę lub wybierz inny.';
      default:
        return 'AI nie zadziałało' + (detail ? ' (' + detail + ')' : '') + '. Zostaje plan z algorytmu.';
    }
  }

  /* ------------------------------------------------------------------ *
   * Przykładowe dane (tylko po kliknięciu „Wczytaj przykład”)
   * ------------------------------------------------------------------ */

  function sampleState(now) {
    const today = toISO(now);
    const st = emptyState();
    const S = (id, name, color, importance, difficulty) => ({ id, name, color, importance, difficulty });
    st.subjects = [
      S('sub_mat', 'Matematyka', PALETTE[1], 5, 4),
      S('sub_pol', 'Polski', PALETTE[2], 4, 3),
      S('sub_bio', 'Biologia', PALETTE[0], 3, 3),
      S('sub_ang', 'Angielski', PALETTE[3], 3, 2),
      S('sub_his', 'Historia', PALETTE[6], 2, 3),
    ];
    const base = { note: '', repeat: null, exceptions: [], allDay: false };
    const mon = startOfWeek(today);
    st.events = [
      { ...base, id: 'ex_mat', kind: 'exam', title: 'Funkcje kwadratowe', subjectId: 'sub_mat', date: addDays(today, 6), allDay: true, difficulty: 4, topics: 'postać kanoniczna, miejsca zerowe, nierówności kwadratowe, zadania tekstowe', studyMinutes: 300 },
      { ...base, id: 'ex_bio', kind: 'exam', title: 'Układ krwionośny', subjectId: 'sub_bio', date: addDays(today, 4), allDay: true, difficulty: 3, topics: 'serce, naczynia krwionośne, krew', studyMinutes: 210 },
      { ...base, id: 'ex_his', kind: 'exam', title: 'Średniowiecze', subjectId: 'sub_his', date: addDays(today, 9), allDay: true, difficulty: 2, topics: 'feudalizm, krucjaty', studyMinutes: 150 },
      { ...base, id: 'qz_ang', kind: 'quiz', title: 'Słówka unit 5', subjectId: 'sub_ang', date: addDays(today, 2), allDay: true, difficulty: 1, topics: 'unit 5', studyMinutes: 90 },
      { ...base, id: 'ev_kor', kind: 'event', title: 'Korepetycje', subjectId: 'sub_mat', date: mon, start: '17:00', end: '18:00', repeat: { days: [1], until: null } },
      { ...base, id: 'ev_bas', kind: 'event', title: 'Basen', subjectId: null, date: addDays(today, 1), start: '18:30', end: '19:30', note: 'Wziąć czepek' },
      { ...base, id: 'ev_urod', kind: 'event', title: 'Urodziny Oli', subjectId: null, date: addDays(today, 3), allDay: true },
      { ...base, id: 'hb_gym', kind: 'habit', title: 'Siłownia', subjectId: null, date: addDays(mon, -14), start: '16:00', end: '17:00', repeat: { days: [0, 2, 4], until: null }, completions: [addDays(mon, -14), addDays(mon, -12), addDays(mon, -10), addDays(mon, -7), addDays(mon, -5), addDays(mon, -3), mon].filter((d) => d < today) },
      { ...base, id: 'hb_read', kind: 'habit', title: 'Czytanie 20 min', subjectId: 'sub_pol', date: addDays(today, -6), allDay: true, repeat: { days: [0, 1, 2, 3, 4, 5, 6], until: null }, completions: [addDays(today, -4), addDays(today, -3), addDays(today, -2), addDays(today, -1)] },
    ].map(normalizeEvent);
    return st;
  }

  /* ------------------------------------------------------------------ *
   * Punkt rozszerzenia: zewnętrzne źródła sprawdzianów (np. Librus)
   * ------------------------------------------------------------------ */

  /**
   * Scala listę sprawdzianów z zewnętrznego źródła.
   * Oczekiwany format elementu: { externalId, title, subjectName, date: 'YYYY-MM-DD', kind?: 'exam'|'quiz', topics? }.
   * Istniejące (po externalId) są aktualizowane, nowe — dodawane; brakujące przedmioty tworzone.
   */
  function mergeExternalExams(state, list) {
    const st = { ...state, subjects: [...state.subjects], events: [...state.events] };
    for (const item of list || []) {
      if (!item || !isISODate(item.date)) continue;
      let subj = st.subjects.find((s) => s.name.toLowerCase() === String(item.subjectName || '').toLowerCase());
      if (!subj && item.subjectName) {
        subj = { id: uid('sub'), name: item.subjectName, color: PALETTE[st.subjects.length % PALETTE.length], importance: 3, difficulty: 3 };
        st.subjects.push(subj);
      }
      const idx = st.events.findIndex((e) => e.externalId && e.externalId === item.externalId);
      const ev = normalizeEvent({
        id: idx >= 0 ? st.events[idx].id : uid('ex'),
        kind: item.kind === 'quiz' ? 'quiz' : 'exam',
        title: item.title || 'Sprawdzian',
        subjectId: subj ? subj.id : null,
        date: item.date,
        allDay: true,
        topics: item.topics || '',
        difficulty: 3,
      });
      ev.externalId = item.externalId;
      if (idx >= 0) st.events[idx] = { ...st.events[idx], ...ev };
      else st.events.push(ev);
    }
    return st;
  }

  return {
    KINDS, KIND_LABELS, STUDY_HINT_MIN, PALETTE, WEEKDAYS_SHORT, WEEKDAYS_LONG, MONTHS, MONTHS_GEN, DEFAULT_SETTINGS, AI_SCHEMA,
    MIN_WINDOW, MIN_SESSION, MAX_SESSION, MAX_HORIZON_DAYS,
    toISO, parseISO, isISODate, addDays, diffDays, weekday, isWeekend, startOfWeek, toMin, toHHMM, nowMinutes,
    formatDuration, formatDateLong, formatDateShort, relativeDays, plural, capitalize,
    uid, emptyState, normalizeState, normalizeEvent,
    occursOn, occurrencesOn, expandRange, skipOccurrence, layoutDay,
    subjectById, subjectFactor, studyHint, requiredMinutes, isTest, sessionMinutes, doneMinutes, examProgress, upcomingTests,
    effectiveSettings, computeFreeWindows, planStudy, validateSessions, applyPlan, splitTopics,
    isHabitDone, toggleHabit, habitStreak, habitWeek, daySummary,
    toICS, buildAiMessages, parseAiJson, readAiPlan, aiErrorMessage,
    sampleState, mergeExternalExams,
  };
});
