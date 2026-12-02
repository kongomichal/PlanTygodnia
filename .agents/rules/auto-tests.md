---
trigger: always_on
---

# Obowiązkowe automatyczne testy po każdej zmianie

- Po KAŻDEJ zmianie w kodzie (przed commitem i wysłaniem na GitHub) ZAWSZE uruchom `node tests/run-tests.js`.
- Jeśli dodajesz nową funkcję lub naprawiasz błąd — dopisz lub zaktualizuj odpowiadający test w `tests/run-tests.js`, aby ten błąd nigdy nie wrócił.
- Repozytorium ma aktywny git hook `.githooks/pre-commit` (`core.hooksPath = .githooks`), który automatycznie uruchamia `node tests/run-tests.js` przy każdym `git commit` i blokuje commit w razie błędu. NIGDY nie pomijaj hooka (`--no-verify` jest zabronione).
- Jeśli jakikolwiek test nie przechodzi — najpierw napraw problem i ponów `node tests/run-tests.js` aż do 100% zielonych testów.
- Na końcu odpowiedzi podaj wynik testów (np. `🧪 Testy automatyczne: 10/10 OK`) razem z potwierdzeniem wysłania na GitHub.

