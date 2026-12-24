# LocalFinKit — Zero-Cloud SEPA XML (ISO 20022) & Factur-X / ZUGFeRD Validator

Zero-dependency JavaScript CLI & library to **validate SEPA `pain.001` / `pain.008` XML bank batches** and **extract + inspect Factur-X 1.07 / ZUGFeRD 2.3 `PDF/A-3` hybrid invoices** 100% locally (zero cloud upload, GDPR-safe).

**Live Client-Side Web Validators & Offline Enterprise Suite:**
- Francais : https://localfinkit.marco-segretario2705.workers.dev/
- English : https://localfinkit.marco-segretario2705.workers.dev/en
- Deutsch : https://localfinkit.marco-segretario2705.workers.dev/de

## Quick CLI Usage

```bash
node validate-cli.js samples/01_FR_B2B_Standard_TVA20.pdf
node validate-cli.js samples/22_FR_Autoliquidation_BTP_AE.pdf
```

## What It Checks Locally
- **SEPA ISO 20022 (`pain.001.001.03/.09` & `pain.008.001.02/.08`)**: Modulo-97 IBAN verification across 36 SEPA countries, exact integer-cent `<CtrlSum>` vs `<InstdAmt>` check, `<NbOfTxs>`, BIC format, Mandate RUM (`MD01`), and bank rejection codes (`AC01`, `AM09`, `AM18`, `FF01`, `RC01`).
- **Factur-X / ZUGFeRD (`EN 16931` & `BR-FR`)**: Binary PDF/A-3 stream extraction (`factur-x.xml`), PDF/A-3 XMP & `/AF` dictionary check, and Schematron arithmetic rules (`BR-CO-10` to `BR-CO-17`, `CII-SR-44`, `BR-AE`, `BR-IC`, `BR-G`).

## Need Unlimited Excel -> SEPA Offline App, All 45 Certified PDF/A-3 Golden Files, or 1-Click Factur-X -> SEPA Batch Payment?
- **[SEPA Vault Offline Pro — 29 EUR (Perpetual License, Zero Subscription)](https://localfinkit.marco-segretario2705.workers.dev/buy?pack=pack1)**: Unlimited `.xlsx`/`.csv` to `pain.001` & `pain.008` air-gapped desktop browser app (`CSP connect-src 'none'`).
- **[Factur-X / ZUGFeRD 45 Certified Golden Files Kit — 35 EUR](https://localfinkit.marco-segretario2705.workers.dev/buy?pack=pack2)**: 45 certified binary PDF/A-3b + XML test fixtures covering reverse charge, credit notes (381), deposits (386), deducted prepayments, multi-VAT, and rounding edge cases.
- **[LocalFinKit Enterprise Suite + Unified Treasury Desk — 49 EUR](https://localfinkit.marco-segretario2705.workers.dev/buy?pack=pack3)**: Drop 1 to 500 supplier Factur-X / ZUGFeRD PDFs + payroll & direct debit spreadsheets in a single drop to generate ready-to-sign bank `pain.001` & `pain.008` SEPA XML batches.
