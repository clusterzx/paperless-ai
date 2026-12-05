/**
 * Test archive for the classification evaluation: a household archive with the filing habits of its
 * owner (short correspondent names that differ from the letterheads, own tag names, tag pairs such as
 * "Gesundheit" + "Steuer" for the certificate that goes to the tax return). A history that the
 * archive already holds, and new documents to file: most from known senders, some from senders the
 * archive has never seen (the similar documents cannot know those).
 *
 * Deterministic (seeded): every run sees the same documents. All names, addresses and numbers are
 * made up.
 */

export interface Filing {
  correspondent: string;
  type: string;
  tags: string[];
}

export interface EvalDoc {
  id: number;
  template: string;
  filename: string;
  content: string;
  gold: Filing;
  /** The correspondent is in the history. */
  known: boolean;
  /** For a new correspondent: names that count as right (lowercase parts, one is enough). */
  aliases?: string[];
}

// ------------------------------------------------------------------ helpers

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type R = () => number;
const pick = <T>(r: R, xs: T[]): T => xs[Math.floor(r() * xs.length)];
const int = (r: R, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const money = (v: number) => `${v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')} €`;
const pad = (n: number) => String(n).padStart(2, '0');
function date(r: R, from = 2023, to = 2026): { d: Date; s: string } {
  const d = new Date(int(r, from, to), int(r, 0, 11), int(r, 1, 28));
  return { d, s: `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}` };
}
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monthOf = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const num = (r: R, len: number) => Array.from({ length: len }, () => int(r, 0, 9)).join('');

const OWNER = ['Thomas Becker', 'Familie Becker', 'Sabine Becker'];
const address = (r: R) => `${pick(r, OWNER)}\nLindenstraße 12\n80331 München`;

/** Scanner noise in some documents: lost umlauts, merged letters, broken lines. */
function ocrNoise(r: R, text: string): string {
  return text
    .split('\n')
    .map((line) => {
      let l = line;
      if (r() < 0.3) l = l.replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ä/g, 'a');
      if (r() < 0.2) l = l.replace(/rn/g, 'm');
      if (r() < 0.15) l = l.replace(/l/g, '1');
      if (r() < 0.1 && l.length > 30) l = `${l.slice(0, 20)}\n${l.slice(20)}`;
      return l;
    })
    .join('\n');
}

// ------------------------------------------------------------------ templates

interface Template {
  id: string;
  filing: Filing;
  /** File name as a scanner or download names it. */
  filename: (r: R) => string;
  text: (r: R) => string;
}

const scan = (r: R) => `scan_${num(r, 4)}.pdf`;

const TEMPLATES: Template[] = [
  // Stadtwerke München: the letterhead says "SWM Versorgungs GmbH"
  {
    id: 'swm-abschlag',
    filing: { correspondent: 'Stadtwerke München', type: 'Rechnung', tags: ['Energie', 'Wohnung'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      const v = int(r, 48, 135);
      return `SWM Versorgungs GmbH · Emmy-Noether-Straße 2 · 80992 München
${address(r)}
Vertragskonto ${num(r, 10)}                                  ${d.s}
Ihre Abschlagsrechnung ${pick(r, ['Strom', 'Strom und Erdgas', 'M-Strom privat'])}
Sehr geehrte Kundin, sehr geehrter Kunde,
für den Zeitraum ab ${monthOf(d.d)} betragen Ihre monatlichen Abschläge ${money(v)}.
Der Betrag wird ${pick(r, ['zum 15. eines Monats von Ihrem Konto abgebucht', 'per SEPA-Lastschrift eingezogen'])}.
Zählernummer ${num(r, 8)}, voraussichtlicher Jahresverbrauch ${int(r, 1400, 4200)} kWh.
Mit freundlichen Grüßen
Ihre SWM`;
    },
  },
  {
    id: 'swm-jahres',
    filing: { correspondent: 'Stadtwerke München', type: 'Abrechnung', tags: ['Energie', 'Wohnung'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      const kwh = int(r, 1500, 4300);
      const total = kwh * 0.34 + 140;
      const paid = total + int(r, -120, 120);
      return `SWM Versorgungs GmbH
${address(r)}
Jahresverbrauchsabrechnung ${d.d.getFullYear() - 1}/${d.d.getFullYear()}           Datum ${d.s}
Abrechnungszeitraum: 01.${pad(d.d.getMonth() + 1)}.${d.d.getFullYear() - 1} bis ${d.s}
Verbrauch Strom: ${kwh} kWh · Arbeitspreis 34,00 ct/kWh · Grundpreis 140,00 €/Jahr
Rechnungsbetrag ${money(total)} · geleistete Abschläge ${money(paid)}
${paid > total ? `Ihr Guthaben von ${money(paid - total)} erstatten wir auf Ihr Konto.` : `Bitte überweisen Sie den Nachzahlungsbetrag von ${money(total - paid)} bis ${date(r).s}.`}
Ihre neuen Abschläge: ${money(total / 12)} monatlich.`;
    },
  },
  {
    id: 'swm-preis',
    filing: { correspondent: 'Stadtwerke München', type: 'Mitteilung', tags: ['Energie'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `SWM Versorgungs GmbH · Kundenservice
${address(r)}
${d.s}
Preisanpassung zum ${pick(r, ['01.01.', '01.04.', '01.07.'])}${d.d.getFullYear() + 1}
Sehr geehrte Damen und Herren,
aufgrund gestiegener Netzentgelte und Beschaffungskosten passen wir den Arbeitspreis Ihres Tarifs ${pick(r, ['M-Strom privat', 'M-Erdgas privat'])} an.
Neuer Arbeitspreis: ${int(r, 29, 41)},${num(r, 2)} ct/kWh brutto. Der Grundpreis bleibt unverändert.
Sie haben ein Sonderkündigungsrecht bis zum Inkrafttreten der Änderung.`;
    },
  },
  // Telekom
  {
    id: 'tk-rechnung',
    filing: { correspondent: 'Telekom', type: 'Rechnung', tags: ['Internet & Telefon'] },
    filename: (r) => `Rechnung_${num(r, 9)}.pdf`,
    text: (r) => {
      const d = date(r);
      return `Telekom Deutschland GmbH · Landgrabenweg 151 · 53227 Bonn
${address(r)}
Ihre Rechnung für ${monthOf(d.d)}
Rechnungsdatum ${d.s} · Kundennummer ${num(r, 10)} · Rechnungsnummer ${num(r, 12)}
${pick(r, ['MagentaZuhause L', 'MagentaZuhause M', 'MagentaZuhause XL'])} ${money(int(r, 39, 60) + 0.95)}
Router-Miete Speedport ${money(6.95)}
Summe brutto ${money(int(r, 46, 68) + 0.9)}. Der Betrag wird am ${date(r).s} von Ihrem Konto abgebucht.`;
    },
  },
  {
    id: 'tk-vertrag',
    filing: { correspondent: 'Telekom', type: 'Vertrag', tags: ['Internet & Telefon', 'Verträge'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Telekom Deutschland GmbH
${address(r)}
Auftragsbestätigung · ${d.s}
Vielen Dank für Ihren Auftrag. Wir bestätigen den Wechsel in den Tarif ${pick(r, ['MagentaZuhause XL', 'MagentaZuhause L mit Glasfaser'])}.
Mindestvertragslaufzeit 24 Monate ab Bereitstellung am ${date(r).s}. Monatlicher Grundpreis ${money(int(r, 44, 70) + 0.95)}.
Ihr Widerrufsrecht und die Leistungsbeschreibung finden Sie in der Anlage.`;
    },
  },
  // Vodafone
  {
    id: 'vf-rechnung',
    filing: { correspondent: 'Vodafone', type: 'Rechnung', tags: ['Internet & Telefon', 'Handy'] },
    filename: (r) => `Vodafone_Rechnung_${num(r, 7)}.pdf`,
    text: (r) => {
      const d = date(r);
      return `Vodafone GmbH · Ferdinand-Braun-Platz 1 · 40549 Düsseldorf
${address(r)}
Mobilfunk-Rechnung ${monthOf(d.d)} · Rechnungsdatum ${d.s}
Rufnummer 0172 ${num(r, 7)} · Tarif ${pick(r, ['GigaMobil M', 'GigaMobil S', 'Red 20 GB'])}
Monatlicher Paketpreis ${money(int(r, 19, 45) + 0.99)}, Verbindungen außerhalb des Pakets ${money(int(r, 0, 9) + 0.49)}
Gesamtbetrag ${money(int(r, 20, 55) + 0.48)}, Abbuchung per Lastschrift.`;
    },
  },
  {
    id: 'vf-mahnung',
    filing: { correspondent: 'Vodafone', type: 'Mahnung', tags: ['Internet & Telefon', 'Handy'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Vodafone GmbH
${address(r)}
${d.s} · Kundennummer ${num(r, 9)}
Zahlungserinnerung
Leider konnten wir den Betrag Ihrer Mobilfunk-Rechnung vom ${date(r).s} über ${money(int(r, 20, 55) + 0.48)} nicht abbuchen.
Bitte überweisen Sie den offenen Betrag zuzüglich Rücklastschriftgebühr ${money(3.5)} bis zum ${date(r).s}.
Sollten Sie bereits gezahlt haben, betrachten Sie dieses Schreiben als gegenstandslos.`;
    },
  },
  // Allianz
  {
    id: 'al-kfz',
    filing: { correspondent: 'Allianz', type: 'Rechnung', tags: ['Auto', 'Versicherung'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Allianz Versicherungs-AG · 10850 Berlin
${address(r)}
Beitragsrechnung zu Ihrer Kfz-Versicherung · ${d.s}
Versicherungsschein-Nr. AS-${num(r, 9)} · Kennzeichen M-${pick(r, ['TB', 'SB', 'KB'])} ${int(r, 100, 9999)}
Haftpflicht SF ${int(r, 3, 25)} ${money(int(r, 180, 420))} · Vollkasko SF ${int(r, 2, 20)} ${money(int(r, 150, 520))}
Jahresbeitrag ${money(int(r, 360, 900) + 0.4)}, fällig zum ${pick(r, ['01.01.', '01.03.'])}${d.d.getFullYear() + 1}.`;
    },
  },
  {
    id: 'al-hausrat',
    filing: { correspondent: 'Allianz', type: 'Police', tags: ['Versicherung', 'Wohnung'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Allianz Versicherungs-AG
${address(r)}
Versicherungsschein Hausratversicherung · ausgestellt am ${d.s}
Versicherungsnummer HR-${num(r, 9)} · Versicherungsort Lindenstraße 12, 80331 München
Versicherungssumme ${money(int(r, 40, 90) * 1000)}, Wohnfläche ${int(r, 60, 120)} m², Selbstbeteiligung ${money(150)}
Eingeschlossen: Fahrraddiebstahl, Überspannung. Beginn ${date(r).s}, Laufzeit ein Jahr mit Verlängerung.`;
    },
  },
  // HUK-Coburg (few in the history)
  {
    id: 'huk-haft',
    filing: { correspondent: 'HUK-Coburg', type: 'Rechnung', tags: ['Versicherung'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `HUK-COBURG Haftpflicht-Unterstützungs-Kasse kraftfahrender Beamter Deutschlands a. G. in Coburg
${address(r)}
Beitragsrechnung Privathaftpflichtversicherung · ${d.s}
Vertragsnummer ${num(r, 3)}/${num(r, 6)}-${pick(r, ['K', 'L'])} · Tarif Familie, Deckungssumme 10 Mio. €
Jahresbeitrag ${money(int(r, 55, 110) + 0.12)} zum ${date(r).s}. Wir buchen den Beitrag von Ihrem Konto ab.`;
    },
  },
  // Finanzamt
  {
    id: 'fa-bescheid',
    filing: { correspondent: 'Finanzamt', type: 'Bescheid', tags: ['Steuer'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      const refund = r() < 0.7;
      return `Finanzamt München · Abteilung II · Deroystraße 18 · 80335 München
${address(r)}
Steuernummer 1${num(r, 2)}/${num(r, 3)}/${num(r, 5)} · ${d.s}
Bescheid für ${d.d.getFullYear() - 1} über Einkommensteuer, Solidaritätszuschlag und Kirchensteuer
Festgesetzt werden Einkommensteuer ${money(int(r, 6000, 21000))}, Solidaritätszuschlag 0,00 €.
${refund ? `Erstattung: ${money(int(r, 150, 2400))}. Der Betrag wird auf Ihr Konto überwiesen.` : `Nachzahlung: ${money(int(r, 80, 900))}, fällig am ${date(r).s}.`}
Rechtsbehelfsbelehrung: Einspruch innerhalb eines Monats nach Bekanntgabe.`;
    },
  },
  {
    id: 'fa-anfrage',
    filing: { correspondent: 'Finanzamt', type: 'Brief', tags: ['Steuer'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Finanzamt München
${address(r)}
${d.s} · Steuernummer 1${num(r, 2)}/${num(r, 3)}/${num(r, 5)}
Einkommensteuererklärung ${d.d.getFullYear() - 1} · Rückfrage
Sehr geehrte Damen und Herren,
zur Bearbeitung Ihrer Steuererklärung benötige ich noch ${pick(r, ['Nachweise über die geltend gemachten Handwerkerleistungen', 'Belege zu den Fahrtkosten', 'die Bescheinigung über Kinderbetreuungskosten'])}.
Bitte reichen Sie die Unterlagen bis zum ${date(r).s} ein. Mit freundlichen Grüßen, im Auftrag ${pick(r, ['Huber', 'Maier'])}`;
    },
  },
  // AOK
  {
    id: 'aok-beitrag',
    filing: { correspondent: 'AOK', type: 'Bescheinigung', tags: ['Gesundheit', 'Steuer'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `AOK Bayern · Die Gesundheitskasse · Direktion München
${address(r)}
${d.s}
Bescheinigung über die Beiträge zur Kranken- und Pflegeversicherung für ${d.d.getFullYear() - 1}
zur Vorlage beim Finanzamt nach § 10 Abs. 1 Nr. 3 EStG
Krankenversicherung (Basisabsicherung) ${money(int(r, 2400, 5200))} · Pflegeversicherung ${money(int(r, 500, 1100))}
Versichertennummer ${pick(r, ['A', 'B', 'K'])}${num(r, 9)}`;
    },
  },
  {
    id: 'aok-info',
    filing: { correspondent: 'AOK', type: 'Mitteilung', tags: ['Gesundheit'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `AOK Bayern
${address(r)}
${d.s}
${pick(r, ['Ihr Bonusprogramm', 'Neue Leistungen ab dem kommenden Jahr', 'Änderung des Zusatzbeitrags'])}
Liebe Versicherte, lieber Versicherter,
${pick(r, [`Sie haben im vergangenen Jahr ${int(r, 3, 9)} Maßnahmen nachgewiesen. Ihre Prämie von ${money(int(r, 30, 120))} überweisen wir in den nächsten Tagen.`, `der Zusatzbeitrag steigt ab dem 01.01.${d.d.getFullYear() + 1} auf ${int(r, 1, 3)},${num(r, 1)} %.`, 'ab sofort übernehmen wir die professionelle Zahnreinigung einmal im Jahr bis 60 €.'])}
Ihre AOK Bayern`;
    },
  },
  // Amazon
  {
    id: 'amz-rechnung',
    filing: { correspondent: 'Amazon', type: 'Rechnung', tags: ['Einkauf'] },
    filename: (r) => `Rechnung_${pick(r, ['DE', 'INV-DE'])}${num(r, 9)}.pdf`,
    text: (r) => {
      const d = date(r);
      return `Amazon EU S.à r.l., Niederlassung Deutschland · Marcel-Breuer-Straße 12 · 80807 München
Rechnung · Rechnungsdatum ${d.s} · Bestellnummer 302-${num(r, 7)}-${num(r, 7)}
Lieferadresse: ${address(r).replace(/\n/g, ', ')}
1 × ${pick(r, ['USB-C Ladegerät 65 W', 'Kaffeebohnen 1 kg', 'Bluetooth Kopfhörer', 'Druckerpatronen Multipack', 'Kinderbuch'])} ${money(int(r, 9, 89) + 0.99)}
Gesamtbetrag inkl. 19 % USt. ${money(int(r, 9, 89) + 0.99)} · Zahlungsart: Kreditkarte`;
    },
  },
  {
    id: 'amz-gutschrift',
    filing: { correspondent: 'Amazon', type: 'Gutschrift', tags: ['Einkauf'] },
    filename: (r) => `Gutschrift_${num(r, 9)}.pdf`,
    text: (r) => {
      const d = date(r);
      return `Amazon EU S.à r.l., Niederlassung Deutschland
Gutschrift · Datum ${d.s} · zur Bestellung 302-${num(r, 7)}-${num(r, 7)}
Wir haben Ihre Rücksendung erhalten: 1 × ${pick(r, ['Laufschuhe Gr. 43', 'Wasserkocher', 'Smartwatch-Armband'])}
Erstattungsbetrag ${money(int(r, 12, 140) + 0.9)} auf das ursprüngliche Zahlungsmittel.`;
    },
  },
  // Sparkasse
  {
    id: 'sk-auszug',
    filing: { correspondent: 'Sparkasse', type: 'Kontoauszug', tags: ['Bank'] },
    filename: (r) => `Kontoauszug_${num(r, 3)}.pdf`,
    text: (r) => {
      const d = date(r);
      const lines = Array.from({ length: 4 }, () => `${date(r).s} ${pick(r, ['Lastschrift SWM Versorgungs GmbH', 'Gehalt Brenner & Vogt', 'Kartenzahlung REWE', 'Dauerauftrag Miete', 'Lastschrift Telekom'])} ${money(int(r, 10, 2900))}`);
      return `Stadtsparkasse München
Kontoauszug ${int(r, 1, 12)}/${d.d.getFullYear()} · IBAN DE${num(r, 2)} 7015 0000 ${num(r, 4)} ${num(r, 4)} ${num(r, 2)}
${pick(r, OWNER)} · Girokonto
${lines.join('\n')}
Alter Kontostand ${money(int(r, 300, 6000))} · Neuer Kontostand ${money(int(r, 300, 6000))}`;
    },
  },
  {
    id: 'sk-entgelt',
    filing: { correspondent: 'Sparkasse', type: 'Mitteilung', tags: ['Bank'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Stadtsparkasse München · Sparkassenstraße 2 · 80331 München
${address(r)}
${d.s}
${pick(r, ['Entgeltinformation für Ihr Girokonto', 'Änderung des Preis- und Leistungsverzeichnisses'])}
Der Kontoführungspreis für das Modell ${pick(r, ['Giro Klassik', 'Giro Komfort'])} beträgt ab ${date(r).s} ${money(int(r, 5, 12) + 0.9)} monatlich.
Wenn Sie nicht bis zum Inkrafttreten widersprechen, gilt Ihre Zustimmung als erteilt.`;
    },
  },
  // Employer
  {
    id: 'bv-gehalt',
    filing: { correspondent: 'Brenner & Vogt', type: 'Gehaltsabrechnung', tags: ['Arbeit', 'Gehalt'] },
    filename: (r) => `Entgelt_${num(r, 6)}.pdf`,
    text: (r) => {
      const d = date(r);
      const brutto = int(r, 4200, 6400);
      return `Brenner & Vogt Software GmbH · Personalabteilung
Abrechnung der Brutto/Netto-Bezüge für ${monthOf(d.d)}
Personalnummer ${num(r, 5)} · Thomas Becker · Steuerklasse ${pick(r, ['III', 'IV'])}
Gehalt ${money(brutto)} · Lohnsteuer ${money(brutto * 0.16)} · Kirchensteuer ${money(brutto * 0.012)}
KV ${money(brutto * 0.081)} · RV ${money(brutto * 0.093)} · AV ${money(brutto * 0.013)} · PV ${money(brutto * 0.017)}
Auszahlungsbetrag ${money(brutto * 0.62)} · Überweisung auf DE${num(r, 2)} ****${num(r, 4)}`;
    },
  },
  {
    id: 'bv-lsb',
    filing: { correspondent: 'Brenner & Vogt', type: 'Bescheinigung', tags: ['Arbeit', 'Steuer'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Ausdruck der elektronischen Lohnsteuerbescheinigung für ${d.d.getFullYear() - 1}
Arbeitgeber: Brenner & Vogt Software GmbH, Steuernummer ${num(r, 3)}/${num(r, 3)}/${num(r, 5)}
Arbeitnehmer: Thomas Becker · Identifikationsnummer ${num(r, 11)}
3. Bruttoarbeitslohn ${money(int(r, 52000, 76000))} · 4. Einbehaltene Lohnsteuer ${money(int(r, 8000, 15000))}
22. Arbeitgeberanteil zur gesetzlichen Rentenversicherung ${money(int(r, 4500, 7000))}
Übermittelt an die Finanzverwaltung am ${d.s}.`;
    },
  },
  // Landlord
  {
    id: 'hv-nk',
    filing: { correspondent: 'Hausverwaltung Schneider', type: 'Abrechnung', tags: ['Wohnung', 'Nebenkosten'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Hausverwaltung Schneider & Partner GbR · Rosenheimer Straße 40 · 81669 München
${address(r)}
${d.s}
Betriebskostenabrechnung für den Zeitraum 01.01. bis 31.12.${d.d.getFullYear() - 1}
Objekt Lindenstraße 12, Wohnung ${int(r, 1, 14)}, Wohnfläche ${int(r, 60, 110)} m²
Grundsteuer ${money(int(r, 150, 400))} · Wasser/Abwasser ${money(int(r, 200, 600))} · Müllabfuhr ${money(int(r, 90, 250))} · Hausmeister ${money(int(r, 120, 380))}
Ihr Anteil ${money(int(r, 1400, 2800))} · Vorauszahlungen ${money(int(r, 1400, 2800))}
Bitte gleichen Sie den Saldo innerhalb von 30 Tagen aus.`;
    },
  },
  {
    id: 'hv-miet',
    filing: { correspondent: 'Hausverwaltung Schneider', type: 'Brief', tags: ['Wohnung', 'Verträge'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Hausverwaltung Schneider & Partner GbR
${address(r)}
${d.s}
Mieterhöhung nach § 558 BGB für die Wohnung Lindenstraße 12
Sehr geehrte Mieter,
im Auftrag der Eigentümerin bitten wir um Zustimmung zur Erhöhung der Nettokaltmiete von ${money(int(r, 900, 1200))} auf ${money(int(r, 1210, 1350))} ab dem ${date(r).s}.
Die neue Miete liegt innerhalb der ortsüblichen Vergleichsmiete laut Mietspiegel München.`;
    },
  },
  // Doctor
  {
    id: 'doc-rechnung',
    filing: { correspondent: 'Dr. Hoffmann', type: 'Rechnung', tags: ['Gesundheit'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Praxis Dr. med. Lena Hoffmann · Fachärztin für Allgemeinmedizin · Sendlinger Straße 9 · 80331 München
${address(r)}
Rechnung Nr. ${num(r, 5)} · ${d.s} · Privatliquidation nach GOÄ
Behandlung am ${date(r).s}: Ziffer 1 Beratung, Ziffer 5 symptombezogene Untersuchung, Ziffer 250 Blutentnahme
Rechnungsbetrag ${money(int(r, 25, 180) + 0.86)}. Bitte überweisen Sie innerhalb von 30 Tagen.`;
    },
  },
  {
    id: 'doc-befund',
    filing: { correspondent: 'Dr. Hoffmann', type: 'Befund', tags: ['Gesundheit'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Praxis Dr. med. Lena Hoffmann
Patient: ${pick(r, ['Thomas Becker', 'Sabine Becker'])}, geb. ${pad(int(r, 1, 28))}.${pad(int(r, 1, 12))}.19${int(r, 70, 92)}
${pick(r, ['Laborbefund', 'Befundbericht'])} vom ${d.s}
Hämoglobin ${int(r, 12, 16)},${num(r, 1)} g/dl · Leukozyten ${int(r, 4, 9)},${num(r, 1)} /nl · TSH ${int(r, 0, 3)},${num(r, 2)} mU/l
Beurteilung: ${pick(r, ['Werte im Normbereich.', 'leicht erhöhte Entzündungswerte, Kontrolle in zwei Wochen.'])}`;
    },
  },
  // ADAC (few in the history)
  {
    id: 'adac-beitrag',
    filing: { correspondent: 'ADAC', type: 'Rechnung', tags: ['Auto', 'Mitgliedschaft'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `ADAC e.V. · Hansastraße 19 · 80686 München
${address(r)}
Beitragsrechnung · ${d.s} · Mitgliedsnummer ${num(r, 9)}
${pick(r, ['ADAC Plus-Mitgliedschaft', 'ADAC Premium-Mitgliedschaft'])} für ${d.d.getFullYear() + 1}: ${money(pick(r, [94, 139]))}
Der Beitrag wird zum ${date(r).s} abgebucht.`;
    },
  },
  // Rundfunkbeitrag (the owner calls it that)
  {
    id: 'rb-fest',
    filing: { correspondent: 'Rundfunkbeitrag', type: 'Bescheid', tags: ['Wohnung', 'Gebühren'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `ARD ZDF Deutschlandradio Beitragsservice · 50656 Köln
${address(r)}
${d.s} · Beitragsnummer ${num(r, 3)} ${num(r, 3)} ${num(r, 3)}
Zahlungsaufforderung
Für die Wohnung Lindenstraße 12 sind Rundfunkbeiträge für ${pick(r, ['das erste Quartal', 'das zweite Quartal', 'das zweite Halbjahr'])} ${d.d.getFullYear()} in Höhe von ${money(pick(r, [55.08, 110.16]))} fällig.`;
    },
  },
  // FitX (few)
  {
    id: 'fitx-rech',
    filing: { correspondent: 'FitX', type: 'Rechnung', tags: ['Freizeit', 'Mitgliedschaft'] },
    filename: (r) => `FitX_${num(r, 8)}.pdf`,
    text: (r) => {
      const d = date(r);
      return `FitX Deutschland GmbH · Rathenauplatz 2 · 45127 Essen
Rechnung ${monthOf(d.d)} · Mitgliedsnummer ${num(r, 8)} · Studio München-Pasing
Mitgliedsbeitrag ${money(pick(r, [19.99, 24.99]))} · Servicepauschale ${money(pick(r, [0, 14.99]))}
Abbuchung am ${date(r).s}.`;
    },
  },
  // Kita (few)
  {
    id: 'kita-geb',
    filing: { correspondent: 'Kita Sonnenschein', type: 'Bescheid', tags: ['Kinder'] },
    filename: scan,
    text: (r) => {
      const d = date(r);
      return `Landeshauptstadt München · Referat für Bildung und Sport · Kita Sonnenschein
${address(r)}
${d.s}
Gebührenbescheid für die Betreuung von ${pick(r, ['Emma', 'Paul'])} Becker
Buchungszeit ${pick(r, ['7 bis 8 Stunden', '8 bis 9 Stunden'])} täglich, Besuchsgebühr ${money(int(r, 0, 120))}, Verpflegungsgeld ${money(int(r, 60, 90))} monatlich ab ${date(r).s}.`;
    },
  },
];

/** Senders the history does not have: only in the new documents. */
const NEW_TEMPLATES: (Template & { aliases: string[] })[] = [
  {
    id: 'new-zahnarzt',
    aliases: ['weber'],
    filing: { correspondent: 'Zahnarztpraxis Dr. Weber', type: 'Rechnung', tags: ['Gesundheit'] },
    filename: scan,
    text: (r) => `Zahnarztpraxis Dr. Michael Weber · Leopoldstraße 88 · 80802 München
${address(r)}
Rechnung ${num(r, 6)} vom ${date(r).s} · Behandlung nach GOZ
Professionelle Zahnreinigung (GOZ 1040) ${money(int(r, 80, 130))} · Füllungstherapie ${money(int(r, 60, 240))}
Gesamt ${money(int(r, 140, 370) + 0.43)}`,
  },
  {
    id: 'new-ikea',
    aliases: ['ikea'],
    filing: { correspondent: 'IKEA', type: 'Rechnung', tags: ['Einkauf', 'Wohnung'] },
    filename: (r) => `IKEA_${num(r, 10)}.pdf`,
    text: (r) => `IKEA Deutschland GmbH & Co. KG · Einrichtungshaus München-Brunnthal
Rechnung · ${date(r).s} · Auftrag ${num(r, 9)}
${pick(r, ['KALLAX Regal weiß', 'MALM Kommode 6 Schubladen', 'BILLY Bücherregal'])} ${money(int(r, 59, 199))} · Lieferservice ${money(49)}
Summe ${money(int(r, 108, 248))} inkl. MwSt.`,
  },
  {
    id: 'new-bahn',
    aliases: ['bahn', 'db '],
    filing: { correspondent: 'Deutsche Bahn', type: 'Rechnung', tags: ['Reise'] },
    filename: (r) => `Buchung_${num(r, 12)}.pdf`,
    text: (r) => `DB Fernverkehr AG · Online-Ticket
Rechnung zu Auftrag ${num(r, 12)} · ${date(r).s}
Fahrt München Hbf → ${pick(r, ['Berlin Hbf', 'Hamburg Hbf', 'Köln Hbf'])}, ICE ${int(r, 500, 1999)}, ${int(r, 1, 2)} Erwachsene, Flexpreis
Gesamtpreis ${money(int(r, 89, 260) + 0.9)} inkl. 7 % MwSt.`,
  },
  {
    id: 'new-autohaus',
    aliases: ['huber'],
    filing: { correspondent: 'Autohaus Huber', type: 'Rechnung', tags: ['Auto'] },
    filename: scan,
    text: (r) => `Autohaus Huber GmbH · Freisinger Landstraße 21 · 80939 München
${address(r)}
Werkstattrechnung ${num(r, 6)} · ${date(r).s} · Kennzeichen M-TB ${int(r, 100, 9999)}
Inspektion nach Herstellervorgabe ${money(int(r, 180, 320))} · Bremsbeläge vorn ${money(int(r, 120, 260))} · HU/AU ${money(139)}
Gesamtbetrag ${money(int(r, 440, 720) + 0.5)}`,
  },
  {
    id: 'new-bibliothek',
    aliases: ['bibliothek', 'bücherei'],
    filing: { correspondent: 'Stadtbibliothek München', type: 'Mahnung', tags: ['Freizeit'] },
    filename: scan,
    text: (r) => `Münchner Stadtbibliothek · Am Gasteig
${address(r)}
${date(r).s} · Ausweisnummer ${num(r, 10)}
Erinnerung: Die Leihfrist für "${pick(r, ['Der Gruffelo', 'Kochen für Familien', 'Reiseführer Gardasee'])}" ist abgelaufen.
Bitte geben Sie das Medium zurück. Säumnisgebühr bisher ${money(int(r, 1, 6))}.`,
  },
  {
    id: 'new-devk',
    aliases: ['devk'],
    filing: { correspondent: 'DEVK', type: 'Police', tags: ['Versicherung', 'Auto'] },
    filename: scan,
    text: (r) => `DEVK Allgemeine Versicherungs-AG · 50729 Köln
${address(r)}
Versicherungsschein Kfz-Versicherung · ${date(r).s}
Versicherungsnummer ${num(r, 10)} · Fahrzeug VW Golf, Kennzeichen M-SB ${int(r, 100, 9999)}
Haftpflicht und Teilkasko ab ${date(r).s}, Jahresbeitrag ${money(int(r, 300, 700) + 0.2)}`,
  },
  {
    id: 'new-swaugsburg',
    aliases: ['augsburg'],
    filing: { correspondent: 'Stadtwerke Augsburg', type: 'Rechnung', tags: ['Energie', 'Wohnung'] },
    filename: scan,
    text: (r) => `Stadtwerke Augsburg Energie GmbH · Hoher Weg 1 · 86152 Augsburg
${pick(r, OWNER)}\nFerienwohnung Am Lech 4\n86150 Augsburg
Abschlagsplan Strom · ${date(r).s} · Vertragskonto ${num(r, 10)}
Ihre monatlichen Abschläge betragen ${money(int(r, 30, 60))}, Zählernummer ${num(r, 8)}.`,
  },
  {
    id: 'new-maler',
    aliases: ['kraus'],
    filing: { correspondent: 'Malerbetrieb Kraus', type: 'Rechnung', tags: ['Wohnung'] },
    filename: scan,
    text: (r) => `Malerbetrieb Kraus · Meisterbetrieb · Fürstenrieder Straße 150 · 81377 München
${address(r)}
Rechnung ${num(r, 4)}/${date(r).d.getFullYear()} · ${date(r).s}
Wohnung Lindenstraße 12: Wände und Decken gestrichen, ${int(r, 40, 120)} m², Material und Arbeitslohn
Netto ${money(int(r, 900, 2600))} · zzgl. 19 % MwSt. · Arbeitskosten für die Steuererklärung ausgewiesen: ${money(int(r, 600, 1800))}`,
  },
];

/** How many documents of each template the archive already holds (monthly letters more often). */
const HISTORY_COUNT: Record<string, number> = {
  'swm-abschlag': 10,
  'tk-rechnung': 10,
  'vf-rechnung': 8,
  'sk-auszug': 10,
  'bv-gehalt': 10,
  'amz-rechnung': 9,
  'huk-haft': 3,
  'adac-beitrag': 3,
  'rb-fest': 3,
  'fitx-rech': 3,
  'kita-geb': 3,
};
const DEFAULT_HISTORY = 5;
/** New documents per known template, and per new sender. */
const TEST_PER_TEMPLATE = 2;
const TEST_PER_NEW = 2;

/** `maxHistory`: at most this many documents per template in the archive (a young archive). */
export function buildCorpus(seed = 1096, maxHistory = Infinity): { history: EvalDoc[]; test: EvalDoc[] } {
  const r = rng(seed);
  let id = 1;
  const make = (t: Template, known: boolean, aliases?: string[]): EvalDoc => {
    const raw = t.text(r);
    return {
      id: id++,
      template: t.id,
      filename: t.filename(r),
      content: r() < 0.25 ? ocrNoise(r, raw) : raw,
      gold: t.filing,
      known,
      ...(aliases ? { aliases } : {}),
    };
  };
  const history: EvalDoc[] = [];
  for (const t of TEMPLATES) for (let i = 0; i < Math.min(maxHistory, HISTORY_COUNT[t.id] ?? DEFAULT_HISTORY); i++) history.push(make(t, true));
  const test: EvalDoc[] = [];
  for (const t of TEMPLATES) for (let i = 0; i < TEST_PER_TEMPLATE; i++) test.push(make(t, true));
  for (const t of NEW_TEMPLATES) for (let i = 0; i < TEST_PER_NEW; i++) test.push(make(t, false, t.aliases));
  return { history, test };
}
