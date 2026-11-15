# PEPÍNO WORK

Česká aplikace pro evidenci jednorázových prací a vyplacených odměn. Mobilní i desktopové rozhraní, zaměstnanecké profily, účet majitele, oddělené Kč/EUR/věcné odměny, měsíční statistiky a CSV export.

## Vývoj

Node.js 20+, `npm ci`, `npm run build`, `SERVE_DIST=1 npm start`. Server poslouchá na `0.0.0.0:${PORT:-5173}`. Po změně zdrojů znovu spusťte build. `npm test` ověřuje výpočty a validace.

## Produkce

Frontend je statický build `dist` na Renderu. Build command: `npm ci && npm run build`, publish directory: `dist`. Přihlášení a data zajišťuje Supabase. Klient obsahuje pouze veřejný publishable klíč; service-role klíč žije výhradně v prostředí Supabase Edge Function.

Schéma je v `supabase/schema/initial.sql`. Nasazená migrace `pepino_initial_schema` vytváří tabulky profiles/payments s RLS. Druhá migrace zpřísňuje kontrolu částky. Toto schéma se nemá spouštět znovu v již inicializované databázi.

`pepino-admin` ručně ověřuje JWT pomocí Auth getUser a poté načítá roli z databáze. Funkce dovoluje pouze majiteli vytvářet a upravovat zaměstnance. Bootstrap majitele vyžaduje náhodný, časově omezený, jednorázový token; spotřebovaný token nelze použít znovu. Veřejné registrace nevytvářejí profil ani oprávnění. Hesla se nepíší do tohoto repozitáře.

Zaměstnanec má v databázi přístup pouze ke svému profilu a výplatám, bez možnosti úprav. Majitel spravuje výplaty i profily. Přihlašovací jméno se mapuje na interní technický identifikátor ve formátu `username@pepino-work.invalid`; neslouží pro e-mailovou komunikaci. Změna hesla vyžaduje současné heslo. Automatická e-mailová obnova není aktivní.

Výplaty jsou záznamy již vyplacených odměn; aplikace neposílá bankovní platby. Směna přes půlnoc se počítá do následujícího dne; datum záznamu je zvolené pracovní datum. Hodiny jsou součet uvedených časových intervalů bez automatického odečtu přestávek. Výkonnost znamená aktivitu (směny/hodiny), nikoli hodnocení kvality. Měny se nikdy automaticky nesčítají.

Ikona je připravená z fotografie dodané zadavatelem. Manifest umožňuje otevření z plochy; aplikace vyžaduje online připojení a necachuje osobní data pro offline použití.
