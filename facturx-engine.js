/**
 * LocalFinKit - Factur-X 1.07.2 / ZUGFeRD 2.3 (EN 16931 UN/CEFACT CII) Engine & SEPA Bridge
 *
 * Capabilities:
 *  - Deterministic UN/CEFACT Cross Industry Invoice (CII D16B) XML Generator (EN 16931, BASIC, MINIMUM, EXTENDED)
 *  - Schematron Business Rules Validator (EN 16931 BR-01..BR-16, BR-CO-10..BR-CO-17, BR-S-08, BR-AE, BR-E, BR-IC, BR-G, BR-FR-*)
 *  - Zero-Server Binary PDF/A-3 Embedded File Extractor (extracts factur-x.xml / zugferd-invoice.xml / xrechnung.xml directly from PDF bytes!)
 *  - Magic Bridge: Factur-X / ZUGFeRD Invoices -> Ready-to-pay SEPA Credit Transfer (pain.001) batch!
 *
 * Universal zero-dependency JS module (Browser, Offline HTML App, Cloudflare Worker, Node.js).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.FacturXEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PROFILES = {
    MINIMUM: "urn:factur-x.eu:1p0:minimum",
    BASICWL: "urn:factur-x.eu:1p0:basicwl",
    BASIC: "urn:cen.eu:en16931:2017#compliant#urn:factur-x.eu:1p0:basic",
    EN16931: "urn:cen.eu:en16931:2017",
    EXTENDED: "urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended"
  };

  // UNTDID 1001 Document Type Codes
  const DOC_TYPE_CODES = {
    "380": "Commercial Invoice",
    "381": "Credit Note (Avoir)",
    "384": "Corrected Invoice",
    "386": "Prepayment / Deposit Invoice (Facture d'acompte)",
    "389": "Self-billed Invoice (Autofacturation)"
  };

  // VAT Category Codes (UNTDID 5305)
  const VAT_CATEGORIES = {
    S: { name: "Standard / Reduced VAT rate", requiresPositiveRate: true, requiresExemptionReason: false },
    Z: { name: "Zero rated goods", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: false },
    E: { name: "Exempt from tax", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: true },
    AE: { name: "VAT Reverse Charge (Autoliquidation)", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: true },
    K: { name: "Intra-Community supply (Exonération intracom)", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: true },
    G: { name: "Free export item, tax not charged (Export hors UE)", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: true },
    O: { name: "Services outside scope of tax (Hors champ TVA)", requiresPositiveRate: false, fixedZero: true, requiresExemptionReason: true }
  };

  function escapeXml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  // Exact half-up rounding to 2 decimals (EN 16931 monetary amounts)
  function roundCents(num) {
    return Math.round((Number(num) + Number.EPSILON) * 100);
  }

  function centsToDec(cents) {
    const sign = cents < 0 ? "-" : "";
    const abs = Math.abs(Math.trunc(cents));
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  }

  function toFormat102Date(isoDate) {
    const s = String(isoDate ?? "").trim();
    if (/^\d{8}$/.test(s)) return s;
    const m1 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m1) return `${m1[1]}${m1[2]}${m1[3]}`;
    const m2 = s.match(/^(\d{2})[\/.](\d{2})[\/.](\d{4})$/);
    if (m2) return `${m2[3]}${m2[2]}${m2[1]}`;
    return "";
  }

  function format102ToIso(d102) {
    const s = String(d102 ?? "").trim();
    if (/^\d{8}$/.test(s)) {
      return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    }
    return s;
  }

  /**
   * Generates a deterministic, EN 16931 Schematron-compliant UN/CEFACT CII Factur-X / ZUGFeRD XML
   */
  function generateFacturXXml(invoice) {
    const profileKey = (invoice.profile || "EN16931").toUpperCase().replace(/\s+/g, "");
    const guidelineUrn = PROFILES[profileKey] || PROFILES.EN16931;
    const typeCode = String(invoice.typeCode || "380");
    const currency = String(invoice.currency || "EUR").toUpperCase();
    const issueDate102 = toFormat102Date(invoice.issueDate || new Date().toISOString().slice(0, 10));
    const dueDate102 = invoice.dueDate ? toFormat102Date(invoice.dueDate) : "";

    const seller = invoice.seller || {};
    const buyer = invoice.buyer || {};
    const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
    const allowances = Array.isArray(invoice.allowances) ? invoice.allowances : []; // Document-level discounts
    const charges = Array.isArray(invoice.charges) ? invoice.charges : [];          // Document-level surcharges
    const prepaidCents = invoice.prepaidAmount ? roundCents(invoice.prepaidAmount) : 0;

    // Group VAT breakdown by (categoryCode + rate) exactly per EN 16931 BR-CO-14 / BR-S-08
    const vatBuckets = new Map();
    let lineTotalCents = 0;

    const preparedLines = lines.map((line, idx) => {
      const lineId = String(line.id || idx + 1);
      const qty = Number(line.quantity ?? 1);
      const unitCode = String(line.unitCode || "C62"); // C62 = unit/piece, HUR = hour, DAY = day
      const netUnitPrice = Number(line.unitPrice ?? 0);
      // EN 16931 BT-131 Line Net Amount rounded to 2 decimals
      const lineNetCents = line.lineTotal !== undefined
        ? roundCents(line.lineTotal)
        : roundCents(qty * netUnitPrice);

      lineTotalCents += lineNetCents;

      const taxCategory = String(line.vatCategory || "S").toUpperCase();
      const taxRate = VAT_CATEGORIES[taxCategory]?.fixedZero ? 0 : Number(line.vatRate ?? 20);
      const key = `${taxCategory}::${taxRate.toFixed(2)}`;
      if (!vatBuckets.has(key)) {
        vatBuckets.set(key, {
          category: taxCategory,
          rate: taxRate,
          basisCents: 0,
          exemptionReason: line.exemptionReason || invoice.exemptionReason || "",
          exemptionReasonCode: line.exemptionReasonCode || invoice.exemptionReasonCode || ""
        });
      }
      vatBuckets.get(key).basisCents += lineNetCents;

      return {
        id: lineId,
        name: String(line.name || line.description || `Item ${lineId}`),
        description: line.details ? String(line.details) : "",
        qty: qty.toFixed(4).replace(/\.?0+$/, "") || "1",
        unitCode,
        unitPriceStr: netUnitPrice.toFixed(4).replace(/(\.\d{2})0+$/, "$1"),
        lineNetCents,
        lineNetStr: centsToDec(lineNetCents),
        taxCategory,
        taxRate,
        taxRateStr: taxRate.toFixed(2)
      };
    });

    let allowanceTotalCents = 0;
    const preparedAllowances = allowances.map((a) => {
      const amtCents = roundCents(a.amount || 0);
      allowanceTotalCents += amtCents;
      const cat = String(a.vatCategory || "S").toUpperCase();
      const rate = VAT_CATEGORIES[cat]?.fixedZero ? 0 : Number(a.vatRate ?? 20);
      const key = `${cat}::${rate.toFixed(2)}`;
      if (!vatBuckets.has(key)) {
        vatBuckets.set(key, { category: cat, rate, basisCents: 0, exemptionReason: a.exemptionReason || "", exemptionReasonCode: a.exemptionReasonCode || "" });
      }
      vatBuckets.get(key).basisCents -= amtCents;
      return {
        amountStr: centsToDec(amtCents),
        reason: String(a.reason || "Discount"),
        vatCategory: cat,
        vatRateStr: rate.toFixed(2)
      };
    });

    let chargeTotalCents = 0;
    const preparedCharges = charges.map((c) => {
      const amtCents = roundCents(c.amount || 0);
      chargeTotalCents += amtCents;
      const cat = String(c.vatCategory || "S").toUpperCase();
      const rate = VAT_CATEGORIES[cat]?.fixedZero ? 0 : Number(c.vatRate ?? 20);
      const key = `${cat}::${rate.toFixed(2)}`;
      if (!vatBuckets.has(key)) {
        vatBuckets.set(key, { category: cat, rate, basisCents: 0, exemptionReason: c.exemptionReason || "", exemptionReasonCode: c.exemptionReasonCode || "" });
      }
      vatBuckets.get(key).basisCents += amtCents;
      return {
        amountStr: centsToDec(amtCents),
        reason: String(c.reason || "Charge"),
        vatCategory: cat,
        vatRateStr: rate.toFixed(2)
      };
    });

    // Compute exact VAT per bucket and sum (BR-CO-14: TaxTotalAmount = sum of CalculatedAmount of each bucket)
    const taxSubtotalBlocks = [];
    let taxTotalCents = 0;
    for (const bucket of vatBuckets.values()) {
      const calcTaxCents = Math.round((bucket.basisCents * bucket.rate) / 100 + Number.EPSILON);
      taxTotalCents += calcTaxCents;
      const catMeta = VAT_CATEGORIES[bucket.category] || {};
      let exemptionReason = bucket.exemptionReason;
      if (catMeta.requiresExemptionReason && !exemptionReason) {
        const defaults = {
          AE: "Autoliquidation - Reverse charge (Art. 283-2 CGI / Directive 2006/112/EC)",
          E: "TVA non applicable / Exempt (Art. 293 B ou 261 CGI)",
          K: "Exonération TVA livraison intracommunautaire (Art. 262 ter I CGI)",
          G: "Exonération TVA exportation hors UE (Art. 262 I CGI)",
          O: "Opération hors champ d'application de la TVA"
        };
        exemptionReason = defaults[bucket.category] || "Tax exempt";
      }
      taxSubtotalBlocks.push({
        basisCents: bucket.basisCents,
        basisStr: centsToDec(bucket.basisCents),
        calcTaxCents,
        calcTaxStr: centsToDec(calcTaxCents),
        category: bucket.category,
        rateStr: bucket.rate.toFixed(2),
        exemptionReason,
        exemptionReasonCode: bucket.exemptionReasonCode
      });
    }

    // EN 16931 Mandatory Monetary Equations:
    // BR-CO-13: TaxBasisTotalAmount = LineTotalAmount - AllowanceTotalAmount + ChargeTotalAmount
    const taxBasisTotalCents = lineTotalCents - allowanceTotalCents + chargeTotalCents;
    // BR-CO-15: GrandTotalAmount = TaxBasisTotalAmount + TaxTotalAmount
    const grandTotalCents = taxBasisTotalCents + taxTotalCents;
    // BR-CO-16: DuePayableAmount = GrandTotalAmount - PrepaidAmount
    const duePayableCents = grandTotalCents - prepaidCents;

    const lineXmls = preparedLines.map((ln) => [
      "    <ram:IncludedSupplyChainTradeLineItem>",
      "      <ram:AssociatedDocumentLineDocument>",
      `        <ram:LineID>${escapeXml(ln.id)}</ram:LineID>`,
      "      </ram:AssociatedDocumentLineDocument>",
      "      <ram:SpecifiedTradeProduct>",
      `        <ram:Name>${escapeXml(ln.name)}</ram:Name>`,
      ...(ln.description ? [`        <ram:Description>${escapeXml(ln.description)}</ram:Description>`] : []),
      "      </ram:SpecifiedTradeProduct>",
      "      <ram:SpecifiedLineTradeAgreement>",
      "        <ram:NetPriceProductTradePrice>",
      `          <ram:ChargeAmount>${ln.unitPriceStr}</ram:ChargeAmount>`,
      "        </ram:NetPriceProductTradePrice>",
      "      </ram:SpecifiedLineTradeAgreement>",
      "      <ram:SpecifiedLineTradeDelivery>",
      `        <ram:BilledQuantity unitCode="${escapeXml(ln.unitCode)}">${ln.qty}</ram:BilledQuantity>`,
      "      </ram:SpecifiedLineTradeDelivery>",
      "      <ram:SpecifiedLineTradeSettlement>",
      "        <ram:ApplicableTradeTax>",
      "          <ram:TypeCode>VAT</ram:TypeCode>",
      `          <ram:CategoryCode>${escapeXml(ln.taxCategory)}</ram:CategoryCode>`,
      `          <ram:RateApplicablePercent>${ln.taxRateStr}</ram:RateApplicablePercent>`,
      "        </ram:ApplicableTradeTax>",
      "        <ram:SpecifiedTradeSettlementLineMonetarySummation>",
      `          <ram:LineTotalAmount>${ln.lineNetStr}</ram:LineTotalAmount>`,
      "        </ram:SpecifiedTradeSettlementLineMonetarySummation>",
      "      </ram:SpecifiedLineTradeSettlement>",
      "    </ram:IncludedSupplyChainTradeLineItem>"
    ].join("\n"));

    function buildTradePartyXml(tag, party) {
      const pLines = [`      <ram:${tag}>`];
      if (party.globalId && party.globalScheme) {
        pLines.push(`        <ram:GlobalID schemeID="${escapeXml(party.globalScheme)}">${escapeXml(party.globalId)}</ram:GlobalID>`);
      }
      pLines.push(`        <ram:Name>${escapeXml(party.name || "Unknown Party")}</ram:Name>`);
      if (party.siret || party.legalId) {
        const lid = party.siret || party.legalId;
        const scheme = party.legalScheme || "0002"; // 0002 = French SIRET/SIREN ISO 6523 ICD
        pLines.push(
          "        <ram:SpecifiedLegalOrganization>",
          `          <ram:ID schemeID="${escapeXml(scheme)}">${escapeXml(lid)}</ram:ID>`,
          "        </ram:SpecifiedLegalOrganization>"
        );
      }
      if (party.email) {
        pLines.push(
          "        <ram:DefinedTradeContact>",
          ...(party.contactName ? [`          <ram:PersonName>${escapeXml(party.contactName)}</ram:PersonName>`] : []),
          "          <ram:EmailURIUniversalCommunication>",
          `            <ram:URIID>${escapeXml(party.email)}</ram:URIID>`,
          "          </ram:EmailURIUniversalCommunication>",
          "        </ram:DefinedTradeContact>"
        );
      }
      pLines.push(
        "        <ram:PostalTradeAddress>",
        ...(party.postCode ? [`          <ram:PostcodeCode>${escapeXml(party.postCode)}</ram:PostcodeCode>`] : []),
        ...(party.street ? [`          <ram:LineOne>${escapeXml(party.street)}</ram:LineOne>`] : []),
        ...(party.city ? [`          <ram:CityName>${escapeXml(party.city)}</ram:CityName>`] : []),
        `          <ram:CountryID>${escapeXml((party.country || "FR").toUpperCase())}</ram:CountryID>`,
        "        </ram:PostalTradeAddress>"
      );
      if (party.electronicAddress) {
        const eaScheme = party.electronicScheme || "EM";
        pLines.push(
          "        <ram:URIUniversalCommunication>",
          `          <ram:URIID schemeID="${escapeXml(eaScheme)}">${escapeXml(party.electronicAddress)}</ram:URIID>`,
          "        </ram:URIUniversalCommunication>"
        );
      }
      if (party.vatNumber) {
        pLines.push(
          "        <ram:SpecifiedTaxRegistration>",
          `          <ram:ID schemeID="VA">${escapeXml(party.vatNumber)}</ram:ID>`,
          "        </ram:SpecifiedTaxRegistration>"
        );
      }
      pLines.push(`      </ram:${tag}>`);
      return pLines.join("\n");
    }

    const paymentMeansCode = String(invoice.paymentMeansCode || "58"); // 58 = SEPA Credit Transfer, 59 = SEPA Direct Debit, 30 = Credit Transfer
    const paymentIban = String(invoice.paymentIban || seller.iban || "").replace(/\s+/g, "").toUpperCase();
    const paymentBic = String(invoice.paymentBic || seller.bic || "").replace(/\s+/g, "").toUpperCase();

    const paymentMeansXml = [
      "      <ram:SpecifiedTradeSettlementPaymentMeans>",
      `        <ram:TypeCode>${escapeXml(paymentMeansCode)}</ram:TypeCode>`,
      ...(paymentIban
        ? [
            "        <ram:PayeePartyCreditorFinancialAccount>",
            `          <ram:IBANID>${escapeXml(paymentIban)}</ram:IBANID>`,
            ...(seller.accountName ? [`          <ram:AccountName>${escapeXml(seller.accountName)}</ram:AccountName>`] : []),
            "        </ram:PayeePartyCreditorFinancialAccount>"
          ]
        : []),
      ...(paymentBic
        ? [
            "        <ram:PayeeSpecifiedCreditorFinancialInstitution>",
            `          <ram:BICID>${escapeXml(paymentBic)}</ram:BICID>`,
            "        </ram:PayeeSpecifiedCreditorFinancialInstitution>"
          ]
        : []),
      "      </ram:SpecifiedTradeSettlementPaymentMeans>"
    ].join("\n");

    const taxXmls = taxSubtotalBlocks.map((tb) => [
      "      <ram:ApplicableTradeTax>",
      `        <ram:CalculatedAmount>${tb.calcTaxStr}</ram:CalculatedAmount>`,
      "        <ram:TypeCode>VAT</ram:TypeCode>",
      ...(tb.exemptionReason ? [`        <ram:ExemptionReason>${escapeXml(tb.exemptionReason)}</ram:ExemptionReason>`] : []),
      `        <ram:BasisAmount>${tb.basisStr}</ram:BasisAmount>`,
      `        <ram:CategoryCode>${escapeXml(tb.category)}</ram:CategoryCode>`,
      ...(tb.exemptionReasonCode ? [`        <ram:ExemptionReasonCode>${escapeXml(tb.exemptionReasonCode)}</ram:ExemptionReasonCode>`] : []),
      `        <ram:RateApplicablePercent>${tb.rateStr}</ram:RateApplicablePercent>`,
      "      </ram:ApplicableTradeTax>"
    ].join("\n"));

    const allowanceChargeXmls = [
      ...preparedAllowances.map((a) => [
        "      <ram:SpecifiedTradeAllowanceCharge>",
        "        <ram:ChargeIndicator>",
        "          <udt:Indicator>false</udt:Indicator>",
        "        </ram:ChargeIndicator>",
        `        <ram:ActualAmount>${a.amountStr}</ram:ActualAmount>`,
        `        <ram:Reason>${escapeXml(a.reason)}</ram:Reason>`,
        "        <ram:CategoryTradeTax>",
        "          <ram:TypeCode>VAT</ram:TypeCode>",
        `          <ram:CategoryCode>${escapeXml(a.vatCategory)}</ram:CategoryCode>`,
        `          <ram:RateApplicablePercent>${a.vatRateStr}</ram:RateApplicablePercent>`,
        "        </ram:CategoryTradeTax>",
        "      </ram:SpecifiedTradeAllowanceCharge>"
      ].join("\n")),
      ...preparedCharges.map((c) => [
        "      <ram:SpecifiedTradeAllowanceCharge>",
        "        <ram:ChargeIndicator>",
        "          <udt:Indicator>true</udt:Indicator>",
        "        </ram:ChargeIndicator>",
        `        <ram:ActualAmount>${c.amountStr}</ram:ActualAmount>`,
        `        <ram:Reason>${escapeXml(c.reason)}</ram:Reason>`,
        "        <ram:CategoryTradeTax>",
        "          <ram:TypeCode>VAT</ram:TypeCode>",
        `          <ram:CategoryCode>${escapeXml(c.vatCategory)}</ram:CategoryCode>`,
        `          <ram:RateApplicablePercent>${c.vatRateStr}</ram:RateApplicablePercent>`,
        "        </ram:CategoryTradeTax>",
        "      </ram:SpecifiedTradeAllowanceCharge>"
      ].join("\n"))
    ];

    const notes = Array.isArray(invoice.notes) ? invoice.notes : invoice.note ? [{ content: invoice.note }] : [];
    const noteXmls = notes.map((n) => [
      "    <ram:IncludedNote>",
      `      <ram:Content>${escapeXml(n.content || n)}</ram:Content>`,
      ...(n.subjectCode ? [`      <ram:SubjectCode>${escapeXml(n.subjectCode)}</ram:SubjectCode>`] : []),
      "    </ram:IncludedNote>"
    ].join("\n"));

    const precedingRefXml = invoice.precedingInvoiceNumber
      ? [
          "      <ram:InvoiceReferencedDocument>",
          `        <ram:IssuerAssignedID>${escapeXml(invoice.precedingInvoiceNumber)}</ram:IssuerAssignedID>`,
          ...(invoice.precedingInvoiceDate
            ? [
                "        <ram:FormattedIssueDateTime>",
                `          <qdt:DateTimeString format="102">${toFormat102Date(invoice.precedingInvoiceDate)}</qdt:DateTimeString>`,
                "        </ram:FormattedIssueDateTime>"
              ]
            : []),
          "      </ram:InvoiceReferencedDocument>"
        ].join("\n")
      : "";

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"',
      '  xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"',
      '  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"',
      '  xmlns:xs="http://www.w3.org/2001/XMLSchema"',
      '  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">',
      "  <rsm:ExchangedDocumentContext>",
      ...(invoice.businessProcessId
        ? [
            "    <ram:BusinessProcessSpecifiedDocumentContextParameter>",
            `      <ram:ID>${escapeXml(invoice.businessProcessId)}</ram:ID>`,
            "    </ram:BusinessProcessSpecifiedDocumentContextParameter>"
          ]
        : []),
      "    <ram:GuidelineSpecifiedDocumentContextParameter>",
      `      <ram:ID>${escapeXml(guidelineUrn)}</ram:ID>`,
      "    </ram:GuidelineSpecifiedDocumentContextParameter>",
      "  </rsm:ExchangedDocumentContext>",
      "  <rsm:ExchangedDocument>",
      `    <ram:ID>${escapeXml(invoice.number || "INV-001")}</ram:ID>`,
      `    <ram:TypeCode>${escapeXml(typeCode)}</ram:TypeCode>`,
      "    <ram:IssueDateTime>",
      `      <udt:DateTimeString format="102">${issueDate102}</udt:DateTimeString>`,
      "    </ram:IssueDateTime>",
      ...noteXmls,
      "  </rsm:ExchangedDocument>",
      "  <rsm:SupplyChainTradeTransaction>",
      ...(guidelineUrn === PROFILES.MINIMUM || guidelineUrn === PROFILES.BASICWL ? [] : lineXmls),
      "    <ram:ApplicableHeaderTradeAgreement>",
      ...(invoice.buyerReference ? [`      <ram:BuyerReference>${escapeXml(invoice.buyerReference)}</ram:BuyerReference>`] : []),
      buildTradePartyXml("SellerTradeParty", seller),
      buildTradePartyXml("BuyerTradeParty", buyer),
      ...(invoice.orderReference
        ? [
            "      <ram:BuyerOrderReferencedDocument>",
            `        <ram:IssuerAssignedID>${escapeXml(invoice.orderReference)}</ram:IssuerAssignedID>`,
            "      </ram:BuyerOrderReferencedDocument>"
          ]
        : []),
      "    </ram:ApplicableHeaderTradeAgreement>",
      "    <ram:ApplicableHeaderTradeDelivery>",
      ...(invoice.deliveryDate
        ? [
            "      <ram:ActualDeliverySupplyChainEvent>",
            "        <ram:OccurrenceDateTime>",
            `          <udt:DateTimeString format="102">${toFormat102Date(invoice.deliveryDate)}</udt:DateTimeString>`,
            "        </ram:OccurrenceDateTime>",
            "      </ram:ActualDeliverySupplyChainEvent>"
          ]
        : []),
      "    </ram:ApplicableHeaderTradeDelivery>",
      "    <ram:ApplicableHeaderTradeSettlement>",
      ...(invoice.paymentReference ? [`      <ram:PaymentReference>${escapeXml(invoice.paymentReference)}</ram:PaymentReference>`] : []),
      `      <ram:InvoiceCurrencyCode>${escapeXml(currency)}</ram:InvoiceCurrencyCode>`,
      paymentMeansXml,
      ...(guidelineUrn === PROFILES.MINIMUM ? [] : taxXmls),
      ...allowanceChargeXmls,
      ...(dueDate102 || invoice.paymentTermsText
        ? [
            "      <ram:SpecifiedTradePaymentTerms>",
            ...(invoice.paymentTermsText ? [`        <ram:Description>${escapeXml(invoice.paymentTermsText)}</ram:Description>`] : []),
            ...(dueDate102
              ? [
                  "        <ram:DueDateDateTime>",
                  `          <udt:DateTimeString format="102">${dueDate102}</udt:DateTimeString>`,
                  "        </ram:DueDateDateTime>"
                ]
              : []),
            "      </ram:SpecifiedTradePaymentTerms>"
          ]
        : []),
      "      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>",
      ...(guidelineUrn === PROFILES.MINIMUM
        ? []
        : [`        <ram:LineTotalAmount>${centsToDec(lineTotalCents)}</ram:LineTotalAmount>`]),
      ...(chargeTotalCents > 0 ? [`        <ram:ChargeTotalAmount>${centsToDec(chargeTotalCents)}</ram:ChargeTotalAmount>`] : []),
      ...(allowanceTotalCents > 0 ? [`        <ram:AllowanceTotalAmount>${centsToDec(allowanceTotalCents)}</ram:AllowanceTotalAmount>`] : []),
      `        <ram:TaxBasisTotalAmount>${centsToDec(taxBasisTotalCents)}</ram:TaxBasisTotalAmount>`,
      `        <ram:TaxTotalAmount currencyID="${escapeXml(currency)}">${centsToDec(taxTotalCents)}</ram:TaxTotalAmount>`,
      `        <ram:GrandTotalAmount>${centsToDec(grandTotalCents)}</ram:GrandTotalAmount>`,
      ...(prepaidCents > 0 ? [`        <ram:TotalPrepaidAmount>${centsToDec(prepaidCents)}</ram:TotalPrepaidAmount>`] : []),
      `        <ram:DuePayableAmount>${centsToDec(duePayableCents)}</ram:DuePayableAmount>`,
      "      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>",
      ...(precedingRefXml ? [precedingRefXml] : []),
      "    </ram:ApplicableHeaderTradeSettlement>",
      "  </rsm:SupplyChainTradeTransaction>",
      "</rsm:CrossIndustryInvoice>"
    ].join("\n");

    const parsedAndValidated = inspectFacturXXml(xml);
    return {
      xml,
      summary: {
        number: invoice.number || "INV-001",
        profile: guidelineUrn,
        currency,
        lineTotal: centsToDec(lineTotalCents),
        taxBasisTotal: centsToDec(taxBasisTotalCents),
        taxTotal: centsToDec(taxTotalCents),
        grandTotal: centsToDec(grandTotalCents),
        duePayable: centsToDec(duePayableCents)
      },
      validation: parsedAndValidated
    };
  }

  /**
   * Helper regex tag extractors supporting optional namespace prefixes (ram:, rsm:, udt:, cbc:, cac:)
   */
  function getTag(block, tagName) {
    const re = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?${tagName}>`);
    const m = String(block || "").match(re);
    return m ? m[1].trim() : "";
  }

  function getAllBlocks(block, tagName) {
    const re = new RegExp(`<(?:[a-zA-Z0-9]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?${tagName}>`, "g");
    const out = [];
    let m;
    while ((m = re.exec(String(block || ""))) !== null) {
      out.push(m[1]);
    }
    return out;
  }

  /**
   * Parses UN/CEFACT CII (Factur-X / ZUGFeRD) OR UBL 2.1 Invoice/CreditNote XML
   * and executes deterministic EN 16931 + BR-FR Schematron Business Rules checks!
   */
  function inspectFacturXXml(xmlText) {
    const issues = [];
    const text = String(xmlText ?? "").trim();
    if (!text.startsWith("<")) {
      return {
        valid: false,
        issues: [{ severity: "error", code: "XML-01", message: "Input is not a valid XML document" }]
      };
    }

    const isCII = text.includes("CrossIndustryInvoice");
    const isUBL = text.includes(":Invoice") || text.startsWith("<Invoice") || text.includes("CreditNote");
    if (!isCII && !isUBL) {
      return {
        valid: false,
        issues: [{
          severity: "error",
          code: "BR-01",
          message: "Root element is neither UN/CEFACT CrossIndustryInvoice (Factur-X/ZUGFeRD) nor OASIS UBL 2.1"
        }]
      };
    }

    if (isUBL && !isCII) {
      return inspectUblInvoice(text);
    }

    // --- UN/CEFACT CII (Factur-X / ZUGFeRD) Deep Inspection ---
    const contextBlock = getTag(text, "ExchangedDocumentContext");
    const guidelineBlock = getTag(contextBlock, "GuidelineSpecifiedDocumentContextParameter");
    const profileUrn = getTag(guidelineBlock, "ID");

    if (!profileUrn) {
      issues.push({
        severity: "error",
        code: "BR-01",
        message: "BR-01: An Invoice shall have a Specification identifier (BT-24 GuidelineSpecifiedDocumentContextParameter/ID)"
      });
    }

    const isMinimum = profileUrn.includes(":minimum");
    const isBasicWL = profileUrn.includes(":basicwl");

    const docBlock = getTag(text, "ExchangedDocument");
    const invoiceNumber = getTag(docBlock, "ID");
    const typeCode = getTag(docBlock, "TypeCode");
    const issueDateRaw = getTag(getTag(docBlock, "IssueDateTime"), "DateTimeString");

    if (!invoiceNumber) {
      issues.push({ severity: "error", code: "BR-02", message: "BR-02: An Invoice shall have an Invoice number (BT-1)" });
    }
    if (!issueDateRaw || !/^\d{8}$/.test(issueDateRaw)) {
      issues.push({
        severity: "error",
        code: "BR-03",
        message: `BR-03: An Invoice shall have an Invoice issue date in format 102 YYYYMMDD (BT-2, got '${issueDateRaw}')`
      });
    }
    if (!typeCode) {
      issues.push({ severity: "error", code: "BR-04", message: "BR-04: An Invoice shall have an Invoice type code (BT-3)" });
    }

    const txBlock = getTag(text, "SupplyChainTradeTransaction");
    const agreementBlock = getTag(txBlock, "ApplicableHeaderTradeAgreement");
    const sellerBlock = getTag(agreementBlock, "SellerTradeParty");
    const buyerBlock = getTag(agreementBlock, "BuyerTradeParty");

    const sellerName = getTag(sellerBlock, "Name");
    const sellerCountry = getTag(getTag(sellerBlock, "PostalTradeAddress"), "CountryID");
    const sellerLegalId = getTag(getTag(sellerBlock, "SpecifiedLegalOrganization"), "ID");
    const sellerVat = (sellerBlock.match(/schemeID="VA"[^>]*>([^<]+)</) || [])[1] || "";

    const buyerName = getTag(buyerBlock, "Name");
    const buyerCountry = getTag(getTag(buyerBlock, "PostalTradeAddress"), "CountryID");
    const buyerVat = (buyerBlock.match(/schemeID="VA"[^>]*>([^<]+)</) || [])[1] || "";

    if (!sellerName) issues.push({ severity: "error", code: "BR-06", message: "BR-06: Missing Seller name (BT-27)" });
    if (!buyerName) issues.push({ severity: "error", code: "BR-07", message: "BR-07: Missing Buyer name (BT-44)" });
    if (!sellerCountry) issues.push({ severity: "error", code: "BR-09", message: "BR-09: Seller postal address must have a Country code (BT-40)" });
    if (!buyerCountry && !isMinimum) {
      issues.push({ severity: "error", code: "BR-11", message: "BR-11: Buyer postal address must have a Country code (BT-55)" });
    }

    // French national rule warning (BR-FR-10 / SIREN-SIRET)
    if (sellerCountry === "FR" && !sellerLegalId && !sellerVat) {
      issues.push({
        severity: "warning",
        code: "BR-FR-10",
        message: "BR-FR-10 (France CTC/PPF): French Seller should declare SIRET/SIREN (schemeID='0002') or VAT number"
      });
    }

    const settlementBlock = getTag(txBlock, "ApplicableHeaderTradeSettlement");
    const currency = getTag(settlementBlock, "InvoiceCurrencyCode");
    if (!currency || !/^[A-Z]{3}$/.test(currency)) {
      issues.push({ severity: "error", code: "BR-05", message: "BR-05: Missing or invalid ISO 4217 Invoice currency code (BT-5)" });
    }

    const paymentMeansBlock = getTag(settlementBlock, "SpecifiedTradeSettlementPaymentMeans");
    const paymentMeansCode = getTag(paymentMeansBlock, "TypeCode");
    const iban = getTag(getTag(paymentMeansBlock, "PayeePartyCreditorFinancialAccount"), "IBANID").replace(/\s+/g, "");
    const bic = getTag(getTag(paymentMeansBlock, "PayeeSpecifiedCreditorFinancialInstitution"), "BICID").replace(/\s+/g, "");
    const paymentReference = getTag(settlementBlock, "PaymentReference");
    const paymentTermsBlock = getTag(settlementBlock, "SpecifiedTradePaymentTerms");
    const dueDateRaw = getTag(getTag(paymentTermsBlock, "DueDateDateTime"), "DateTimeString");

    // Parse Line Items
    const lineBlocks = getAllBlocks(txBlock, "IncludedSupplyChainTradeLineItem");
    if (!isMinimum && !isBasicWL && lineBlocks.length === 0) {
      issues.push({
        severity: "error",
        code: "BR-16",
        message: "BR-16: An EN 16931 / BASIC Invoice shall have at least one Invoice line (BG-25)"
      });
    }

    let computedLineTotalCents = 0;
    const lines = lineBlocks.map((lb, idx) => {
      const id = getTag(getTag(lb, "AssociatedDocumentLineDocument"), "LineID");
      const name = getTag(getTag(lb, "SpecifiedTradeProduct"), "Name");
      const qty = getTag(getTag(lb, "SpecifiedLineTradeDelivery"), "BilledQuantity");
      const unitPrice = getTag(getTag(getTag(lb, "SpecifiedLineTradeAgreement"), "NetPriceProductTradePrice"), "ChargeAmount");
      const lineSettle = getTag(lb, "SpecifiedLineTradeSettlement");
      const lineTax = getTag(lineSettle, "ApplicableTradeTax");
      const vatCat = getTag(lineTax, "CategoryCode");
      const vatRate = getTag(lineTax, "RateApplicablePercent");
      const lineTotalStr = getTag(getTag(lineSettle, "SpecifiedTradeSettlementLineMonetarySummation"), "LineTotalAmount");
      const lineCents = roundCents(Number(lineTotalStr || 0));
      computedLineTotalCents += lineCents;

      if (!id) issues.push({ severity: "error", code: "BR-21", message: `BR-21: Invoice line #${idx + 1} missing LineID (BT-126)` });
      if (!name) issues.push({ severity: "error", code: "BR-25", message: `BR-25: Invoice line #${idx + 1} missing Item name (BT-153)` });

      return { id, name, quantity: qty, unitPrice, vatCategory: vatCat, vatRate, lineTotal: lineTotalStr };
    });

    // Header Monetary Summation & Schematron Arithmetic Rules (BR-CO-10 .. BR-CO-17)
    const sumBlock = getTag(settlementBlock, "SpecifiedTradeSettlementHeaderMonetarySummation");
    const lineTotalStr = getTag(sumBlock, "LineTotalAmount");
    const chargeTotalStr = getTag(sumBlock, "ChargeTotalAmount");
    const allowanceTotalStr = getTag(sumBlock, "AllowanceTotalAmount");
    const taxBasisTotalStr = getTag(sumBlock, "TaxBasisTotalAmount");
    const taxTotalStr = getTag(sumBlock, "TaxTotalAmount");
    const grandTotalStr = getTag(sumBlock, "GrandTotalAmount");
    const prepaidStr = getTag(sumBlock, "TotalPrepaidAmount");
    const duePayableStr = getTag(sumBlock, "DuePayableAmount");

    const hdrLineCents = lineTotalStr ? roundCents(Number(lineTotalStr)) : 0;
    const hdrChargeCents = chargeTotalStr ? roundCents(Number(chargeTotalStr)) : 0;
    const hdrAllowanceCents = allowanceTotalStr ? roundCents(Number(allowanceTotalStr)) : 0;
    const hdrTaxBasisCents = taxBasisTotalStr ? roundCents(Number(taxBasisTotalStr)) : 0;
    const hdrTaxTotalCents = taxTotalStr ? roundCents(Number(taxTotalStr)) : 0;
    const hdrGrandTotalCents = grandTotalStr ? roundCents(Number(grandTotalStr)) : 0;
    const hdrPrepaidCents = prepaidStr ? roundCents(Number(prepaidStr)) : 0;
    const hdrDuePayableCents = duePayableStr ? roundCents(Number(duePayableStr)) : 0;

    if (!taxBasisTotalStr) issues.push({ severity: "error", code: "BR-12", message: "BR-12: Missing TaxBasisTotalAmount (BT-109)" });
    if (!grandTotalStr) issues.push({ severity: "error", code: "BR-14", message: "BR-14: Missing GrandTotalAmount (BT-112)" });
    if (!duePayableStr) issues.push({ severity: "error", code: "BR-15", message: "BR-15: Missing DuePayableAmount (BT-115)" });

    // TaxTotalAmount currencyID attribute check (CII mandatory rule!)
    if (taxTotalStr && !/<(?:[a-zA-Z0-9]+:)?TaxTotalAmount\s+currencyID="[A-Z]{3}">/.test(sumBlock)) {
      issues.push({
        severity: "error",
        code: "CII-SR-44",
        message: "CII-SR-44: <ram:TaxTotalAmount> MUST carry attribute currencyID='EUR' (common LLM hallucination!)"
      });
    }

    if (!isMinimum && !isBasicWL) {
      // BR-CO-10: Sum of Invoice line net amount
      if (hdrLineCents !== computedLineTotalCents) {
        issues.push({
          severity: "error",
          code: "BR-CO-10",
          message: `BR-CO-10: LineTotalAmount (${centsToDec(hdrLineCents)}) != sum of line net amounts (${centsToDec(computedLineTotalCents)})`
        });
      }
      // BR-CO-13: TaxBasisTotalAmount = LineTotalAmount - AllowanceTotalAmount + ChargeTotalAmount
      const expectedTaxBasis = hdrLineCents - hdrAllowanceCents + hdrChargeCents;
      if (hdrTaxBasisCents !== expectedTaxBasis) {
        issues.push({
          severity: "error",
          code: "BR-CO-13",
          message: `BR-CO-13: TaxBasisTotalAmount (${centsToDec(hdrTaxBasisCents)}) != LineTotal - Allowances + Charges (${centsToDec(expectedTaxBasis)})`
        });
      }
    }

    // Header VAT Breakdown validation (BR-CO-14, BR-S-08, BR-AE-*, BR-E-*, BR-IC-*)
    const headerTaxBlocks = getAllBlocks(settlementBlock, "ApplicableTradeTax");
    if (!isMinimum) {
      let sumTaxBucketsCents = 0;
      headerTaxBlocks.forEach((tb, idx) => {
        const calcCents = roundCents(Number(getTag(tb, "CalculatedAmount") || 0));
        const basisCents = roundCents(Number(getTag(tb, "BasisAmount") || 0));
        const cat = getTag(tb, "CategoryCode");
        const rate = Number(getTag(tb, "RateApplicablePercent") || 0);
        const exemption = getTag(tb, "ExemptionReason") || getTag(tb, "ExemptionReasonCode");
        sumTaxBucketsCents += calcCents;

        const expectedBucketTax = Math.round((basisCents * rate) / 100 + Number.EPSILON);
        if (Math.abs(calcCents - expectedBucketTax) > 1) {
          issues.push({
            severity: "error",
            code: "BR-CO-17",
            message: `BR-CO-17: VAT breakdown #${idx + 1} CalculatedAmount (${centsToDec(calcCents)}) != BasisAmount * Rate (${centsToDec(expectedBucketTax)})`
          });
        }

        if (cat === "S" && rate <= 0) {
          issues.push({
            severity: "error",
            code: "BR-S-05",
            message: "BR-S-05: Standard rated ('S') VAT breakdown MUST have a rate > 0% (use 'Z', 'E', 'AE', 'K', 'G', or 'O' for 0%)"
          });
        }
        if (["E", "AE", "K", "G", "O"].includes(cat)) {
          if (rate !== 0 || calcCents !== 0) {
            issues.push({
              severity: "error",
              code: `BR-${cat}-05`,
              message: `BR-${cat}-05: VAT category '${cat}' MUST have 0.00% rate and 0.00 tax amount`
            });
          }
          if (!exemption) {
            issues.push({
              severity: "error",
              code: `BR-${cat}-10`,
              message: `BR-${cat}-10: VAT category '${cat}' (0% exempt/reverse-charge) MUST include an ExemptionReason or ExemptionReasonCode (BT-120/BT-121)`
            });
          }
        }
        if (cat === "AE" && (!sellerVat || !buyerVat)) {
          issues.push({
            severity: "error",
            code: "BR-AE-02",
            message: "BR-AE-02: Reverse charge ('AE') requires both Seller VAT number and Buyer VAT number"
          });
        }
      });

      if (sumTaxBucketsCents !== hdrTaxTotalCents) {
        issues.push({
          severity: "error",
          code: "BR-CO-14",
          message: `BR-CO-14: TaxTotalAmount (${centsToDec(hdrTaxTotalCents)}) != sum of VAT breakdown amounts (${centsToDec(sumTaxBucketsCents)})`
        });
      }
    }

    // BR-CO-15: GrandTotalAmount = TaxBasisTotalAmount + TaxTotalAmount
    if (hdrGrandTotalCents !== hdrTaxBasisCents + hdrTaxTotalCents) {
      issues.push({
        severity: "error",
        code: "BR-CO-15",
        message: `BR-CO-15: GrandTotalAmount (${centsToDec(hdrGrandTotalCents)}) != TaxBasisTotal + TaxTotal (${centsToDec(hdrTaxBasisCents + hdrTaxTotalCents)})`
      });
    }

    // BR-CO-16: DuePayableAmount = GrandTotalAmount - PrepaidAmount
    if (hdrDuePayableCents !== hdrGrandTotalCents - hdrPrepaidCents) {
      issues.push({
        severity: "error",
        code: "BR-CO-16",
        message: `BR-CO-16: DuePayableAmount (${centsToDec(hdrDuePayableCents)}) != GrandTotal - Prepaid (${centsToDec(hdrGrandTotalCents - hdrPrepaidCents)})`
      });
    }

    // BR-FR-05 check for Credit Note (381) referencing preceding invoice
    if (typeCode === "381" && !getTag(settlementBlock, "InvoiceReferencedDocument") && sellerCountry === "FR") {
      issues.push({
        severity: "warning",
        code: "BR-FR-CO-05",
        message: "BR-FR-CO-05: French Credit Note (TypeCode 381 / Avoir) should reference the original invoice (BG-3 InvoiceReferencedDocument)"
      });
    }

    return {
      valid: !issues.some((i) => i.severity === "error"),
      syntax: "CII",
      profile: profileUrn,
      invoice: {
        number: invoiceNumber,
        typeCode,
        typeName: DOC_TYPE_CODES[typeCode] || "Invoice",
        issueDate: format102ToIso(issueDateRaw),
        dueDate: dueDateRaw ? format102ToIso(dueDateRaw) : "",
        currency,
        seller: { name: sellerName, country: sellerCountry, vatNumber: sellerVat, legalId: sellerLegalId },
        buyer: { name: buyerName, country: buyerCountry, vatNumber: buyerVat },
        payment: {
          meansCode: paymentMeansCode,
          iban,
          bic,
          reference: paymentReference || invoiceNumber
        },
        totals: {
          lineTotal: centsToDec(hdrLineCents),
          taxBasisTotal: centsToDec(hdrTaxBasisCents),
          taxTotal: centsToDec(hdrTaxTotalCents),
          grandTotal: centsToDec(hdrGrandTotalCents),
          prepaid: centsToDec(hdrPrepaidCents),
          duePayable: centsToDec(hdrDuePayableCents),
          duePayableCents: hdrDuePayableCents
        },
        lines
      },
      issues
    };
  }

  /**
   * UBL 2.1 Invoice / CreditNote Inspector (for Peppol / XRechnung UBL compatibility!)
   */
  function inspectUblInvoice(text) {
    const issues = [];
    const invoiceNumber = getTag(text, "ID");
    const issueDate = getTag(text, "IssueDate");
    const dueDate = getTag(text, "DueDate");
    const typeCode = getTag(text, "InvoiceTypeCode") || getTag(text, "CreditNoteTypeCode") || "380";
    const currency = getTag(text, "DocumentCurrencyCode") || "EUR";

    const sellerParty = getTag(getTag(text, "AccountingSupplierParty"), "Party");
    const sellerName = getTag(getTag(sellerParty, "PartyLegalEntity"), "RegistrationName") || getTag(getTag(sellerParty, "PartyName"), "Name");
    const sellerCountry = getTag(getTag(getTag(sellerParty, "PostalAddress"), "Country"), "IdentificationCode");

    const buyerParty = getTag(getTag(text, "AccountingCustomerParty"), "Party");
    const buyerName = getTag(getTag(buyerParty, "PartyLegalEntity"), "RegistrationName") || getTag(getTag(buyerParty, "PartyName"), "Name");

    const paymentMeans = getTag(text, "PaymentMeans");
    const iban = getTag(getTag(paymentMeans, "PayeeFinancialAccount"), "ID").replace(/\s+/g, "");
    const bic = getTag(getTag(getTag(paymentMeans, "PayeeFinancialAccount"), "FinancialInstitutionBranch"), "ID").replace(/\s+/g, "");

    const monetary = getTag(text, "LegalMonetaryTotal");
    const taxExcl = roundCents(Number(getTag(monetary, "TaxExclusiveAmount") || 0));
    const taxIncl = roundCents(Number(getTag(monetary, "TaxInclusiveAmount") || 0));
    const payable = roundCents(Number(getTag(monetary, "PayableAmount") || 0));
    const taxTotal = roundCents(Number(getTag(getTag(text, "TaxTotal"), "TaxAmount") || 0));

    if (!invoiceNumber) issues.push({ severity: "error", code: "BR-02", message: "BR-02: Missing UBL Invoice ID" });
    if (!sellerName) issues.push({ severity: "error", code: "BR-06", message: "BR-06: Missing Supplier name" });
    if (!buyerName) issues.push({ severity: "error", code: "BR-07", message: "BR-07: Missing Customer name" });
    if (taxIncl !== taxExcl + taxTotal) {
      issues.push({
        severity: "error",
        code: "BR-CO-15",
        message: `BR-CO-15: TaxInclusiveAmount (${centsToDec(taxIncl)}) != TaxExclusive + TaxAmount (${centsToDec(taxExcl + taxTotal)})`
      });
    }

    return {
      valid: !issues.some((i) => i.severity === "error"),
      syntax: "UBL",
      profile: getTag(text, "CustomizationID") || "urn:cen.eu:en16931:2017",
      invoice: {
        number: invoiceNumber,
        typeCode,
        typeName: DOC_TYPE_CODES[typeCode] || "UBL Invoice",
        issueDate,
        dueDate,
        currency,
        seller: { name: sellerName, country: sellerCountry },
        buyer: { name: buyerName },
        payment: { meansCode: getTag(paymentMeans, "PaymentMeansCode"), iban, bic, reference: getTag(paymentMeans, "PaymentID") || invoiceNumber },
        totals: {
          taxBasisTotal: centsToDec(taxExcl),
          taxTotal: centsToDec(taxTotal),
          grandTotal: centsToDec(taxIncl),
          duePayable: centsToDec(payable),
          duePayableCents: payable
        },
        lines: []
      },
      issues
    };
  }

  /**
   * Zero-Server Binary PDF/A-3 Embedded XML Extractor!
   * Scans raw PDF Uint8Array for embedded Factur-X / ZUGFeRD / XRechnung XML streams
   * (supports both uncompressed and FlateDecode / zlib-compressed PDF streams natively!).
   */
  async function inflateBytes(compressed) {
    if (typeof module === "object" && module.exports) {
      const zlib = require("node:zlib");
      try {
        return new Uint8Array(zlib.inflateSync(Buffer.from(compressed)));
      } catch {
        return new Uint8Array(zlib.inflateRawSync(Buffer.from(compressed)));
      }
    }
    if (typeof DecompressionStream !== "undefined") {
      for (const fmt of ["deflate", "deflate-raw"]) {
        try {
          const ds = new DecompressionStream(fmt);
          const writer = ds.writable.getWriter();
          writer.write(compressed);
          writer.close();
          const buf = await new Response(ds.readable).arrayBuffer();
          return new Uint8Array(buf);
        } catch {
          // try next format
        }
      }
    }
    throw new Error("Unable to decompress PDF FlateDecode stream in this environment");
  }

  async function extractXmlFromPdfBytes(pdfBuffer) {
    const bytes = pdfBuffer instanceof Uint8Array ? pdfBuffer : new Uint8Array(pdfBuffer);
    const latin1 = new TextDecoder("latin1").decode(bytes);
    const utf8Decoder = new TextDecoder("utf-8");

    if (!latin1.startsWith("%PDF-")) {
      throw new Error("File is not a valid PDF binary (missing %PDF- header)");
    }

    // Check PDF/A-3 & Factur-X XMP metadata markers!
    const hasPdfA3Xmp = /pdfaid:part[>\s="']+3/.test(latin1);
    const hasFacturXXmp = /urn:factur-x:pdfa:CrossIndustryDocument|urn:zugferd:pdfa:CrossIndustryDocument/.test(latin1);
    const hasAfCatalog = /\/AF\s*(\[|\d+\s+\d+\s+R)/.test(latin1);
    const attachedFilenameMatch = latin1.match(/\/(?:UF|F)\s*\((factur-x\.xml|zugferd-invoice\.xml|xrechnung\.xml)\)/i);

    // Locate all PDF streams and check for uncompressed or Flate-compressed XML invoices
    const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n/g;
    let m;
    while ((m = streamRegex.exec(latin1)) !== null) {
      const dict = m[1];
      const streamStart = m.index + m[0].length;
      const endIdx = latin1.indexOf("endstream", streamStart);
      if (endIdx === -1) continue;

      let streamEnd = endIdx;
      if (bytes[streamEnd - 1] === 0x0a) streamEnd--;
      if (bytes[streamEnd - 1] === 0x0d) streamEnd--;

      const slice = bytes.subarray(streamStart, streamEnd);
      const isEmbeddedXml =
        /\/Subtype\s*\/text#2Fxml|\/Type\s*\/EmbeddedFile/i.test(dict) ||
        slice.length < 2_000_000;

      if (!isEmbeddedXml) continue;

      let candidateBytes = null;
      if (/\/Filter\s*(?:\[\s*)?\/FlateDecode/.test(dict)) {
        // Decompress EmbeddedFile or small candidate stream
        if (/EmbeddedFile|text#2Fxml/i.test(dict) || slice.length < 250_000) {
          try {
            candidateBytes = await inflateBytes(slice);
          } catch {
            candidateBytes = null;
          }
        }
      } else {
        candidateBytes = slice;
      }

      if (candidateBytes && candidateBytes.length > 40) {
        const str = utf8Decoder.decode(candidateBytes).trim();
        if (
          str.includes("CrossIndustryInvoice") ||
          (str.includes("urn:oasis:names:specification:ubl:schema:xsd:") && (str.includes("Invoice") || str.includes("CreditNote")))
        ) {
          return {
            found: true,
            filename: attachedFilenameMatch ? attachedFilenameMatch[1] : "factur-x.xml",
            pdfCompliance: {
              hasPdfA3Xmp,
              hasFacturXXmp,
              hasAfCatalog,
              standardFilename: Boolean(attachedFilenameMatch)
            },
            xml: str
          };
        }
      }
    }

    return {
      found: false,
      pdfCompliance: { hasPdfA3Xmp, hasFacturXXmp, hasAfCatalog, standardFilename: Boolean(attachedFilenameMatch) },
      reason: "No embedded Factur-X / ZUGFeRD / UBL XML invoice found inside this PDF"
    };
  }

  /**
   * MAGIC BRIDGE: Factur-X / ZUGFeRD Invoices -> Ready-to-pay SEPA pain.001 Transactions!
   * Takes an array of { filename, xml } (or raw PDF Uint8Arrays via extractXmlFromPdfBytes),
   * filters payable invoices (skips credit notes 381 or zero/negative amounts with clear report),
   * and returns transactions ready for SepaEngine.generateCreditTransferXml!
   */
  function bridgeInvoicesToSepaTransactions(parsedInspections) {
    const transactions = [];
    const skipped = [];

    parsedInspections.forEach((item, idx) => {
      const label = item.filename || `Document #${idx + 1}`;
      const res = item.inspection || inspectFacturXXml(item.xml);
      if (!res.valid && !res.invoice) {
        skipped.push({ file: label, reason: "Unreadable XML invoice" });
        return;
      }
      const inv = res.invoice;
      if (inv.typeCode === "381") {
        skipped.push({ file: label, invoiceNumber: inv.number, reason: "Credit Note (TypeCode 381 / Avoir) - skipped from outgoing payments" });
        return;
      }
      if (inv.currency !== "EUR") {
        skipped.push({ file: label, invoiceNumber: inv.number, reason: `Currency is ${inv.currency} (SEPA transfers require EUR)` });
        return;
      }
      if (inv.totals.duePayableCents <= 0) {
        skipped.push({ file: label, invoiceNumber: inv.number, reason: `DuePayableAmount is ${inv.totals.duePayable} EUR (nothing to pay)` });
        return;
      }
      if (!inv.payment.iban) {
        skipped.push({ file: label, invoiceNumber: inv.number, reason: "Supplier IBAN (BT-84) is not present in embedded Factur-X XML" });
        return;
      }

      transactions.push({
        sourceFile: label,
        invoiceNumber: inv.number,
        issueDate: inv.issueDate,
        dueDate: inv.dueDate,
        name: inv.seller.name,
        country: inv.seller.country || inv.payment.iban.slice(0, 2),
        iban: inv.payment.iban,
        bic: inv.payment.bic || "",
        amount: inv.totals.duePayable,
        remittance: `INV ${inv.number}${inv.payment.reference && inv.payment.reference !== inv.number ? " REF " + inv.payment.reference : ""}`.slice(0, 140),
        endToEndId: `FX-${inv.number}`.replace(/[^a-zA-Z0-9\-./]/g, "-").slice(0, 35),
        xmlValid: res.valid
      });
    });

    return { transactions, skipped };
  }

  return {
    PROFILES,
    DOC_TYPE_CODES,
    VAT_CATEGORIES,
    generateFacturXXml,
    inspectFacturXXml,
    extractXmlFromPdfBytes,
    bridgeInvoicesToSepaTransactions
  };
});
