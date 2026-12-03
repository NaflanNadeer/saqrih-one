# Legal sources used by the calculators

The owner provided these files on 2026-11-29. The calculator rules in `packages/calculations` were checked against them (M7.2). Under Labour Law Art. 9, **the Arabic text prevails** over any translation.

| File | What it is | Used for |
| --- | --- | --- |
| `Law No (14) of the Year 2004 – Qatar Labor Law.pdf` | English translation of Labour Law No. 14 of 2004 **as originally issued** (preamble of Emir Hamad bin Khalifa Al-Thani). Unofficial layout; no publisher shown. It does **not** include the 2020 amendments. | Art. 1 (definitions: basic wage, continuous service), 3 (exclusions), 8 (year = 365 days, month = 30 days), 54 (gratuity), 56 (retirement schemes), 61 (dismissal without gratuity), 72 (leave pay and gratuity on basic wage), 73–76 (hours, overtime, rest day), 78–81 (holidays, annual leave, payment in lieu). |
| `decree law arabic.pdf` | **Decree-Law No. 18 of 2020**, amending Arts. 39, 43, 49, 115 bis(1), 144, 145 and 145 bis. Arabic (authoritative). Issued at the Amiri Diwan 30/8/2020 (11/1/1442 AH). In force from the day after publication in the Official Gazette (Art. 3). | Art. 39 (probation: employer gives at least one month's notice; worker moving to another employer gives at least one month; worker leaving the country gives the agreed notice of at most two months) and Art. 49 (after probation: one month's notice in the first and second years of work, two months after the second year; failing to give notice costs **the basic wage** for the notice period or its remainder). |
| `Law No. (17) of 2020.pdf` | **Law No. 17 of 2020** determining the national minimum wage for workers and domestic workers. Unofficial English translation. Issued 30 August 2020; in force the day after Gazette publication (Art. 8). Added 2026-11-29. | Minimum wage (M7.3): Art. 1 (workers and domestic workers), Art. 2 (yearly review), Art. 3 (lower agreements invalid), Art. 4 (top-up for wages that aren't fixed). |
| `Ministerial Decision No. 25 of 2020.pdf` | **Ministerial Decision No. 25 of 2020** setting the minimum wage. Unofficial English translation. In force six months after Gazette publication (Art. 5); the publication date is not in the text. Added 2026-11-29. | Minimum wage (M7.3): Art. 1 (basic wage, food, accommodation; regular hours), Art. 2 (QAR 1,000 a month; QAR 500 accommodation and QAR 300 food when not provided). |
| `labour law arabic.pdf` | **Labour Law No. 3 of 1962**, the old law **repealed** by Law No. 14 of 2004. Scanned Arabic. | **Not used.** It is not the current law. |

## Known problems with these texts
- **The English translation has errors.** Art. 73 reads "eighty four hours per week", where the 2004 law sets 48 (8 hours a day × 6 days). The calculators only use "eight hours per day" from Art. 73.
- **No Arabic text of Law No. 14 of 2004.** The articles used from it rely on the English translation.
- **The minimum-wage texts are unofficial English translations.** Their in-force date depends on the Gazette publication date, which they don't state. The tool refuses dates before 27 February 2021 (six months after the earliest possible publication) and warns for early 2021. The amount is reviewed yearly (Law Art. 2), and later decisions were not checked.
- **Other amendments not checked.** Apart from Decree-Law No. 18 of 2020, amendments to Law No. 14 of 2004 have not been checked against these articles.

## Still wanted
1. The **Arabic** text of Labour Law No. 14 of 2004, as amended (Al Meezan or the Ministry of Labour).
2. Any minimum-wage decision after No. 25 of 2020, if the amounts have been revised.
3. Optional: Law No. 15 of 2017 (domestic workers).
