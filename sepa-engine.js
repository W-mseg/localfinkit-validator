/**
 * LocalFinKit - Deterministic SEPA ISO 20022 Engine
 * Supports:
 *  - Credit Transfers: pain.001.001.03 & pain.001.001.09
 *  - Direct Debits:    pain.008.001.02 & pain.008.001.08
 *  - Strict Mod-97 IBAN verification across all 36 SEPA countries/territories
 *  - Exact integer-cent arithmetic (zero floating-point rounding drift)
 *  - EPC Latin character set sanitization & 2026 Hybrid/Structured Postal Addresses
 *  - Deep SEPA XML Inspector & Bank Rejection Risk Analyzer
 *
 * Universal zero-dependency JS module (Browser, Offline HTML App, Cloudflare Worker, Node.js).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SepaEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Official IBAN lengths for all 36 SEPA scheme countries + Crown dependencies/territories
  const SEPA_IBAN_LENGTHS = {
    AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22,
    DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27,
    HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20,
    LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24,
    SE: 24, SI: 19, SK: 24, SM: 27, VA: 22
  };

  const BIC_REGEX = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;

  // EPC allowed character set: a-z A-Z 0-9 / - ? : ( ) . , ' + and space
  const TRANSLITERATION_MAP = {
    "À": "A", "Á": "A", "Â": "A", "Ã": "A", "Ä": "Ae", "Å": "A", "Æ": "AE",
    "Ç": "C", "È": "E", "É": "E", "Ê": "E", "Ë": "E", "Ì": "I", "Í": "I",
    "Î": "I", "Ï": "I", "Ð": "D", "Ñ": "N", "Ò": "O", "Ó": "O", "Ô": "O",
    "Õ": "O", "Ö": "Oe", "Ø": "O", "Ù": "U", "Ú": "U", "Û": "U", "Ü": "Ue",
    "Ý": "Y", "ß": "ss", "à": "a", "á": "a", "â": "a", "ã": "a", "ä": "ae",
    "å": "a", "æ": "ae", "ç": "c", "è": "e", "é": "e", "ê": "e", "ë": "e",
    "ì": "i", "í": "i", "î": "i", "ï": "i", "ð": "d", "ñ": "n", "ò": "o",
    "ó": "o", "ô": "o", "õ": "o", "ö": "oe", "ø": "o", "ù": "u", "ú": "u",
    "û": "u", "ü": "ue", "ý": "y", "ÿ": "y", "Œ": "OE", "œ": "oe",
    "Š": "S", "š": "s", "Ž": "Z", "ž": "z", "Ł": "L", "ł": "l",
    "Ć": "C", "ć": "c", "Č": "C", "č": "c", "Đ": "DJ", "đ": "dj",
    "&": "+", "@": " at ", "_": "-", "€": "EUR", "$": "USD", "°": "o",
    "«": "'", "»": "'", "“": "'", "”": "'", "’": "'", "`": "'", ";": ","
  };

  const EPC_SAFE_REGEX = /^[a-zA-Z0-9\/\-?:().,'+ ]*$/;

  function sanitizeSepaText(input, maxLength = 70) {
    if (input === null || input === undefined) return "";
    let str = String(input);
    let out = "";
    for (const ch of str) {
      if (Object.prototype.hasOwnProperty.call(TRANSLITERATION_MAP, ch)) {
        out += TRANSLITERATION_MAP[ch];
      } else if (/[a-zA-Z0-9\/\-?:().,'+ ]/.test(ch)) {
        out += ch;
      } else {
        out += " ";
      }
    }
    out = out.replace(/\s+/g, " ").trim();
    // EPC forbids leading/trailing slash or double slash in IDs/references
    if (out.startsWith("/")) out = out.replace(/^\/+/, "");
    if (out.endsWith("/")) out = out.replace(/\/+$/, "");
    out = out.replace(/\/\/+/g, "/");
    return maxLength > 0 ? out.slice(0, maxLength).trim() : out;
  }

  function sanitizeSepaId(input, maxLength = 35) {
    const cleaned = sanitizeSepaText(input, maxLength).replace(/[^a-zA-Z0-9\-./]/g, "-");
    return cleaned.slice(0, maxLength) || "NOTPROVIDED";
  }

  function escapeXml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function normalizeIban(raw) {
    return String(raw ?? "").replace(/[\s\-]/g, "").toUpperCase();
  }

  function validateIban(rawIban) {
    const iban = normalizeIban(rawIban);
    if (!iban) {
      return { valid: false, iban: "", code: "AC01", reason: "Empty IBAN" };
    }
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) {
      return { valid: false, iban, code: "AC01", reason: "Invalid IBAN format or illegal characters" };
    }
    const country = iban.slice(0, 2);
    const expectedLength = SEPA_IBAN_LENGTHS[country];
    if (!expectedLength) {
      return { valid: false, iban, country, code: "AC01", reason: `Country '${country}' is not in the SEPA zone` };
    }
    if (iban.length !== expectedLength) {
      return {
        valid: false,
        iban,
        country,
        code: "AC01",
        reason: `IBAN length for ${country} must be ${expectedLength} characters (got ${iban.length})`
      };
    }

    // Rearrange first 4 chars to the end & compute Modulo 97 with chunked integer math
    const rearranged = iban.slice(4) + iban.slice(0, 4);
    let numeric = "";
    for (let i = 0; i < rearranged.length; i++) {
      const code = rearranged.charCodeAt(i);
      if (code >= 65 && code <= 90) {
        numeric += String(code - 55); // A=10 .. Z=35
      } else {
        numeric += rearranged[i];
      }
    }

    let remainder = 0;
    for (let i = 0; i < numeric.length; i += 7) {
      const chunk = String(remainder) + numeric.slice(i, i + 7);
      remainder = parseInt(chunk, 10) % 97;
    }

    if (remainder !== 1) {
      return {
        valid: false,
        iban,
        country,
        code: "AC01",
        reason: `Invalid IBAN Modulo-97 checksum (remainder=${remainder}, expected 1)`
      };
    }

    return {
      valid: true,
      iban,
      formatted: iban.replace(/(.{4})/g, "$1 ").trim(),
      country
    };
  }

  function validateBic(rawBic) {
    const bic = String(rawBic ?? "").replace(/\s+/g, "").toUpperCase();
    if (!bic) return { valid: true, bic: "", optional: true };
    if (!BIC_REGEX.test(bic)) {
      return { valid: false, bic, code: "RC01", reason: "Invalid BIC/SWIFT format (must be 8 or 11 alphanumeric chars)" };
    }
    return { valid: true, bic };
  }

  /**
   * Parses European ("1 250,50 €", "1.250,50") and US/ISO ("1,250.50", "1250.50") amounts
   * into exact integer cents without floating-point errors.
   */
  function parseAmountToCents(raw) {
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) {
        return { valid: false, cents: 0, code: "AM09", reason: "Amount must be strictly positive" };
      }
      const fixed = raw.toFixed(2);
      return parseAmountToCents(fixed);
    }

    let s = String(raw ?? "")
      .replace(/[€$£\s\u00A0\u202F]/g, "")
      .replace(/EUR/gi, "")
      .trim();

    if (!s) {
      return { valid: false, cents: 0, code: "AM09", reason: "Missing amount" };
    }

    const lastComma = s.lastIndexOf(",");
    const lastDot = s.lastIndexOf(".");
    if (lastComma > lastDot) {
      // European format: 1.234,56 -> 1234.56
      s = s.replace(/\./g, "").replace(",", ".");
    } else if (lastDot > lastComma && lastComma !== -1) {
      // Anglo format: 1,234.56 -> 1234.56
      s = s.replace(/,/g, "");
    } else if (lastComma !== -1 && lastDot === -1) {
      s = s.replace(",", ".");
    }

    if (!/^\d+(\.\d{1,2})?$/.test(s)) {
      return {
        valid: false,
        cents: 0,
        code: "AM09",
        reason: `Invalid monetary amount '${raw}' (max 2 decimal places, strictly positive)`
      };
    }

    const parts = s.split(".");
    const euros = parseInt(parts[0], 10);
    const decStr = (parts[1] || "").padEnd(2, "0");
    const dec = parseInt(decStr, 10);
    const cents = euros * 100 + dec;

    if (!Number.isSafeInteger(cents) || cents <= 0) {
      return { valid: false, cents: 0, code: "AM09", reason: "Amount must be > 0.00 EUR" };
    }

    return { valid: true, cents, formatted: formatCents(cents) };
  }

  function formatCents(cents) {
    const abs = Math.abs(Math.trunc(cents));
    const euros = Math.floor(abs / 100);
    const rem = String(abs % 100).padStart(2, "0");
    return `${cents < 0 ? "-" : ""}${euros}.${rem}`;
  }

  function validateIsoDate(dateStr) {
    const s = String(dateStr ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      // Try DD/MM/YYYY or DD.MM.YYYY conversion
      const m = s.match(/^(\d{2})[\/.](\d{2})[\/.](\d{4})$/);
      if (m) {
        return validateIsoDate(`${m[3]}-${m[2]}-${m[1]}`);
      }
      return { valid: false, date: s, code: "DT01", reason: `Invalid date '${s}' (expected YYYY-MM-DD or DD/MM/YYYY)` };
    }
    const [y, mo, d] = s.split("-").map(Number);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
      return { valid: false, date: s, code: "DT01", reason: `Non-existent calendar date '${s}'` };
    }
    return { valid: true, date: s };
  }

  function buildPostalAddressXml(party, indent, schemaVersion) {
    const country = String(party.country || "").trim().toUpperCase();
    const town = sanitizeSepaText(party.town || party.city || "", 35);
    const street = sanitizeSepaText(party.street || "", 70);
    const buildingNumber = sanitizeSepaText(party.buildingNumber || "", 16);
    const postCode = sanitizeSepaText(party.postCode || party.postalCode || "", 16);
    const addressLine = sanitizeSepaText(party.addressLine || "", 70);

    if (!country && !town && !street && !addressLine) return "";

    const lines = [`${indent}<PstlAdr>`];
    const isModern = schemaVersion.endsWith(".09") || schemaVersion.endsWith(".08");

    if (street) lines.push(`${indent}  <StrtNm>${escapeXml(street)}</StrtNm>`);
    if (buildingNumber) lines.push(`${indent}  <BldgNb>${escapeXml(buildingNumber)}</BldgNb>`);
    if (postCode) lines.push(`${indent}  <PstCd>${escapeXml(postCode)}</PstCd>`);
    if (town) lines.push(`${indent}  <TwnNm>${escapeXml(town)}</TwnNm>`);
    if (country && /^[A-Z]{2}$/.test(country)) {
      lines.push(`${indent}  <Ctry>${escapeXml(country)}</Ctry>`);
    }
    // Hybrid or unstructured fallback
    if (addressLine && (!street || !isModern)) {
      lines.push(`${indent}  <AdrLine>${escapeXml(addressLine)}</AdrLine>`);
    }
    lines.push(`${indent}</PstlAdr>`);
    return lines.length > 2 ? lines.join("\n") : "";
  }

  /**
   * Generates a strict ISO 20022 SEPA Credit Transfer (pain.001.001.03 or pain.001.001.09)
   */
  function generateCreditTransferXml(config) {
    const version = config.version === "pain.001.001.09" ? "pain.001.001.09" : "pain.001.001.03";
    const errors = [];
    const warnings = [];

    const debtorName = sanitizeSepaText(config.debtor?.name, 70);
    if (!debtorName) errors.push({ row: 0, code: "FF01", message: "Missing Debtor (emitter company) name" });

    const debtorIbanCheck = validateIban(config.debtor?.iban);
    if (!debtorIbanCheck.valid) {
      errors.push({ row: 0, code: debtorIbanCheck.code, message: `Debtor IBAN invalid: ${debtorIbanCheck.reason}` });
    }

    const debtorBicCheck = validateBic(config.debtor?.bic);
    if (!debtorBicCheck.valid) {
      errors.push({ row: 0, code: debtorBicCheck.code, message: `Debtor BIC invalid: ${debtorBicCheck.reason}` });
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    const execDateCheck = validateIsoDate(config.executionDate || todayIso);
    if (!execDateCheck.valid) {
      errors.push({ row: 0, code: execDateCheck.code, message: `Execution date: ${execDateCheck.reason}` });
    }

    const txsInput = Array.isArray(config.transactions) ? config.transactions : [];
    if (txsInput.length === 0) {
      errors.push({ row: 0, code: "AM18", message: "At least 1 transaction is required" });
    }

    let totalCents = 0;
    const preparedTxs = [];

    txsInput.forEach((tx, idx) => {
      const rowNum = idx + 1;
      const rawName = String(tx.name ?? "").trim();
      const cleanName = sanitizeSepaText(rawName, 70);
      if (!cleanName) {
        errors.push({ row: rowNum, code: "FF01", message: `Row ${rowNum}: Missing beneficiary name` });
      } else if (cleanName !== rawName && !EPC_SAFE_REGEX.test(rawName)) {
        warnings.push({
          row: rowNum,
          code: "CHAR_CLEANED",
          message: `Row ${rowNum}: Sanitized special characters in '${rawName}' -> '${cleanName}'`
        });
      }

      const ibanRes = validateIban(tx.iban);
      if (!ibanRes.valid) {
        errors.push({ row: rowNum, code: ibanRes.code, message: `Row ${rowNum} (${cleanName || "?"}): ${ibanRes.reason}` });
      }

      const bicRes = validateBic(tx.bic);
      if (!bicRes.valid) {
        errors.push({ row: rowNum, code: bicRes.code, message: `Row ${rowNum}: ${bicRes.reason}` });
      }

      const amtRes = parseAmountToCents(tx.amount);
      if (!amtRes.valid) {
        errors.push({ row: rowNum, code: amtRes.code, message: `Row ${rowNum}: ${amtRes.reason}` });
      } else {
        totalCents += amtRes.cents;
      }

      const rawRemittance = String(tx.remittance || tx.reference || tx.motif || "Transfer").trim();
      const cleanRemittance = sanitizeSepaText(rawRemittance, 140) || "Transfer";
      const endToEndId = sanitizeSepaId(tx.endToEndId || `E2E-${rowNum}-${Date.now().toString(36).toUpperCase()}`, 35);

      preparedTxs.push({
        name: cleanName,
        iban: ibanRes.iban,
        bic: bicRes.bic,
        cents: amtRes.cents,
        amountFormatted: amtRes.formatted,
        remittance: cleanRemittance,
        endToEndId,
        country: tx.country || ibanRes.country || "",
        town: tx.town || tx.city || "",
        street: tx.street || "",
        postCode: tx.postCode || "",
        addressLine: tx.addressLine || ""
      });
    });

    if (errors.length > 0) {
      return { ok: false, errors, warnings };
    }

    const nowIso = (config.createdAt || new Date().toISOString()).replace(/\.\d{3}Z$/, "Z").slice(0, 19);
    const msgId = sanitizeSepaId(config.messageId || `MSG-${nowIso.replace(/\D/g, "").slice(0, 14)}`, 35);
    const pmtInfId = sanitizeSepaId(config.paymentInfoId || `PMT-${nowIso.replace(/\D/g, "").slice(0, 14)}`, 35);
    const ctrlSum = formatCents(totalCents);
    const nbOfTxs = preparedTxs.length;
    const batchBooking = config.batchBooking !== false ? "true" : "false";
    const instant = Boolean(config.instant);
    const ns = `urn:iso:std:iso:20022:tech:xsd:${version}`;

    const debtorAddr = buildPostalAddressXml(
      { ...config.debtor, country: config.debtor?.country || debtorIbanCheck.country },
      "        ",
      version
    );

    let debtorAgentXml;
    if (debtorBicCheck.bic) {
      const bicTag = version === "pain.001.001.09" ? "BICFI" : "BIC";
      debtorAgentXml = [
        "      <DbtrAgt>",
        "        <FinInstnId>",
        `          <${bicTag}>${escapeXml(debtorBicCheck.bic)}</${bicTag}>`,
        "        </FinInstnId>",
        "      </DbtrAgt>"
      ].join("\n");
    } else {
      debtorAgentXml = [
        "      <DbtrAgt>",
        "        <FinInstnId>",
        "          <Othr>",
        "            <Id>NOTPROVIDED</Id>",
        "          </Othr>",
        "        </FinInstnId>",
        "      </DbtrAgt>"
      ].join("\n");
    }

    const execDateXml =
      version === "pain.001.001.09"
        ? `      <ReqdExctnDt>\n        <Dt>${execDateCheck.date}</Dt>\n      </ReqdExctnDt>`
        : `      <ReqdExctnDt>${execDateCheck.date}</ReqdExctnDt>`;

    const localInstXml = instant
      ? "\n        <LclInstrm>\n          <Cd>INST</Cd>\n        </LclInstrm>"
      : "";

    const txBlocks = preparedTxs.map((tx) => {
      const lines = [
        "      <CdtTrfTxInf>",
        "        <PmtId>",
        `          <EndToEndId>${escapeXml(tx.endToEndId)}</EndToEndId>`,
        "        </PmtId>",
        "        <Amt>",
        `          <InstdAmt Ccy="EUR">${tx.amountFormatted}</InstdAmt>`,
        "        </Amt>"
      ];
      if (tx.bic) {
        const bicTag = version === "pain.001.001.09" ? "BICFI" : "BIC";
        lines.push(
          "        <CdtrAgt>",
          "          <FinInstnId>",
          `            <${bicTag}>${escapeXml(tx.bic)}</${bicTag}>`,
          "          </FinInstnId>",
          "        </CdtrAgt>"
        );
      }
      lines.push("        <Cdtr>", `          <Nm>${escapeXml(tx.name)}</Nm>`);
      const cdtrAddr = buildPostalAddressXml(tx, "          ", version);
      if (cdtrAddr) lines.push(cdtrAddr);
      lines.push(
        "        </Cdtr>",
        "        <CdtrAcct>",
        "          <Id>",
        `            <IBAN>${escapeXml(tx.iban)}</IBAN>`,
        "          </Id>",
        "        </CdtrAcct>",
        "        <RmtInf>",
        `          <Ustrd>${escapeXml(tx.remittance)}</Ustrd>`,
        "        </RmtInf>",
        "      </CdtTrfTxInf>"
      );
      return lines.join("\n");
    });

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<Document xmlns="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
      "  <CstmrCdtTrfInitn>",
      "    <GrpHdr>",
      `      <MsgId>${escapeXml(msgId)}</MsgId>`,
      `      <CreDtTm>${nowIso}</CreDtTm>`,
      `      <NbOfTxs>${nbOfTxs}</NbOfTxs>`,
      `      <CtrlSum>${ctrlSum}</CtrlSum>`,
      "      <InitgPty>",
      `        <Nm>${escapeXml(debtorName)}</Nm>`,
      "      </InitgPty>",
      "    </GrpHdr>",
      "    <PmtInf>",
      `      <PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>`,
      "      <PmtMtd>TRF</PmtMtd>",
      `      <BtchBookg>${batchBooking}</BtchBookg>`,
      `      <NbOfTxs>${nbOfTxs}</NbOfTxs>`,
      `      <CtrlSum>${ctrlSum}</CtrlSum>`,
      "      <PmtTpInf>",
      "        <SvcLvl>",
      version === "pain.001.001.09" ? "          <Cd>SEPA</Cd>" : "          <Cd>SEPA</Cd>",
      `        </SvcLvl>${localInstXml}`,
      "      </PmtTpInf>",
      execDateXml,
      "      <Dbtr>",
      `        <Nm>${escapeXml(debtorName)}</Nm>`,
      ...(debtorAddr ? [debtorAddr] : []),
      "      </Dbtr>",
      "      <DbtrAcct>",
      "        <Id>",
      `          <IBAN>${escapeXml(debtorIbanCheck.iban)}</IBAN>`,
      "        </Id>",
      "      </DbtrAcct>",
      debtorAgentXml,
      "      <ChrgBr>SLEV</ChrgBr>",
      ...txBlocks,
      "    </PmtInf>",
      "  </CstmrCdtTrfInitn>",
      "</Document>"
    ].join("\n");

    return {
      ok: true,
      type: "pain.001",
      version,
      messageId: msgId,
      nbOfTxs,
      totalCents,
      ctrlSum,
      warnings,
      xml
    };
  }

  /**
   * Generates a strict ISO 20022 SEPA Direct Debit (pain.008.001.02 or pain.008.001.08)
   */
  function generateDirectDebitXml(config) {
    const version = config.version === "pain.008.001.08" ? "pain.008.001.08" : "pain.008.001.02";
    const errors = [];
    const warnings = [];

    const creditorName = sanitizeSepaText(config.creditor?.name, 70);
    if (!creditorName) errors.push({ row: 0, code: "FF01", message: "Missing Creditor (collector company) name" });

    const creditorIbanCheck = validateIban(config.creditor?.iban);
    if (!creditorIbanCheck.valid) {
      errors.push({ row: 0, code: creditorIbanCheck.code, message: `Creditor IBAN invalid: ${creditorIbanCheck.reason}` });
    }

    const creditorBicCheck = validateBic(config.creditor?.bic);
    if (!creditorBicCheck.valid) {
      errors.push({ row: 0, code: creditorBicCheck.code, message: `Creditor BIC invalid: ${creditorBicCheck.reason}` });
    }

    const ics = sanitizeSepaId(config.creditor?.ics || config.creditor?.creditorId || "", 35).toUpperCase();
    if (!ics || ics === "NOTPROVIDED" || ics.length < 8) {
      errors.push({
        row: 0,
        code: "MD01",
        message: "Missing or invalid SEPA Creditor Identifier (ICS / Gläubiger-ID, e.g. FR72ZZZ123456)"
      });
    }

    const todayIso = new Date().toISOString().slice(0, 10);
    const collDateCheck = validateIsoDate(config.collectionDate || todayIso);
    if (!collDateCheck.valid) {
      errors.push({ row: 0, code: collDateCheck.code, message: `Collection date: ${collDateCheck.reason}` });
    }

    const scheme = config.scheme === "B2B" ? "B2B" : "CORE";
    const defaultSeqType = ["FRST", "RCUR", "OOFF", "FNAL"].includes(config.sequenceType)
      ? config.sequenceType
      : "RCUR";

    const txsInput = Array.isArray(config.transactions) ? config.transactions : [];
    if (txsInput.length === 0) {
      errors.push({ row: 0, code: "AM18", message: "At least 1 direct debit transaction is required" });
    }

    let totalCents = 0;
    const groupsBySeq = {};

    txsInput.forEach((tx, idx) => {
      const rowNum = idx + 1;
      const cleanName = sanitizeSepaText(tx.name, 70);
      if (!cleanName) errors.push({ row: rowNum, code: "FF01", message: `Row ${rowNum}: Missing debtor name` });

      const ibanRes = validateIban(tx.iban);
      if (!ibanRes.valid) errors.push({ row: rowNum, code: ibanRes.code, message: `Row ${rowNum}: ${ibanRes.reason}` });

      const bicRes = validateBic(tx.bic);
      if (!bicRes.valid) errors.push({ row: rowNum, code: bicRes.code, message: `Row ${rowNum}: ${bicRes.reason}` });

      const amtRes = parseAmountToCents(tx.amount);
      if (!amtRes.valid) {
        errors.push({ row: rowNum, code: amtRes.code, message: `Row ${rowNum}: ${amtRes.reason}` });
      } else {
        totalCents += amtRes.cents;
      }

      const mandateId = sanitizeSepaId(tx.mandateId || "", 35);
      if (!tx.mandateId || mandateId === "NOTPROVIDED") {
        errors.push({ row: rowNum, code: "MD01", message: `Row ${rowNum}: Missing SEPA Mandate Reference (RUM)` });
      }

      const sigDateRes = validateIsoDate(tx.mandateDate || tx.signatureDate || "");
      if (!sigDateRes.valid) {
        errors.push({
          row: rowNum,
          code: "MD01",
          message: `Row ${rowNum}: Invalid Mandate Signature Date (${sigDateRes.reason})`
        });
      }

      const seq = ["FRST", "RCUR", "OOFF", "FNAL"].includes(String(tx.sequenceType || "").toUpperCase())
        ? String(tx.sequenceType).toUpperCase()
        : defaultSeqType;

      if (!groupsBySeq[seq]) groupsBySeq[seq] = [];
      groupsBySeq[seq].push({
        name: cleanName,
        iban: ibanRes.iban,
        bic: bicRes.bic,
        cents: amtRes.cents,
        amountFormatted: amtRes.formatted,
        mandateId,
        mandateDate: sigDateRes.date,
        remittance: sanitizeSepaText(tx.remittance || tx.reference || "Direct Debit", 140) || "Direct Debit",
        endToEndId: sanitizeSepaId(tx.endToEndId || `DD-${rowNum}-${Date.now().toString(36).toUpperCase()}`, 35)
      });
    });

    if (errors.length > 0) {
      return { ok: false, errors, warnings };
    }

    const nowIso = (config.createdAt || new Date().toISOString()).replace(/\.\d{3}Z$/, "Z").slice(0, 19);
    const msgId = sanitizeSepaId(config.messageId || `DDMSG-${nowIso.replace(/\D/g, "").slice(0, 13)}`, 35);
    const ctrlSum = formatCents(totalCents);
    const nbOfTxs = txsInput.length;
    const ns = `urn:iso:std:iso:20022:tech:xsd:${version}`;
    const bicTag = version === "pain.008.001.08" ? "BICFI" : "BIC";

    let creditorAgentXml;
    if (creditorBicCheck.bic) {
      creditorAgentXml = [
        "      <CdtrAgt>",
        "        <FinInstnId>",
        `          <${bicTag}>${escapeXml(creditorBicCheck.bic)}</${bicTag}>`,
        "        </FinInstnId>",
        "      </CdtrAgt>"
      ].join("\n");
    } else {
      creditorAgentXml = [
        "      <CdtrAgt>",
        "        <FinInstnId>",
        "          <Othr>",
        "            <Id>NOTPROVIDED</Id>",
        "          </Othr>",
        "        </FinInstnId>",
        "      </CdtrAgt>"
      ].join("\n");
    }

    const pmtBlocks = Object.keys(groupsBySeq).map((seq, gIdx) => {
      const groupTxs = groupsBySeq[seq];
      const groupCents = groupTxs.reduce((acc, t) => acc + t.cents, 0);
      const pmtInfId = sanitizeSepaId(`${msgId}-${seq}-${gIdx + 1}`, 35);

      const txXmls = groupTxs.map((tx) => {
        const dbtrAgent = tx.bic
          ? [
              "        <DbtrAgt>",
              "          <FinInstnId>",
              `            <${bicTag}>${escapeXml(tx.bic)}</${bicTag}>`,
              "          </FinInstnId>",
              "        </DbtrAgt>"
            ].join("\n")
          : [
              "        <DbtrAgt>",
              "          <FinInstnId>",
              "            <Othr>",
              "              <Id>NOTPROVIDED</Id>",
              "            </Othr>",
              "          </FinInstnId>",
              "        </DbtrAgt>"
            ].join("\n");

        return [
          "      <DrctDbtTxInf>",
          "        <PmtId>",
          `          <EndToEndId>${escapeXml(tx.endToEndId)}</EndToEndId>`,
          "        </PmtId>",
          `        <InstdAmt Ccy="EUR">${tx.amountFormatted}</InstdAmt>`,
          "        <DrctDbtTx>",
          "          <MndtRltdInf>",
          `            <MndtId>${escapeXml(tx.mandateId)}</MndtId>`,
          `            <DtOfSgntr>${tx.mandateDate}</DtOfSgntr>`,
          "          </MndtRltdInf>",
          "        </DrctDbtTx>",
          dbtrAgent,
          "        <Dbtr>",
          `          <Nm>${escapeXml(tx.name)}</Nm>`,
          "        </Dbtr>",
          "        <DbtrAcct>",
          "          <Id>",
          `            <IBAN>${escapeXml(tx.iban)}</IBAN>`,
          "          </Id>",
          "        </DbtrAcct>",
          "        <RmtInf>",
          `          <Ustrd>${escapeXml(tx.remittance)}</Ustrd>`,
          "        </RmtInf>",
          "      </DrctDbtTxInf>"
        ].join("\n");
      });

      return [
        "    <PmtInf>",
        `      <PmtInfId>${escapeXml(pmtInfId)}</PmtInfId>`,
        "      <PmtMtd>DD</PmtMtd>",
        "      <BtchBookg>true</BtchBookg>",
        `      <NbOfTxs>${groupTxs.length}</NbOfTxs>`,
        `      <CtrlSum>${formatCents(groupCents)}</CtrlSum>`,
        "      <PmtTpInf>",
        "        <SvcLvl>",
        "          <Cd>SEPA</Cd>",
        "        </SvcLvl>",
        "        <LclInstrm>",
        `          <Cd>${scheme}</Cd>`,
        "        </LclInstrm>",
        `        <SeqTp>${seq}</SeqTp>`,
        "      </PmtTpInf>",
        `      <ReqdColltnDt>${collDateCheck.date}</ReqdColltnDt>`,
        "      <Cdtr>",
        `        <Nm>${escapeXml(creditorName)}</Nm>`,
        "      </Cdtr>",
        "      <CdtrAcct>",
        "        <Id>",
        `          <IBAN>${escapeXml(creditorIbanCheck.iban)}</IBAN>`,
        "        </Id>",
        "      </CdtrAcct>",
        creditorAgentXml,
        "      <ChrgBr>SLEV</ChrgBr>",
        "      <CdtrSchmeId>",
        "        <Id>",
        "          <PrvtId>",
        "            <Othr>",
        `              <Id>${escapeXml(ics)}</Id>`,
        "              <SchmeNm>",
        "                <Prtry>SEPA</Prtry>",
        "              </SchmeNm>",
        "            </Othr>",
        "          </PrvtId>",
        "        </Id>",
        "      </CdtrSchmeId>",
        ...txXmls,
        "    </PmtInf>"
      ].join("\n");
    });

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<Document xmlns="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`,
      "  <CstmrDrctDbtInitn>",
      "    <GrpHdr>",
      `      <MsgId>${escapeXml(msgId)}</MsgId>`,
      `      <CreDtTm>${nowIso}</CreDtTm>`,
      `      <NbOfTxs>${nbOfTxs}</NbOfTxs>`,
      `      <CtrlSum>${ctrlSum}</CtrlSum>`,
      "      <InitgPty>",
      `        <Nm>${escapeXml(creditorName)}</Nm>`,
      "      </InitgPty>",
      "    </GrpHdr>",
      ...pmtBlocks,
      "  </CstmrDrctDbtInitn>",
      "</Document>"
    ].join("\n");

    return {
      ok: true,
      type: "pain.008",
      version,
      messageId: msgId,
      nbOfTxs,
      totalCents,
      ctrlSum,
      warnings,
      xml
    };
  }

  /**
   * Deep SEPA XML Inspector & Bank Rejection Risk Analyzer (works without DOMParser too via fast structural parser)
   */
  function validateSepaXml(xmlText) {
    const issues = [];
    const text = String(xmlText ?? "").trim();
    if (!text.startsWith("<")) {
      return { valid: false, issues: [{ severity: "error", code: "FF01", message: "Not a valid XML document" }] };
    }

    const nsMatch = text.match(/xmlns="urn:iso:std:iso:20022:tech:xsd:(pain\.00[18]\.001\.\d{2})"/);
    const schema = nsMatch ? nsMatch[1] : null;
    if (!schema) {
      issues.push({
        severity: "error",
        code: "FF01",
        message: "Unsupported or missing ISO 20022 SEPA namespace (expected pain.001.001.03/.09 or pain.008.001.02/.08)"
      });
    }

    const isCreditTransfer = text.includes("<CstmrCdtTrfInitn>");
    const isDirectDebit = text.includes("<CstmrDrctDbtInitn>");
    if (!isCreditTransfer && !isDirectDebit) {
      issues.push({
        severity: "error",
        code: "FF01",
        message: "Missing root message element <CstmrCdtTrfInitn> or <CstmrDrctDbtInitn>"
      });
    }

    const grpHdrMatch = text.match(/<GrpHdr>([\s\S]*?)<\/GrpHdr>/);
    let headerNbOfTxs = null;
    let headerCtrlSumCents = null;
    let msgId = "";

    if (!grpHdrMatch) {
      issues.push({ severity: "error", code: "FF01", message: "Missing <GrpHdr> group header block" });
    } else {
      const hdr = grpHdrMatch[1];
      msgId = (hdr.match(/<MsgId>([^<]+)<\/MsgId>/) || [])[1] || "";
      const nbStr = (hdr.match(/<NbOfTxs>([^<]+)<\/NbOfTxs>/) || [])[1];
      const sumStr = (hdr.match(/<CtrlSum>([^<]+)<\/CtrlSum>/) || [])[1];
      if (!msgId) issues.push({ severity: "error", code: "FF01", message: "Missing <MsgId> in <GrpHdr>" });
      if (nbStr) headerNbOfTxs = parseInt(nbStr, 10);
      if (sumStr) {
        const parsed = parseAmountToCents(sumStr);
        if (!parsed.valid) {
          issues.push({ severity: "error", code: "AM09", message: `Invalid <GrpHdr><CtrlSum>: '${sumStr}'` });
        } else {
          headerCtrlSumCents = parsed.cents;
        }
      }
    }

    // Extract all transactions
    const txRegex = isCreditTransfer
      ? /<CdtTrfTxInf>([\s\S]*?)<\/CdtTrfTxInf>/g
      : /<DrctDbtTxInf>([\s\S]*?)<\/DrctDbtTxInf>/g;

    const transactions = [];
    let actualTotalCents = 0;
    let match;
    let idx = 0;
    while ((match = txRegex.exec(text)) !== null) {
      idx++;
      const block = match[1];
      const e2e = (block.match(/<EndToEndId>([^<]*)<\/EndToEndId>/) || [])[1] || "";
      const amtMatch = block.match(/<InstdAmt\s+Ccy="([^"]+)">([^<]+)<\/InstdAmt>/);
      const iban = (block.match(/<IBAN>([^<]+)<\/IBAN>/) || [])[1] || "";
      const partyTag = isCreditTransfer ? "Cdtr" : "Dbtr";
      const partyBlock = (block.match(new RegExp(`<${partyTag}>([\\s\\S]*?)<\\/${partyTag}>`)) || [])[1] || "";
      const name = (partyBlock.match(/<Nm>([^<]*)<\/Nm>/) || [])[1] || "";
      const remittance = (block.match(/<Ustrd>([^<]*)<\/Ustrd>/) || [])[1] || "";

      if (amtMatch) {
        const ccy = amtMatch[1];
        if (ccy !== "EUR") {
          issues.push({
            severity: "error",
            code: "CURR",
            message: `Transaction #${idx}: SEPA requires EUR currency (got '${ccy}')`
          });
        }
        const amtParsed = parseAmountToCents(amtMatch[2]);
        if (!amtParsed.valid) {
          issues.push({ severity: "error", code: "AM09", message: `Transaction #${idx}: ${amtParsed.reason}` });
        } else {
          actualTotalCents += amtParsed.cents;
        }
      } else {
        issues.push({ severity: "error", code: "AM09", message: `Transaction #${idx}: Missing <InstdAmt Ccy="EUR">` });
      }

      const ibanCheck = validateIban(iban);
      if (!ibanCheck.valid) {
        issues.push({
          severity: "error",
          code: "AC01",
          message: `Transaction #${idx} (${name || e2e}): ${ibanCheck.reason}`
        });
      }

      if (isDirectDebit) {
        const mndtId = (block.match(/<MndtId>([^<]*)<\/MndtId>/) || [])[1] || "";
        const sigDt = (block.match(/<DtOfSgntr>([^<]*)<\/DtOfSgntr>/) || [])[1] || "";
        if (!mndtId) {
          issues.push({ severity: "error", code: "MD01", message: `Transaction #${idx}: Missing <MndtId>` });
        }
        if (!validateIsoDate(sigDt).valid) {
          issues.push({ severity: "error", code: "MD01", message: `Transaction #${idx}: Invalid <DtOfSgntr> '${sigDt}'` });
        }
      }

      transactions.push({
        index: idx,
        endToEndId: e2e,
        name,
        iban,
        amount: amtMatch ? amtMatch[2] : "0.00",
        remittance
      });
    }

    // Validate all IBANs in document (including Debtor/Creditor header accounts)
    const allIbans = [...text.matchAll(/<IBAN>([^<]+)<\/IBAN>/g)].map((m) => m[1]);
    allIbans.forEach((ib) => {
      const check = validateIban(ib);
      if (!check.valid && !issues.some((i) => i.message.includes(ib))) {
        issues.push({ severity: "error", code: "AC01", message: `Header account IBAN '${ib}': ${check.reason}` });
      }
    });

    // Validate all BICs
    const allBics = [...text.matchAll(/<BIC(?:FI)?>([^<]+)<\/BIC(?:FI)?>/g)].map((m) => m[1]);
    allBics.forEach((b) => {
      const check = validateBic(b);
      if (!check.valid) {
        issues.push({ severity: "error", code: "RC01", message: `BIC '${b}': ${check.reason}` });
      }
    });

    if (headerNbOfTxs !== null && headerNbOfTxs !== transactions.length) {
      issues.push({
        severity: "error",
        code: "AM18",
        message: `<GrpHdr><NbOfTxs> declares ${headerNbOfTxs} transactions, but file contains ${transactions.length}`
      });
    }

    if (headerCtrlSumCents !== null && headerCtrlSumCents !== actualTotalCents) {
      issues.push({
        severity: "error",
        code: "AM09",
        message: `<GrpHdr><CtrlSum> declares ${formatCents(headerCtrlSumCents)} EUR, but exact sum of transactions is ${formatCents(actualTotalCents)} EUR`
      });
    }

    return {
      valid: !issues.some((i) => i.severity === "error"),
      schema,
      type: isCreditTransfer ? "pain.001" : isDirectDebit ? "pain.008" : "unknown",
      messageId: msgId,
      transactionCount: transactions.length,
      totalAmount: formatCents(actualTotalCents),
      transactions,
      issues
    };
  }

  /**
   * Smart CSV / TSV Parser with automatic FR / EN / DE column mapping
   */
  function parseCsvTransactions(csvText) {
    const raw = String(csvText ?? "").replace(/^\uFEFF/, "").trim();
    if (!raw) return { headers: [], rows: [] };

    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return { headers: [], rows: [] };

    const first = lines[0];
    const counts = {
      ";": (first.match(/;/g) || []).length,
      "\t": (first.match(/\t/g) || []).length,
      ",": (first.match(/,/g) || []).length
    };
    const delimiter = counts["\t"] > counts[";"] && counts["\t"] > counts[","]
      ? "\t"
      : counts[";"] >= counts[","] && counts[";"] > 0
      ? ";"
      : ",";

    function splitCsvLine(line) {
      const cols = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (c === delimiter && !inQuotes) {
          cols.push(cur.trim());
          cur = "";
        } else {
          cur += c;
        }
      }
      cols.push(cur.trim());
      return cols;
    }

    const headers = splitCsvLine(lines[0]);
    const normHeaders = headers.map((h) =>
      h.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "")
    );

    function findCol(aliases) {
      for (const alias of aliases) {
        const idx = normHeaders.findIndex((h) => h === alias || h.includes(alias));
        if (idx !== -1) return idx;
      }
      return -1;
    }

    const colMap = {
      name: findCol(["name", "nom", "beneficiaire", "beneficiary", "empfaenger", "empfanger", "debtor", "client", "salarie", "fournisseur"]),
      iban: findCol(["iban", "compte", "account"]),
      bic: findCol(["bic", "swift"]),
      amount: findCol(["amount", "montant", "betrag", "ttc", "somme", "total", "eur"]),
      remittance: findCol(["remittance", "motif", "reference", "libelle", "verwendungszweck", "description", "facture", "invoice"]),
      endToEndId: findCol(["endtoendid", "e2e", "idtransaction", "txid"]),
      mandateId: findCol(["mandateid", "mandat", "rum", "mandatsreferenz"]),
      mandateDate: findCol(["mandatedate", "datesignature", "signaturedate", "unterschriftsdatum"]),
      sequenceType: findCol(["sequencetype", "sequence", "seqtp"]),
      town: findCol(["town", "city", "ville", "ort", "stadt"]),
      country: findCol(["country", "pays", "land"])
    };

    const rows = lines.slice(1).map((line) => {
      const cols = splitCsvLine(line);
      const get = (idx) => (idx >= 0 && idx < cols.length ? cols[idx] : "");
      return {
        name: get(colMap.name),
        iban: get(colMap.iban),
        bic: get(colMap.bic),
        amount: get(colMap.amount),
        remittance: get(colMap.remittance),
        endToEndId: get(colMap.endToEndId),
        mandateId: get(colMap.mandateId),
        mandateDate: get(colMap.mandateDate),
        sequenceType: get(colMap.sequenceType),
        town: get(colMap.town),
        country: get(colMap.country)
      };
    }).filter((r) => r.name || r.iban || r.amount);

    return { delimiter, headers, colMap, rows };
  }

  return {
    SEPA_IBAN_LENGTHS,
    sanitizeSepaText,
    sanitizeSepaId,
    normalizeIban,
    validateIban,
    validateBic,
    parseAmountToCents,
    formatCents,
    validateIsoDate,
    generateCreditTransferXml,
    generateDirectDebitXml,
    validateSepaXml,
    parseCsvTransactions
  };
});
