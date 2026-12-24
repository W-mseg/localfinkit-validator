#!/usr/bin/env node
/**
 * LocalFinKit CLI — Offline SEPA ISO 20022 & Factur-X / ZUGFeRD Validator
 * Usage:
 *   node validate-cli.js invoice.pdf
 *   node validate-cli.js factur-x.xml
 *   node validate-cli.js batch-sepa.xml
 */
const fs = require("node:fs");
const path = require("node:path");
const Sepa = require("./sepa-engine.js");
const FacturX = require("./facturx-engine.js");

async function run() {
  const target = process.argv[2];
  if (!target) {
    console.log("Usage: node validate-cli.js <file.pdf | file.xml>");
    process.exit(1);
  }
  const buf = fs.readFileSync(target);
  if (target.toLowerCase().endsWith(".pdf")) {
    const ext = await FacturX.extractXmlFromPdfBytes(new Uint8Array(buf));
    if (!ext.found) {
      console.error("FAIL:", ext.reason);
      process.exit(2);
    }
    const res = FacturX.inspectFacturXXml(ext.xml);
    console.log(JSON.stringify({ file: path.basename(target), pdfCompliance: ext.pdfCompliance, ...res }, null, 2));
    process.exit(res.valid ? 0 : 2);
  } else {
    const txt = buf.toString("utf-8");
    const res = txt.includes("iso:20022:tech:xsd:pain.")
      ? Sepa.validateSepaXml(txt)
      : FacturX.inspectFacturXXml(txt);
    console.log(JSON.stringify({ file: path.basename(target), ...res }, null, 2));
    process.exit(res.valid ? 0 : 2);
  }
}
run();
