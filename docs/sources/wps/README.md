# Qatar Wages Protection System (WPS) sources

Used by the WPS file builder (M11.1, ADR-021). Production WPS exports stay disabled until a bank has accepted a test file. The originals are unmodified.

## Documents

| File | Source organisation / applies to | Version | Published | Retrieved | Original URL | SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `enNewWPSUserManualapril2021.pdf` | QNB. Title: "New WPS file Format, QCB Circular 2020/7 - WPS" | **V1 (newer)** | April 2021, from the file name | 2026-12-04, placed here by the owner | Not recorded. Probably QNB's `enWPSSIFNew` or `enWPSUserManual` link; not confirmed | `3f9024bb5244da7342a2c9c4b00f4a006cda716ed03de15b2d3eb8c16b3279c9` |
| `enWPSUserManualOld.pdf` | QNB. Title: "WPS User Manual" | **V0 (older)**: no SIF Version field | Not stated | 2026-12-04, placed here by the owner | Not recorded; not confirmed | `08257a656f57be58ba99f6134cfae5dff87badebd389de59d5b3734db3ae2a83` |
| `cbq-wps-sif-file-format.pdf` | Commercial Bank | V1 fields (has SIF Version and the allowance fields) | Not stated | 2026-12-04, downloaded | https://www.cbq.com.qa/-/media/project/cbq/cbqwebsite/documents/wps-file-format.pdf | `c3035c9e9917e7d94d580e99a6a56a3a49e9228d6dec5270dee0fa7248de6f43` |
| `cbq-wps-corporate-internet-banking-guide.pdf` | Commercial Bank | Guide to its SIF generator | Not stated | 2026-12-04, downloaded | https://www.cbq.com.qa/-/media/project/cbq/cbqwebsite/documents/cib-wps-guide.pdf | `a95240b0a93debdde269d269016fe10218581c16003e709f68c9fd58c8a5dafa` |
| `cbq-wps-cib-registration.pdf` | Commercial Bank | Blank registration form | Not stated | 2026-12-04, downloaded | https://www.cbq.qa/-/media/project/cbq/cbqwebsite/documents/wps--cib--registration.pdf | `301f0776bbc73d070115ba79378656bf669020d2140dd08e67208fa84af85c65` |
| `cbq-wps-web-page.html` | Commercial Bank | Web page (links to the files above) | Not stated | 2026-12-04, downloaded | https://www.cbq.com.qa/en/corporate/domestic-banking/cash-management-and-solutions/wages-protection-system | `819d7d8586ae0d6b347515019acc84efcab7560ffbb14d7d1cf4ac8ebee01d8a` |
| `hsbc-qatar-wps-v1-file-changes.html` | HSBC Qatar | Changes from V0 to V1 only, not a full specification | April 2021, from the URL | 2026-12-04, downloaded | https://connect-content.us.hsbc.com/hsbc_pcm/onetime/2021/April/21_qa_wps_pymt_files.html | `4fdb080a8e144775a9634c635de60ff315d3e562531643545336c71c51bf5774` |

**Verification status of all of them:** text read; not checked against the current Qatar Central Bank or Ministry of Labour rules, and not tested with any bank.

## Could not be downloaded
QNB's site answered 403 (automated access refused) on 2026-12-04 for all four links. The block was not worked around. Opening them in a normal browser may work.
- https://www.qnb.com/sites/qnb/qnbqatar/document/en/enWPSSIFNew
- https://qnb.com/sites/qnb/qnbqatar/document/en/enWPSUserManual
- https://www.qnb.com.qa/wps
- https://www.qnb.com/sites/qnb/qnbqatar/page/en/ensiffilegenerator.html

## Known limitations and differences
- **The specifications may be out of date.** The newest is from April 2021. It says the old format still works until QCB announces an end date; that date is not in these files.
- **SIF Version values differ.** HSBC says the two digits `01` and mandatory. QNB and Commercial Bank say optional, with examples such as `1`. An empty or `0` value means the old rules.
- **Deduction reason codes:** HSBC lists 01, 02, 03, 04 and 99. Code 99 also needs a note.
- **Bank short names and rejection rules** must be confirmed per bank. Do not assume every bank validates alike.
- Commercial Bank's PDF has damaged table text when extracted. Read the PDF itself when implementing.
