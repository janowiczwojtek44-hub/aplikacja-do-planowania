'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../planner.js');

// Wtorek, 15 grudnia 2026, 12:00 — dzień szkolny.
const NOW = new Date(2026, 11, 15, 12, 0);
const TODAY = '2026-12-15';

function baseState(extra = {}) {
  const st = P.emptyState();
  st.subjects = [
    { id: 'mat', name: 'Matematyka', color: '#6e8db8', importance: 5, difficulty: 4 },
    { id: 'his', name: 'Historia', color: '#bd7f63', importance: 1, difficulty: 2 },
    { id: 'bio', name: 'Biologia', color: '#7d9e8a', importance: 3, difficulty: 3 },
  ];
  return Object.assign(st, extra);
}
const ev = (o) => P.normalizeEvent({ note: '', allDay: false, ...o });
const exam = (id, subjectId, date, studyMinutes, extra = {}) =>
  ev({ id, kind: 'exam', title: id, subjectId, date, allDay: true, difficulty: 3, studyMinutes, ...extra });

/* ---------------- daty i powtarzalność ---------------- */

test('daty: dzień tygodnia od poniedziałku, dodawanie dni przez koniec roku', () => {
  assert.equal(P.weekday('2026-12-14'), 0); // poniedziałek
  assert.equal(P.weekday('2026-12-20'), 6); // niedziela
  assert.equal(P.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(P.diffDays('2026-12-15', '2027-01-04'), 20);
  assert.equal(P.startOfWeek('2026-12-17'), '2026-12-14');
  assert.equal(P.plural(1, 'dzień', 'dni', 'dni'), 'dzień');
  assert.equal(P.plural(22, 'sesja', 'sesje', 'sesji'), 'sesje');
  assert.equal(P.plural(12, 'sesja', 'sesje', 'sesji'), 'sesji');
});

test('powtarzalność: wybrane dni tygodnia, data końca i wyjątki', () => {
  const gym = ev({ id: 'g', kind: 'habit', title: 'Siłownia', date: '2026-12-01', start: '16:00', end: '17:00', repeat: { days: [0, 2, 4], until: '2026-12-31' } });
  assert.equal(P.occursOn(gym, '2026-12-14'), true); // pn
  assert.equal(P.occursOn(gym, '2026-12-15'), false); // wt
  assert.equal(P.occursOn(gym, '2026-11-30'), false); // przed startem
  assert.equal(P.occursOn(gym, '2027-01-04'), false); // po dacie końca
  const skipped = P.skipOccurrence(gym, '2026-12-16');
  assert.equal(P.occursOn(skipped, '2026-12-16'), false);
  assert.equal(P.occursOn(skipped, '2026-12-18'), true);
  const occ = P.expandRange([gym], '2026-12-14', '2026-12-20');
  assert.deepEqual(occ.map((o) => o.date), ['2026-12-14', '2026-12-16', '2026-12-18']);
});

test('układ dnia: nakładające się bloki dostają osobne kolumny', () => {
  const out = P.layoutDay([
    { id: 'a', startMin: 600, endMin: 660 },
    { id: 'b', startMin: 630, endMin: 690 },
    { id: 'c', startMin: 700, endMin: 760 },
  ]);
  const by = Object.fromEntries(out.map((o) => [o.id, o]));
  assert.equal(by.a.cols, 2);
  assert.equal(by.b.cols, 2);
  assert.notEqual(by.a.col, by.b.col);
  assert.equal(by.c.cols, 1);
  assert.equal(by.c.col, 0);
});

/* ---------------- wolne okna ---------------- */

test('wolne okna: okno nauki, bieżąca godzina, wydarzenia z buforem, odrzucanie < 30 min', () => {
  const st = baseState({
    events: [
      exam('e1', 'mat', '2026-12-19', 120),
      ev({ id: 'k', kind: 'event', title: 'Korepetycje', date: '2026-12-16', start: '17:00', end: '18:00' }),
      ev({ id: 'x', kind: 'event', title: 'Krótka przerwa', date: '2026-12-17', start: '16:00', end: '16:10' }),
    ],
  });
  const now = new Date(2026, 11, 15, 18, 2);
  const fw = P.computeFreeWindows(st, now);
  assert.deepEqual(fw.days.map((d) => d.date), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
  const fmt = (d) => d.windows.map((w) => P.toHHMM(w.start) + '-' + P.toHHMM(w.end));
  // Dziś: od teraz (zaokrąglone w górę do 5 min) do końca okna.
  assert.deepEqual(fmt(fw.days[0]), ['18:05-21:30']);
  // Korepetycje 17–18 z buforem 10 min.
  assert.deepEqual(fmt(fw.days[1]), ['15:30-16:50', '18:10-21:30']);
  // 15:30–15:50 ma 20 min → odrzucone.
  assert.deepEqual(fmt(fw.days[2]), ['16:20-21:30']);
});

test('wolne okna: weekend ma inne godziny, nawyki i zrobione sesje są odejmowane, maks. 30 dni', () => {
  const st = baseState({
    events: [
      exam('e1', 'mat', '2027-03-01', 120), // daleko — horyzont i tak 30 dni
      ev({ id: 'h', kind: 'habit', title: 'Bieganie', date: '2026-12-01', start: '10:00', end: '11:00', repeat: { days: [5], until: null } }),
      ev({ id: 's', kind: 'study', title: 'Nauka', subjectId: 'bio', date: '2026-12-16', start: '15:30', end: '16:30', done: true }),
      ev({ id: 'a', kind: 'study', title: 'Auto', subjectId: 'bio', date: '2026-12-17', start: '15:30', end: '16:30', auto: true }),
    ],
  });
  const fw = P.computeFreeWindows(st, NOW);
  assert.equal(fw.days.length, 30);
  const sat = fw.days.find((d) => d.date === '2026-12-19');
  assert.deepEqual(sat.windows.map((w) => [P.toHHMM(w.start), P.toHHMM(w.end)]), [['09:00', '09:50'], ['11:10', '21:00']]);
  const wed = fw.days.find((d) => d.date === '2026-12-16');
  assert.equal(P.toHHMM(wed.windows[0].start), '16:40'); // zrobiona sesja + bufor
  assert.equal(wed.capacity, 180 - 60); // zrobiona sesja liczy się do limitu
  const thu = fw.days.find((d) => d.date === '2026-12-17');
  assert.equal(P.toHHMM(thu.windows[0].start), '15:30'); // automatyczna niezrobiona sesja jest wymienna
});

test('wolne okna: dzień zablokowany wydarzeniem całodniowym', () => {
  const st = baseState({
    events: [exam('e1', 'mat', '2026-12-20', 120), ev({ id: 'w', kind: 'event', title: 'Wycieczka', date: '2026-12-17', allDay: true, blocksDay: true })],
  });
  const fw = P.computeFreeWindows(st, NOW);
  assert.equal(fw.days.find((d) => d.date === '2026-12-17').windows.length, 0);
});

/* ---------------- potrzebny czas i ważność ---------------- */

test('współczynnik: trudność podnosi mocniej niż ważność', () => {
  const neutral = { importance: 3, difficulty: 3 };
  assert.equal(P.subjectFactor(neutral), 1);
  const hard = P.subjectFactor({ importance: 3, difficulty: 5 });
  const important = P.subjectFactor({ importance: 5, difficulty: 3 });
  assert.ok(hard > important && important > 1);
  const e = { studyMinutes: 300, difficulty: 4 };
  assert.equal(P.requiredMinutes(e, neutral), 300);
  assert.ok(P.requiredMinutes(e, { importance: 5, difficulty: 5 }) > 300);
  assert.ok(P.requiredMinutes(e, { importance: 1, difficulty: 1 }) < 300);
  assert.deepEqual([1, 2, 3, 4, 5].map(P.studyHint), [90, 150, 210, 300, 390]);
});

/* ---------------- planer lokalny ---------------- */

function checkPlanInvariants(st, plan, now) {
  const { valid, rejected } = P.validateSessions(plan.sessions, st, now, plan.windows);
  assert.deepEqual(rejected, [], 'plan z algorytmu musi przejść własną walidację');
  assert.equal(valid.length, plan.sessions.length);
}

test('planer: rozkłada sesje równomiernie, powtórka dzień przed, maks. 2 dziennie na sprawdzian', () => {
  const st = baseState({ events: [exam('e1', 'bio', '2026-12-25', 300, { topics: 'serce, krew, naczynia' })] });
  const plan = P.planStudy(st, NOW);
  checkPlanInvariants(st, plan, NOW);
  const total = plan.sessions.reduce((s, x) => s + x.minutes, 0);
  assert.equal(total, 300);
  assert.equal(plan.cuts.length, 0);
  const last = plan.sessions[plan.sessions.length - 1];
  assert.equal(last.date, '2026-12-24');
  assert.equal(last.type, 'review');
  assert.ok(last.minutes <= 50);
  const perDay = {};
  for (const s of plan.sessions) perDay[s.date] = (perDay[s.date] || 0) + 1;
  assert.ok(Object.values(perDay).every((n) => n <= 2));
  // Równomiernie: sesje regularne w różnych dniach.
  const regularDays = new Set(plan.sessions.filter((s) => s.type !== 'review').map((s) => s.date));
  assert.ok(regularDays.size >= 5, 'sesje rozłożone na kilka dni');
  assert.ok(plan.sessions.every((s) => s.minutes <= 50 && s.minutes >= 20));
  assert.ok(plan.sessions.some((s) => s.focus === 'serce'));
});

test('planer: nic do zaplanowania po zrobieniu wystarczającej nauki', () => {
  const st = baseState({
    events: [
      exam('e1', 'bio', '2026-12-20', 60),
      ev({ id: 's1', kind: 'study', title: 'x', subjectId: 'bio', examId: 'e1', date: '2026-12-14', start: '16:00', end: '17:00', done: true }),
    ],
  });
  assert.equal(P.planStudy(st, NOW).sessions.length, 0);
});

test('ważność: przy braku okien ważniejszy przedmiot dostaje miejsce, mniej ważny jest przycinany z komunikatem', () => {
  const st = baseState({
    events: [exam('his1', 'his', '2026-12-17', 300), exam('mat1', 'mat', '2026-12-17', 300)],
  });
  st.settings.dailyLimit = 120; // dwa dni × 120 min = 240 min na oba sprawdziany
  const plan = P.planStudy(st, NOW);
  checkPlanInvariants(st, plan, NOW);
  const sum = (id) => plan.sessions.filter((s) => s.examId === id).reduce((a, s) => a + s.minutes, 0);
  assert.ok(sum('mat1') > sum('his1'), 'matematyka (ważniejsza) dostaje więcej czasu');
  const cutHis = plan.cuts.find((c) => c.examId === 'his1');
  assert.ok(cutHis, 'historia jest ucięta');
  assert.equal(cutHis.reason, 'priority');
  assert.match(cutHis.message, /Historia/);
  assert.match(cutHis.message, /Matematyka/);
});

test('ważność: przy równych terminach ważniejszy przedmiot dostaje wcześniejsze okna', () => {
  const st = baseState({
    events: [exam('his1', 'his', '2026-12-22', 100), exam('mat1', 'mat', '2026-12-22', 100)],
  });
  const plan = P.planStudy(st, NOW);
  checkPlanInvariants(st, plan, NOW);
  const firstOn = (id, date) => plan.sessions.find((s) => s.examId === id && s.date === date);
  const shared = plan.sessions.map((s) => s.date).filter((d) => firstOn('mat1', d) && firstOn('his1', d));
  assert.ok(shared.length > 0, 'jest wspólny dzień');
  for (const d of shared) assert.ok(firstOn('mat1', d).start < firstOn('his1', d).start);
});

test('planer: limit dzienny jest przestrzegany', () => {
  const st = baseState({
    events: [exam('a', 'mat', '2026-12-18', 400), exam('b', 'bio', '2026-12-18', 400), exam('c', 'his', '2026-12-18', 400)],
  });
  const plan = P.planStudy(st, NOW);
  checkPlanInvariants(st, plan, NOW);
  const perDay = {};
  for (const s of plan.sessions) perDay[s.date] = (perDay[s.date] || 0) + s.minutes;
  assert.ok(Object.values(perDay).every((m) => m <= 180));
  assert.ok(plan.cuts.length >= 1);
});

/* ---------------- walidacja ---------------- */

test('walidacja: odrzuca sesje poza oknem, nakładające się, po sprawdzianie, za krótkie i ponad limit', () => {
  const st = baseState({
    events: [exam('e1', 'mat', '2026-12-18', 300), ev({ id: 'k', kind: 'event', title: 'K', date: '2026-12-16', start: '17:00', end: '18:00' })],
  });
  st.settings.dailyLimit = 100;
  const S = (date, start, end, examId = 'e1') => ({ examId, date, start, end, focus: 'x' });
  const { valid, rejected } = P.validateSessions(
    [
      S('2026-12-16', '15:30', '16:20'), // OK
      S('2026-12-16', '16:30', '17:20'), // nachodzi na korepetycje (+bufor)
      S('2026-12-16', '16:00', '16:40'), // nakłada się na pierwszą
      S('2026-12-18', '16:00', '16:50'), // dzień sprawdzianu
      S('2026-12-17', '16:00', '16:10'), // za krótka
      S('2026-12-17', '15:30', '17:45'), // za długa
      S('2026-12-17', '16:00', '16:50'), // OK
      S('2026-12-17', '17:00', '17:55'), // ponad limit 100 min
      S('2026-12-17', '19:00', '19:30', 'nieistnieje'),
      S('2026-12-17', '7:00', 'zle'),
    ],
    st,
    NOW
  );
  assert.deepEqual(valid.map((v) => v.date + ' ' + v.start), ['2026-12-16 15:30', '2026-12-17 16:00']);
  const reasons = rejected.map((r) => r.reason);
  for (const r of ['poza wolnym oknem', 'nakłada się na inną sesję', 'nie wypada przed sprawdzianem', 'długość poza zakresem 20–120 min', 'przekracza limit dzienny', 'nieznany sprawdzian', 'zła godzina']) {
    assert.ok(reasons.includes(r), 'brak powodu: ' + r);
  }
});

test('applyPlan: zastępuje niezrobione sesje automatyczne, zachowuje zrobione i ręczne', () => {
  const st = baseState({
    events: [
      exam('e1', 'bio', '2026-12-22', 120),
      ev({ id: 'old', kind: 'study', title: 'x', subjectId: 'bio', examId: 'e1', date: '2026-12-16', start: '16:00', end: '17:00', auto: true }),
      ev({ id: 'done', kind: 'study', title: 'x', subjectId: 'bio', examId: 'e1', date: '2026-12-16', start: '18:00', end: '18:30', auto: true, done: true }),
      ev({ id: 'man', kind: 'study', title: 'x', subjectId: 'bio', examId: 'e1', date: '2026-12-17', start: '18:00', end: '18:30' }),
    ],
  });
  const plan = P.planStudy(st, NOW);
  // 120 wymaganych − 30 zrobionych − 30 ręcznych = 60 do zaplanowania
  assert.equal(plan.sessions.reduce((s, x) => s + x.minutes, 0), 60);
  const next = P.applyPlan(st, plan.sessions, NOW);
  const ids = next.events.map((e) => e.id);
  assert.ok(!ids.includes('old'));
  assert.ok(ids.includes('done') && ids.includes('man'));
  assert.equal(next.events.filter((e) => e.kind === 'study' && e.auto && !e.done).length, plan.sessions.length);
});

/* ---------------- nawyki ---------------- */

test('nawyki: seria liczy zaplanowane dni z rzędu, pomija dni wolne i nieodhaczony dzisiejszy', () => {
  // pn/śr/pt; dziś wtorek 15.12
  const gym = ev({ id: 'g', kind: 'habit', title: 'Siłownia', date: '2026-12-01', allDay: true, repeat: { days: [0, 2, 4] }, completions: ['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-14'] });
  assert.equal(P.habitStreak(gym, TODAY), 4);
  const broken = { ...gym, completions: ['2026-12-07', '2026-12-11', '2026-12-14'] }; // brak 9.12
  assert.equal(P.habitStreak(broken, TODAY), 2);
  const daily = ev({ id: 'd', kind: 'habit', title: 'Czytanie', date: '2026-12-10', allDay: true, repeat: { days: [0, 1, 2, 3, 4, 5, 6] }, completions: ['2026-12-13', '2026-12-14'] });
  assert.equal(P.habitStreak(daily, TODAY), 2); // dziś jeszcze nie odhaczone — nie przerywa
  const dailyDone = P.toggleHabit(daily, TODAY);
  assert.equal(P.habitStreak(dailyDone, TODAY), 3);
  assert.equal(P.habitStreak(P.toggleHabit(dailyDone, TODAY), TODAY), 2);
  const week = P.habitWeek(gym, TODAY);
  assert.equal(week.length, 7);
  assert.equal(week[0].date, '2026-12-14');
  assert.deepEqual(week.map((d) => d.scheduled), [true, false, true, false, true, false, false]);
  assert.equal(week[1].isToday, true);
});

/* ---------------- AI: parsowanie ---------------- */

test('parseAiJson: ogrodzenia ```, tekst wokół, <think>, przecinki na końcu', () => {
  assert.deepEqual(P.parseAiJson('```json\n{"sessions":[],"rationale":"ok"}\n```'), { sessions: [], rationale: 'ok' });
  assert.deepEqual(P.parseAiJson('Oto plan: {"a":{"b":"}"}} i koniec {"c":1}'), { a: { b: '}' } });
  assert.deepEqual(P.parseAiJson('<think>hmm {"x":1}</think>{"y":2}'), { y: 2 });
  assert.deepEqual(P.parseAiJson('{"s":[1,2,],}'), { s: [1, 2] });
  assert.throws(() => P.parseAiJson('brak'), /JSON/);
  const plan = P.readAiPlan({ sessions: [{ examId: 5, date: '2026-12-16', start: '9:00', end: '9:50', focus: 'x' }], rationale: 'Tak.' });
  assert.equal(plan.sessions[0].start, '09:00');
  assert.equal(plan.sessions[0].examId, '5');
});

test('buildAiMessages: zawiera plan, okna, ważność i notatkę ucznia', () => {
  const st = baseState({ events: [exam('e1', 'mat', '2026-12-20', 200)] });
  const draft = P.planStudy(st, NOW);
  const msgs = P.buildAiMessages(st, NOW, draft, 'w środy nie ucz mnie po 20');
  const payload = JSON.parse(msgs[1].content);
  assert.equal(payload.exams[0].examId, 'e1');
  assert.equal(payload.subjects[0].importance1to5, 5);
  assert.ok(payload.freeWindows.length > 0);
  assert.equal(payload.draftPlan.length, draft.sessions.length);
  assert.equal(payload.userNote, 'w środy nie ucz mnie po 20');
  assert.match(P.aiErrorMessage(429), /Limit/);
  assert.match(P.aiErrorMessage(401), /klucz/);
});

/* ---------------- dane, eksport, rozszerzenia ---------------- */

test('normalizeState: odrzuca zły plik, uzupełnia ustawienia', () => {
  assert.throws(() => P.normalizeState({ foo: 1 }), /kopi/);
  const st = P.normalizeState({ subjects: [{ id: 's', name: 'Fizyka' }], events: [{ id: 'x', kind: 'exam', date: '2026-12-20' }, { id: 'bad', kind: 'nope', date: 'x' }] });
  assert.equal(st.events.length, 1);
  assert.equal(st.events[0].studyMinutes, 210);
  assert.equal(st.settings.sessionLength, 50);
  assert.equal(st.subjects[0].importance, 3);
  assert.equal(st.settings.theme, 'dark'); // domyślnie tryb ciemny
  assert.equal(P.emptyState().settings.theme, 'dark');
  assert.equal(P.normalizeState({ subjects: [], events: [], settings: { theme: 'light' } }).settings.theme, 'light');
  assert.equal(P.normalizeState({ subjects: [], events: [], settings: { theme: 'neon' } }).settings.theme, 'dark');
});

test('toICS: wydarzenia, cały dzień, RRULE z UNTIL i EXDATE, escapowanie', () => {
  const st = baseState({
    events: [
      exam('e1', 'mat', '2026-12-20', 200),
      ev({ id: 'g', kind: 'habit', title: 'Siłownia, cardio', date: '2026-12-14', start: '16:00', end: '17:00', repeat: { days: [0, 2], until: '2027-01-31' }, exceptions: ['2026-12-16'] }),
    ],
  });
  const ics = P.toICS(st, new Date(Date.UTC(2026, 11, 15, 10, 0, 0)));
  assert.match(ics, /BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261220/);
  assert.match(ics, /SUMMARY:Sprawdzian: e1/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270131T235959/);
  assert.match(ics, /EXDATE:20261216T160000/);
  assert.match(ics, /SUMMARY:Siłownia\\, cardio/);
  assert.match(ics, /END:VCALENDAR\r\n$/);
});

test('mergeExternalExams: punkt rozszerzenia dodaje i aktualizuje sprawdziany', () => {
  let st = baseState();
  st = P.mergeExternalExams(st, [{ externalId: 'L1', title: 'Pochodne', subjectName: 'Matematyka', date: '2026-12-21' }, { externalId: 'L2', title: 'Fale', subjectName: 'Fizyka', date: '2026-12-22', kind: 'quiz' }]);
  assert.equal(st.events.length, 2);
  assert.ok(st.subjects.find((s) => s.name === 'Fizyka'));
  st = P.mergeExternalExams(st, [{ externalId: 'L1', title: 'Pochodne i całki', subjectName: 'Matematyka', date: '2026-12-23' }]);
  assert.equal(st.events.length, 2);
  assert.equal(st.events.find((e) => e.externalId === 'L1').date, '2026-12-23');
});

test('przykładowe dane i podsumowanie dnia', () => {
  const st = P.sampleState(NOW);
  assert.ok(st.subjects.length >= 4);
  const plan = P.planStudy(st, NOW);
  checkPlanInvariants(st, plan, NOW);
  assert.ok(plan.sessions.length > 0);
  const sum = P.daySummary(st, TODAY, NOW);
  assert.equal(typeof sum.text, 'string');
  assert.ok(sum.text.length > 5);
  const empty = P.daySummary(P.emptyState(), TODAY, NOW);
  assert.match(empty.text, /Wolny dzień/);
});
