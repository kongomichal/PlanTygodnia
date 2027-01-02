#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const JS_FILES = [
  'js/firebase-config.js',
  'js/utils.js',
  'js/seed.js',
  'js/sync.js',
  'js/store.js',
  'js/app.js'
];

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.error(`  ❌ ${name}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }
}

function createSandbox() {
  const storage = new Map();
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    style: { setProperty() {} },
    dataset: {},
    options: [],
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    appendChild() {},
    focus() {},
    select() {}
  });

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Set,
    Map,
    RegExp,
    Number,
    String,
    Boolean,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    confirm: () => true,
    alert: () => {},
    prompt: () => null,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    addEventListener: () => {},
    document: {
      documentElement: { setAttribute: () => {} },
      addEventListener: () => {},
      activeElement: null,
      getElementById: (id) => {
        if (
          id.startsWith('goalSubtasksList_') ||
          id.startsWith('rockSubtasksList_') ||
          id === 'goalsTableContainer' ||
          id === 'goalsYearSwitcher' ||
          id === 'rollingWeekGrid' ||
          id === 'tomorrowDaySlot' ||
          id === 'dayAfterTomorrowSlot' ||
          id === 'rollingWorkWeekGrid' ||
          id === 'workCalGrid' ||
          id === 'moreToolsPopover' ||
          id === 'moreToolsBtn' ||
          id === 'mealsModuleRoot' ||
          id === 'booksModuleRoot' ||
          id === 'bibleModuleRoot' ||
          id === 'peopleModuleRoot' ||
          id === 'journalModuleRoot' ||
          id === 'sawContainer' ||
          id === 'matrixGrid' ||
          id === 'horizonBtn5' ||
          id === 'horizonBtn7' ||
          id === 'welcomeOverlay' ||
          id === 'welcomeAffirmation' ||
          id === 'welcomeQuote' ||
          id === 'welcomeConfirmBtn' ||
          id === 'welcomeTimerBarFill' ||
          id === 'welcomeTimerHint' ||
          id === 'modalRoot' ||
          id === 'modalIngQtyInput' ||
          id === 'modalIngUnitInput' ||
          id === 'modalIngAddInput' ||
          id === 'modalIngredientsList' ||
          id === 'modalIngredientsCount'
        ) {
          if (!elements.has(id)) elements.set(id, makeEl(id));
          return elements.get(id);
        }
        return elements.get(id) || null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeEl('tmp')
    }
  };
  ctx.window = ctx;
  ctx.global = ctx;
  vm.createContext(ctx);

  ['js/utils.js', 'js/seed.js', 'js/store.js', 'js/app.js'].forEach(rel => {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  });

  ctx._elements = elements;
  return ctx;
}

console.log('\n🧪 PlanTygodnia — Automatyczne testy weryfikacyjne\n');

// 1. Składnia wszystkich plików JS
test('Składnia wszystkich plików JS (node --check)', () => {
  JS_FILES.forEach(rel => {
    execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'pipe' });
  });
});

// 2. Spójność wersji cache w index.html
test('Spójność APP_VERSION i wszystkich ?v= w index.html (oraz brak zmian Firebase 10.8.0)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const m = html.match(/const\s+APP_VERSION\s*=\s*'([^']+)'/);
  assert.ok(m, 'Brak deklaracji const APP_VERSION w index.html');
  const ver = m[1];
  const vMatches = [...html.matchAll(/\?v=([0-9]+\.[0-9]+(?:\.[0-9]+)?)/g)].map(x => x[1]);
  assert.ok(vMatches.length >= 10, `Zbyt mało parametrów ?v= w index.html (${vMatches.length})`);
  vMatches.forEach(v => {
    assert.strictEqual(v, ver, `Niespójna wersja ?v=${v} względem APP_VERSION=${ver}`);
  });
  assert.ok(html.includes('firebasejs/10.8.0/firebase-app-compat.js'), 'Zmieniono lub usunięto Firebase SDK 10.8.0');
});

// 3. Normalizacja stanu, naprawa emoji i migracja starej książki z Ostrzenia Piły do modułu Książki
test('Store.normalizeState naprawia uszkodzone emoji ról i migruje starą książkę z Ostrzenia Piły do modułu Książki', () => {
  const ctx = createSandbox();
  const s = ctx.Seed.build();
  s.roles[0].emoji = '\uFFFD\uFFFD';
  s.saw = [{
    id: 's_book',
    title: '📚 Książka',
    roleId: 'r2',
    q: 2,
    isBookTracker: true,
    book: { bookId: 'bk_old', bookTitle: 'Najpierw Rzeczy Najważniejsze', totalPages: 100, planStartDate: '2026-11-30', baseReadPages: 0, dailyLog: { '2026-11-30': 14 } },
    activeDays: [0, 2, 4, 6],
    doneDays: [],
    spawnedDates: [],
    dismissedDays: []
  }];
  ctx.Store.normalizeState(s);
  assert.strictEqual(s.roles[0].emoji, '🫀');
  assert.strictEqual(s.saw.some(x => x.id === 's_book'), false, 'Stara rutyna książki nie została usunięta z Ostrzenia Piły');
  const migrated = s.books.find(b => b.title === 'Najpierw Rzeczy Najważniejsze');
  assert.ok(migrated, 'Brak zmigrowanej książki w Store.state.books');
  assert.strictEqual(migrated.currentPage, 14);
  assert.strictEqual(migrated.totalPages, 100);
  assert.strictEqual(migrated.startedAt, '2026-11-30');
});

// 4. Scalanie (Store.merge) i stabilność sygnatury (Store.sig)
test('Store.merge nie nadpisuje danych świeżym Seedem i zachowuje stabilną sygnaturę', () => {
  const ctx = createSandbox();
  const seed = ctx.Seed.build();
  const cloud = ctx.Seed.build();
  delete cloud._isSeedOnly;
  cloud.quickNote = '<b>Pilne</b> zakupy';
  cloud.fieldStamps.quickNote = Date.now();
  cloud.tasks.push({ id: 't_1', title: 'Zadanie z chmury', roleId: 'r1', q: 1, scheduledDate: '2026-12-01', year: 2026, createdAt: 100 });

  const merged = ctx.Store.merge(seed, cloud);
  assert.strictEqual(merged.quickNote, '<b>Pilne</b> zakupy');
  assert.ok(merged.tasks.some(t => t.id === 't_1'));
  const mergedAgain = ctx.Store.merge(merged, merged);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(mergedAgain), 'Sygnatura stanu oscyluje po merge');
});

// 5. Ostrzenie Piły: brak dublowania opóźnionych i brak ponownego pojawienia tego samego dnia
test('Ostrzenie Piły nie dubluje zaległych nawyków i nie generuje kolejnego tego samego dnia po odklikaniu', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();
  const yesterday = ctx.D.addDays(today, -1);

  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [{
    id: 's_daily',
    title: 'Biblia',
    roleId: 'r2',
    q: 2,
    freq: 'weekdays',
    activeDays: [0, 1, 2, 3, 4, 5, 6],
    startDate: yesterday,
    doneDays: [],
    spawnedDates: [yesterday],
    dismissedDays: [],
    createdAt: 1
  }];
  st.tasks = [{
    id: `t_saw_s_daily_${yesterday}`,
    title: 'Biblia',
    roleId: 'r2',
    q: 2,
    scheduledDate: yesterday,
    sawId: 's_daily',
    sawDate: yesterday,
    year: parseInt(today.slice(0, 4), 10),
    createdAt: 1
  }];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Nie może dodać drugiego (dzisiejszego) dopóki wczorajsze wisi
  ctx.App.processDueReminders();
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.sawId === 's_daily').length, 1);

  // Po odklikaniu wczorajszego zadania dzisiaj, nie może dziś wyskoczyć nowe
  ctx.App.doneTask(`t_saw_s_daily_${yesterday}`);
  ctx.App.processDueReminders();
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.sawId === 's_daily').length, 0);
  assert.ok(ctx.Store.state.saw[0].doneDays.includes(yesterday));
  assert.ok(ctx.Store.state.saw[0].doneDays.includes(today));
});

// 6. Nowy osobny moduł Książki: wpisywanie aktualnej strony, liczenie dni i kompaktowa karta
test('Osobny moduł Książki (📚): wpisanie aktualnej strony liczy postęp i pozostałe, ostatnia strona kończy książkę i liczy dni', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  const bk = ctx.App.addOrUpdateBook(null, {
    title: 'Najpierw Rzeczy Najważniejsze',
    totalPages: 100,
    currentPage: 0,
    startedAt: '2026-12-01'
  });
  assert.ok(bk && bk.id);

  // Użytkownik wpisuje, że jest na stronie 37 -> przeczytano 37, zostało 63
  let pr = ctx.App.updateBookCurrentPage(bk.id, 37, null, '2026-12-03');
  assert.strictEqual(pr.currentPage, 37);
  assert.strictEqual(pr.remaining, 63);
  assert.strictEqual(pr.isFinished, false);
  assert.strictEqual(pr.totalDays, 3); // 01, 02, 03 = 3 dni

  // Kompaktowa karta NIE zawiera już "Dzisiaj do przeczytania" ani "Wpisy:"
  const cardHtml = ctx.App.renderBookCardWidget(bk, 't_book_1');
  assert.ok(cardHtml.includes('37/100') && cardHtml.includes('zostało 63 str.'));
  assert.ok(!cardHtml.includes('Dzisiaj do przeczytania'), 'Usunięty napis Dzisiaj do przeczytania wciąż istnieje');
  assert.ok(!cardHtml.includes('Wpisy:'), 'Usunięty napis Wpisy: wciąż istnieje');

  // Użytkownik wpisuje ostatnią stronę (100) dnia 2026-12-10 -> książka zakończona, łącznie 10 dni (01..10)
  pr = ctx.App.updateBookCurrentPage(bk.id, 100, null, '2026-12-10');
  assert.strictEqual(pr.isFinished, true);
  assert.strictEqual(pr.finishedAt, '2026-12-10');
  assert.strictEqual(pr.totalDays, 10);

  // Widok zakładki Książki renderuje historię z liczbą dni
  ctx.App.renderBooks();
  let booksHtml = ctx._elements.get('booksModuleRoot').innerHTML;
  assert.ok(booksHtml.includes('Najpierw Rzeczy Najważniejsze') && booksHtml.includes('10 dni'));

  // Dodanie książki z dawnych lat (tylko tytuł + rok) poza systemem stron i dni
  const pastBk = ctx.App.addOrUpdatePastBook(null, 'Atomowe Nawyki', 2022);
  assert.ok(pastBk && pastBk.isPastBook === true && pastBk.readYear === 2022 && pastBk.status === 'finished');
  assert.strictEqual(ctx.App.getActiveReadingBook(), null, 'Książka z dawnych lat nie może trafiać jako aktualnie czytana');

  // Podział na lata: tylko lata w których realnie dodano książkę (2026 i 2022, bez np. 2024) + Wszystkie
  ctx.App.renderBooks();
  booksHtml = ctx._elements.get('booksModuleRoot').innerHTML;
  assert.ok(booksHtml.includes('Wszystkie (2)') && booksHtml.includes('2026 (1)') && booksHtml.includes('2022 (1)'));
  assert.ok(!booksHtml.includes('2024 ('), 'Pusty rok 2024 nie powinien się wyświetlać');

  // Filtrowanie po konkretnym roku (2022)
  ctx.App.setBooksYearFilter('2022');
  booksHtml = ctx._elements.get('booksModuleRoot').innerHTML;
  assert.ok(booksHtml.includes('Atomowe Nawyki') && !booksHtml.includes('Najpierw Rzeczy Najważniejsze'));

  // Usuwanie książki (deleteBook) działa poprawnie i cofa filtr na Wszystkie gdy rok stał się pusty
  ctx.App.deleteBook(pastBk.id);
  assert.strictEqual(ctx.Store.state.books.some(b => b.id === pastBk.id), false, 'deleteBook nie usunął książki');
  assert.strictEqual(ctx.App.booksYearFilter, 'all', 'Po usunięciu ostatniej książki z roku filtr powinien wrócić na all');
});

// 7. Podzadania celów i przełożenie daty
test('Przełożenie terminu podzadania celu zapisuje je w Kalendarzu i zachowuje w zakładce Cele', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  const today = ctx.App.today();
  const future = ctx.D.addDays(today, 3);
  ctx.App.addGoalSubtask('r3', { title: { value: 'Kolejna transza kredytu' }, date: { value: today }, q: { value: '2' } });
  const t = ctx.Store.state.tasks.find(x => x.isGoalSubtask);
  assert.ok(t, 'Podzadanie nie pojawiło się w aktywnych zadaniach');

  ctx.App.applyReschedule(t.id, 'task', future);
  const rem = ctx.Store.state.reminders.find(r => r.title === 'Kolejna transza kredytu');
  assert.ok(rem, 'Podzadanie nie zapisało się w Kalendarzu');
  assert.strictEqual(rem.date, future);
  assert.strictEqual(rem.isGoalSubtask, true, 'Zgubiono flagę isGoalSubtask po zmianie daty');

  ctx.App.renderGoalSubtasks();
  const box = ctx._elements.get('goalSubtasksList_r3');
  assert.ok(box && box.innerHTML.includes('Kolejna transza kredytu'), 'Podzadanie zniknęło z zakładki Cele');
});

// 8. Kalendarz — zmiana ćwiartki i filaru synchronizuje aktywne zadanie
test('Zmiana ćwiartki Q i filaru w oknie Kalendarza aktualizuje powiązane zadanie', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [];
  const today = ctx.App.today();
  st.reminders = [{ id: 'c_1', date: today, title: 'ZUS', note: '', roleId: 'r1', q: 2, activatedTaskId: 't_cal_c_1_' + today, done: false, createdAt: 1 }];
  st.tasks = [{ id: 't_cal_c_1_' + today, remId: 'c_1', title: 'ZUS', note: '', roleId: 'r1', q: 2, scheduledDate: today, fromCalendarDate: today, year: parseInt(today.slice(0, 4), 10), createdAt: 1 }];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.setCalendarReminderQ('c_1', '1', null);
  assert.strictEqual(ctx.Store.state.reminders[0].q, 1);
  assert.strictEqual(ctx.Store.state.tasks[0].q, 1);

  ctx.App.cycleCalendarReminderRole('c_1', null);
  assert.strictEqual(ctx.Store.state.reminders[0].roleId, 'r2');
  assert.strictEqual(ctx.Store.state.tasks[0].roleId, 'r2');
});

// 9. Wyszukiwanie z polskimi znakami
test('Wyszukiwarka dopasowuje frazy bez polskich znaków (ksiazka -> Książka, podlogi -> podłogi)', () => {
  const ctx = createSandbox();
  assert.strictEqual(ctx.App.matchesQuery('Książka: Najpierw Rzeczy', 'ksiazka'), true);
  assert.strictEqual(ctx.App.matchesQuery('śmieci + odkurzanie podłogi', 'podlogi'), true);
  assert.strictEqual(ctx.App.matchesQuery('Biblia', 'faktury'), false);
});

// 10. Przywracanie zadania Książki z Archiwum zachowuje isBookTask i przeżywa merge
test('Przywrócenie zadania Książki z Archiwum zachowuje isBookTask, kompaktowy panel i przeżywa Store.merge', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  const today = ctx.App.today();
  st.books = [{ id: 'bk_1', title: 'Test', totalPages: 100, currentPage: 10, startedAt: today, finishedAt: '', status: 'reading', createdAt: 1 }];
  st.tasks = [{ id: 't_book_' + today, title: '📚 Książka: „Test”', roleId: 'r2', q: 2, scheduledDate: today, isBookTask: true, bookId: 'bk_1', bookDate: today, year: parseInt(today.slice(0, 4), 10), createdAt: 1 }];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.doneTask('t_book_' + today);
  const archId = ctx.Store.state.archive[0].id;
  const remoteSnapshot = JSON.parse(JSON.stringify(ctx.Store.state));

  ctx.App.restoreFromArchive(archId);
  const restored = ctx.Store.state.tasks.find(t => t.isBookTask && t.bookId === 'bk_1');
  assert.ok(restored, 'Przywrócone zadanie straciło isBookTask');

  const merged = ctx.Store.merge(ctx.Store.state, remoteSnapshot);
  assert.ok(merged.tasks.some(t => t.isBookTask && t.bookId === 'bk_1'), 'Store.merge usunął przywrócone zadanie Książki');
});

// 11. Układ v18.0: boczny pasek narzędzi (w tym Posiłki 🥕 i Książki 📚), brak 4 filarów i brak Konfiguruj Książkę w Ostrzeniu Piły
test('Układ v18.0: pasek boczny #tools-right-sidebar (w tym books 📚), brak 4 filarów i brak książki w Ostrzeniu Piły', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('id="tools-right-sidebar"'), 'Brak paska bocznego #tools-right-sidebar');
  assert.ok(!html.includes('id="view_plan"'), 'Widok 4 filarów (#view_plan) nie został usunięty');
  assert.ok(!html.includes('id="rolesGrid"'), 'Siatka 4 filarów (#rolesGrid) nie została usunięta');
  assert.ok(!html.includes('Konfiguruj Książkę'), 'Stary przycisk Konfiguruj Książkę nie został usunięty z Ostrzenia Piły');
  assert.ok(!html.includes('id="laterDrawer"'), 'Stara wąska szuflada #laterDrawer nie została zamieniona na pełny widok #view_later');
  assert.ok(html.includes('id="moreToolsBtn"'), 'Brak kółka rozwijającego menu dodatkowych narzędzi (#moreToolsBtn)');
  assert.ok(html.includes('id="moreToolsPopover"'), 'Brak rozwijanego menu dodatkowych narzędzi (#moreToolsPopover)');
  assert.ok(!html.includes('id="rollingWorkWeekGrid"'), 'Usunięty firmowy kalendarz tygodniowy (#rollingWorkWeekGrid) nie może istnieć');
  ['matrix', 'calendar', 'meals', 'books', 'people', 'saw', 'goals', 'mind', 'archive', 'later'].forEach(tab => {
    assert.ok(html.includes(`data-tab="${tab}"`), `Brak ikonki narzędzia data-tab="${tab}"`);
    assert.ok(html.includes(`id="view_${tab}"`), `Brak sekcji widoku #view_${tab}`);
  });
  assert.ok(html.includes('id="rollingWeekGrid"'), 'Brak przesuwanego widoku tygodniowego #rollingWeekGrid pod Matrycą');
});

// 12. Przesuwany widok tygodniowy (Rolling Weekly View) automatycznie przesuwa dni do przodu
test('Przesuwany widok tygodniowy pod Matrycą przesuwa okno dni po każdym minionym dniu (5 i 7 dni)', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.horizonDays = 5;
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Poniedziałek 2026-11-30 -> Jutro (Wtorek 2026-12-01) i Pojutrze (Środa 2026-12-02) po prawej, kalendarz od Czwartku 2026-12-03 (5 dni: Cz..Pn)
  const monCols = ctx.App.renderRollingWeek('2026-11-30');
  assert.strictEqual(monCols.length, 5);
  assert.strictEqual(monCols[0].date, '2026-12-03');
  assert.strictEqual(monCols[4].date, '2026-12-07');
  assert.ok(ctx._elements.get('tomorrowDaySlot').innerHTML.includes('data-rolling-date="2026-12-01"'), 'W slocie jutra powinien być Wtorek 2026-12-01');
  assert.ok(ctx._elements.get('dayAfterTomorrowSlot').innerHTML.includes('data-rolling-date="2026-12-02"'), 'W slocie pojutrza powinna być Środa 2026-12-02');

  // Poniedziałek minął -> Wtorek 2026-12-01 dziś, Środa jutro, Czwartek pojutrze, kalendarz od Piątku 2026-12-04 do Wtorku 2026-12-08
  const tueCols = ctx.App.renderRollingWeek('2026-12-01');
  assert.strictEqual(tueCols.length, 5);
  assert.strictEqual(tueCols[0].date, '2026-12-04');
  assert.strictEqual(tueCols[4].date, '2026-12-08');
  assert.ok(ctx._elements.get('tomorrowDaySlot').innerHTML.includes('data-rolling-date="2026-12-02"'));
  assert.ok(ctx._elements.get('dayAfterTomorrowSlot').innerHTML.includes('data-rolling-date="2026-12-03"'));

  // Przełączenie na 7 dni (od Piątku 2026-12-04 do Czwartku 2026-12-10)
  ctx.App.setHorizonDays(7);
  const weekCols = ctx.App.renderRollingWeek('2026-12-01');
  assert.strictEqual(weekCols.length, 7);
  assert.strictEqual(weekCols[6].date, '2026-12-10');
});

// 12b. Kalendarz tygodniowy pokazuje wyłącznie zadania wprowadzone do Kalendarza
test('Kalendarz tygodniowy (renderRollingWeek) wyświetla wyłącznie zadania z Kalendarza, bez zwykłych zadań Matrycy i Ostrzenia Piły', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.horizonDays = 5;
  st.tasks = [
    { id: 't_matrix_only', title: 'Zadanie tylko z Matrycy', roleId: 'r1', q: 1, scheduledDate: '2026-12-01', year: 2026, createdAt: 1 }
  ];
  st.reminders = [
    { id: 'c_today', date: '2026-12-01', title: 'Wizyta u dentysty', note: '', roleId: 'r1', q: 2, done: false, createdAt: 1 },
    { id: 'c_tom', date: '2026-12-02', title: 'Oddać projekt', note: '', roleId: 'r2', q: 1, done: false, createdAt: 2 },
    { id: 'c_after', date: '2026-12-03', title: 'Spotkanie z klientem', note: '', roleId: 'r4', q: 2, done: false, createdAt: 4 },
    { id: 'c_plus3', date: '2026-12-04', title: 'Przegląd auta', note: '', roleId: 'r1', q: 2, done: false, createdAt: 5 },
    { id: 'c_done', date: '2026-12-04', title: 'Zrobione przypomnienie', note: '', roleId: 'r1', q: 2, done: true, createdAt: 3 }
  ];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  const cols = ctx.App.renderRollingWeek('2026-12-01');
  const tomHtml = ctx._elements.get('tomorrowDaySlot').innerHTML;
  const afterHtml = ctx._elements.get('dayAfterTomorrowSlot').innerHTML;
  const html = ctx._elements.get('rollingWeekGrid').innerHTML;
  assert.strictEqual(cols[0].date, '2026-12-04');
  assert.strictEqual(cols[0].itemCount, 1);
  assert.strictEqual(cols[1].itemCount, 0);
  assert.ok(tomHtml.includes('Oddać projekt'), 'Przypomnienie na jutro powinno trafić do 1. prawego kafelka');
  assert.ok(afterHtml.includes('Spotkanie z klientem'), 'Przypomnienie na pojutrze powinno trafić do 2. prawego kafelka');
  assert.ok(!html.includes('Oddać projekt') && !html.includes('Spotkanie z klientem'), 'Jutro i pojutrze nie mogą się dublować w kalendarzu tygodniowym');
  assert.ok(html.includes('Przegląd auta'), 'Brak zadania z Kalendarza od +3 dni');
  assert.ok(!html.includes('Zadanie tylko z Matrycy') && !tomHtml.includes('Zadanie tylko z Matrycy') && !afterHtml.includes('Zadanie tylko z Matrycy'), 'Zadanie spoza Kalendarza nie powinno się wyświetlać');
  assert.ok(!html.includes('Wyjście na spacer') && !tomHtml.includes('Wyjście na spacer') && !afterHtml.includes('Wyjście na spacer'), 'Nawyk z Ostrzenia Piły nie powinien się wyświetlać');
  assert.ok(!html.includes('Zakupy spożywcze') && !tomHtml.includes('Zakupy spożywcze') && !afterHtml.includes('Zakupy spożywcze'), 'Zakupy nie powinny się wyświetlać w kalendarzu tygodniowym');
  assert.ok(!html.includes('Zrobione przypomnienie') && !tomHtml.includes('Zrobione przypomnienie') && !afterHtml.includes('Zrobione przypomnienie'), 'Odklikane przypomnienie nie powinno się wyświetlać');
});

// 13. Moduł Posiłków (🥕): sumowanie składników i okno zakupowe 2x w tygodniu (Środa = 3 dni, Sobota = 4 dni)
test('Moduł Posiłków (🥕) sumuje składniki (2x jajka + 2x jajka = 4x jajka) i dzieli tydzień na Środę (3 dni) i Sobotę (4 dni)', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.mealsConfig.shoppingDays = [2, 5]; // Środa i Sobota
  st.mealsConfig.windowMode = 'from_today';
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.setMealSlotData('2026-12-02', 'breakfast', 'Jajecznica na szynce', '2x jajka, 100g szynka, szczypiorek', true);
  ctx.App.setMealSlotData('2026-12-03', 'breakfast', 'Omlet', '2x jajka, 50g szynka, pomidor', true);
  ctx.App.setMealSlotData('2026-12-06', 'lunch', 'Kurczak z ryżem', '300g kurczak, ryż', true);

  // Zakupy w Środę 2026-12-02 obejmują dokładnie 3 dni: Śr (02), Czw (03), Pt (04) — bez niedzielnego obiadu!
  const wedShop = ctx.App.getShoppingListForDate('2026-12-02');
  assert.deepStrictEqual([...wedShop.days], ['2026-12-02', '2026-12-03', '2026-12-04']);
  const labels = wedShop.items.map(i => i.label);
  assert.ok(labels.includes('4x jajka'), `Brak zsumowanych 4x jajka w: ${labels.join(', ')}`);
  assert.ok(labels.includes('150g szynka'), `Brak zsumowanej 150g szynka w: ${labels.join(', ')}`);
  assert.ok(labels.includes('szczypiorek'));
  assert.ok(labels.includes('pomidor'));
  assert.ok(!labels.some(l => l.includes('kurczak')), 'Lista na Środę nie powinna zawierać posiłku z Niedzieli');

  // Zakupy w Sobotę 2026-12-05 obejmują 4 dni: Sb (05), Nd (06), Pn (07), Wt (08)
  const satShop = ctx.App.getShoppingListForDate('2026-12-05');
  assert.deepStrictEqual([...satShop.days], ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
  assert.ok(satShop.items.some(i => i.label === '300g kurczak'));
});

// 14. Automatyczne przypomnienie zakupowe na Matrycy + bezstratne Store.merge dla posiłków
test('Przypomnienie zakupowe wskakuje automatycznie na Matrycę bez duplikatów i synchronizuje się w Store.merge', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();
  const todayDow = ctx.D.dow(today);

  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [];
  st.mealsConfig.shoppingDays = [todayDow];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.setMealSlotData(today, 'breakfast', 'Tosty', '2x jajka, chleb', true);
  ctx.App.processDueReminders();

  const shopTasks = ctx.Store.state.tasks.filter(t => t.isShoppingTask);
  assert.strictEqual(shopTasks.length, 1, 'Powinno powstać dokładnie 1 zadanie zakupowe');
  assert.strictEqual(shopTasks[0].shopDate, today);

  // Odhaczenie produktu na liście i odhaczenie całego zadania zakupowego
  const listInfo = ctx.App.getShoppingListForDate(today);
  ctx.App.toggleShoppingItemCheck(today, listInfo.items[0].key);
  assert.strictEqual(ctx.App.getShoppingListForDate(today).items[0].checked, true);

  ctx.App.doneTask(shopTasks[0].id);
  ctx.App.processDueReminders();
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isShoppingTask).length, 0, 'Po odklikaniu zakupów nie może powstać duplikat tego samego dnia');

  // Weryfikacja Store.merge + Store.sig dla posiłków i dań
  const otherDevice = ctx.Seed.build();
  delete otherDevice._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, otherDevice);
  const todayKey = `dow_${todayDow}`;
  assert.ok(merged.mealPlan[todayKey] && merged.mealPlan[todayKey].breakfast.title === 'Tosty');
  assert.strictEqual(merged.dishes.length, 1);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// 15. Synchronizacja komputer -> telefon: zadania odklikane na komputerze nie wracają po otwarciu telefonu
test('Synchronizacja komputer -> telefon: odklikane zadania, cele, kalendarz, zakupy i Ostrzenie Piły nie wracają na telefonie', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();
  const twoDaysAgo = ctx.D.addDays(today, -2);
  const futureClockSkew = Date.now() + 60000; // Telefon z zegarem +60s do przodu

  // Wspólny stan początkowy (na telefonie i komputerze)
  const base = ctx.Seed.build();
  delete base._isSeedOnly;
  base.journalConfig.enabled = false;
  base.bibleConfig.enabled = false;
  base.saw = [{
    id: 's_daily',
    title: 'Biblia',
    roleId: 'r2',
    q: 2,
    freq: 'weekdays',
    activeDays: [0, 1, 2, 3, 4, 5, 6],
    startDate: twoDaysAgo,
    doneDays: [],
    spawnedDates: [twoDaysAgo, today],
    dismissedDays: [],
    createdAt: 100
  }];
  base.reminders = [
    { id: 'c_cal1', date: today, title: 'Faktura ZUS', note: '', roleId: 'r4', q: 1, activatedTaskId: `t_cal_c_cal1_${today}`, done: false, createdAt: 100 },
    { id: 'c_goal_1', date: today, title: 'Podzadanie celu', note: '', roleId: 'r3', q: 2, isGoalSubtask: true, activatedTaskId: 't_goal_1', done: false, createdAt: 100 }
  ];
  base.tasks = [
    { id: 't_reg_1', title: 'Zwykłe zadanie', roleId: 'r1', q: 1, scheduledDate: twoDaysAgo, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100, updatedAt: futureClockSkew },
    { id: `t_cal_c_cal1_${today}`, remId: 'c_cal1', title: 'Faktura ZUS', roleId: 'r4', q: 1, scheduledDate: today, fromCalendarDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100 },
    { id: 't_goal_1', remId: 'c_goal_1', isGoalSubtask: true, title: 'Podzadanie celu', roleId: 'r3', q: 2, scheduledDate: today, fromCalendarDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100 },
    { id: `t_saw_s_daily_${today}`, sawId: 's_daily', sawDate: today, title: 'Biblia', roleId: 'r2', q: 2, scheduledDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100 },
    { id: `t_shop_${today}`, isShoppingTask: true, shopDate: today, title: '🛒 Zakupy spożywcze', roleId: 'r1', q: 2, scheduledDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100 },
    { id: `t_meals_${today}`, isDailyMealsTask: true, mealDate: today, title: '🍽️ Posiłki na dziś', roleId: 'r1', q: 2, scheduledDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 100 }
  ];

  // Kopia po stronie telefonu — telefon ma dodatkowo stare zaległe przypomnienie z przed 2 dni oraz nowe zadanie dodane offline
  const phoneState = JSON.parse(JSON.stringify(base));
  phoneState.tasks = phoneState.tasks.filter(t => t.id !== `t_saw_s_daily_${today}`);
  phoneState.tasks.push(
    { id: `t_saw_s_daily_${twoDaysAgo}`, sawId: 's_daily', sawDate: twoDaysAgo, title: 'Biblia', roleId: 'r2', q: 2, scheduledDate: twoDaysAgo, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: 90 },
    { id: 't_phone_offline', title: 'Nowe zadanie z telefonu offline', roleId: 'r1', q: 2, scheduledDate: today, delayDays: 0, year: parseInt(today.slice(0, 4), 10), createdAt: Date.now() }
  );

  // Na komputerze odklikujemy wszystkie 6 zadań
  ctx.Store.state = JSON.parse(JSON.stringify(base));
  ctx.Store.rebaseline();
  ['t_reg_1', `t_cal_c_cal1_${today}`, 't_goal_1', `t_saw_s_daily_${today}`, `t_shop_${today}`, `t_meals_${today}`].forEach(id => {
    ctx.App.doneTask(id, true);
  });
  const computerCloudState = JSON.parse(JSON.stringify(ctx.Store.state));
  assert.strictEqual(computerCloudState.tasks.length, 0, 'Komputer powinien mieć 0 aktywnych zadań');

  // Symulacja otwarcia telefonu kolejnego dnia: przeliczenie delayDays NIE może podbić updatedAt
  ctx.Store.state = JSON.parse(JSON.stringify(phoneState));
  ctx.Store.rebaseline();
  ctx.Store.state.tasks.forEach(t => { t.delayDays = 2; });
  ctx.Store.persist(false, false, false);
  const phoneAfterDelayCalc = JSON.parse(JSON.stringify(ctx.Store.state));

  // Scalanie w obie strony: telefon z chmurą oraz chmura z telefonem
  const mergedPhoneFirst = ctx.Store.merge(phoneAfterDelayCalc, computerCloudState);
  const mergedCloudFirst = ctx.Store.merge(computerCloudState, phoneAfterDelayCalc);

  [mergedPhoneFirst, mergedCloudFirst].forEach((m, idx) => {
    const ids = [...m.tasks.map(t => t.id)];
    assert.deepStrictEqual(ids, ['t_phone_offline'], `Wariant ${idx}: odklikane zadania nie mogą wrócić (zostały: ${ids.join(', ')})`);
  });
});

// 16. Przywracanie przypomnienia z Kalendarza z Archiwum działa poprawnie po scaleniu
test('Przywrócenie odklikanego przypomnienia kalendarzowego z Archiwum przeżywa Store.merge', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [];
  st.reminders = [{ id: 'c_res1', date: today, title: 'Telefon do urzędu', note: '', roleId: 'r4', q: 1, activatedTaskId: `t_cal_c_res1_${today}`, done: false, createdAt: 100 }];
  st.tasks = [{ id: `t_cal_c_res1_${today}`, remId: 'c_res1', title: 'Telefon do urzędu', note: '', roleId: 'r4', q: 1, scheduledDate: today, fromCalendarDate: today, year: parseInt(today.slice(0, 4), 10), createdAt: 100 }];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.doneTask(`t_cal_c_res1_${today}`, true);
  const cloudAfterDone = JSON.parse(JSON.stringify(ctx.Store.state));
  assert.strictEqual(cloudAfterDone.reminders[0].done, true);

  const archId = ctx.Store.state.archive[0].id;
  ctx.App.restoreFromArchive(archId);
  const merged = ctx.Store.merge(ctx.Store.state, cloudAfterDone);
  assert.strictEqual(merged.reminders[0].done, false, 'Przywrócone przypomnienie powinno mieć done=false');
  assert.ok(merged.tasks.some(t => t.remId === 'c_res1'), 'Przywrócone przypomnienie powinno pozostać aktywne po merge');
});

// 17. Ekran powitalny: tylko Afirmacja i Cytat, brak przycisku X, stoper 30s i reset raz dziennie o 4:00
test('Ekran powitalny pokazuje wyłącznie Afirmację i Cytat, blokuje zamknięcie przez 30s i resetuje się o 4:00', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const welcomeSection = html.slice(html.indexOf('id="welcomeOverlay"'), html.indexOf('<!-- GŁÓWNY PASEK NAWIGACYJNY -->'));
  assert.ok(!welcomeSection.includes('Zamknij ✕'), 'Przycisk Zamknij ✕ nie został usunięty z ekranu powitalnego');
  assert.ok(!welcomeSection.includes('habits-simple-grid'), 'Sekcja 7 Nawyków nie została usunięta z ekranu powitalnego');
  assert.ok(!welcomeSection.includes('welcomeRulesList'), 'Sekcja Zasad nie została usunięta z ekranu powitalnego');
  assert.ok(!welcomeSection.includes('if(event.target===this)'), 'Zamknięcie przez kliknięcie tła nie zostało wyłączone');
  assert.ok(welcomeSection.includes('id="welcomeAffirmation"'), 'Brak pola afirmacji');
  assert.ok(welcomeSection.includes('id="welcomeQuote"'), 'Brak pola cytatu');
  assert.ok(welcomeSection.includes('id="welcomeConfirmBtn"'), 'Brak przycisku potwierdzenia ze stoperem');

  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Weryfikacja resetu doby o 04:00
  const before4 = ctx.App.getCompassDayKey(new Date(2026, 11, 4, 3, 59, 0));
  const at4 = ctx.App.getCompassDayKey(new Date(2026, 11, 4, 4, 0, 0));
  const morningPrev = ctx.App.getCompassDayKey(new Date(2026, 11, 3, 8, 30, 0));
  assert.strictEqual(before4, morningPrev, '03:59 powinno wciąż należeć do poprzedniego dnia');
  assert.strictEqual(at4, '2026-12-04', '04:00 powinno zaczynać nowy dzień');

  // Otwarcie i blokada przez 30 sekund
  ctx.App.openWelcome(false);
  assert.strictEqual(ctx.App._welcomeSecondsLeft, 30);
  assert.strictEqual(ctx.App.closeWelcome(), false, 'Ekran nie może się zamknąć przed upływem 30 s');
  assert.strictEqual(ctx._elements.get('welcomeConfirmBtn').disabled, true);

  // Po upływie 30 s zamknięcie działa i zapisuje dzień (już się nie pokaże tego dnia)
  ctx.App._welcomeSecondsLeft = 0;
  ctx.App.updateWelcomeTimerUI();
  assert.strictEqual(ctx._elements.get('welcomeConfirmBtn').disabled, false);
  assert.strictEqual(ctx.App.closeWelcome(), true, 'Ekran powinien zamknąć się po 30 s');
  assert.strictEqual(ctx.App.shouldShowDailyWelcome(), false, 'Po odklikaniu ekran nie powinien pojawiać się ponownie tego samego dnia');

  // Następnego dnia o 04:00 ekran powinien znów się wyświetlić
  const nextMorning = new Date(Date.now() + 24 * 60 * 60 * 1000);
  nextMorning.setHours(4, 1, 0, 0);
  assert.strictEqual(ctx.App.shouldShowDailyWelcome(nextMorning), true, 'Po 04:00 następnego dnia ekran powinien się zresetować');

  // Synchronizacja welcomeAckDay w Store.merge
  const other = ctx.Seed.build();
  delete other._isSeedOnly;
  other.welcomeAckDay = '';
  const merged = ctx.Store.merge(other, ctx.Store.state);
  assert.strictEqual(merged.welcomeAckDay, ctx.App.getCompassDayKey());

  // Kolejka dzienna afirmacji: 4 różne afirmacje wyświetlają się po kolei dzień po dniu i zawijają po 4. dniu
  ctx.Store.state.affirmations = [
    { id: 'af1', text: 'Afirmacja A' },
    { id: 'af2', text: 'Afirmacja B' },
    { id: 'af3', text: 'Afirmacja C' },
    { id: 'af4', text: 'Afirmacja D' }
  ];
  const d1 = ctx.App.getDailyAffirmationText('2026-12-06');
  const d2 = ctx.App.getDailyAffirmationText('2026-12-07');
  const d3 = ctx.App.getDailyAffirmationText('2026-12-08');
  const d4 = ctx.App.getDailyAffirmationText('2026-12-09');
  const d5 = ctx.App.getDailyAffirmationText('2026-12-10');
  assert.strictEqual(new Set([d1, d2, d3, d4]).size, 4, 'Przez 4 kolejne dni powinny wyświetlić się 4 różne afirmacje');
  assert.strictEqual(d5, d1, '5. dnia kolejka powinna zawinąć z powrotem do pierwszej afirmacji');
});

// 18. Moduł Bliscy & Rodzina (👥): tygodniowa rotacja osób, brak duplikatów w tym samym tygodniu i synchronizacja
test('Moduł Bliscy & Rodzina (👥): co tydzień przypomina kolejną osobę z listy i zawija po końcu kolejki', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.saw = [];
  const today = ctx.App.today();
  st.peopleConfig.reminderDay = ctx.D.dow(today); // Przypomnienie wypada dzisiaj
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  ctx.App.addPerson('Babcia Ola', 'Zapytać o zdrowie');
  ctx.App.addPerson('Wujek Marek', 'Porozmawiać o remoncie');
  ctx.App.processDueReminders();

  // W tym tygodniu powinno wyskoczyć zadanie dla Babci Oli (1. osoby z listy)
  let pTasks = ctx.Store.state.tasks.filter(t => t.isPeopleTask);
  assert.strictEqual(pTasks.length, 1);
  assert.ok(pTasks[0].title.includes('Babcia Ola'));

  // Po odklikaniu Babci Oli kolejka przesuwa się na Wujka Marka i w tym samym tygodniu NIE wyskakuje duplikat
  ctx.App.doneTask(pTasks[0].id);
  ctx.App.processDueReminders();
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isPeopleTask).length, 0);
  assert.strictEqual(ctx.App.getCurrentPerson().name, 'Wujek Marek');

  // Symulacja kolejnego tygodnia: wyskakuje Wujek Marek
  const nextWeekDate = ctx.D.addDays(today, 7);
  ctx.App.today = () => nextWeekDate;
  ctx.App.processDueReminders();
  pTasks = ctx.Store.state.tasks.filter(t => t.isPeopleTask);
  assert.strictEqual(pTasks.length, 1);
  assert.ok(pTasks[0].title.includes('Wujek Marek'));

  // Po odklikaniu Wujka Marka kolejka zawija z powrotem na Babcię Olę
  ctx.App.doneTask(pTasks[0].id);
  assert.strictEqual(ctx.App.getCurrentPerson().name, 'Babcia Ola');

  // Renderowanie widoku i Store.merge
  ctx.App.renderPeople();
  const html = ctx._elements.get('peopleModuleRoot').innerHTML;
  assert.ok(html.includes('Babcia Ola') && html.includes('Wujek Marek'));

  const other = ctx.Seed.build();
  delete other._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, other);
  assert.strictEqual(merged.people.length, 2);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// 19. Osobisty kalendarz tygodniowy nadal działa czysto po usunięciu Kalendarza firmowego + Store.merge dla workEvents
test('Osobisty kalendarz tygodniowy (bez firmowego) + pasywna kompatybilność workEvents w Store.merge', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.horizonDays = 5;
  st.reminders = [
    { id: 'c_pers', date: '2026-12-04', title: 'Sprawa osobista', note: '', roleId: 'r1', q: 2, activatedTaskId: null, done: false, createdAt: 1 }
  ];
  st.workEvents = [
    { id: 'we_1', date: '2026-12-04', title: 'Projekt: Smyk Avenida', note: 'Zabrać laser', done: false, createdAt: 1 },
    { id: 'we_2', date: '2026-12-07', title: 'Montaż: Gaz-System', note: '', done: false, createdAt: 2 }
  ];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Osobisty kalendarz tygodniowy (od +3 dni) NIE miesza projektów firmowych
  ctx.App.renderRollingWeek('2026-12-01');
  const persHtml = ctx._elements.get('rollingWeekGrid').innerHTML;
  assert.ok(persHtml.includes('Sprawa osobista'));
  assert.ok(!persHtml.includes('Projekt: Smyk Avenida'), 'Stary wpis workEvents nie powinien mieszać się w osobistym kalendarzu tygodniowym');

  // Pasywna kompatybilność workEvents w Store.merge
  st.workEvents[0].done = true;
  st.workEvents[0].updatedAt = Date.now();
  const other = ctx.Store.normalizeState(ctx.Seed.build());
  delete other._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, other);
  assert.strictEqual(merged.workEvents.length, 2);
  assert.strictEqual(merged.workEvents.find(w => w.id === 'we_1').done, true);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// 20. Ustrukturyzowana lista mini-przypomnień (składniki posiłków) zamiast wolnego notatnika
test('Lista zakupów dania: ustrukturyzowane mini-przypomnienia, poprawne parsowanie (0,5 kg / myślniki) i wyświetlanie osobno', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.dishes = [
    { id: 'dsh_sushi', name: 'Sushi gotowe', ingredients: '- Sushi\n- Sos sojowy', createdAt: 1 }
  ];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Parsowanie: przecinki dziesiętne (0,5 kg), myślniki w jednej linii i zwykłe przecinki
  const parsed = [...ctx.App.parseIngredientList('0,5 kg kurczak, - ryż - awokado\n• 2x jajka')];
  assert.deepStrictEqual(parsed, ['0,5 kg kurczak', 'ryż', 'awokado', '2x jajka']);

  // Otwarcie modala dania — brak <textarea name="ingredients">, są osobne mini-przypomnienia .ing-reminder-row
  ctx.App.openDishModal('dsh_sushi');
  const modalHtml = ctx._elements.get('modalRoot').innerHTML;
  assert.ok(!modalHtml.includes('<textarea'), 'Modal dania nie powinien już mieć pola textarea (wolnego notatnika)');
  assert.ok(modalHtml.includes('ing-reminder-row'), 'Modal dania powinien renderować osobne mini-przypomnienia');
  assert.deepStrictEqual([...ctx.App.modalIngredients], ['Sushi', 'Sos sojowy']);

  // Dodanie nowego produktu przez pole dodawania, edycja istniejącego i usunięcie jednego
  ctx.document.getElementById('modalIngAddInput').value = 'Imbir marynowany';
  ctx.App.addModalIngredientFromInput();
  assert.deepStrictEqual([...ctx.App.modalIngredients], ['Sushi', 'Sos sojowy', 'Imbir marynowany']);

  ctx.App.updateModalIngredient(0, '2x Sushi');
  ctx.App.removeModalIngredient(1);
  assert.deepStrictEqual([...ctx.App.modalIngredients], ['2x Sushi', 'Imbir marynowany']);

  // Zapis dania (z dodatkowym niewysłanym produktem w polu input — nie może zginąć)
  ctx.document.getElementById('modalIngAddInput').value = 'Wasabi';
  ctx.App.saveDish('dsh_sushi', { name: { value: 'Sushi gotowe' } });
  const savedDish = ctx.Store.state.dishes.find(d => d.id === 'dsh_sushi');
  assert.strictEqual(savedDish.ingredients, '2x Sushi\nImbir marynowany\nWasabi');

  // Renderowanie bazy dań — każdy składnik jako osobny mini-kafelek .dish-ing-mini-card
  ctx.App.renderMeals();
  const mealsHtml = ctx._elements.get('mealsModuleRoot').innerHTML;
  assert.ok(mealsHtml.includes('dish-ing-mini-card'), 'Baza dań powinna wyświetlać każdy składnik osobno');
  assert.ok(mealsHtml.includes('2x Sushi') && mealsHtml.includes('Imbir marynowany') && mealsHtml.includes('Wasabi'));

  // Agregacja zakupów łapie 100% elementów włącznie z ułamkami (0,5 kg + 0,5 kg = 1kg)
  const agg = ctx.App.aggregateIngredients([
    { rawIngredients: '0,5 kg kurczak\n2x Sushi' },
    { rawIngredients: '0,5 kg kurczak\n1x Sushi' }
  ]);
  const chicken = agg.find(x => x.name.toLowerCase().includes('kurczak'));
  const sushi = agg.find(x => x.name.toLowerCase().includes('sushi'));
  assert.ok(chicken && chicken.qty === 1 && chicken.unit === 'kg', 'Powinno zsumować 0,5 kg + 0,5 kg = 1 kg');
  assert.ok(sushi && sushi.qty === 3 && sushi.unit === 'x', 'Powinno zsumować 2x + 1x = 3x Sushi');
});

// 21. Dzienne przypomnienie w Ćwiartce II (Q2): jakie posiłki są do zrobienia na dziś
test('Przypomnienie w Ćwiartce II: pokazuje posiłki na dziś, pozwala odhaczać poszczególne dania i synchronizuje się w Store.merge', () => {
  const ctx = createSandbox();
  const today = ctx.D.today();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.tasks = [];
  st.mealPlan = {};
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Nawet bez zaplanowanych posiłków na dziś — w aktywny dzień tygodnia przypomnienie pojawia się na Matrycy (jak Zakupy)
  ctx.App.processDueReminders();
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isDailyMealsTask).length, 1, 'Przypomnienie o posiłkach powinno pojawić się w aktywny dzień nawet przy pustym menu');
  const emptyCardHtml = ctx.App.renderTaskCardHtml(ctx.Store.state.tasks.find(t => t.isDailyMealsTask), today, true);
  assert.ok(emptyCardHtml.includes('Brak zaplanowanych posiłków na dziś'));

  // Dodajemy posiłki na dziś — ta sama karta od razu pokazuje listę dań (bez duplikatów)
  ctx.App.setMealSlotData(today, 'breakfast', 'Jajecznica na szynce', '2x jajka\nszynka', true);
  ctx.App.setMealSlotData(today, 'lunch', 'Kurczak z ryżem', '300g kurczak\nryż', true);
  ctx.App.processDueReminders();

  const dailyMealsTasks = ctx.Store.state.tasks.filter(t => t.isDailyMealsTask);
  assert.strictEqual(dailyMealsTasks.length, 1);
  assert.strictEqual(dailyMealsTasks[0].q, 2, 'Przypomnienie o posiłkach na dziś musi być w Ćwiartce II');
  assert.strictEqual(dailyMealsTasks[0].mealDate, today);

  // Karta wyświetla dzisiejsze posiłki jako osobne klikalne wiersze z checkboxem
  const cardHtml = ctx.App.renderTaskCardHtml(dailyMealsTasks[0], today, true);
  assert.ok(cardHtml.includes('Jajecznica na szynce') && cardHtml.includes('Kurczak z ryżem'));
  assert.ok(cardHtml.includes('daily-meal-subitem') && cardHtml.includes('sub-check-btn'));
  assert.ok(cardHtml.includes('0/2'));

  // Odhaczenie pojedynczego posiłku (Śniadanie)
  ctx.App.toggleDailyMealSlotCheck(today, 'breakfast');
  assert.deepStrictEqual([...ctx.Store.state.mealsConfig.checkedMealSlots[today]], ['breakfast']);
  const cardHtmlAfter = ctx.App.renderTaskCardHtml(dailyMealsTasks[0], today, true);
  assert.ok(cardHtmlAfter.includes('1/2') && cardHtmlAfter.includes('Zrobione'));

  // Wyłączenie dzisiejszego dnia tygodnia w "Dni posiłków" usuwa przypomnienie z Matrycy, a ponowne włączenie przywraca
  const todayDow = ctx.D.dow(today);
  ctx.App.toggleDailyMealWeekday(todayDow);
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isDailyMealsTask).length, 0, 'Wyłączony dzień tygodnia nie powinien pokazywać przypomnienia');
  ctx.App.toggleDailyMealWeekday(todayDow);
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isDailyMealsTask).length, 1, 'Ponownie włączony dzień tygodnia powinien od razu pokazać przypomnienie');

  // Panel "🍽️ Dni posiłków:" widoczny w zakładce Posiłki + parsowanie x2 / x0,5 / x1/4
  ctx.App.renderMeals();
  assert.ok(ctx._elements.get('mealsModuleRoot').innerHTML.includes('Dni posiłków:'));
  const aggX = ctx.App.aggregateIngredients([
    { rawIngredients: 'x2 jajko\nx0,5 paczki kabanos\nx1/4 paczka sera' },
    { rawIngredients: 'x2 jajko\nx0,5 paczki kabanos\nx1/4 paczka sera' }
  ]);
  assert.strictEqual(aggX.find(i => i.name === 'jajko').label, '4x jajko');
  assert.strictEqual(aggX.find(i => i.name === 'paczki kabanos').label, '1x paczki kabanos');
  assert.strictEqual(aggX.find(i => i.name === 'paczka sera').label, '0,5x paczka sera');

  // Odhaczenie całego zadania na komputerze -> archiwizacja i brak powrotu na telefonie po Store.merge
  const phoneState = JSON.parse(JSON.stringify(ctx.Store.state));
  const activeDaily = ctx.Store.state.tasks.find(t => t.isDailyMealsTask);
  ctx.App.doneTask(activeDaily.id);
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isDailyMealsTask).length, 0);
  assert.ok(ctx.Store.state.mealsConfig.doneMealDates.includes(today));

  const merged = ctx.Store.merge(phoneState, ctx.Store.state);
  assert.strictEqual(merged.tasks.filter(t => t.isDailyMealsTask).length, 0, 'Odhaczone posiłki na dziś nie mogą wrócić po Store.merge');
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// 22. Stały plan posiłków powtarzany co tydzień 1:1 + automatyczna migracja ze starych dat
test('Stały plan posiłków (dow_0..dow_6): migruje stare daty i powtarza się co tydzień 1:1 bez przeskakiwania', () => {
  const ctx = createSandbox();
  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  // Stare dane z poprzedniego tygodnia (wtorek 2026-12-01 i środa 2026-12-02)
  raw.mealPlan = {
    '2026-12-01': { breakfast: { title: 'Kaszka', ingredients: 'mleko', dishId: '' } },
    '2026-12-02': { lunch: { title: 'Kurczak z ryżem', ingredients: '300g kurczak\nryż', dishId: '' } }
  };
  const norm = ctx.Store.normalizeState(raw);
  ctx.Store.state = norm;
  ctx.Store.rebaseline();

  // Migracja trafiła do stałych dni tygodnia (dow_1 = Wtorek, dow_2 = Środa)
  assert.strictEqual(norm.mealPlan.dow_1.breakfast.title, 'Kaszka');
  assert.strictEqual(norm.mealPlan.dow_2.lunch.title, 'Kurczak z ryżem');
  assert.strictEqual(norm.mealPlan['2026-12-01'], undefined);

  // Powtarza się 1:1 w kolejnym tygodniu (2026-12-08 wtorek, 2026-12-15 wtorek) i na liście zakupów
  assert.strictEqual(ctx.App.getMealsForDay('2026-12-08')[0].title, 'Kaszka');
  assert.strictEqual(ctx.App.getMealsForDay('2026-12-15')[0].title, 'Kaszka');
  const nextWedShop = ctx.App.getShoppingListForDate('2026-12-09');
  assert.ok(nextWedShop.items.some(i => i.name.toLowerCase().includes('kurczak')), 'Zakupy w kolejną środę muszą widzieć stały plan posiłków');

  // Widok renderMeals pokazuje stały plan bez przycisków przełączania tygodni
  ctx.App.renderMeals();
  const html = ctx._elements.get('mealsModuleRoot').innerHTML;
  assert.ok(html.includes('Stały plan posiłków na tydzień'));
  assert.ok(!html.includes('changeMealsWeek'), 'Stały kalendarz posiłków nie powinien mieć przeskakiwania tygodni');
});

// 23. Ręczne dodawanie książki z liczbą stron + import 34 przeczytanych książek z lat 2022–2026
test('Książki: import 34 książek z liczbą stron (9247 str.), ręczne dodawanie ze stronami i zachowanie po Store.normalizeState / merge', () => {
  const ctx = createSandbox();
  const st = ctx.Seed.build();
  delete st._isSeedOnly;
  st.books = [];
  ctx.Store.state = st;
  ctx.Store.rebaseline();

  // Import 34 książek użytkownika
  const imported = ctx.App.ensureImportedBooks();
  assert.strictEqual(imported, true);
  assert.strictEqual(ctx.Store.state.books.length, 34, 'Powinno zaimportować wszystkie 34 książki');
  const totalImportedPages = ctx.Store.state.books.reduce((s, b) => s + (b.totalPages || 0), 0);
  assert.strictEqual(totalImportedPages, 9247, 'Suma stron 34 zaimportowanych książek powinna wynosić 9247');

  // Ręczne dodanie nowej książki z liczbą stron i rokiem
  const manual = ctx.App.addOrUpdatePastBook(null, 'Testowa Książka Ręczna', 2024, 245);
  assert.strictEqual(manual.totalPages, 245);
  assert.strictEqual(manual.currentPage, 245);
  assert.strictEqual(manual.readYear, 2024);

  // Store.normalizeState i Store.merge zachowują liczbę stron ręcznie dodanych książek
  const norm = ctx.Store.normalizeState(JSON.parse(JSON.stringify(ctx.Store.state)));
  assert.strictEqual(norm.books.find(b => b.id === manual.id).totalPages, 245);
  assert.strictEqual(norm.books.find(b => b.id === 'bk_hist_19').totalPages, 538); // Indywidualny Program MBA

  // Renderowanie UI: "Ręczne dodawanie książki:" zamiast "Z dawnych lat:", widoczna liczba stron każdej książki
  ctx.App.renderBooks();
  const booksHtml = ctx._elements.get('booksModuleRoot').innerHTML;
  assert.ok(booksHtml.includes('Ręczne dodawanie książki:'), 'Powinna być etykieta Ręczne dodawanie książki:');
  assert.ok(!booksHtml.includes('Z dawnych lat:'), 'Stara etykieta Z dawnych lat: powinna zniknąć');
  assert.ok(booksHtml.includes('538 str.') && booksHtml.includes('245 str.'), 'Każda książka powinna wyświetlać liczbę przeczytanych stron');

  // Usunięcie zaimportowanej książki nie powoduje jej ponownego dodania
  ctx.App.deleteBook('bk_hist_01');
  ctx.App.ensureImportedBooks();
  assert.strictEqual(ctx.Store.state.books.some(b => b.id === 'bk_hist_01'), false, 'Usunięta książka nie może wrócić');
});

// 24. Cele Główne z podzadaniami + Rewizja Celów + Plan Tygodnia + dwukierunkowa synchronizacja (v21.2)
test('Cele Główne z podzadaniami, Aktywne vs Kolejka, Rewizja Celów i Plan Tygodnia + Store.merge', () => {
  const ctx = createSandbox();
  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  raw.tasks = [];
  raw.reminders = [];
  raw.goals = {
    2026: {
      r2: { weekly: 'Rozdział 1 licencjatu', quarterly: 'Napisać i złożyć licencjat', weeklyNote: '15 stron', quarterlyNote: 'Obrona gotowa' }
    }
  };
  const norm = ctx.Store.normalizeState(raw);
  ctx.Store.state = norm;
  ctx.Store.rebaseline();

  // Migracja starych wpisów do quarterlyGoals (status active, subtasks)
  assert.strictEqual(norm.quarterlyGoals.length, 1);
  assert.strictEqual(norm.quarterlyGoals[0].title, 'Napisać i złożyć licencjat');
  assert.strictEqual(norm.quarterlyGoals[0].status, 'active');

  // Rewizja Celów (openQuarterlyWizard): dodanie celu aktywnego (Mieszkanie) i celu w kolejce (Firma)
  ctx.App.openQuarterlyWizard();
  assert.ok(ctx._elements.get('modalRoot').innerHTML.includes('ritual-overlay'));
  ctx.App.addQuarterlyBrainChip(0);
  assert.ok(ctx.App._qWiz.brainDump.includes('Mieszkanie / remont'));
  ctx.App.stepQuarterlyWizard(1); // Krok 2 (Kompas 4 Ról)
  assert.ok(ctx._elements.get('modalRoot').innerHTML.includes('trybie utrzymania'));
  ctx.App.stepQuarterlyWizard(1); // Krok 3 (Aktywne vs W kolejce)
  ctx.App._qWiz.drafts.push({ id: null, title: 'Odbiór i remont mieszkania', roleId: 'r3', status: 'active', horizonLabel: 'do czerwca', criteria: 'Klucze w ręku', progress: 0 });
  ctx.App._qWiz.drafts.push({ id: null, title: 'Rozwój firmy', roleId: 'r4', status: 'queued', horizonLabel: 'jesień', criteria: 'Nowa oferta', progress: 0 });
  ctx.App.stepQuarterlyWizard(1); // Krok 4 (Podsumowanie)
  assert.ok(ctx._elements.get('modalRoot').innerHTML.includes('Odbiór i remont mieszkania'));
  ctx.App.finishQuarterlyWizard(false);

  assert.strictEqual(ctx.Store.state.quarterlyGoals.length, 3);
  const flatGoal = ctx.Store.state.quarterlyGoals.find(g => g.title === 'Odbiór i remont mieszkania');
  const firmGoal = ctx.Store.state.quarterlyGoals.find(g => g.title === 'Rozwój firmy');
  assert.ok(flatGoal && flatGoal.status === 'active' && flatGoal.horizonLabel === 'do czerwca');
  assert.ok(firmGoal && firmGoal.status === 'queued');

  // Podzadanie 1: bez daty (backlog celu — nie zaśmieca Matrycy ani Kalendarza)
  const subBacklog = ctx.App.addSubtaskToGoal(flatGoal.id, { title: 'Umówić inspektora na odbiór', date: '', q: 2 });
  assert.ok(subBacklog && subBacklog.scheduledDate === '');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.isGoalSubtask), false, 'Podzadanie bez daty nie powinno trafiać na Matrycę');

  // Podzadanie 2: z dzisiejszą datą (od razu trafia na Matrycę Q2 i Kalendarz)
  const today = ctx.App.today();
  const subDated = ctx.App.addSubtaskToGoal(flatGoal.id, { title: 'Wybrać płytki do łazienki', date: today, q: 2 });
  assert.ok(subDated && subDated.taskId && subDated.remId);
  assert.ok(ctx.Store.state.tasks.some(t => t.id === subDated.taskId && t.goalId === flatGoal.id && t.goalSubId === subDated.id));

  // Plan Tygodnia (openWeeklyWizard): zaznacza krok z backlogu na dziś + dopisuje nowy krok bezpośrednio w kreatorze
  ctx.App.openWeeklyWizard();
  assert.ok(ctx._elements.get('modalRoot').innerHTML.includes('Odbiór i remont mieszkania'));
  assert.ok(!ctx._elements.get('modalRoot').innerHTML.includes('Rozwój firmy'), 'Cele w kolejce nie powinny zaśmiecać Planu Tygodnia');
  ctx.App.stepWeeklyWizard(1); // Krok 2 (wybór kroków)
  ctx.App.toggleWeeklyWizardSubPick(flatGoal.id, subBacklog.id);
  ctx.App._wWiz.newSteps[flatGoal.id].title = 'Spisać listę usterek';
  ctx.App.stepWeeklyWizard(1); // Krok 3 (podsumowanie)
  assert.ok(ctx._elements.get('modalRoot').innerHTML.includes('Umówić inspektora na odbiór'));
  ctx.App.finishWeeklyWizard();

  // Oba nowe kroki powinny teraz mieć swoje zadania w Matrycy Q2 (łącznie 3 kroki w celu)
  assert.strictEqual(flatGoal.subtasks.length, 3);
  const subBacklogTask = ctx.Store.state.tasks.find(t => t.goalId === flatGoal.id && t.goalSubId === subBacklog.id);
  assert.ok(subBacklogTask && subBacklogTask.q === 2, 'Krok zaplanowany w Planie Tygodnia musi pojawić się na Matrycy Q2');

  // Dwukierunkowa synchronizacja: odhaczenie zadania z Matrycy automatycznie odhacza podzadanie w celu i liczy postęp!
  ctx.App.doneTask(subBacklogTask.id);
  assert.strictEqual(flatGoal.subtasks.find(s => s.id === subBacklog.id).done, true, 'Odhaczenie na Matrycy powinno odhaczyć krok w celu');
  const stats = ctx.App.getGoalProgressStats(flatGoal);
  assert.strictEqual(stats.done, 1);
  assert.strictEqual(stats.total, 3);
  assert.strictEqual(stats.pct, 33);

  // Renderowanie nowego widoku Goals (Aktywne, Wielkie Kamienie na tydzień i Kolejka)
  ctx.App.renderGoals();
  const goalsHtml = ctx._elements.get('goalsTableContainer').innerHTML;
  assert.ok(goalsHtml.includes('Aktywne Cele Główne') && goalsHtml.includes('Wielkie Kamienie na ten tydzień'));
  assert.ok(goalsHtml.includes('Cele w kolejce') && goalsHtml.includes('Rozwój firmy'));

  // Synchronizacja Store.merge zachowuje cele główne, status i podzadania
  const other = ctx.Seed.build();
  delete other._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, other);
  const mergedFlat = merged.quarterlyGoals.find(g => g.id === flatGoal.id);
  assert.strictEqual(merged.quarterlyGoals.length, 3);
  assert.strictEqual(mergedFlat.subtasks.length, 3);
  assert.strictEqual(mergedFlat.subtasks.find(s => s.id === subBacklog.id).done, true);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// 25. Opcjonalny timer godziny (startTime) dla zadań w Ostrzeniu Piły (v21.4)
test('Ostrzenie Piły: opcjonalny timer godziny (np. 20:00), edycja w locie i Store.merge', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();

  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  raw.tasks = [];
  raw.reminders = [];
  raw.saw = [
    {
      id: 'saw_morning_default',
      title: 'Ranny nawyk (domyślnie)',
      roleId: 'r1',
      q: 2,
      freq: 'weekdays',
      leadDays: 0,
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      startDate: today,
      startTime: '25:99', // niepoprawny format powinien wyczyścić się do ''
      spawnedDates: [],
      doneDays: [],
      dismissedDays: []
    },
    {
      id: 'saw_journal_20',
      title: 'Dziennik z dzisiaj',
      roleId: 'r2',
      q: 3,
      freq: 'weekdays',
      leadDays: 0,
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      startDate: today,
      startTime: '20:00',
      spawnedDates: [],
      doneDays: [],
      dismissedDays: []
    }
  ];

  const norm = ctx.Store.normalizeState(raw);
  ctx.Store.state = norm;
  ctx.Store.rebaseline();

  // 1. Normalizacja startTime
  const defSaw = norm.saw.find(s => s.id === 'saw_morning_default');
  const journalSaw = norm.saw.find(s => s.id === 'saw_journal_20');
  assert.strictEqual(defSaw.startTime, '', 'Nieprawidłowa godzina powinna zostać wyczyszczona do ""');
  assert.strictEqual(journalSaw.startTime, '20:00', 'Poprawna godzina 20:00 powinna zostać zachowana');

  // 2. O 08:00 pojawia się tylko domyślny nawyk; nawyk z 20:00 NIE pojawia się jeszcze o 19:59
  ctx.App.processDueReminders('08:00');
  assert.ok(ctx.Store.state.tasks.some(t => t.id === `t_saw_saw_morning_default_${today}`), 'Domyślny nawyk powinien pojawić się rano z klasycznym ID');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 'saw_journal_20'), false, 'Nawyk 20:00 nie może pojawić się o 08:00');

  ctx.App.processDueReminders('19:59');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 'saw_journal_20'), false, 'Nawyk 20:00 nie może pojawić się o 19:59');

  // 3. O 20:00 pojawia się Dziennik i nie dubluje się przy kolejnych sprawdzeniach
  const spawnedAt20 = ctx.App.processDueReminders('20:00');
  assert.strictEqual(spawnedAt20, true, 'O 20:00 processDueReminders powinno wygenerować zadanie');
  const journalTask = ctx.Store.state.tasks.find(t => t.sawId === 'saw_journal_20');
  assert.ok(journalTask && journalTask.sawStartTime === '20:00', 'Zadanie powinno mieć zapisane sawStartTime === "20:00"');
  ctx.App.processDueReminders('20:05');
  assert.strictEqual(ctx.Store.state.tasks.filter(t => t.sawId === 'saw_journal_20').length, 1, 'Nawyk 20:00 nie może się zdublować');

  // 4. Edycja istniejącego nawyku już wygenerowanego rano -> ustawienie 20:00 o 15:00 usuwa przedwczesne zadanie i pozwala mu wrócić o 20:00 po Store.merge
  ctx.App.editingSawId = 'saw_morning_default';
  ctx.App.updateSawStartTime('saw_morning_default', '20:00', '15:00');
  assert.strictEqual(defSaw.startTime, '20:00');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 'saw_morning_default'), false, 'Przedwczesne zadanie poranne powinno zniknąć do 20:00');

  const otherDevice = ctx.Seed.build();
  delete otherDevice._isSeedOnly;
  const mergedBefore20 = ctx.Store.merge(ctx.Store.state, otherDevice);
  ctx.Store.state = mergedBefore20;
  ctx.App.processDueReminders('19:59');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 'saw_morning_default'), false, 'Przed 20:00 zmigrowany nawyk nie może wrócić');
  ctx.App.processDueReminders('20:00');
  assert.ok(ctx.Store.state.tasks.some(t => t.sawId === 'saw_morning_default' && t.sawStartTime === '20:00'), 'O 20:00 zmieniony nawyk musi się pojawić');

  // 5. Renderowanie UI pokazuje "⏰ Od 20:00" w tabeli Ostrzenia Piły oraz "⏰ 20:00" na karcie zadania
  ctx.App.renderSaw();
  const sawHtml = ctx._elements.get('sawContainer').innerHTML;
  assert.ok(sawHtml.includes('⏰ Od 20:00'), 'Widok Ostrzenia Piły powinien pokazywać badge godziny');
  const cardHtml = ctx.App.renderTaskCardHtml(journalTask, today, true);
  assert.ok(cardHtml.includes('⏰ 20:00'), 'Karta zadania powinna pokazywać godzinę startu');

  // 6. Store.sig zachowuje idempotentność po merge
  const mergedSelf = ctx.Store.merge(ctx.Store.state, ctx.Store.state);
  assert.strictEqual(ctx.Store.sig(ctx.Store.state), ctx.Store.sig(mergedSelf));

  // 7. Regresja v24.4: nadrobienie WCZORAJSZEGO zadania z timerem 20:00 rano (10:00) nie może zablokować dzisiejszego o 20:00
  const yesterday = ctx.D.addDays(today, -1);
  const catchUpSaw = {
    id: 'saw_catchup_20',
    title: 'Dziennik wieczorny',
    roleId: 'r2',
    q: 2,
    freq: 'weekdays',
    activeDays: [0, 1, 2, 3, 4, 5, 6],
    startDate: yesterday,
    startTime: '20:00',
    doneDays: [],
    dismissedDays: [],
    spawnedDates: [`${yesterday}@20:00`],
    createdAt: 200
  };
  ctx.Store.state.saw.push(catchUpSaw);
  const oldTaskId = `t_saw_saw_catchup_20_${yesterday}_2000`;
  ctx.Store.state.tasks.push({
    id: oldTaskId,
    title: 'Dziennik wieczorny',
    roleId: 'r2',
    q: 2,
    scheduledDate: yesterday,
    sawId: 'saw_catchup_20',
    sawDate: yesterday,
    sawStartTime: '20:00',
    createdAt: 201
  });
  ctx.App.doneTask(oldTaskId, '10:00');
  assert.ok(catchUpSaw.doneDays.includes(yesterday), 'Wczorajszy dzień powinien zostać oznaczony jako wykonany');
  assert.strictEqual(catchUpSaw.doneDays.includes(today), false, 'Dzisiejszy dzień NIE może być zablokowany po odklikaniu wczorajszego o 10:00');
  assert.strictEqual(catchUpSaw.spawnedDates.includes(today), false, 'Dzisiejszy dzień NIE może być w spawnedDates po odklikaniu wczorajszego o 10:00');
  ctx.App.processDueReminders('19:59');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 'saw_catchup_20'), false, 'Przed 20:00 dzisiejszy Dziennik nie powinien się pojawić');
  ctx.App.processDueReminders('20:00');
  assert.ok(ctx.Store.state.tasks.some(t => t.sawId === 'saw_catchup_20' && t.sawDate === today && t.sawStartTime === '20:00'), 'O 20:00 dzisiejszy Dziennik musi się punktualnie pojawić');
});

// 27. Usunięcie zakładki Dziennik (v23.6): brak widoku/menu, brak przypomnienia o 20:00 i czyszczenie starych isJournalTask
test('Usunięcie zakładki Dziennik: brak widoku/menu, brak zadania o 20:00 i czyszczenie starych isJournalTask', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.strictEqual(html.includes('view_journal'), false, 'index.html nie powinien zawierać sekcji view_journal');
  assert.strictEqual(html.includes('data-tab="journal"'), false, 'index.html nie powinien zawierać przycisku data-tab="journal"');
  assert.strictEqual(ctx.App.MORE_TOOLS_TABS.includes('journal'), false, 'MORE_TOOLS_TABS nie powinno zawierać journal');
  assert.strictEqual(ctx.App.renderJournal, undefined, 'App.renderJournal powinno być usunięte');

  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  raw.tasks = [{
    id: 't_journal_old',
    title: '📓 Dziennik dnia — 3 pytania',
    isJournalTask: true,
    journalDate: today,
    scheduledDate: today,
    roleId: 'r2',
    q: 2,
    createdAt: Date.now()
  }];
  raw.reminders = [];
  raw.saw = [];
  raw.mealsConfig.enabled = false;
  raw.booksConfig.enabled = false;
  raw.bibleConfig.enabled = false;
  raw.peopleConfig.enabled = false;

  ctx.Store.state = ctx.Store.normalizeState(raw);
  ctx.Store.rebaseline();

  ctx.App.processDueReminders('20:05');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.isJournalTask), false, 'O 20:05 nie powinno powstać zadanie Dziennika i stare isJournalTask powinno zostać wyczyszczone');
  assert.strictEqual(ctx.Store.state.tasks.some(t => t.id === 't_journal_old'), false, 'Stare zadanie t_journal_old powinno zostać usunięte');
});

// 28. Plan tygodnia + cele: 4 interaktywne podzadania (kwadraciki jak w posiłkach) + edycja w Ostrzeniu Piły (v21.6)
test('Plan tygodnia + cele: 4 interaktywne podzadania na karcie Matrycy, odklikiwanie i Store.merge', () => {
  const ctx = createSandbox();
  const today = ctx.App.today();

  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  raw.journalConfig.enabled = false;
  raw.mealsConfig.enabled = false;
  raw.booksConfig.enabled = false;
  raw.bibleConfig.enabled = false;
  raw.peopleConfig.enabled = false;
  raw.saw = [
    {
      id: 'saw_weekly_plan',
      title: 'Plan tygodnia + cele',
      roleId: 'r2',
      q: 2,
      freq: 'weekdays',
      activeDays: [4],
      startDate: today,
      spawnedDates: [today],
      doneDays: [],
      dismissedDays: [],
      createdAt: 100
    },
    {
      id: 'saw_other',
      title: 'Biblia',
      roleId: 'r2',
      q: 2,
      freq: 'weekdays',
      activeDays: [0, 1, 2, 3, 4, 5, 6],
      startDate: today,
      spawnedDates: [],
      doneDays: [],
      dismissedDays: [],
      createdAt: 100
    }
  ];
  raw.tasks = [
    {
      id: `t_saw_saw_weekly_plan_${today}`,
      title: 'Plan tygodnia + cele',
      roleId: 'r2',
      q: 2,
      scheduledDate: today,
      sawId: 'saw_weekly_plan',
      sawDate: today,
      createdAt: 100
    }
  ];

  const norm = ctx.Store.normalizeState(raw);
  ctx.Store.state = norm;
  ctx.Store.rebaseline();

  // 1. Istniejący wpis "Plan tygodnia + cele" automatycznie dostaje 4 podzadania, a inny nawyk zostaje z []
  const planSaw = norm.saw.find(s => s.id === 'saw_weekly_plan');
  const otherSaw = norm.saw.find(s => s.id === 'saw_other');
  assert.strictEqual(planSaw.checklist.length, 4, 'Plan tygodnia powinien mieć domyślnie 4 podzadania');
  assert.strictEqual(otherSaw.checklist.length, 0, 'Zwykły nawyk nie powinien dostawać domyślnej checklisty');

  // 2. Karta zadania na Matrycy renderuje interaktywne kwadraciki ze wszystkimi 4 krokami
  const planTask = ctx.Store.state.tasks.find(t => t.sawId === 'saw_weekly_plan');
  const html0 = ctx.App.renderTaskCardHtml(planTask, today, true);
  assert.ok(html0.includes('0/4'));
  assert.ok(html0.includes('Zaplanować zadania z szybkiego notatnika'));
  assert.ok(html0.includes('Zaplanować zadania z segregatora'));
  assert.ok(html0.includes('Zaplanować zadania z celów'));
  assert.ok(html0.includes('Planowanie tygodnia robót'));
  assert.ok(html0.includes('sub-check-btn'));

  // 3. Odklikanie i cofnięcie odklikania podzadania działa oraz przeżywa Store.merge
  ctx.App.toggleSawSubtaskCheck(planTask.id, 'wp_notepad');
  ctx.App.toggleSawSubtaskCheck(planTask.id, 'wp_work');
  assert.strictEqual(planTask.checkedChecklistIds.length, 2);
  const html2 = ctx.App.renderTaskCardHtml(planTask, today, true);
  assert.ok(html2.includes('2/4') && html2.includes('✓ Zrobione'));

  const otherDevice = ctx.Seed.build();
  delete otherDevice._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, otherDevice);
  const mergedTask = merged.tasks.find(t => t.id === planTask.id);
  assert.ok(mergedTask && mergedTask.checkedChecklistIds.includes('wp_notepad') && mergedTask.checkedChecklistIds.includes('wp_work'));

  ctx.App.toggleSawSubtaskCheck(planTask.id, 'wp_notepad');
  assert.strictEqual(planTask.checkedChecklistIds.includes('wp_notepad'), false);

  // 4. Dodanie i usunięcie własnego podzadania w Ostrzeniu Piły (pusta lista nie przywraca domyślnych po normalizeState)
  ctx.App.addSawChecklistItem('saw_other', null, 'Własny krok 1');
  assert.strictEqual(otherSaw.checklist.length, 1);
  ctx.App.removeSawChecklistItem('saw_other', otherSaw.checklist[0].id);
  assert.strictEqual(otherSaw.checklist.length, 0);

  // Jeśli użytkownik celowo wyczyści checklistę planu tygodnia, normalizeState jej nie nadpisuje
  planSaw.checklist = [];
  const reNorm = ctx.Store.normalizeState(ctx.Store.state);
  assert.strictEqual(reNorm.saw.find(s => s.id === 'saw_weekly_plan').checklist.length, 0);
  assert.strictEqual(ctx.Store.sig(reNorm), ctx.Store.sig(ctx.Store.merge(reNorm, reNorm)));
});

// 29. Odporność synchronizacji i renderowania (brak zawieszania na "Synchronizacja...", diagnostyka permission-denied) (v21.7)
test('Odporność Store.normalizeState, izolacja renderAll oraz diagnostyka Sync przy permission-denied', () => {
  const ctx = createSandbox();
  ctx.document.readyState = 'complete';
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/sync.js'), 'utf8'), ctx, { filename: 'js/sync.js' });

  // 1. Null/śmieciowe wpisy w tasks i saw nie wywracają normalizeState
  const dirty = ctx.Seed.build();
  delete dirty._isSeedOnly;
  delete dirty.restoredDefaultSawV135;
  dirty.tasks = [null, { id: 't_ok', title: 'Zadanie widoczne', roleId: 'r1', q: 1, scheduledDate: ctx.App.today() }, 'bad'];
  dirty.saw = [null, { id: 's_ok', title: 'Plan tygodnia + cele' }];
  const norm = ctx.Store.normalizeState(dirty);
  ctx.Store.state = norm;
  ctx.Store.rebaseline();
  assert.ok(norm.tasks.some(t => t.id === 't_ok'));

  // 2. Błąd w jednym z pobocznych widoków NIE zatrzymuje renderMatrix()
  ctx.App.renderArchive = () => { throw new Error('Symulowany błąd archiwum'); };
  ctx.App.renderAll();
  const matrixHtml = ctx._elements.get('matrixGrid').innerHTML;
  assert.ok(matrixHtml.includes('Zadanie widoczne'), 'Matryca powinna wyrenderować zadania mimo błędu w innym module');

  // 3. Diagnostyka Sync pokazuje dokładny UID, e-mail, silnik Firestore v3 (users/plan_v2) i błąd permission-denied
  ctx.Sync.user = { email: 'test@example.com', uid: 'UID_TEST_123', displayName: 'Michał' };
  ctx.Sync.status = 'error';
  ctx.Sync.lastError = 'permission-denied: Missing or insufficient permissions.';
  ctx.Sync.openAuthModal();
  const modalHtml = ctx._elements.get('modalRoot').innerHTML;
  assert.ok(modalHtml.includes('UID_TEST_123') && modalHtml.includes('permission-denied'));
  assert.ok(modalHtml.includes('Firestore v3') && modalHtml.includes('users/plan_v2'), 'Modal powinien wyświetlać silnik Firestore v3 i ścieżkę users/plan_v2');
  assert.ok(modalHtml.includes('/users/{document=**}'), 'Podpowiedź błędu uprawnień powinna wskazywać /users/{document=**}');
  assert.strictEqual(ctx.Sync.engineVersion, 3);
  assert.strictEqual(ctx.Sync.ROOT_DOC_ID, 'plan_v2');
});

// 30. Jednorazowy import harmonogramu nauki, licencjatu i projektu (15.12.2026 - 18.01.2027) w Q1 / r2 (v21.8)
test('Harmonogram nauki i licencjatu (23 przypomnienia Q1 / Umysł & Studia), brak duplikatów i Store.merge', () => {
  const ctx = createSandbox();
  const raw = ctx.Seed.build();
  delete raw._isSeedOnly;
  raw.reminders = [];
  raw.tasks = [];

  ctx.Store.state = ctx.Store.normalizeState(raw);
  ctx.Store.rebaseline();

  const didImport = ctx.App.ensureImportedStudyPlanJan2027();
  assert.strictEqual(didImport, true);
  assert.strictEqual(ctx.Store.state.studyPlanJan2027ImportedV1, true);
  assert.strictEqual(ctx.Store.state.reminders.length, 23, 'Powinny zostać dodane dokładnie 23 przypomnienia');

  // Wszystkie w roli r2 (Umysł & Studia) i ćwiartce Q1, od 2026-12-15 do 2027-01-18, z wolnymi Świętami i Sylwestrem
  ctx.Store.state.reminders.forEach(r => {
    assert.strictEqual(r.roleId, 'r2', `Rola przypomnienia ${r.id} musi być r2`);
    assert.strictEqual(r.q, 1, `Ćwiartka przypomnienia ${r.id} musi być Q1`);
    assert.ok(r.date >= '2026-12-15' && r.date <= '2027-01-18');
    assert.ok(!['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-31', '2027-01-01'].includes(r.date), 'Święta i Nowy Rok powinny być wolne');
  });

  // Ponowne wywołanie nie tworzy duplikatów
  const didImportAgain = ctx.App.ensureImportedStudyPlanJan2027();
  assert.strictEqual(didImportAgain, false);
  assert.strictEqual(ctx.Store.state.reminders.length, 23);

  // Usunięcie jednego wpisu i synchronizacja z drugim urządzeniem nie przywraca go i zachowuje flagę
  const removedId = 'c_study_2027_05';
  ctx.Store.state.reminders = ctx.Store.state.reminders.filter(r => r.id !== removedId);
  ctx.App.save();

  const phone = ctx.Seed.build();
  delete phone._isSeedOnly;
  const merged = ctx.Store.merge(ctx.Store.state, phone);
  assert.strictEqual(merged.studyPlanJan2027ImportedV1, true);
  assert.strictEqual(merged.reminders.some(r => r.id === removedId), false, 'Usunięty wpis harmonogramu nie może wrócić po merge');
  assert.strictEqual(merged.reminders.length, 22);
  assert.strictEqual(ctx.Store.sig(merged), ctx.Store.sig(ctx.Store.merge(merged, merged)));
});

// Helper: in-memory Firestore mock obsługujący subkolekcje, batch, onSnapshot, merge i runTransaction (v23.0)
function createMockFirestore() {
  const docs = new Map(); // path -> cloned object
  const colListeners = new Map(); // colPath -> Set<fn>
  const writeLog = []; // { op: 'set'|'delete', path, data? }
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const isDeleteSentinel = v => v && typeof v === 'object' && v.__deleteField === true;

  const deepMerge = (target, src) => {
    const out = (target && typeof target === 'object') ? clone(target) : {};
    Object.keys(src || {}).forEach(k => {
      const sv = src[k];
      if (isDeleteSentinel(sv)) {
        delete out[k];
      } else if (sv && typeof sv === 'object' && !Array.isArray(sv) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
        out[k] = deepMerge(out[k], sv);
      } else {
        out[k] = clone(sv);
      }
    });
    return out;
  };

  const parentColOf = (docPath) => {
    const idx = docPath.lastIndexOf('/');
    return idx > 0 ? docPath.slice(0, idx) : '';
  };

  const idOf = (docPath) => {
    const idx = docPath.lastIndexOf('/');
    return idx >= 0 ? docPath.slice(idx + 1) : docPath;
  };

  const makeColSnap = (colPath, changedIds = null, hasPendingWrites = false) => {
    const prefix = colPath + '/';
    const snapDocs = [];
    for (const [p, val] of docs.entries()) {
      if (p.startsWith(prefix) && p.indexOf('/', prefix.length) === -1) {
        const id = p.slice(prefix.length);
        snapDocs.push({ id, exists: true, data: () => clone(val) });
      }
    }
    return {
      docs: snapDocs,
      metadata: { fromCache: false, hasPendingWrites },
      docChanges: () => {
        if (!changedIds) {
          return snapDocs.map(d => ({ type: 'added', doc: d }));
        }
        return changedIds.map(id => {
          const p = colPath + '/' + id;
          const exists = docs.has(p);
          return {
            type: exists ? 'modified' : 'removed',
            doc: { id, exists, data: () => (exists ? clone(docs.get(p)) : null) }
          };
        });
      }
    };
  };

  const notifyCol = (colPath, changedIds) => {
    const set = colListeners.get(colPath);
    if (!set) return;
    const snap = makeColSnap(colPath, changedIds, false);
    [...set].forEach(fn => fn(snap));
  };

  const applySet = (docPath, data, opts) => {
    const nextVal = (opts && opts.merge && docs.has(docPath))
      ? deepMerge(docs.get(docPath), data)
      : deepMerge({}, data);
    docs.set(docPath, nextVal);
    writeLog.push({ op: 'set', path: docPath, data: clone(nextVal) });
  };

  const applyDelete = (docPath) => {
    docs.delete(docPath);
    writeLog.push({ op: 'delete', path: docPath });
  };

  const makeDocRef = (docPath) => ({
    _path: docPath,
    id: idOf(docPath),
    collection: (sub) => makeColRef(`${docPath}/${sub}`),
    get: async () => ({
      id: idOf(docPath),
      exists: docs.has(docPath),
      data: () => (docs.has(docPath) ? clone(docs.get(docPath)) : null)
    }),
    set: async (data, opts) => {
      applySet(docPath, data, opts);
      notifyCol(parentColOf(docPath), [idOf(docPath)]);
    },
    delete: async () => {
      applyDelete(docPath);
      notifyCol(parentColOf(docPath), [idOf(docPath)]);
    }
  });

  const makeColRef = (colPath) => ({
    _path: colPath,
    doc: (id) => makeDocRef(`${colPath}/${id}`),
    get: async () => makeColSnap(colPath, null, false),
    onSnapshot: (optsOrFn, maybeFn) => {
      const cb = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
      if (!colListeners.has(colPath)) colListeners.set(colPath, new Set());
      colListeners.get(colPath).add(cb);
      cb(makeColSnap(colPath, null, false));
      return () => {
        const s = colListeners.get(colPath);
        if (s) s.delete(cb);
      };
    }
  });

  const db = {
    collection: (name) => makeColRef(name),
    batch: () => {
      const queued = [];
      return {
        set: (ref, data, opts) => queued.push({ op: 'set', path: ref._path, data, opts }),
        delete: (ref) => queued.push({ op: 'delete', path: ref._path }),
        commit: async () => {
          const touchedCols = new Map();
          queued.forEach(q => {
            if (q.op === 'set') applySet(q.path, q.data, q.opts);
            else if (q.op === 'delete') applyDelete(q.path);
            const c = parentColOf(q.path);
            if (!touchedCols.has(c)) touchedCols.set(c, []);
            touchedCols.get(c).push(idOf(q.path));
          });
          touchedCols.forEach((ids, c) => notifyCol(c, ids));
        }
      };
    },
    runTransaction: async (fn) => {
      const pending = [];
      const tx = {
        get: async (ref) => ref.get(),
        set: (ref, data, opts) => pending.push({ op: 'set', path: ref._path, data, opts }),
        delete: (ref) => pending.push({ op: 'delete', path: ref._path })
      };
      const res = await fn(tx);
      const touchedCols = new Map();
      pending.forEach(q => {
        if (q.op === 'set') applySet(q.path, q.data, q.opts);
        else if (q.op === 'delete') applyDelete(q.path);
        const c = parentColOf(q.path);
        if (!touchedCols.has(c)) touchedCols.set(c, []);
        touchedCols.get(c).push(idOf(q.path));
      });
      touchedCols.forEach((ids, c) => notifyCol(c, ids));
      return res;
    }
  };

  return { db, docs, writeLog, clearLog: () => { writeLog.length = 0; } };
}

function createDevice(mockDb) {
  const ctx = createSandbox();
  ctx.document.readyState = 'complete';
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/sync.js'), 'utf8'), ctx, { filename: 'js/sync.js' });
  ctx.Sync.db = mockDb;
  ctx.Sync.user = { uid: 'u_michal', email: 'kubala.michal@icloud.com', displayName: 'Michał' };
  return ctx;
}

// 31–34. Testy asynchroniczne Firestore v3 (migracja, izolacja 3 urządzeń, ochrona przed starym cache, reschedule)
(async () => {
  // Test 31: Jednorazowa migracja v2 (users/plan_v2_main) -> v3 (users/plan_v2/{col}/{id} + meta/*)
  const migName = 'Migracja Firestore v2 -> v3 (osobne dokumenty, nietknięty plan_v2_main + kopia pre_v3)';
  try {
    const mock = createMockFirestore();
    const tmpCtx = createSandbox();
    const legacy = tmpCtx.Store.normalizeState(tmpCtx.Seed.build());
    delete legacy._isSeedOnly;
    legacy.quickNote = 'Ważna notatka sprzed migracji';
    legacy.workEvents = [{ id: 'we_mig_1', date: '2026-12-20', title: 'Projekt Kraków', note: 'Sprzęt A', done: false, createdAt: 100 }];
    legacy.reminders = [{ id: 'c_mig_1', date: '2026-12-21', title: 'Weryfikacja kropli', note: '', roleId: 'r1', q: 1, done: false, createdAt: 101 }];
    legacy.journalEntries = [{ id: 'j_2026-12-18', date: '2026-12-18', awesome: 'Migracja v3', improve: 'Brak', summary: 'Dobry dzień', createdAt: 102, updatedAt: 102 }];
    legacy.tasks = [];
    mock.docs.set('users/plan_v2_main', JSON.parse(JSON.stringify(legacy)));
    const legacySnapshotBefore = JSON.stringify(mock.docs.get('users/plan_v2_main'));

    const devA = createDevice(mock.db);
    await devA.Sync.listenToUserDoc();

    assert.strictEqual(devA.Sync.initialSyncComplete, true);
    assert.strictEqual(mock.docs.get('users/plan_v2').schemaVersion, 3, 'Znacznik schematu musi mieć schemaVersion=3');
    assert.strictEqual(JSON.stringify(mock.docs.get('users/plan_v2_main')), legacySnapshotBefore, 'Stary dokument plan_v2_main NIE może zostać zmieniony');
    assert.ok(mock.docs.has('users/plan_v2_bk_pre_v3_migration'), 'Musi powstać kopia bezpieczeństwa przed migracją');
    assert.strictEqual(mock.docs.get('users/plan_v2/workEvents/we_mig_1').title, 'Projekt Kraków');
    assert.strictEqual(mock.docs.get('users/plan_v2/reminders/c_mig_1').title, 'Weryfikacja kropli');
    assert.strictEqual(mock.docs.get('users/plan_v2/meta/quickNote').quickNote, 'Ważna notatka sprzed migracji');
    assert.strictEqual(mock.docs.get('users/plan_v2/journalEntries/j_2026-12-18').awesome, 'Migracja v3');

    // Ponowne uruchomienie migracji musi być no-op (zero nadpisów)
    await new Promise(r => setImmediate(r));
    mock.clearLog();
    const res2 = await devA.Sync.migrateFromLegacyMainIfNeeded();
    assert.strictEqual(res2.migrated, false);
    assert.deepStrictEqual(mock.writeLog.map(w => w.path), [], 'Druga próba migracji nie powinna nic zapisywać');

    passed++;
    console.log(`  ✅ ${migName}`);
  } catch (err) {
    failed++;
    failures.push({ name: migName, err });
    console.error(`  ❌ ${migName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 32: Izolacja 3 urządzeń jednocześnie (jak w Muraven — 1 wpis = 1 dokument, zero wzajemnego nadpisywania)
  const isoName = 'Firestore v3 — izolacja 3 urządzeń na żywo (workEvents vs quickNote vs reminders + journalEntries)';
  try {
    const mock = createMockFirestore();
    const devA = createDevice(mock.db);
    const devB = createDevice(mock.db);
    const devC = createDevice(mock.db);
    await devA.Sync.listenToUserDoc();
    await devB.Sync.listenToUserDoc();
    await devC.Sync.listenToUserDoc();

    // Urządzenie A: dodaje wpis do kolekcji workEvents (test izolacji Firestore v3)
    mock.clearLog();
    const we = { id: 'we_iso_1', date: '2026-12-22', title: 'Montaż Warszawa', note: 'Zabierać drabinę', done: false, createdAt: Date.now() };
    devA.Store.state.workEvents.push(we);
    await devA.Sync.pushToCloud();
    assert.deepStrictEqual(
      mock.writeLog.map(w => w.path),
      [`users/plan_v2/workEvents/${we.id}`],
      'Edycja workEvents MUSI zapisać wyłącznie 1 dokument workEvents/*'
    );

    // Urządzenie B: edytuje Szybki Notatnik
    mock.clearLog();
    devB.Store.state.quickNote = 'EKSTREMALNIE WAŻNE NOTATKI Z TELEFONU';
    await devB.Sync.pushToCloud();
    assert.deepStrictEqual(
      mock.writeLog.map(w => w.path),
      ['users/plan_v2/meta/quickNote'],
      'Edycja Szybkiego Notatnika MUSI zapisać wyłącznie users/plan_v2/meta/quickNote'
    );

    // Urządzenie C: dodaje przypomnienie Q1 (przyszła data, żeby nie uruchomiło się od razu w tasks) + wpis Dziennika
    mock.clearLog();
    const futureRemDate = devC.D.addDays(devC.App.today(), 10);
    devC.Store.state.reminders.push({ id: 'c_drop_1', date: futureRemDate, title: 'Weryfikacja kropli', note: 'Sprawdzić daty otwarcia', roleId: 'r1', q: 1, done: false, createdAt: Date.now() });
    devC.Store.state.journalEntries.push({ id: 'j_2026-12-19', date: '2026-12-19', awesome: 'Wszystko zsynchronizowane', improve: 'Brak', summary: 'Spokój', createdAt: Date.now(), updatedAt: Date.now() });
    await devC.Sync.pushToCloud();
    assert.deepStrictEqual(
      mock.writeLog.map(w => w.path).sort(),
      ['users/plan_v2/journalEntries/j_2026-12-19', 'users/plan_v2/reminders/c_drop_1'],
      'Dodanie przypomnienia i wpisu Dziennika MUSI zapisać wyłącznie te 2 dokumenty'
    );

    // Sprawdź zbieżność na wszystkich 3 urządzeniach
    [devA, devB, devC].forEach((dev, i) => {
      assert.ok(dev.Store.state.workEvents.some(w => w.title === 'Montaż Warszawa'), `Urządzenie ${i} powinno mieć wpis firmowy`);
      assert.strictEqual(dev.Store.state.quickNote, 'EKSTREMALNIE WAŻNE NOTATKI Z TELEFONU', `Urządzenie ${i} powinno mieć notatkę`);
      assert.ok(dev.Store.state.reminders.some(r => r.title === 'Weryfikacja kropli'), `Urządzenie ${i} powinno mieć przypomnienie Q1`);
      assert.ok(dev.Store.state.journalEntries.some(j => j.date === '2026-12-19'), `Urządzenie ${i} powinno mieć wpis Dziennika`);
    });

    // Również stary quickNoteHistory, QuotaExceededError i kopie zapasowe w chmurze działają z v3
    const notePhone = devA.Store.normalizeState(devA.Seed.build());
    notePhone.quickNote = 'WERSJA Z TELEFONU';
    notePhone.fieldStamps = { quickNote: 1700000010000 };
    const noteComp = devA.Store.normalizeState(devA.Seed.build());
    noteComp.quickNote = 'WERSJA Z KOMPUTERA';
    noteComp.fieldStamps = { quickNote: 1700000020000 };
    const mergedNote = devA.Store.merge(noteComp, notePhone);
    assert.ok(mergedNote.quickNoteHistory.some(h => h.html === 'WERSJA Z TELEFONU'));

    // Kopia lokalna przy QuotaExceededError (iOS Safari 5 MB)
    const origSetItem = devA.localStorage.setItem.bind(devA.localStorage);
    const oldHugeSig = 'X'.repeat(5000);
    origSetItem(devA.Store.BACKUPS_KEY, JSON.stringify([
      { id: 'bk_old_1', savedAt: '2026-12-09 10:00:00', reason: 'Stara 1', sig: oldHugeSig, tasksCount: 1, archiveCount: 1, state: { tasks: [] } },
      { id: 'bk_old_2', savedAt: '2026-12-09 09:00:00', reason: 'Stara 2', sig: oldHugeSig, tasksCount: 1, archiveCount: 1, state: { tasks: [] } }
    ]));
    let quotaThrows = 0;
    devA.localStorage.setItem = (k, v) => {
      if (k === devA.Store.BACKUPS_KEY && quotaThrows === 0) {
        quotaThrows++;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      return origSetItem(k, v);
    };
    const bkSaved = devA.Store.saveLocalBackup('Nowa kopia po błędzie limitu');
    assert.strictEqual(bkSaved, true);
    assert.ok(devA.Store.getLocalBackups()[0].sig.length < 32);

    // Kopia zapasowa w chmurze Firestore + przywrócenie do users/plan_v2/... (bez dotykania plan_v2_main!)
    const savedOk = await devA.Sync.saveCloudBackup('Kopia v3 test');
    assert.strictEqual(savedOk, true);
    const bkId = devA.Sync.cloudBackups[0].id;
    devA.Store.state.quickNote = 'PRZYPADKOWO SKASOWANE';
    await devA.Sync.pushToCloud();
    mock.clearLog();
    await devA.Sync.restoreCloudBackup(bkId);
    assert.strictEqual(devA.Store.state.quickNote, 'EKSTREMALNIE WAŻNE NOTATKI Z TELEFONU', 'Przywrócenie kopii z chmury musi odzyskać notatkę');
    assert.strictEqual(mock.writeLog.some(w => w.path === 'users/plan_v2_main'), false, 'Przywrócenie kopii NIGDY nie może pisać do plan_v2_main');

    passed++;
    console.log(`  ✅ ${isoName}`);
  } catch (err) {
    failed++;
    failures.push({ name: isoName, err });
    console.error(`  ❌ ${isoName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 33: Ochrona przed starym urządzeniem sprzed 3 dni (twarda blokada zapisu przed initialSyncComplete)
  const staleName = 'Ochrona przed starym urządzeniem: blokada zapisu przed synchronizacją i odbiór chmury 1:1';
  try {
    const mock = createMockFirestore();
    const freshDev = createDevice(mock.db);
    await freshDev.Sync.listenToUserDoc();
    freshDev.Store.state.workEvents.push({ id: 'we_fresh_1', date: '2026-12-28', title: 'Ważny wyjazd Poznań', note: '', done: false, createdAt: Date.now() });
    freshDev.Store.state.quickNote = 'Nowa notatka z telefonu';
    freshDev.Store.state.reminders.push({ id: 'c_fresh', date: '2026-12-29', title: 'Wizyta lekarska', note: '', roleId: 'r1', q: 1, done: false, createdAt: Date.now() });
    await freshDev.Sync.pushToCloud();
    while (freshDev.Sync.pushing) {
      await new Promise(r => setTimeout(r, 5));
    }
    await freshDev.Sync.pushToCloud();

    // Stare urządzenie sprzed 3 dni ma lokalnie zupełnie stary stan i NIE ukończyło initialSyncComplete
    const staleDev = createDevice(mock.db);
    const staleState = staleDev.Store.normalizeState(staleDev.Seed.build());
    delete staleState._isSeedOnly;
    staleState.quickNote = 'STARA NOTATKA SPRZED 3 DNI';
    staleState.workEvents = [{ id: 'we_old', date: '2026-12-10', title: 'Stary projekt', note: '', done: false, createdAt: 1 }];
    staleDev.Store.state = staleState;
    staleDev.Sync.initialSyncComplete = false;

    mock.clearLog();
    await staleDev.Sync.pushToCloud();
    assert.strictEqual(mock.writeLog.length, 0, 'Stare urządzenie przed initialSyncComplete NIE może wysłać ani 1 dokumentu!');

    // Po podłączeniu do chmury przyjmuje aktualne dane 1:1
    await staleDev.Sync.listenToUserDoc();
    assert.strictEqual(staleDev.Store.state.quickNote, 'Nowa notatka z telefonu');
    assert.ok(staleDev.Store.state.workEvents.some(w => w.title === 'Ważny wyjazd Poznań'));
    assert.ok(!staleDev.Store.state.workEvents.some(w => w.id === 'we_old'));
    assert.ok(staleDev.Store.state.reminders.some(r => r.id === 'c_fresh'));

    passed++;
    console.log(`  ✅ ${staleName}`);
  } catch (err) {
    failed++;
    failures.push({ name: staleName, err });
    console.error(`  ❌ ${staleName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 34: Regresja przekładania dat w Kalendarzu A -> B -> A (rescheduleSeq nie blokuje powrotu do Q1)
  const reschName = 'Kalendarz Q1: przełożenie daty A -> B -> A nie jest blokowane przez stary ślad w deleted';
  try {
    const ctx = createSandbox();
    const today = ctx.App.today();
    const nextWeek = ctx.D.addDays(today, 7);
    const st = ctx.Store.normalizeState(ctx.Seed.build());
    delete st._isSeedOnly;
    st.saw = [];
    st.mealsConfig.enabled = false;
    st.booksConfig.enabled = false;
    st.bibleConfig.enabled = false;
    st.peopleConfig.enabled = false;
    st.journalConfig.enabled = false;
    st.reminders = [{ id: 'c_krople', date: today, title: 'Weryfikacja kropli', note: '', roleId: 'r1', q: 1, done: false, createdAt: 100 }];
    st.tasks = [];
    ctx.Store.state = st;
    ctx.Store.rebaseline();

    // 1. Przypomnienie pojawia się na Q1 dzisiaj (A)
    ctx.App.processDueReminders();
    const firstTask = ctx.Store.state.tasks.find(t => t.remId === 'c_krople');
    assert.ok(firstTask, 'Przypomnienie powinno pojawić się dziś w Q1');

    // 2. Przełożenie A -> B (przyszły tydzień) zapisuje tombstone dla starego ID
    ctx.App.applyReschedule(firstTask.id, 'task', nextWeek);
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.remId === 'c_krople'), false);
    ctx.Store.state.deleted['tasks:' + firstTask.id] = Date.now(); // symulacja synchronizacji tombstone z drugiego urządzenia

    // 3. Przełożenie z powrotem B -> A (dziś): dzięki rescheduleSeq zadanie WRACA na Q1!
    ctx.App.applyReschedule('c_krople', 'reminder', today);
    const backTask = ctx.Store.state.tasks.find(t => t.remId === 'c_krople');
    assert.ok(backTask, 'Po przełożeniu A -> B -> A przypomnienie MUSI wrócić do Q1');
    assert.strictEqual(backTask.q, 1);
    assert.ok(ctx.Store.state.reminders.find(r => r.id === 'c_krople').rescheduleSeq >= 2);

    passed++;
    console.log(`  ✅ ${reschName}`);
  } catch (err) {
    failed++;
    failures.push({ name: reschName, err });
    console.error(`  ❌ ${reschName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 32: Nowa doba zaczyna się o godzinie 4:00 (powiadomienia z 19.12 pojawiają się dopiero od 04:00, nie o 00:00) (v22.3)
  const dayName = 'Nowa doba zaczyna się o 04:00 (powiadomienia z następnego dnia dopiero od 04:00)';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.tasks = [];
    raw.saw = [
      { id: 's_eve', title: 'Wieczorny przegląd', roleId: 'r2', q: 2, activeDays: [0, 1, 2, 3, 4, 5, 6], startTime: '20:00', doneDays: [], dismissedDays: [], spawnedDates: [], startDate: '2026-12-18' }
    ];
    raw.mealsConfig.enabled = false;
    raw.booksConfig.enabled = false;
    raw.bibleConfig.enabled = false;
    raw.peopleConfig.enabled = false;
    raw.reminders = [
      { id: 'c_dec19', date: '2026-12-19', title: 'Przypomnienie z 19.12', note: '', roleId: 'r2', q: 1, done: false, createdAt: 100 }
    ];
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 1. D.today / App.today przesunięte na 04:00
    assert.strictEqual(ctx.D.today(new Date(2026, 11, 19, 0, 1)), '2026-12-18');
    assert.strictEqual(ctx.D.today(new Date(2026, 11, 19, 3, 59)), '2026-12-18');
    assert.strictEqual(ctx.D.today(new Date(2026, 11, 19, 4, 0)), '2026-12-19');
    assert.strictEqual(ctx.App.today(new Date(2026, 11, 19, 3, 59)), '2026-12-18');
    assert.strictEqual(ctx.App.today(new Date(2026, 11, 19, 4, 0)), '2026-12-19');

    // 2. Przypomnienie z 19.12 NIE wskakuje o 00:30 ani o 03:59 — dopiero o 04:00!
    ctx.App.processDueReminders(new Date(2026, 11, 19, 0, 30));
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.remId === 'c_dec19'), false, 'O 00:30 przypomnienie z 19.12 nie może się pojawić');

    ctx.App.processDueReminders(new Date(2026, 11, 19, 3, 59));
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.remId === 'c_dec19'), false, 'O 03:59 przypomnienie z 19.12 nie może się pojawić');

    // 3. O 01:30 wieczorne zadanie (20:00) z 18.12 jest nadal aktywne (nie jest traktowane jako "przed 20:00")
    assert.strictEqual(ctx.App.isTimeBeforeStart('01:30', '20:00'), false, '01:30 w nocy jest po 20:00 tej samej doby logicznej');
    assert.ok(ctx.Store.state.tasks.some(t => t.sawId === 's_eve' && t.sawDate === '2026-12-18'), 'Zadanie o 20:00 z 18.12 powinno działać po północy do 03:59');

    // 4. O 04:00 zaczyna się 19.12: przypomnienie z 19.12 się pojawia, a nowe zadanie o 20:00 z 19.12 czeka do 20:00
    ctx.Store.state.tasks = ctx.Store.state.tasks.filter(t => t.sawId !== 's_eve');
    ctx.Store.state.saw[0].doneDays.push('2026-12-18');
    ctx.App.processDueReminders(new Date(2026, 11, 19, 4, 0));
    assert.ok(ctx.Store.state.tasks.some(t => t.remId === 'c_dec19'), 'O 04:00 przypomnienie z 19.12 musi się pojawić');
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.sawId === 's_eve' && t.sawDate === '2026-12-19'), false, 'Zadanie z 19.12 o 04:00 musi poczekać do 20:00');
    assert.strictEqual(ctx.App.isTimeBeforeStart('04:00', '20:00'), true);

    passed++;
    console.log(`  ✅ ${dayName}`);
  } catch (err) {
    failed++;
    failures.push({ name: dayName, err });
    console.error(`  ❌ ${dayName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 36: Jedna wspólna lista (Q1 → Q3 → Q2) + Jutro + Pojutrze (60/20/20) + notatki na dole (v24.1)
  const layoutName = 'Układ v24.1: 60/20/20 (Dziś Q1→Q3→Q2 | Jutro | Pojutrze), notatki na dole, kalendarz od +3 dni';
  try {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');

    const homeStart = html.indexOf('id="matrixHomeLayout"');
    const padPos = html.indexOf('id="quickPadCard"');
    const rollPos = html.indexOf('id="rollingWeekSection"');
    assert.ok(homeStart > 0 && padPos > homeStart && rollPos > padPos, 'Szybki Notatnik musi znajdować się między #matrixHomeLayout a #rollingWeekSection');
    const homeBlock = html.slice(homeStart, padPos);
    assert.ok(homeBlock.includes('id="matrixGrid"') && homeBlock.includes('id="tomorrowDaySlot"') && homeBlock.includes('id="dayAfterTomorrowSlot"'), '#matrixHomeLayout musi zawierać #matrixGrid, #tomorrowDaySlot i #dayAfterTomorrowSlot');
    assert.ok(!html.includes('id="qLegendBar"'), 'Pasek legendy #qLegendBar powinien zostać całkowicie usunięty z index.html');
    assert.ok(!html.includes('id="mobileQLegendToggleBtn"'), 'Przycisk mobilny #mobileQLegendToggleBtn powinien zostać całkowicie usunięty z index.html');

    assert.ok(/\.matrix-home-split\s*\{[^}]*minmax\(0,\s*3fr\)\s+minmax\(195px,\s*1fr\)\s+minmax\(195px,\s*1fr\)/s.test(css), 'CSS musi ustawiać układ 3fr : 1fr : 1fr (60/20/20) na .matrix-home-split');
    assert.ok(!/\.quad-card\.quad-notepad\s*\{[^}]*order:\s*-1/s.test(css), 'Notatnik nie może mieć już mobilnego order: -1');
    const mobBlockStart = css.lastIndexOf('@media (max-width: 768px)');
    const mobBlock = css.slice(mobBlockStart);
    assert.ok(mobBlock.includes('.matrix-home-split') && /grid-template-columns:\s*1fr/.test(mobBlock), 'Mobilny CSS musi ustawiać 1 kolumnę dla .matrix-home-split');
    assert.ok(mobBlock.includes('.unified-tasks-card'), 'Mobilny CSS musi zawierać kompaktowe style .unified-tasks-card');
    assert.ok(mobBlock.includes('.book-compact-top') && /flex-wrap:\s*wrap/.test(mobBlock), 'Mobilny CSS musi zawijać pasek .book-compact-top');

    const ctx = createSandbox();
    const st = ctx.Store.normalizeState(ctx.Seed.build());
    delete st._isSeedOnly;
    st.tasks = [
      { id: 't_q4_legacy', title: 'Stare zadanie Q4', roleId: 'r1', q: 4, scheduledDate: ctx.App.today(), year: st.year, createdAt: 10 },
      { id: 't_q1_cyc', title: 'Test cyklu Q', roleId: 'r1', q: 1, scheduledDate: ctx.App.today(), year: st.year, createdAt: 11 },
      { id: 't_q2_sample', title: 'Zadanie z Q2', roleId: 'r2', q: 2, scheduledDate: ctx.App.today(), year: st.year, createdAt: 12 }
    ];
    ctx.Store.state = st;
    ctx.Store.rebaseline();

    ctx.App.renderMatrix();
    const gridHtml = ctx._elements.get('matrixGrid').innerHTML;
    assert.ok(gridHtml.includes('unified-tasks-card'), 'Matryca powinna renderować jedną wspólną kartę .unified-tasks-card');
    assert.ok(!gridHtml.includes('quick-add-row') && !gridHtml.includes('addTaskFromMatrix'), 'Osobne formularze dodawania w ćwiartkach muszą zostać usunięte');
    const q1Pos = gridHtml.indexOf('Ćwiartka I:');
    const q3Pos = gridHtml.indexOf('Ćwiartka III:');
    const q2Pos = gridHtml.indexOf('Ćwiartka II:');
    assert.ok(q1Pos >= 0 && q3Pos > q1Pos && q2Pos > q3Pos, 'Kolejność sekcji musi być dokładnie Q1 → Q3 → Q2');
    assert.ok(!gridHtml.includes('Ćwiartka IV:'), 'Matryca nie powinna renderować Ćwiartki IV');
    const legacyPos = gridHtml.indexOf('Stare zadanie Q4');
    assert.ok(legacyPos > q3Pos && legacyPos < q2Pos, 'Stare zadanie z q:4 musi być widoczne w sekcji Ćwiartka III');

    ctx.App.cycleQ('t_q1_cyc');
    assert.strictEqual(ctx.Store.state.tasks.find(t => t.id === 't_q1_cyc').q, 2);
    ctx.App.cycleQ('t_q1_cyc');
    assert.strictEqual(ctx.Store.state.tasks.find(t => t.id === 't_q1_cyc').q, 3);
    ctx.App.cycleQ('t_q1_cyc');
    assert.strictEqual(ctx.Store.state.tasks.find(t => t.id === 't_q1_cyc').q, 1);

    passed++;
    console.log(`  ✅ ${layoutName}`);
  } catch (err) {
    failed++;
    failures.push({ name: layoutName, err });
    console.error(`  ❌ ${layoutName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 37: Automatyczne wybudzanie ekranu afirmacji 30s na komputerze po przejściu doby o 04:00 (v23.2)
  const wakeWelcomeName = 'Ekran afirmacji 30s budzi się automatycznie na komputerze po 04:00 bez resetowania stopera';
  try {
    const ctx = createSandbox();
    const st = ctx.Store.normalizeState(ctx.Seed.build());
    delete st._isSeedOnly;
    st.welcomeAckDay = '2026-12-19';
    ctx.Store.state = st;
    ctx.Store.rebaseline();

    // Używamy prawdziwej klasy hidden dla #welcomeOverlay
    const ov = ctx.document.getElementById('welcomeOverlay');
    const cls = new Set(['hidden']);
    ov.classList = {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
      toggle: (c) => (cls.has(c) ? cls.delete(c) : cls.add(c))
    };

    // 1. Wieczorem 19.12 — już odklikane, więc ekran pozostaje ukryty
    ctx.App.checkTimedSawReminders(new Date(2026, 11, 19, 21, 0));
    assert.strictEqual(ov.classList.contains('hidden'), true, 'W tym samym dniu po odklikaniu ekran musi pozostać ukryty');

    // 2. Rano 20.12 o 08:30 (bez przeładowania strony / bez App.init) — ekran wyskakuje sam ze stoperem 30s!
    ctx.App.checkTimedSawReminders(new Date(2026, 11, 20, 8, 30));
    assert.strictEqual(ov.classList.contains('hidden'), false, 'Po przejściu doby o 04:00 ekran afirmacji musi wyskoczyć automatycznie');
    assert.strictEqual(ctx.App._welcomeSecondsLeft, 30, 'Stoper powinien wystartować od 30 sekund');

    // 3. Ponowne wybudzenie w trakcie odliczania NIE resetuje stopera
    ctx.App._welcomeSecondsLeft = 12;
    ctx.App.ensureDailyWelcomeVisible(new Date(2026, 11, 20, 8, 31));
    assert.strictEqual(ctx.App._welcomeSecondsLeft, 12, 'Kolejne sprawdzenie w trakcie odliczania nie może resetować stopera');

    // 4. Jeśli dzień 20.12 został odklikany na telefonie (welcomeAckDay === '2026-12-20'), ekran nie wyskakuje ponownie
    cls.add('hidden');
    ctx.Store.state.welcomeAckDay = '2026-12-20';
    assert.strictEqual(ctx.App.ensureDailyWelcomeVisible(new Date(2026, 11, 20, 9, 0)), false);
    assert.strictEqual(ov.classList.contains('hidden'), true, 'Po odklikaniu na drugim urządzeniu ekran nie może otworzyć się ponownie');

    passed++;
    console.log(`  ✅ ${wakeWelcomeName}`);
  } catch (err) {
    failed++;
    failures.push({ name: wakeWelcomeName, err });
    console.error(`  ❌ ${wakeWelcomeName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 38: Pasek Spotlight i inteligentny wybór najluźniejszego dnia (Dzisiaj / W tym tygodniu / Niepilne) (v23.3)
  const spotlightName = 'Pasek Spotlight: liczy tylko przypomnienia z Kalendarza, wybiera luźny dzień i dodaje do Q1–Q3';
  try {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('id="spotlightAddCard"'), 'Brak #spotlightAddCard w index.html');
    assert.ok(html.includes('id="spotlightTaskInput"'), 'Brak #spotlightTaskInput w index.html');
    assert.ok(html.includes('id="spotlightCustomDateInput"'), 'Brak #spotlightCustomDateInput w index.html');
    assert.ok(html.includes('id="spotlightPreviewBadge"'), 'Brak #spotlightPreviewBadge w index.html');

    const ctx = createSandbox();
    const st = ctx.Store.normalizeState(ctx.Seed.build());
    delete st._isSeedOnly;
    st.tasks = [];
    st.reminders = [];
    st.saw = [
      { id: 'saw_daily', title: 'Spacer codzienny', roleId: 'r1', q: 2, activeDays: [0, 1, 2, 3, 4, 5, 6], startDate: '2026-12-20', doneDays: [], spawnedDates: [], dismissedDays: [] }
    ];
    st.mealsConfig.enabled = false;
    st.booksConfig.enabled = false;
    st.bibleConfig.enabled = false;
    st.peopleConfig.enabled = false;
    st.journalConfig.enabled = false;

    const addRems = (dateStr, count, done = false) => {
      for (let i = 0; i < count; i++) {
        st.reminders.push({
          id: `c_${dateStr}_${i}_${done ? 'd' : 'a'}`,
          date: dateStr,
          title: `Zadanie ${i}`,
          roleId: 'r1',
          q: 2,
          done,
          createdAt: 100 + i
        });
      }
    };

    // Środa 2026-12-23 -> koniec tygodnia to Niedziela 2026-12-27
    addRems('2026-12-24', 3);
    addRems('2026-12-25', 1);
    addRems('2026-12-25', 2, true); // odklikane — nie mogą zwiększać obciążenia!
    addRems('2026-12-26', 4);
    addRems('2026-12-27', 3);
    addRems('2026-12-28', 1); // poniedziałek kolejnego tygodnia: < 3 zad.
    addRems('2026-12-29', 0); // wtorek kolejnego tygodnia: pusty (0 zad.)

    ctx.Store.state = st;
    ctx.Store.rebaseline();

    // 1. getCalendarDayLoad ignoruje Ostrzenie Piły i odklikane przypomnienia
    assert.strictEqual(ctx.App.getCalendarDayLoad('2026-12-25'), 1, 'Load musi liczyć tylko aktywne przypomnienia z Kalendarza');

    // 2. Dzisiaj -> 2026-12-23
    assert.strictEqual(ctx.App.pickSmartDate('today', '2026-12-23').date, '2026-12-23');

    // 3. W tym tygodniu -> wybiera 2026-12-25 (najluźniejszy dzień do niedzieli: 1 zad.)
    assert.strictEqual(ctx.App.pickSmartDate('week', '2026-12-23').date, '2026-12-25');

    // 4. Niepilne -> najpierw omija 24.12 (3), a 25.12 (1) ma mniej niż 3 i w oknie +3 dni (26:4, 27:3, 28:1) nie ma 0 -> 2026-12-25
    assert.strictEqual(ctx.App.pickSmartDate('later', '2026-12-23').date, '2026-12-25');
    // Gdy dociążymy też 25.12 do 3 zadań, tryb 'later' przeskakuje do 2026-12-28 (1) i w oknie +3 dni widzi pusty 2026-12-29 (0)!
    addRems('2026-12-25', 2);
    assert.strictEqual(ctx.App.pickSmartDate('later', '2026-12-23').date, '2026-12-29');

    // 5. submitSpotlightTask w trybie 'today' od razu materializuje zadanie na Matrycy w wybranym Q, filarze i z notatką
    const origTodaySp = ctx.App.today;
    ctx.App.today = () => '2026-12-23';
    try {
      ctx.App.setSpotlightUrgency('today');
      ctx.App.setSpotlightQ(1);
      ctx.App.setSpotlightRole('r4');
      const mockTitleInp = { value: 'Pilna faktura' };
      const mockNoteInp = { value: 'Kwota 2450 zł, NIP w mailu' };
      const createdToday = ctx.App.submitSpotlightTask({ title: mockTitleInp, note: mockNoteInp }, '2026-12-23');
      assert.strictEqual(createdToday.date, '2026-12-23');
      assert.strictEqual(createdToday.q, 1);
      assert.strictEqual(createdToday.roleId, 'r4');
      assert.strictEqual(createdToday.note, 'Kwota 2450 zł, NIP w mailu', 'Notatka z paska Spotlight musi zapisać się w przypomnieniu');
      assert.strictEqual(mockNoteInp.value, '', 'Pole notatki powinno zostać wyczyszczone po dodaniu zadania');
      assert.ok(ctx.Store.state.tasks.some(t => t.remId === createdToday.id && t.q === 1 && t.roleId === 'r4' && t.note === 'Kwota 2450 zł, NIP w mailu'), 'Zadanie na dziś powinno od razu pojawić się na Matrycy wraz z notatką');

      // 6. submitSpotlightTask w trybie 'later' trafia tylko do Kalendarza na 2026-12-29
      const tasksCountBefore = ctx.Store.state.tasks.length;
      ctx.App.setSpotlightUrgency('later');
      ctx.App.setSpotlightQ(2);
      const createdLater = ctx.App.submitSpotlightTask({ title: { value: 'Przegląd archiwum' } }, '2026-12-23');
      assert.strictEqual(createdLater.date, '2026-12-29');
      assert.strictEqual(ctx.Store.state.tasks.length, tasksCountBefore, 'Przyszłe zadanie nie powinno wskakiwać na dzisiejszą Matrycę');

      // 7. Ręczny wybór daty ('custom') zapisuje zadanie dokładnie na wskazaną datę
      ctx.App.setSpotlightCustomDate('2027-01-10');
      assert.strictEqual(ctx.App.spotlightUrgency, 'custom');
      assert.strictEqual(ctx.App.pickSmartDate('custom', '2026-12-23').date, '2027-01-10');
      const createdCustom = ctx.App.submitSpotlightTask({ title: { value: 'Zjazd uczelnia' } }, '2026-12-23');
      assert.strictEqual(createdCustom.date, '2027-01-10');
      assert.strictEqual(ctx.Store.state.tasks.length, tasksCountBefore, 'Zadanie na ręczną przyszłą datę nie powinno wskakiwać na dzisiejszą Matrycę');
    } finally {
      ctx.App.today = origTodaySp;
    }

    passed++;
    console.log(`  ✅ ${spotlightName}`);
  } catch (err) {
    failed++;
    failures.push({ name: spotlightName, err });
    console.error(`  ❌ ${spotlightName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // Test 39: Usunięcie Kalendarza firmowego (💼) (v24.8)
  const workSchedName = 'Usunięcie Kalendarza firmowego: brak ikony 💼, brak sekcji i brak metod w App';
  try {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
    assert.strictEqual(html.includes('data-tab="work_calendar"'), false, 'index.html nie może zawierać przycisku data-tab="work_calendar"');
    assert.strictEqual(html.includes('view_work_calendar'), false, 'index.html nie może zawierać sekcji view_work_calendar');
    assert.strictEqual(html.includes('rollingWorkWeekSection'), false, 'index.html nie może zawierać sekcji rollingWorkWeekSection');
    assert.strictEqual(html.includes('workCalGrid'), false, 'index.html nie może zawierać workCalGrid');
    assert.strictEqual(css.includes('.work-sched-table'), false, 'style.css nie może zawierać .work-sched-table');

    const ctx = createSandbox();
    assert.strictEqual(ctx.App.renderWorkCalendar, undefined, 'App.renderWorkCalendar musi być usunięte');
    assert.strictEqual(ctx.App.renderRollingWorkWeek, undefined, 'App.renderRollingWorkWeek musi być usunięte');
    assert.strictEqual(ctx.App.addWorkEvent, undefined, 'App.addWorkEvent musi być usunięte');

    passed++;
    console.log(`  ✅ ${workSchedName}`);
  } catch (err) {
    failed++;
    failures.push({ name: workSchedName, err });
    console.error(`  ❌ ${workSchedName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 40. Tygodniowy cel czytania stron książek (domyślnie 60 str./tydz., licznik X/60 na karcie i w Książkach, Store.merge)
  const weeklyBookName = 'Tygodniowy cel czytania stron (X/60): przyrost, korekta, 2 książki, UI i Store.merge';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.books = [
      { id: 'b1', title: 'Książka 1', totalPages: 300, currentPage: 50, startedAt: '2026-12-08', status: 'reading', createdAt: 100 },
      { id: 'b2', title: 'Książka 2', totalPages: 200, currentPage: 0, startedAt: '2026-12-20', status: 'reading', createdAt: 200 }
    ];
    raw.booksConfig.activeDays = [0, 1, 2, 3, 4, 5]; // 6 dni -> ~10/dz.
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 1. Domyślny cel 60 str./tydz.
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyGoalPages, 60);
    const mon = '2026-12-21';

    // 2. Przyrost o +20 str. na książce 1
    ctx.App.updateBookCurrentPage('b1', 70, null, mon);
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyPagesLog[mon], 20);

    // 3. Korekta pomyłki w dół o -5 str. -> 15 str. (i nigdy poniżej 0)
    ctx.App.updateBookCurrentPage('b1', 65, null, mon);
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyPagesLog[mon], 15);
    ctx.App.updateBookCurrentPage('b1', 40, null, mon);
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyPagesLog[mon], 0);

    // 4. Ponowny przyrost +30 na b1 i +30 na b2 -> 60/60 (osiągnięty cel!)
    ctx.App.updateBookCurrentPage('b1', 70, null, mon);
    ctx.App.updateBookCurrentPage('b2', 30, null, mon);
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyPagesLog[mon], 60);

    // 5. Renderowanie karty książki na Matrycy i zakładki Książki
    const wkStats = ctx.App.getWeeklyBookStats(mon);
    assert.strictEqual(wkStats.read, 60);
    assert.strictEqual(wkStats.goal, 60);
    assert.strictEqual(wkStats.perDay, 10);
    assert.strictEqual(wkStats.done, true);

    const origToday = ctx.App.today;
    ctx.App.today = () => mon;
    const cardHtml = ctx.App.renderBookCardWidget(ctx.Store.state.books[0], 't_book_test');
    assert.ok(cardHtml.includes('Tydzień: <strong>60/60</strong>'), 'Karta powinna pokazywać Tydzień: 60/60');
    assert.ok(cardHtml.includes('book-weekly-pill done') && cardHtml.includes('✅'), 'Po osiągnięciu celu pigułka powinna mieć klasę done i ✅');

    ctx.App.renderBooks();
    const booksHtml = ctx._elements.get('booksModuleRoot').innerHTML;
    assert.ok(booksHtml.includes('~10/dz.'), 'Zakładka Książki powinna pokazywać przelicznik ~10/dz. dla 6 dni i 60 str.');
    assert.ok(booksHtml.includes('Ten tydzień: <strong>60/60</strong>'), 'Zakładka Książki powinna pokazywać Ten tydzień: 60/60');

    // 6. Zmiana celu na 120 i Store.merge
    ctx.App.setBooksWeeklyGoal(120);
    assert.strictEqual(ctx.Store.state.booksConfig.weeklyGoalPages, 120);
    const otherRaw = ctx.Seed.build();
    delete otherRaw._isSeedOnly;
    const other = ctx.Store.normalizeState(otherRaw);
    other.booksConfig.weeklyGoalPages = 60;
    other.booksConfig.weeklyPagesLog = { '2026-12-14': 45, [mon]: 10 };
    other.fieldStamps = { booksConfig: 1 };
    ctx.Store.state.fieldStamps = { booksConfig: Date.now() + 1000 };
    const merged = ctx.Store.merge(ctx.Store.state, other);
    assert.strictEqual(merged.booksConfig.weeklyGoalPages, 120, 'Nowszy cel 120 powinien wygrać w Store.merge');
    assert.strictEqual(merged.booksConfig.weeklyPagesLog[mon], 60, 'Nowsza wartość bieżącego tygodnia powinna wygrać');
    assert.strictEqual(merged.booksConfig.weeklyPagesLog['2026-12-14'], 45, 'Starszy tydzień z drugiego urządzenia powinien zostać zachowany');
    ctx.App.today = origToday;

    passed++;
    console.log(`  ✅ ${weeklyBookName}`);
  } catch (err) {
    failed++;
    failures.push({ name: weeklyBookName, err });
    console.error(`  ❌ ${weeklyBookName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 41. Harmonogram nauki V2: 30 min dziennie przez 23 kolejne dni bez przerw (28.12.2026 - 19.01.2027) w Q1 / r2 (v23.8)
  const studyV2Name = 'Plan nauki V2: 30 min dziennie bez przerw (28.12–19.01, 23 dni Q1/r2), sprzątanie V1 i Store.merge';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.reminders = [
      { id: 'c_study_2027_05', date: '2026-12-22', title: 'Stary wykonany V1', note: '', roleId: 'r2', q: 1, done: true, createdAt: 10 },
      { id: 'c_study_2027_07', date: '2026-12-29', title: 'Stary przyszły V1', note: '', roleId: 'r2', q: 1, done: false, createdAt: 11 },
      { id: 'c_study_2027_23', date: '2027-01-18', title: 'Stary przyszły V1 koniec', note: '', roleId: 'r2', q: 1, done: false, createdAt: 12 },
      { id: 'c_personal_keep', date: '2026-12-30', title: 'Osobiste przypomnienie', note: '', roleId: 'r1', q: 2, done: false, createdAt: 13 }
    ];
    raw.tasks = [
      { id: 't_from_v1', title: 'Aktywne ze starego V1', remId: 'c_study_2027_07', roleId: 'r2', q: 1, scheduledDate: '2026-12-29', createdAt: 20 }
    ];

    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    const didImport = ctx.App.ensureImportedStudyPlanJan2027V2();
    assert.strictEqual(didImport, true);
    assert.strictEqual(ctx.Store.state.studyPlanJan2027ImportedV2, true);

    // 1. Stare przyszłe V1 usunięte z śladem w deleted; wykonane V1 i osobiste zachowane
    assert.strictEqual(ctx.Store.state.reminders.some(r => r.id === 'c_study_2027_07'), false);
    assert.strictEqual(ctx.Store.state.reminders.some(r => r.id === 'c_study_2027_23'), false);
    assert.ok(ctx.Store.state.deleted['reminders:c_study_2027_07'] > 0);
    assert.ok(ctx.Store.state.deleted['reminders:c_study_2027_23'] > 0);
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.id === 't_from_v1'), false);
    assert.ok(ctx.Store.state.deleted['tasks:t_from_v1'] > 0);
    assert.strictEqual(ctx.Store.state.reminders.some(r => r.id === 'c_study_2027_05'), true, 'Wykonane starsze przypomnienie V1 powinno zostać');
    assert.strictEqual(ctx.Store.state.reminders.some(r => r.id === 'c_personal_keep'), true, 'Osobiste przypomnienie musi zostać');

    // 2. Dokładnie 23 nowe wpisy V2, po 1 na każdy dzień 2026-12-28 .. 2027-01-19 w Q1 / r2
    const v2Items = ctx.Store.state.reminders.filter(r => /^c_study2_/.test(r.id));
    assert.strictEqual(v2Items.length, 23);
    let dCursor = '2026-12-28';
    for (let i = 0; i < 23; i++) {
      const match = v2Items.filter(r => r.date === dCursor);
      assert.strictEqual(match.length, 1, `Powinien być dokładnie 1 blok na dzień ${dCursor}`);
      assert.strictEqual(match[0].q, 1);
      assert.strictEqual(match[0].roleId, 'r2');
      assert.ok(match[0].title.includes('[30 min]'));
      dCursor = ctx.D.addDays(dCursor, 1);
    }
    assert.strictEqual(dCursor, '2027-01-20', 'Ostatni dzień planu musi być 2027-01-19');

    // 3. Idempotentność i Store.merge
    assert.strictEqual(ctx.App.ensureImportedStudyPlanJan2027V2(), false);
    const otherRaw = ctx.Seed.build();
    delete otherRaw._isSeedOnly;
    const merged = ctx.Store.merge(ctx.Store.state, ctx.Store.normalizeState(otherRaw));
    assert.strictEqual(merged.studyPlanJan2027ImportedV2, true);
    assert.strictEqual(merged.reminders.filter(r => /^c_study2_/.test(r.id)).length, 23);

    // 4. Regresja V3 (v24.5): stan z flagą V2=true, ale brakującymi dniami 29.12–19.01 i śladami w deleted
    const brokenRaw = ctx.Seed.build();
    delete brokenRaw._isSeedOnly;
    brokenRaw.studyPlanJan2027ImportedV2 = true;
    brokenRaw.studyPlanJan2027ImportedV3 = false;
    brokenRaw.reminders = [
      { id: 'c_study2_01', date: '2026-12-28', title: '📚 [30 min] Projekt grupowy – licencjat: podział zadań i zebranie źródeł', note: '', roleId: 'r2', q: 1, done: false, createdAt: 1 }
    ];
    brokenRaw.tasks = [];
    brokenRaw.deleted = { 'reminders:c_study2_02': 123, 'tasks:t_cal_c_study2_02_2026-12-29': 123 };
    ctx.Store.state = ctx.Store.normalizeState(brokenRaw);
    ctx.Store.rebaseline();

    const origToday = ctx.App.today;
    ctx.App.today = () => '2026-12-30';
    try {
      const didImportV3 = ctx.App.ensureImportedStudyPlanJan2027V3();
      assert.strictEqual(didImportV3, true);
      assert.strictEqual(ctx.Store.state.studyPlanJan2027ImportedV3, true);
      assert.strictEqual(ctx.Store.state.reminders.filter(r => /^c_study2_/.test(r.id)).length, 23, 'V3 musi przywrócić komplet 23 przypomnień w Kalendarzu');
      assert.ok(ctx.Store.state.tasks.some(t => t.remId === 'c_study2_01' && t.scheduledDate === '2026-12-28'), '28.12 musi być na Matrycy');
      assert.ok(ctx.Store.state.tasks.some(t => t.remId === 'c_study2_02' && t.scheduledDate === '2026-12-29'), '29.12 musi być na Matrycy mimo nieodklikanego 28.12');
      assert.ok(ctx.Store.state.tasks.some(t => t.remId === 'c_study2_03' && t.scheduledDate === '2026-12-30'), '30.12 musi być na Matrycy mimo nieodklikanego 28.12');
      assert.strictEqual(ctx.Store.state.tasks.some(t => t.remId === 'c_study2_04'), false, 'Przyszły dzień 31.12 nie powinien jeszcze wyskakiwać na Matrycę');
      assert.strictEqual(ctx.App.ensureImportedStudyPlanJan2027V3(), false, 'Ponowne wywołanie V3 nie może tworzyć duplikatów');
    } finally {
      ctx.App.today = origToday;
    }

    passed++;
    console.log(`  ✅ ${studyV2Name}`);
  } catch (err) {
    failed++;
    failures.push({ name: studyV2Name, err });
    console.error(`  ❌ ${studyV2Name}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 42. Moduł Biblia (✝️ — Nowy Testament: 27 ksiąg, 260 rozdziałów, czytnik, przypomnienie i Store.merge) (v23.9)
  const bibleName = 'Moduł Biblia (NT): 27 ksiąg / 260 rozdziałów, postęp %, pamięć poprzedniego, Matryca i Store.merge';
  try {
    const ctx = createSandbox();
    const today = ctx.App.today();

    // 1. Kanon Nowego Testamentu: dokładnie 27 ksiąg i 260 rozdziałów
    assert.strictEqual(ctx.App.BIBLE_NT_BOOKS.length, 27);
    const totalCh = ctx.App.BIBLE_NT_BOOKS.reduce((s, b) => s + b.chapters, 0);
    assert.strictEqual(totalCh, 260);
    assert.strictEqual(ctx.App.getBibleRefByIndex(0).shortRef, 'Mt 1');
    assert.strictEqual(ctx.App.getBibleRefByIndex(28).shortRef, 'Mk 1');
    assert.strictEqual(ctx.App.getBibleRefByIndex(259).shortRef, 'Ap 22');

    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.tasks = [];
    raw.reminders = [];
    raw.saw = [];
    raw.mealsConfig.enabled = false;
    raw.booksConfig.enabled = false;
    raw.peopleConfig.enabled = false;

    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 2. Automatyczne przypomnienie na Matrycy (bez duplikatów)
    assert.strictEqual(ctx.App.processDueReminders('09:00'), true);
    const bTasks = ctx.Store.state.tasks.filter(t => t.isBibleTask);
    assert.strictEqual(bTasks.length, 1);
    assert.ok(bTasks[0].title.includes('Mateusza 1'));
    ctx.App.processDueReminders('12:00');
    assert.strictEqual(ctx.Store.state.tasks.filter(t => t.isBibleTask).length, 1, 'Nie może być duplikatu zadania Biblii');

    // 3. Renderowanie karty na Matrycy i zakładki Biblia
    const cardHtml = ctx.App.renderBibleCardWidget(bTasks[0].id);
    assert.ok(cardHtml.includes('Mt 1') && cardHtml.includes('0% NT (0/260)') && cardHtml.includes('biblia.deon.pl'));

    ctx.App.renderBible();
    const viewHtml = ctx._elements.get('bibleModuleRoot').innerHTML;
    assert.ok(viewHtml.includes('Nowy Testament') && viewHtml.includes('0%') && viewHtml.includes('0/260'));
    assert.ok(viewHtml.includes('biblia.deon.pl') && viewHtml.includes('Przypomnienie na Matrycy WŁ.'));

    // 4. Przejście do kolejnego fragmentu odhacza zadanie i pamięta wyłącznie poprzedni (Mt 1 -> Mt 2)
    const progAfter = ctx.App.nextBiblePassage(bTasks[0].id);
    assert.strictEqual(progAfter.prevIndex, 0);
    assert.strictEqual(progAfter.currentIndex, 1);
    assert.strictEqual(progAfter.completedCount, 1);
    assert.strictEqual(progAfter.pct, 0.4);
    assert.strictEqual(ctx.Store.state.tasks.some(t => t.isBibleTask), false);

    // 5. Store.merge zachowuje postęp i nie przywraca odklikanego zadania z drugiego urządzenia
    const phoneRaw = ctx.Seed.build();
    delete phoneRaw._isSeedOnly;
    phoneRaw.tasks = [{ id: bTasks[0].id, title: '✝️ Biblia: Ewangelia wg św. Mateusza 1', isBibleTask: true, bibleDate: today, scheduledDate: today, createdAt: 1 }];
    const merged = ctx.Store.merge(ctx.Store.state, ctx.Store.normalizeState(phoneRaw));
    assert.strictEqual(merged.bibleConfig.currentIndex, 1);
    assert.strictEqual(merged.bibleConfig.prevIndex, 0);
    assert.strictEqual(merged.tasks.some(t => t.isBibleTask), false, 'Odklikane zadanie Biblii nie może wrócić na telefonie');

    // 6. Koniec Nowego Testamentu: 100% (260/260)
    ctx.Store.state.bibleConfig.currentIndex = 259;
    ctx.Store.state.bibleConfig.completedCount = 259;
    const finProg = ctx.App.nextBiblePassage(null);
    assert.strictEqual(finProg.completedCount, 260);
    assert.strictEqual(finProg.pct, 100);
    assert.strictEqual(finProg.isFinished, true);

    passed++;
    console.log(`  ✅ ${bibleName}`);
  } catch (err) {
    failed++;
    failures.push({ name: bibleName, err });
    console.error(`  ❌ ${bibleName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 43. Regresja przejścia roku 2026 -> 2027: aktywne zadania z obu lat muszą być widoczne w renderMatrix (v24.6)
  const rolloverYearName = 'Przejście roku 2026→2027: renderMatrix pokazuje aktywne zadania z 2026 i 2027 oraz getSavedYears zawiera bieżący rok';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.year = 2026;
    raw.tasks = [
      { id: 't_2026', title: 'Zaległe zadanie 2026', roleId: 'r1', q: 1, scheduledDate: '2026-12-30', year: 2026, createdAt: 10 },
      { id: 't_2027', title: 'Nowe zadanie 2027 ze Spotlight', roleId: 'r1', q: 2, scheduledDate: '2027-01-01', year: 2027, createdAt: 20 }
    ];
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    ctx.App.renderMatrix();
    const gridHtml = ctx._elements.get('matrixGrid').innerHTML;
    assert.ok(gridHtml.includes('Zaległe zadanie 2026'), 'Zaległe zadanie z 2026 musi być widoczne');
    assert.ok(gridHtml.includes('Nowe zadanie 2027 ze Spotlight'), 'Nowe zadanie z 2027 musi być widoczne mimo Store.state.year === 2026');

    const savedYears = ctx.Store.getSavedYears(ctx.Store.state);
    assert.ok(savedYears.includes(new Date().getFullYear()), 'getSavedYears powinno zawsze zawierać bieżący rok kalendarzowy');

    // Symulacja Nowego Roku 2028-01-01 (v24.7)
    ctx.Store.state.year = 2027;
    ctx.Store.state.tasks.push({ id: 't_2028', title: 'Nowe zadanie 2028', roleId: 'r1', q: 1, scheduledDate: '2028-01-01', year: 2028, createdAt: 30 });
    const rolled = ctx.App.ensureCurrentYearRollover(new Date(2028, 0, 1, 10, 0));
    assert.strictEqual(rolled, true, '1 stycznia 2028 aplikacja powinna automatycznie przełączyć się na 2028');
    assert.strictEqual(ctx.Store.state.year, 2028);
    assert.strictEqual(ctx.App.calYear, 2028);

    // Ręczny powrót użytkownika do 2027 nie może zostać cofnięty przez kolejne wywołanie ensureCurrentYearRollover
    ctx.App.setYear(2027);
    assert.strictEqual(ctx.Store.state.year, 2027);
    assert.strictEqual(ctx.App.ensureCurrentYearRollover(new Date(2028, 0, 1, 12, 0)), false);
    assert.strictEqual(ctx.Store.state.year, 2027);

    // Archiwizacja zadania w dniu 2028-01-01 zapisuje je pod rzeczywistym rokiem 2028 (nawet gdy przeglądany jest 2027)
    ctx.App.doneTask('t_2028', new Date(2028, 0, 1, 14, 0));
    assert.strictEqual(ctx.Store.state.archive[0].year, 2028, 'Zadanie ukończone w 2028 musi trafić do archiwum 2028');

    // renderMatrix dalej pokazuje aktywne zadania z różnych lat jednocześnie
    ctx.Store.state.tasks.push({ id: 't_2028_b', title: 'Kolejne zadanie 2028', roleId: 'r2', q: 2, scheduledDate: '2028-01-02', year: 2028, createdAt: 40 });
    ctx.App.renderMatrix();
    const html28 = ctx._elements.get('matrixGrid').innerHTML;
    assert.ok(html28.includes('Nowe zadanie 2027 ze Spotlight') && html28.includes('Kolejne zadanie 2028'));

    passed++;
    console.log(`  ✅ ${rolloverYearName}`);
  } catch (err) {
    failed++;
    failures.push({ name: rolloverYearName, err });
    console.error(`  ❌ ${rolloverYearName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 44. Przełącznik lat w zakładce Cele (v24.9)
  const goalsYearSwitcherName = 'Przełącznik lat w zakładce Cele: zbiera lata z celów i pozwala wrócić do 2026';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.year = 2027;
    raw.tasks = [];
    raw.archive = [];
    raw.goalsArchive = [];
    raw.reminders = [];
    raw.workEvents = [];
    raw.saw = [];
    raw.mealPlan = {};
    raw.journalEntries = [];
    raw.quarterlyGoals = [
      { id: 'g_2026', title: 'Cel z 2026 roku', roleId: 'r1', year: 2026, status: 'active', subtasks: [], createdAt: 100, deadline: '2027-03-01' }
    ];
    raw.weeklyRocks = [
      { id: 'wr_2025', title: 'Kamień z 2025 roku', roleId: 'r2', year: 2025, weekStart: '2025-12-22', subtasks: [] }
    ];
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 1. getSavedYears obejmuje lata z quarterlyGoals i weeklyRocks (nawet bez zadań/archiwum)
    const savedYears = ctx.Store.getSavedYears(ctx.Store.state);
    assert.ok(savedYears.includes(2026), 'getSavedYears musi zawierać 2026 z quarterlyGoals');
    assert.ok(savedYears.includes(2025), 'getSavedYears musi zawierać 2025 z weeklyRocks');
    assert.ok(savedYears.includes(new Date().getFullYear()), 'getSavedYears musi zawierać bieżący rok');

    // 2. renderYearSelect renderuje przyciski lat w #goalsYearSwitcher i zaznacza aktywny rok
    ctx.App.renderYearSelect();
    const switcherHtml2027 = ctx._elements.get('goalsYearSwitcher').innerHTML;
    assert.ok(switcherHtml2027.includes('onclick="App.setYear(2026)"'), 'Switcher musi zawierać przycisk powrotu do 2026');
    assert.ok(switcherHtml2027.includes('onclick="App.setYear(2027)"'), 'Switcher musi zawierać przycisk dla 2027');
    assert.ok(/goals-year-btn active"[^>]*>2027<\/button>/.test(switcherHtml2027), 'Rok 2027 powinien być aktywny');

    // 3. Kliknięcie App.setYear(2026) przełącza stan i renderuje cele z 2026 w #goalsTableContainer
    ctx.App.setYear(2026);
    assert.strictEqual(ctx.Store.state.year, 2026, 'Store.state.year powinien przełączyć się na 2026');
    const switcherHtml2026 = ctx._elements.get('goalsYearSwitcher').innerHTML;
    assert.ok(/goals-year-btn active"[^>]*>2026<\/button>/.test(switcherHtml2026), 'Rok 2026 powinien być aktywny po przełączeniu');
    ctx.App.renderGoals();
    const goalsHtml = ctx._elements.get('goalsTableContainer').innerHTML;
    assert.ok(goalsHtml.includes('Cel z 2026 roku'), 'Po przełączeniu na 2026 widok Celów musi wyświetlić cel z 2026 roku');

    passed++;
    console.log(`  ✅ ${goalsYearSwitcherName}`);
  } catch (err) {
    failed++;
    failures.push({ name: goalsYearSwitcherName, err });
    console.error(`  ❌ ${goalsYearSwitcherName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 45. Kategorie dań w bazie dań (Śniadanie, Obiad, Kolacja, Przekąski) (v25.0)
  const dishCatsName = 'Kategorie dań (Śniadanie, Obiad, Kolacja, Przekąski): normalizacja, zapis, filtrowanie i Store.merge';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.dishes = [
      { id: 'd_inf', name: 'Owsianka bananowa', ingredients: 'płatki owsiane\nbanan', createdAt: 10 },
      { id: 'd_def', name: 'Kurczak z ryżem', ingredients: 'kurczak\nryż', createdAt: 20 }
    ];
    raw.mealPlan = {
      dow_0: {
        breakfast: { title: 'Owsianka bananowa', ingredients: 'płatki owsiane\nbanan', dishId: 'd_inf' }
      }
    };
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 1. normalizeState wnioskuje kategorię z mealPlan, a bez wpisu daje domyślnie 'lunch'
    assert.strictEqual(ctx.Store.state.dishes.find(d => d.id === 'd_inf').category, 'breakfast');
    assert.strictEqual(ctx.Store.state.dishes.find(d => d.id === 'd_def').category, 'lunch');

    // 2. Dodanie nowego posiłku przez setMealSlotData zapisuje kategorię zgodną ze slotem
    ctx.App.setMealSlotData('dow_1', 'breakfast', 'Jajecznica', '3 jajka\nmasło', true, '');
    const scrambled = ctx.Store.state.dishes.find(d => d.name === 'Jajecznica');
    assert.ok(scrambled, 'Nowe danie ze slotu powinno zapisać się w bazie');
    assert.strictEqual(scrambled.category, 'breakfast');

    // 3. saveDish zapisuje wybraną kategorię 'snack' i Store.merge ją zachowuje
    ctx.App.saveDish(null, {
      name: { value: 'Jogurt z owocami' },
      category: { value: 'snack' },
      ingredients: { value: 'jogurt grecki\njagody' }
    });
    const snackDish = ctx.Store.state.dishes.find(d => d.name === 'Jogurt z owocami');
    assert.ok(snackDish && snackDish.category === 'snack', 'saveDish powinien zapisać kategorię snack');

    const remoteCopy = JSON.parse(JSON.stringify(ctx.Store.state));
    const localOld = JSON.parse(JSON.stringify(ctx.Store.state));
    localOld.dishes = localOld.dishes.filter(d => d.id !== snackDish.id);
    const merged = ctx.Store.merge(localOld, remoteCopy);
    assert.strictEqual(merged.dishes.find(d => d.name === 'Jogurt z owocami')?.category, 'snack', 'Store.merge powinien zachować kategorię dania');

    // 4. renderMeals pokazuje wszystkie 4 przyciski kategorii i filtruje listę dań po klikniętej kategorii
    ctx.App.setDishesCategory('breakfast');
    const htmlBreakfast = ctx._elements.get('mealsModuleRoot').innerHTML;
    assert.ok(htmlBreakfast.includes('Śniadanie'), 'Brak przycisku Śniadanie');
    assert.ok(htmlBreakfast.includes('Obiad'), 'Brak przycisku Obiad');
    assert.ok(htmlBreakfast.includes('Kolacja'), 'Brak przycisku Kolacja');
    assert.ok(htmlBreakfast.includes('Przekąski'), 'Brak przycisku Przekąski');
    assert.ok(htmlBreakfast.includes('Owsianka bananowa') && htmlBreakfast.includes('Jajecznica'));
    assert.ok(!htmlBreakfast.includes('dish-lib-card">\n                <div>\n                  <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">\n                    <div style="font-weight:800; font-size:0.86rem;">🍳 Jogurt z owocami'));

    ctx.App.setDishesCategory('snack');
    const htmlSnack = ctx._elements.get('mealsModuleRoot').innerHTML;
    const libSnackSection = htmlSnack.split('Moja baza dań')[1] || '';
    assert.ok(libSnackSection.includes('Jogurt z owocami'), 'W kategorii Przekąski powinno być Jogurt z owocami');
    assert.ok(!libSnackSection.includes('Owsianka bananowa'), 'W kategorii Przekąski nie powinno być śniadań');
    assert.ok(!libSnackSection.includes('Kurczak z ryżem'), 'W kategorii Przekąski nie powinno być obiadów');

    ctx.App.setDishesCategory('dinner');
    const htmlDinner = ctx._elements.get('mealsModuleRoot').innerHTML;
    const libDinnerSection = htmlDinner.split('Moja baza dań')[1] || '';
    assert.ok(libDinnerSection.includes('Brak zapisanych dań w kategorii „Kolacja”'), 'Pusta kategoria powinna pokazać komunikat');

    passed++;
    console.log(`  ✅ ${dishCatsName}`);
  } catch (err) {
    failed++;
    failures.push({ name: dishCatsName, err });
    console.error(`  ❌ ${dishCatsName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  // 46. Pola ilości i jednostki dla składników dań oraz sumowanie paczek (v25.1)
  const ingQtyUnitsName = 'Ilość i jednostka składników: Kabanosy 0,5 paczki × 4 dni = 2 paczki Kabanosy + pola w modalu';
  try {
    const ctx = createSandbox();
    const raw = ctx.Seed.build();
    delete raw._isSeedOnly;
    raw.dishes = [];
    raw.mealPlan = {};
    ctx.Store.state = ctx.Store.normalizeState(raw);
    ctx.Store.rebaseline();

    // 1. Parsowanie jednostek polskich (na końcu i na początku)
    const pTrail = ctx.App.parseIngredientToken('Kabanosy 0,5 paczki');
    const pLead = ctx.App.parseIngredientToken('0,5 paczki Kabanosy');
    assert.strictEqual(pTrail.qty, 0.5);
    assert.strictEqual(pTrail.unit, 'paczka');
    assert.strictEqual(pTrail.normName, 'kabanosy');
    assert.strictEqual(pLead.qty, 0.5);
    assert.strictEqual(pLead.unit, 'paczka');
    assert.strictEqual(pLead.normName, 'kabanosy');

    // 2. Sumowanie przez 4 dni -> 2 paczki Kabanosy, przez 10 dni -> 5 paczek Kabanosy
    const agg4 = ctx.App.aggregateIngredients([
      { rawIngredients: 'Kabanosy 0,5 paczki' },
      { rawIngredients: '0,5 paczki Kabanosy' },
      { rawIngredients: '0,5 paczki Kabanosy' },
      { rawIngredients: 'Kabanosy 0,5 paczki' }
    ]);
    assert.strictEqual(agg4.length, 1);
    assert.strictEqual(agg4[0].qty, 2);
    assert.strictEqual(agg4[0].label, '2 paczki Kabanosy');

    const tenDays = Array.from({ length: 10 }, () => ({ rawIngredients: '0,5 paczki Kabanosy' }));
    const agg10 = ctx.App.aggregateIngredients(tenDays);
    assert.strictEqual(agg10[0].qty, 5);
    assert.strictEqual(agg10[0].label, '5 paczek Kabanosy');

    // 3. Dodanie składnika przez pola ilość + jednostka + nazwa w modalu dania
    ctx.App.openDishModal(null);
    const modalHtml = ctx._elements.get('modalRoot').innerHTML;
    assert.ok(modalHtml.includes('id="modalIngQtyInput"') && modalHtml.includes('id="modalIngUnitInput"'), 'Modal musi mieć pola ilości i jednostki');

    ctx.document.getElementById('modalIngQtyInput').value = '0,5';
    ctx.document.getElementById('modalIngUnitInput').value = 'paczka';
    ctx.document.getElementById('modalIngAddInput').value = 'Kabanosy';
    ctx.App.addModalIngredientFromInput();
    assert.deepStrictEqual([...ctx.App.modalIngredients], ['0,5 paczki Kabanosy']);

    // 4. Edycja ilości w wierszu (0,5 -> 1) aktualizuje odmianę jednostki
    ctx.App.updateModalIngredientPart(0, 'qty', '1');
    assert.deepStrictEqual([...ctx.App.modalIngredients], ['1 paczka Kabanosy']);

    // 5. Lista zakupów z 4 dni w mealPlan poprawnie wylicza 2 paczki Kabanosy
    ctx.Store.state.mealsConfig.shoppingDays = [2, 5]; // Środa i Sobota (Sob..Wt = 4 dni)
    ctx.Store.state.mealsConfig.windowMode = 'from_today';
    ['dow_5', 'dow_6', 'dow_0', 'dow_1'].forEach(dk => {
      ctx.App.setMealSlotData(dk, 'breakfast', 'Jajko + kiełbaska', '0,5 paczki Kabanosy', true);
    });
    // 2027-01-02 to sobota (dow 5), następne zakupy we środę 2027-01-06 -> okno 4 dni (sob, nd, pn, wt)
    const shop = ctx.App.getShoppingListForDate('2027-01-02');
    assert.strictEqual(shop.days.length, 4);
    const cab = shop.items.find(it => it.name.toLowerCase() === 'kabanosy');
    assert.ok(cab && cab.qty === 2 && cab.label === '2 paczki Kabanosy', 'Lista zakupów na 4 dni powinna wyliczyć 2 paczki Kabanosy');

    passed++;
    console.log(`  ✅ ${ingQtyUnitsName}`);
  } catch (err) {
    failed++;
    failures.push({ name: ingQtyUnitsName, err });
    console.error(`  ❌ ${ingQtyUnitsName}`);
    console.error(`     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }

  console.log(`\nWynik: ${passed}/${passed + failed} testów przeszło pomyślnie.\n`);
  if (failed > 0) {
    process.exit(1);
  }
})();
