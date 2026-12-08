# LabAuto

Darba automašīnu braucienu un degvielas uzskaite latviešu valodā. Šī versija darbojas lokāli ar izdomātiem demonstrācijas datiem.

## Palaist VS Code

1. Atver repozitorija mapi VS Code. Nepieciešams Node.js 22 vai jaunāks.
2. VS Code PowerShell terminālī palaid `npm.cmd run dev`. Citā terminālī vari lietot `npm run dev`. Papildu pakotnes nav jāinstalē.
3. Atver [http://127.0.0.1:8888](http://127.0.0.1:8888) un ievadi demo PIN `1234`.

Izvēlies **Furgons · AA-1024** un laukā **Šoferis, vārds un uzvārds** ieraksti **Demo šoferis**. Mērķu un maršrutu ieteikumi ietver viņa braucienus ar citiem auto. Lai pārbaudītu degvielas ievadi, ieslēdz uzpildi un nospied **Ielādēt čeka parauga datus**. Visus trīs laukus var labot. Pievienotais foto tiek priekšskatīts pārlūkā. Čeka parauga poga aizpilda iepriekš sagatavotas vērtības.

## Demo tabula un manuāli labojumi

Pirmajā palaišanas reizē serveris izveido `.local-data/sheets.json`. Tās `vehicles` kolekcijā katra auto `rows` satur rindas pēc to fiziskā numura. Galvene atbilst 3. rindai, un ievades rindas sākas ar 4. rindu. Šādi lokāli var izmēģināt Google Sheets turpmāko izkārtojumu.

| Aile | Ievades dati |
| --- | --- |
| B | Datums |
| C | Šoferis |
| D | Brauciena mērķis |
| E | Brauciena maršruts |
| F | Beigu odometrs |
| G | Pildītā degviela litros |
| H | Summa bez PVN eiro |
| I | Dokumenta vai čeka numurs |

Ja uzpildes nav, G–I ir tukšas. Saglabāšana papildina tikai B–I ievades šūnas. Demo failā A un J–N formulu paraugi paliek savās vietās. Saskarne aprēķina nobraukumu no odometra rādījumiem, savukārt demo serveris neizpilda izklājlapas formulas.

Lai pārbaudītu manuālu izmaiņu, atver `.local-data/sheets.json` VS Code, izlabo `F` furgona pēdējā brauciena rindā un saglabā failu. Pārlūkā nospied atsvaidzināšanas pogu pie **Pēdējie braucieni**. Parādīsies koriģētais odometrs. Rindu nosaka no apakšējā ieraksta ar aizpildītu B vai F aili. Ja dati mainās starp ielādi un saglabāšanu, forma patur ievadi un lūdz pārskatīt jaunāko rādījumu. Negatīvam nobraukumam vai lēcienam virs 1 000 km nepieciešams apstiprinājums.

VS Code terminālī `npm.cmd test` palaiž lokālās API pārbaudes. Citu demo portu, PIN vai datu mapi var iestatīt ar `PORT`, `LABAUTO_PIN` un `LABAUTO_DATA_DIR` vides mainīgajiem.

Netlify publicē `public` mapi un `netlify/functions` servera funkcijas saskaņā ar `netlify.toml`. Netlify funkcijas izmanto `APP_PIN`, `SESSION_SECRET`, `GOOGLE_SHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL` un `GOOGLE_PRIVATE_KEY`. Pēc vides mainīgo maiņas jāizveido jauns deploy. `GEMINI_API_KEY` tiks izmantota čeka attēla nolasīšanas funkcijā, kad tā tiks ieslēgta.
