# Realme GT · Brave · měření offline s Qwen3

Pro verzi [d6974622](https://github.com/jakcmencz/sentinel-ir-pwa/commit/d6974622f3010dd0e7be216096aeb348122d4eec) po sloučení #129. Měříš celý telefon. Tento návod zatím neobsahuje skutečné výsledky z telefonu.

## 1. Ověř senzory

V Termuxu potřebuješ Node.js, curl, sha256sum, doprovodnou aplikaci Termux:API a balíček `termux-api`. Skript pouze čte stav baterie a zapisuje měření ve složce Termuxu. Nic nikam neposílá. Nepotřebuje root ani ADB. Při prvním stažení nech internet zapnutý. Potom odpoj nabíječku.

```sh
mkdir -p ~/sentinel-d6974622 && cd ~/sentinel-d6974622 &&
curl -fLsS 'https://raw.githubusercontent.com/jakcmencz/sentinel-ir-pwa/25f16dfad405083c8e33902cc7e775e4f3c76a7c/scripts/phone-battery.mjs' -o phone-battery.mjs &&
echo '0f285f95be224ab72403f77eca7dcccac79b8bf68db0c4bc1231590886171201  phone-battery.mjs' | sha256sum -c - &&
node phone-battery.mjs check
```

Pokud kontrola selže, měření nezačínej. Ověř samostatně `termux-battery-status`. Potřebuješ dostupnou teplotu baterie ve °C, stav GOOD, UNPLUGGED a DISCHARGING a dostatečnou rezervu nad 25 %.

## 2. Začni krátkou přípravou a klidovým měřením

V [PWA](https://jakcmencz.github.io/sentinel-ir-pwa/) ověř osm znaků verze. Připrav offline úložiště, volitelný modul a správný soubor Qwen3. Použij stejný neškodný report s alespoň jedním nálezem. Můžeš v editoru analyzovat text `async function readExample(){ return fetch("/example.json"); }` jako JavaScript. Příklad pouze analyzuj. Zkopíruj offline prompt a vlož jej do modulu lokální AI. Předem ověř, že Qwen3 vrátí přijatý výsledek. Potom model uvolni, nech telefon vychladnout a začni od čisté relace.

Vypni nabíjení, zapni režim letadlo, vypni Wi-Fi a ověř offline obnovení. Zapiš verzi Brave, zařízení, okolní podmínky, jas a obnovovací frekvenci. Zachovej stejné podmínky, srovnatelnou počáteční teplotu a nabití. Volbu Battery saver v PWA pro toto srovnání nech vypnutou. Měř jen jednu fázi najednou, zůstaň u telefonu a měj připravenou obrazovku lokálního modelu v popředí hned po spuštění příkazu.

```sh
cd ~/sentinel-d6974622 && node phone-battery.mjs idle d6974622
```

Každá fáze trvá 20 minut. Po dvacáté minutě se vrať do Termuxu a potvrď skutečné počty. Senzory se čtou jednou za minutu, celkem 21×. Pro načasování můžeš použít druhé hodiny. Při neobvyklém zahřátí, varování nebo potížích ihned zastav zátěž přímo v PWA. Skript ji nedokáže zastavit. Při přerušení, odmítnutí výsledku, zhasnutí displeje, připojení nabíječky či změně podmínek stiskni místo potvrzení jen Enter a vyřaď záznam. Nic nedoháněj.

## Srovnání při stejné práci

Mezi fázemi nech telefon vychladnout. V obou aktivních fázích spusť nové hodnocení v minutách 1, 3, 5, 7, 9, 11, 13, 15, 17 a 19. Vždy počkej na přijatý výsledek, pouhé zobrazení předchozího výsledku se nepočítá. Poslední výsledek musí být hotový do 20. minuty.

| Fáze | Co dělat | Platné počty hodnocení a načtení |
| --- | --- | --- |
| idle | Nech stejnou stránku s připraveným reportem otevřenou bez načteného modelu. | 0 a 0 |
| cold | V každém termínu začni načtením správného GGUF, spusť čerstvé hodnocení a uvolni model. | 10 a 10 |
| warm | Načti model jednou na začátku měření. V první minutě spusť první hodnocení, v dalších termínech použij Run again. Uvolni až po měření. | 10 a 1 |

Pro aktivní fázi změň v příkazu jen `idle` na `cold` nebo `warm`. Zápis počtů je ruční, například `10 1` po deseti úspěšných hodnoceních s jediným načtením. Skript nečte obsah prohlížeče. Fáze warm zahrnuje první načtení. Rozdíl mezi fázemi zahrnuje i ověřování souboru, uvolňování modelu a interakce s rozhraním.

## Vyhodnocení

Pro každou fázi nasbírej alespoň tři platná okna, klidně v různých dnech. Střídej pořadí, například první den idle, cold, warm, druhý den warm, idle, cold a třetí den cold, warm, idle. V měřicí složce nech jen platné soubory pro stejné zařízení, verzi a nastavení. Neplatné přesuň jinam.

```sh
node phone-battery.mjs summary battery-*.jsonl
node phone-battery.mjs compare battery-*.jsonl
```

Pro vyhodnocení stačí sdílet obě tabulky bez soukromých dat a popis podmínek. Zkontroluj hlavně počáteční hodnoty, medián poklesu v procentních bodech, rozdíl proti klidu, nárůst teploty baterie a nejvyšší teplotu. Změny pod rozlišením ukazatele mohou vypadat jako nula. Nejde o watty, teplotu procesoru ani záruku bezpečné teploty. Skript odmítá smíchané verze, chybějící vzorky, opakované relace a neodpovídající počty. Srovnatelnost jasu, teploty okolí, zapnuté obrazovky, režimu letadlo a práce kontroluje obsluha.
