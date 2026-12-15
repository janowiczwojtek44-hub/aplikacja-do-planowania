# Planer ucznia

Minimalistyczna aplikacja mobilna (PWA) do planowania czasu ucznia: plan dnia, kalendarz miesiąca, sprawdziany z planem nauki i nawyki. Działa w całości w przeglądarce, bez serwera i bez kroku budowania. Plan nauki układa lokalny algorytm, więc działa też bez internetu. AI (OpenRouter) jest opcjonalne.

## Pliki

| Plik | Co robi |
|---|---|
| `index.html` | Interfejs: HTML, CSS i JS w jednym pliku, z warstwą `storage` (jedyne miejsce, które dotyka localStorage) i integracją z OpenRouter |
| `planner.js` | Czysta logika bez DOM: powtarzalność, wolne okna, planer, walidacja sesji, nawyki, eksport .ics, prompt i parsowanie odpowiedzi AI |
| `manifest.json`, `sw.js` | Instalacja na ekranie głównym i działanie offline |
| `icon.svg`, `icon-*.png` | Ikona aplikacji (PNG dla iOS i Androida) |
| `test/planner.test.js` | Testy `node --test` |

## Uruchomienie lokalne

```bash
python3 -m http.server 8080     # albo: npx serve .
# otwórz http://localhost:8080
```

Service worker działa tylko przez `http(s)://`. Po otwarciu pliku z dysku (`file://`) aplikacja zadziała, ale bez trybu offline.

Testy (Node 18+):

```bash
node --test        # lub: npm test
```

## Publikacja na GitHub Pages

1. Utwórz nowe repozytorium na GitHubie, np. `planer`.
2. Wrzuć do niego wszystkie pliki z tego katalogu (na stronie: **Add file → Upload files**, albo przez git):
   ```bash
   git init && git add . && git commit -m "Planer ucznia"
   git branch -M main
   git remote add origin https://github.com/TWOJ-LOGIN/planer.git
   git push -u origin main
   ```
3. W repozytorium wejdź w **Settings → Pages**. W sekcji **Build and deployment** wybierz **Source: Deploy from a branch**, gałąź `main` i folder `/ (root)`, potem **Save**.
4. Po minucie lub dwóch aplikacja będzie pod adresem `https://TWOJ-LOGIN.github.io/planer/`.
5. Na telefonie otwórz ten adres i dodaj stronę do ekranu głównego (Safari: **Udostępnij → Do ekranu początkowego**; Chrome: **⋮ → Zainstaluj aplikację**).

Po zmianie plików podbij `VERSION` w `sw.js` (np. `planer-v2`). Wtedy telefony na pewno pobiorą nową wersję zamiast tej z pamięci podręcznej.

## Klucz OpenRouter (opcjonalnie)

1. Załóż konto na [openrouter.ai](https://openrouter.ai) i wejdź na [openrouter.ai/keys](https://openrouter.ai/keys).
2. Kliknij **Create Key** i utwórz **nowy, osobny klucz tylko dla tej aplikacji** (np. o nazwie „Planer ucznia”). Nie używaj klucza z innej apki (np. „Kalorie”). Wtedy w razie problemu usuniesz tylko ten jeden klucz, a zużycie każdej aplikacji widać osobno. Ustaw w nim **Credit limit** (np. 0–1 USD). Skopiuj klucz (zaczyna się od `sk-or-v1-…`).
3. W aplikacji otwórz **Ustawienia** (ikona suwaków u góry) → **AI · OpenRouter**, wklej klucz i naciśnij **Zapisz**. Potem **Testuj połączenie**.

Klucz zostaje tylko w localStorage tej przeglądarki. Jest wysyłany wyłącznie do `openrouter.ai` w nagłówku `Authorization`. Nie jest logowany i nie trafia do kopii zapasowej JSON. Przycisk **Usuń klucz** kasuje go z urządzenia. Uwaga: każdy, kto ma dostęp do tej przeglądarki, może odczytać localStorage. Nie używaj klucza z dużym saldem i ustaw limit wydatków na stronie kluczy.

Aplikacja nigdy nie czyta klucza z innych aplikacji: zapisuje go pod własną nazwą (`planer.openrouterKey`) i zaczyna bez klucza. Uwaga na GitHub Pages: wszystkie repozytoria jednego konta działają pod tym samym adresem `TWOJ-LOGIN.github.io`, a localStorage jest wspólny dla całego adresu. Inna Twoja apka z tego samego konta technicznie mogłaby więc odczytać ten klucz (i odwrotnie). Dlatego osobny klucz z niskim limitem to dobre zabezpieczenie. Pełną izolację da tylko osobna domena (np. własna domena albo inne konto GitHub).

Darmowe modele mają dzienne limity (zwykle około 50 zapytań dziennie przy koncie bez doładowania). Aplikacja liczy dzisiejsze zapytania lokalnie i pokazuje je jako „AI: 7/50 dziś”.

## Model

Pole **Model** w ustawieniach ma wartość domyślną `nvidia/nemotron-3.5-super-vl:free`. Darmowe modele (z końcówką `:free`) często się zmieniają albo znikają. Jeśli test połączenia pokaże „Nie znaleziono modelu”:

- wybierz inny darmowy model z [openrouter.ai/models](https://openrouter.ai/models) (filtr *Free*) i wklej jego identyfikator, np. `vendor/nazwa-modelu:free`,
- albo wpisz `openrouter/free`. Wtedy OpenRouter sam dobierze dostępny darmowy model.

Jak aplikacja rozmawia z modelem:

- `temperature: 0.2`, `max_tokens: 4000`, `reasoning: { effort: "none", exclude: true }` (wyłącza „rozumowanie”, jeśli model na to pozwala),
- `response_format: { type: "json_schema", json_schema: { name, strict: true, schema } }`. Jeśli model zwróci błąd 400, zapytanie jest powtarzane raz bez schematu i bez `reasoning`, a JSON wymusza wtedy sam prompt,
- odpowiedź jest parsowana tolerancyjnie: usuwane są ogrodzenia `` ``` `` i bloki `<think>`, brany jest pierwszy obiekt JSON,
- każda sesja od AI jest sprawdzana lokalnie: musi mieścić się w wolnym oknie, nie nakładać się z innymi, wypadać przed sprawdzianem, trwać 20–120 min i mieścić się w limicie dziennym. Niepoprawne sesje są odrzucane. Jeśli nie zostanie żadna poprawna albo AI zwróci błąd (401, 402, 429, brak sieci…), zostaje plan z algorytmu i czytelny komunikat.

## Wygląd

Domyślnie aplikacja działa w **trybie ciemnym**. W **Ustawienia → Wygląd** można wybrać tryb jasny albo „Jak system” (zgodnie z ustawieniem telefonu). Wybór jest zapisywany razem z danymi i trafia do kopii zapasowej.

## Kopia zapasowa

Dane są tylko w localStorage tej przeglądarki. **Wyczyszczenie danych przeglądarki (albo usunięcie aplikacji z ekranu głównego na iPhonie) kasuje wszystko.**

- **Ustawienia → Dane → Eksportuj kopię (JSON)** pobiera plik `planer-kopia-RRRR-MM-DD.json`. Trzymaj go np. na Dysku Google albo w iCloud. W ustawieniach widać, kiedy była ostatnia kopia.
- **Importuj kopię** wczytuje taki plik i zastępuje obecne dane (z opcją „Cofnij”).
- **Eksportuj do kalendarza (.ics)** tworzy plik do otwarcia w Kalendarzu Google, Apple lub Outlooku (z powtarzaniem i wyjątkami). To eksport jednorazowy, bez synchronizacji.

## Jak działa planer

1. **Wolne okna** liczone są od teraz do dnia przed ostatnim sprawdzianem (maks. 30 dni), w oknie nauki z ustawień (domyślnie dni szkolne 15:30–21:30, weekend 9:00–21:00). Odejmowane są wydarzenia z godziną, nawyki, sprawdziany z godziną oraz zrobione i ręczne sesje nauki, z buforem 10 min z każdej strony. Okna krótsze niż 30 min są pomijane. Wydarzenie całodniowe z opcją „Zajęty cały dzień” blokuje cały dzień.
2. **Potrzebny czas** = czas bazowy ze sprawdzianu (podpowiedź z trudności 1–5: 1,5 / 2,5 / 3,5 / 5 / 6,5 h) × współczynnik przedmiotu `1 + 0,12·(trudność−3) + 0,06·(ważność−3)`. Od tego odejmowane są zrobione i ręcznie dodane sesje.
3. **Rozkład**: najpierw każdy sprawdzian i kartkówka dostaje krótką powtórkę (30 min, w ciasny dzień nawet 20 min) dzień przed terminem, żeby żaden test nie został bez nauki. Dopiero potem reszta czasu idzie w sesjach do 50 min rozłożonych równomiernie. Obowiązuje maks. 2 sesje dziennie na sprawdzian, limit 180 min dziennie i przerwy 10 min.
4. **Ważność**: w obu krokach ważniejsze przedmioty wybierają okna pierwsze. Przy tej samej ważności sprawdzian ma pierwszeństwo przed kartkówką, a przy równych terminach ważniejszy dostaje wcześniejsze i dłuższe okna. Gdy czasu brakuje, przycinane są sesje mniej ważnych. Podgląd pokazuje, ile brakuje i dlaczego (np. „przed terminem masz łącznie tylko 1 h wolnego czasu”). Zakładka Nauka pokazuje przy każdym teście, ile nauki brakuje w planie.
4a. **Wyciśnij więcej czasu**: przełącznik w podglądzie planu na ciasne dni. Usuwa bufory wokół zajęć, przyjmuje okna już od 20 min, wydłuża okno nauki o godzinę (najpóźniej do 23:30) i podnosi limit dzienny o godzinę. Działa tylko na ten jeden plan i nie zmienia ustawień.
4b. **AI + algorytm**: sesje od AI, które przejdą sprawdzenie, zostają. Algorytm dokłada naukę w wolnych miejscach, których AI nie wykorzystało, więc plan z AI nigdy nie obejmie mniej niż to, co zmieściłoby się w wolnym czasie.
5. **Dodaj do kalendarza** zastępuje wcześniejsze niezrobione sesje automatyczne (od dziś). Zrobione i ręczne sesje zostają. Każdą sesję można potem przesunąć (±30 min, następny dzień, dowolna data i godzina), edytować i odhaczyć.

## Rozszerzenie: Librus i inne dzienniki

Integracji z dziennikiem nie ma. Jest za to punkt rozszerzenia:

- `integrations.fetchExternalExams()` w `index.html` zwraca listę `[{ externalId, title, subjectName, date: 'RRRR-MM-DD', kind: 'exam'|'quiz', topics }]` (teraz pustą),
- `Planner.mergeExternalExams(state, lista)` dodaje nowe sprawdziany, aktualizuje istniejące (po `externalId`) i tworzy brakujące przedmioty.
