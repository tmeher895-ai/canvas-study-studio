(() => {
'use strict';

// ============================================================
// ENVIRONMENT & CONSTANTS
// ============================================================
const IS_EXT = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
const SYS_SLIDE = 'Transcribe EXACTLY what is written on this slide—every heading, bullet point, definition, formula, number, and table (format tables in Markdown). Do NOT summarize away key terms, do NOT add outside facts, and do NOT guess blurry text. Mark anything unreadable as [Unclear - Verify Slide #X]. Output ONLY the transcription.';
const SYS_VOICE = 'You are a high-accuracy verbatim speech transcriber for university lectures (including technical acronyms, formulas, numbers, and diverse accents). Transcribe EVERY spoken word faithfully into clean punctuated sentences. Do NOT summarize, do NOT add outside facts, and do NOT hallucinate speech during silence or background music. Mark genuinely unclear words as [inaudible]. If there is NO intelligible human speech in the audio, reply strictly with: NO_SPEECH';

const GEMINI_PRESETS = [
  { id: 'auto', label: 'Auto-Detect Best Flash (Recommended)' },
  { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash (Fast + Audio + Vision)' },
  { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro (Highest Accuracy)' },
  { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash (Multimodal)' },
  { id: 'gemini-flash-latest', label: 'gemini-flash-latest (Latest Alias)' },
  { id: 'gemini-2.0-flash-lite', label: 'gemini-2.0-flash-lite (High Quota)' }
];
const OPENAI_PRESETS = [
  { id: 'gpt-4o-mini', label: 'gpt-4o-mini (Vision + Notes, Fast)' },
  { id: 'gpt-4o', label: 'gpt-4o (Vision + Notes, Best)' }
];

// ============================================================
// HELPERS
// ============================================================
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = (p='id') => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const fmtTime = s => {
  s = Math.max(0, Math.floor(s));
  return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
};
const STOP = new Set(['the','and','for','with','that','this','from','are','was','were','have','has','had','not','but','can','will','into','their','they','them','what','when','where','which','who','how','why','about','your','you','our','all','any','each','more','most','such','than','then','also','only','over','under','between','using','used','use','must','may','per','via','within','without','both','one','two','three','four','five','define','explain','describe','list','state','compare','discuss','briefly','short','note','notes','marks','mark','slide','module','question','answer','exam','given','following','above','below','based']);

function keywordsOf(text, limit=18){
  const freq = new Map();
  String(text || '').toLowerCase().replace(/[^a-z0-9%+-]+/g, ' ').split(/\s+/).forEach(w => {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) return;
    freq.set(w, (freq.get(w) || 0) + 1);
  });
  return [...freq.entries()].sort((a,b) => b[1]-a[1] || b[0].length-a[0].length).slice(0, limit).map(x => x[0]);
}

let toastTimer;
function toast(msg, ms=2600){
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
function say(id, msg, cls=''){
  const el = $(id);
  if (!el) return;
  el.className = 'status' + (cls ? ' ' + cls : '');
  el.innerHTML = msg;
}
function sayText(id, msg, cls=''){
  const el = $(id);
  if (!el) return;
  el.className = 'status' + (cls ? ' ' + cls : '');
  el.textContent = msg;
}

function makeSlideSvg(num, title, lines, accent='#4f46e5'){
  const escXml = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const body = lines.slice(0, 6).map((l, i) =>
    `<text x="48" y="${158 + i*36}" font-family="Segoe UI,Arial,sans-serif" font-size="18" fill="#e2e8f0">${escXml(l.slice(0, 74))}</text>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="420" viewBox="0 0 800 420">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs>
    <rect width="800" height="420" fill="url(#g)"/>
    <rect x="0" y="0" width="800" height="8" fill="${accent}"/>
    <rect x="44" y="34" width="112" height="28" rx="14" fill="${accent}" fill-opacity="0.25" stroke="${accent}" stroke-width="1"/>
    <text x="100" y="53" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="13" font-weight="700" fill="#e0e7ff">SLIDE #${num}</text>
    <text x="756" y="53" text-anchor="end" font-family="Segoe UI,Arial,sans-serif" font-size="13" font-weight="600" fill="#94a3b8">GFTN MODULE · SAMPLE</text>
    <text x="44" y="106" font-family="Segoe UI,Arial,sans-serif" font-size="28" font-weight="700" fill="#ffffff">${escXml(title.slice(0,48))}</text>
    <line x1="44" y1="122" x2="756" y2="122" stroke="#334155" stroke-width="1.5"/>
    ${body}
    <text x="44" y="394" font-family="Segoe UI,Arial,sans-serif" font-size="12" fill="#64748b">Strict Verbatim Capture Demo · Canvas Study Studio</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Safe Markdown -> HTML renderer with [Unclear - Verify Slide #X] highlight
function renderMD(raw){
  let s = String(raw ?? '').replace(/\r\n/g, '\n');
  const blocks = [];
  s = s.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = blocks.length;
    blocks.push(`<pre><code>${esc(code.replace(/\n$/,''))}</code></pre>`);
    return `@@CB_${idx}@@`;
  });
  const lines = s.split('\n');
  let out = [], inUl = false, inOl = false, inTbl = false;
  const close = () => {
    if (inUl){ out.push('</ul>'); inUl = false; }
    if (inOl){ out.push('</ol>'); inOl = false; }
    if (inTbl){ out.push('</tbody></table>'); inTbl = false; }
  };
  const inline = txt => {
    let t = esc(txt);
    t = t.replace(/\[Unclear[^\]]*\]/gi, m => `<span class="unclear-tag">⚠ ${m}</span>`);
    t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
    t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return t;
  };
  for (let i = 0; i < lines.length; i++){
    const line = lines[i], trim = line.trim();
    if (/^@@CB_\d+@@$/.test(trim)){ close(); out.push(trim); continue; }
    if (/^\|.+\|$/.test(trim)){
      if (/^\|[\s:|-]+\|$/.test(trim)) continue;
      const cells = trim.slice(1,-1).split('|').map(c => c.trim());
      if (!inTbl){
        close();
        const nextSep = i+1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i+1].trim());
        out.push('<table>');
        if (nextSep){
          out.push('<thead><tr>' + cells.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
          i++;
        } else {
          out.push('<tbody><tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>');
        }
        inTbl = true;
      } else {
        out.push('<tr>' + cells.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>');
      }
      continue;
    } else if (inTbl){ out.push('</tbody></table>'); inTbl = false; }
    if (!trim){ close(); continue; }
    let m;
    if ((m = trim.match(/^(#{1,4})\s+(.*)$/))){ close(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); }
    else if ((m = trim.match(/^>\s?(.*)$/))){ close(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); }
    else if ((m = trim.match(/^[-*•]\s+(.*)$/))){ if (inOl){ out.push('</ol>'); inOl=false; } if (!inUl){ out.push('<ul>'); inUl=true; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = trim.match(/^\d+[.)]\s+(.*)$/))){ if (inUl){ out.push('</ul>'); inUl=false; } if (!inOl){ out.push('<ol>'); inOl=true; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (/^---+$/.test(trim)){ close(); out.push('<hr style="border:none;border-top:1px solid var(--line);margin:7px 0">'); }
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join('\n').replace(/@@CB_(\d+)@@/g, (_, idx) => blocks[Number(idx)] || '');
}

// Salvage every complete JSON object containing "question" even if AI output truncated mid-array!
function salvageJsonObjects(raw){
  const s = String(raw || '');
  const objs = [];
  let inStr = false, escNext = false, depth = 0, start = -1;
  for (let i = 0; i < s.length; i++){
    const ch = s[i];
    if (inStr){
      if (escNext) escNext = false;
      else if (ch === '\\') escNext = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"'){ inStr = true; continue; }
    if (ch === '{'){
      if (depth === 0 || (depth === 1 && s.slice(Math.max(0, i-40), i).includes('['))){
        start = i;
      }
      depth++;
    } else if (ch === '}'){
      depth = Math.max(0, depth - 1);
      if (start !== -1){
        const candidate = s.slice(start, i + 1).replace(/,\s*([}\]])/g, '$1');
        try {
          const obj = JSON.parse(candidate);
          if (obj && typeof obj === 'object' && obj.question){
            objs.push(obj);
            start = -1;
          }
        } catch(_){
          // keep trying outer closing brace
          if (depth === 0) start = -1;
        }
      }
    }
  }
  return objs;
}

function parseJsonSafe(text){
  let s = String(text || '').trim();
  if (!s) throw new Error('Empty AI response.');
  // Remove markdown code fences if present
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const tryParse = str => {
    try { return JSON.parse(str); } catch(_){}
    // Strip trailing commas before } or ] and control chars
    const cleaned = str.replace(/,\s*([}\]])/g, '$1').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
    return JSON.parse(cleaned);
  };
  try { return tryParse(s); } catch(_){}
  const fo = s.indexOf('{'), fa = s.indexOf('[');
  let st = -1, en = -1;
  if (fa !== -1 && (fo === -1 || fa < fo)){ st = fa; en = s.lastIndexOf(']'); }
  else if (fo !== -1){ st = fo; en = s.lastIndexOf('}'); }
  if (st !== -1 && en > st){
    try { return tryParse(s.slice(st, en + 1)); } catch(_){}
  }
  // Last-resort salvage for truncated multi-page PYQ / Quiz JSON arrays!
  const salvaged = salvageJsonObjects(s);
  if (salvaged.length){
    return { questions: salvaged, _salvaged: true };
  }
  throw new Error('Could not parse JSON from AI response.');
}

// ============================================================
// SAMPLE GFTN-STYLE MODULE (Works immediately with ZERO API key)
// ============================================================
function createSampleState(){
  const s1 = {
    id: 'smp_sl_1', n: 1, time: '00:00',
    img: makeSlideSvg(1, 'GFTN Core: Digital Payment Rails', [
      '• Real-Time Gross Settlement (RTGS): settles per tx, irrevocable finality',
      '• Deferred Net Settlement (DNS): nets obligations periodically in batches',
      '• Fast Payment Systems (FPS): 24×7×365 account-to-account (< 10 sec SLA)',
      '• Formula: Net Position = Σ Incoming Payments − Σ Outgoing Payments',
      '• ISO 20022: XML messaging standard carrying rich structured remittance data'
    ], '#4f46e5'),
    text: `### GFTN Core: Digital Payment Rails
- **Real-Time Gross Settlement (RTGS):** High-value interbank system that settles each transaction **individually and continuously** with immediate, irrevocable finality.
- **Deferred Net Settlement (DNS):** Aggregates payment instructions over a clearing cycle and settles only the **net multilateral balance** between participants.
- **Fast Payment Systems (FPS):** **24×7×365** account-to-account instant rails delivering funds in **under 10 seconds** (e.g., UPI, FedNow, FPS).
- **Net Position Formula:** \`Net Position = Σ Incoming Payments − Σ Outgoing Payments\`
- **ISO 20022:** Modern **XML-based messaging standard** carrying rich structured remittance, beneficiary, and compliance data across borders.`,
    kp: `- **RTGS** = individual, continuous, irrevocable finality.\n- **DNS** = netted periodically; lower liquidity need, higher credit risk.\n- **FPS SLA** = 24×7×365, **< 10 seconds**.\n- **ISO 20022** = XML standard for structured payment & AML data.`,
    voice: [
      { id: 'smp_v_1', time: '00:42', source: 'sample', text: 'Pay close attention to the difference between RTGS and DNS — examiners almost always ask this as a 5-mark comparison question. Remember: RTGS eliminates settlement risk because every payment settles individually in real time, whereas DNS saves liquidity by netting obligations.' },
      { id: 'smp_v_2', time: '01:38', source: 'sample', text: 'And write down ISO 20022 exactly: it is XML-based and supports structured remittance and screening fields for cross-border payments.' }
    ]
  };
  const s2 = {
    id: 'smp_sl_2', n: 2, time: '03:15',
    img: makeSlideSvg(2, 'Cross-Border Settlement & Liquidity', [
      '• Correspondent Banking: Nostro (our acct at them) & Vostro (their acct at us)',
      '• Settlement Risk (Herstatt Risk): one leg paid, counterparty defaults',
      '• Payment-versus-Payment (PvP): eliminates FX settlement risk atomically',
      '• Multi-CBDC Bridges: reduce intermediaries, cut FX cost by ~40–60%',
      '• Pre-funding Ratio = Nostro Balance / Daily Outbound Volume'
    ], '#0284c7'),
    text: `### Cross-Border Settlement & Liquidity Management
- **Nostro Account:** An account held by a domestic bank **in a foreign bank**, denominated in foreign currency ("our money with you").
- **Vostro Account:** An account held by a foreign bank **in a domestic bank**, denominated in domestic currency ("your money with us").
- **Settlement Risk (Herstatt Risk):** Risk that one party delivers currency sold while the counterparty **fails to deliver** currency bought due to time-zone gaps.
- **Payment-versus-Payment (PvP):** Simultaneous, conditional settlement of both FX legs to eliminate principal settlement risk (e.g., CLS Bank).
- **Pre-funding Ratio:** \`Pre-funding Ratio = Nostro Balance / Daily Outbound Volume\`
- **Multi-CBDC Bridge:** Shared ledger allowing direct central-bank settlement, reducing intermediaries and lowering cross-border cost.`,
    kp: `- **Nostro** = our account abroad; **Vostro** = foreign bank's account with us.\n- **Herstatt Risk** = FX principal settlement risk from time-zone mismatch.\n- **PvP** = atomic simultaneous delivery of both FX legs.`,
    voice: [
      { id: 'smp_v_3', time: '04:05', source: 'sample', text: 'Do not confuse Nostro and Vostro! Easy exam trick: Nostro means ours, held overseas; Vostro means yours, held here. Also remember Herstatt Risk is eliminated specifically by PvP — Payment-versus-Payment.' }
    ]
  };
  const s3 = {
    id: 'smp_sl_3', n: 3, time: '07:20',
    img: makeSlideSvg(3, 'AML, KYC & Travel Rule Compliance', [
      '• CDD: Customer Due Diligence — identity, purpose, beneficial owner (UBO ≥ 25%)',
      '• EDD: Enhanced Due Diligence for PEPs & high-risk jurisdictions',
      '• FATF Travel Rule (Rec. 16): originator + beneficiary data > USD/EUR 1,000',
      '• STR / SAR: Suspicious Transaction Report filed confidentially (no tipping off)',
      '• Sanctions Screening: real-time fuzzy matching against OFAC, UN, EU lists'
    ], '#7c3aed'),
    text: `### AML, KYC & FATF Travel Rule Compliance
| Control | Exact Requirement |
| --- | --- |
| **CDD** | Verify customer identity, account purpose, and **Ultimate Beneficial Owner (UBO ≥ 25% ownership)** |
| **EDD** | Additional scrutiny for **Politically Exposed Persons (PEPs)**, shell entities, and high-risk jurisdictions |
| **FATF Travel Rule (Rec. 16)** | Transmit originator & beneficiary info for transfers exceeding **USD/EUR 1,000** (or national threshold) |
| **STR / SAR** | File confidential Suspicious Transaction Report with FIU; **strictly prohibit tipping off** the customer |
| **Sanctions Screening** | Real-time name/fuzzy matching against **OFAC, UN, and EU** consolidated lists |`,
    kp: `- **UBO threshold** = **≥ 25%** ownership/control.\n- **FATF Rec. 16 (Travel Rule)** threshold = **USD/EUR 1,000**.\n- **Tipping off** after filing STR/SAR is strictly illegal.`,
    voice: [
      { id: 'smp_v_4', time: '08:11', source: 'sample', text: 'Memorize these two exact numbers for MCQs: UBO beneficial ownership threshold is 25 percent or more, and FATF Recommendation 16 Travel Rule kicks in above 1,000 dollars or euros.' }
    ]
  };
  const s4 = {
    id: 'smp_sl_4', n: 4, time: '11:45',
    img: makeSlideSvg(4, 'Tokenization, Stablecoins & CBDCs', [
      '• Wholesale CBDC (wCBDC): restricted to banks for interbank settlement',
      '• Retail CBDC (rCBDC): general public digital legal tender (two-tier model)',
      '• Fiat-Backed Stablecoin: 1:1 reserves in cash + short-dated T-bills',
      '• DvP (Delivery-versus-Payment): atomic swap of tokenized asset & cash leg',
      '• Formula: Reserve Coverage Ratio = High-Quality Liquid Reserves / Circulating Supply'
    ], '#0f766e'),
    text: `### Tokenization, Stablecoins & CBDCs
- **Wholesale CBDC (wCBDC):** Accessible only to regulated financial institutions for **interbank & securities settlement**.
- **Retail CBDC (rCBDC):** Digital central-bank liability issued to the public, typically via a **two-tier intermediated model** (central bank issues, commercial banks distribute & handle KYC).
- **Fiat-Backed Stablecoin:** Pegged 1:1 to fiat currency backed by **cash and short-dated Treasury bills**, subject to periodic attestation.
- **Delivery-versus-Payment (DvP):** Atomic settlement ensuring tokenized asset transfers **if and only if** the cash leg settles simultaneously.
- **Reserve Coverage Ratio:** \`RCR = High-Quality Liquid Reserves / Circulating Supply\` (target **≥ 100%**).`,
    kp: `- **wCBDC** (banks only) vs **rCBDC** (public, two-tier model).\n- **RCR** must stay **≥ 100%** with cash + short-dated T-bills.\n- **DvP** = atomic asset-for-cash settlement.`,
    voice: [
      { id: 'smp_v_5', time: '12:50', source: 'sample', text: 'Two-tier rCBDC is a classic 10-mark favorite: central bank manages issuance and ledger integrity, while banks handle onboarding, KYC, and consumer wallets so deposits do not disintermediate the banking system.' }
    ]
  };
  const s5 = {
    id: 'smp_sl_5', n: 5, time: '16:10',
    img: makeSlideSvg(5, 'Cyber Resilience & Operational Risk', [
      '• RTO (Recovery Time Objective): maximum acceptable downtime after outage',
      '• RPO (Recovery Point Objective): maximum acceptable data loss window',
      '• Zero Trust: never trust, always verify; least-privilege micro-segmentation',
      '• API Security: OAuth 2.0, mTLS, rate limiting, signed payloads (JWS)',
      '• Note: Legacy batch SLA window [Unclear - Verify Slide #5]'
    ], '#b45309'),
    text: `### Cyber Resilience & Operational Risk Controls
- **Recovery Time Objective (RTO):** Maximum acceptable **downtime** to restore a payment service after a disruption.
- **Recovery Point Objective (RPO):** Maximum acceptable **data-loss period** measured backward from the incident.
- **Zero Trust Architecture:** *"Never trust, always verify"* — continuous authentication, **least-privilege access**, and network micro-segmentation.
- **Payment API Security Stack:** **OAuth 2.0**, **mutual TLS (mTLS)**, rate limiting, and **JSON Web Signatures (JWS)** for payload integrity.
- Legacy batch cutoff window: [Unclear - Verify Slide #5]`,
    kp: `- **RTO** = max downtime; **RPO** = max data loss.\n- **API security**: OAuth 2.0 + mTLS + rate limiting + JWS.\n- **Zero Trust** = verify continuously, least privilege.`,
    voice: [
      { id: 'smp_v_6', time: '17:04', source: 'sample', text: 'RTO is about time down; RPO is about data lost. Keep that distinction crystal clear — it appears frequently in short-answer and true-or-false questions.' }
    ]
  };

  return {
    isSample: true,
    notes: {
      slides: [s1, s2, s3, s4, s5],
      pre: [],
      masterKp: `### 1. Core Definitions & Exact Terms
- **RTGS:** Individual, continuous, irrevocable settlement (Slide #1)
- **DNS:** Net multilateral clearing balance settled periodically (Slide #1)
- **Nostro / Vostro:** Our account abroad vs. foreign bank's account with us (Slide #2)
- **PvP / DvP:** Atomic simultaneous settlement of FX legs / tokenized asset & cash (Slides #2, #4)
- **RTO / RPO:** Max acceptable downtime vs. max acceptable data loss (Slide #5)

### 2. Exact Numbers & Thresholds (High MCQ Probability)
- **FPS SLA:** **24×7×365**, **< 10 seconds** (Slide #1)
- **UBO Threshold (CDD):** **≥ 25%** ownership or control (Slide #3)
- **FATF Travel Rule (Rec. 16):** **> USD/EUR 1,000** (Slide #3)
- **Stablecoin RCR:** **≥ 100%** high-quality liquid reserves (Slide #4)

### 3. Key Formulas
- \`Net Position = Σ Incoming Payments − Σ Outgoing Payments\` (Slide #1)
- \`Pre-funding Ratio = Nostro Balance / Daily Outbound Volume\` (Slide #2)
- \`RCR = High-Quality Liquid Reserves / Circulating Supply\` (Slide #4)

### 4. Emphasized by Speaker (Exam Traps)
- Do **not** swap Nostro & Vostro definitions (Slide #2 audio)
- **Tipping off** after STR/SAR filing is strictly prohibited (Slide #3 audio)
- Two-tier rCBDC prevents commercial bank disintermediation (Slide #4 audio)`
    },
    bank: [
      { id: 'smp_q1', question: 'Compare Real-Time Gross Settlement (RTGS) and Deferred Net Settlement (DNS) in terms of liquidity, settlement risk, and finality.', type: 'short', options: [], answer: 'RTGS settles each transaction individually and continuously with immediate, irrevocable finality (low settlement risk, high liquidity requirement). DNS aggregates instructions over a cycle and settles net multilateral balances (lower liquidity requirement, higher settlement/credit risk).', explanation: 'Direct from Slide #1 and speaker emphasis.', topic: 'Payment Rails', marks: 5, source: 'pyq', label: '2025 Final', priority: 'high', slideRef: 'Slide #1', freq: 3 },
      { id: 'smp_q2', question: 'Distinguish between RTGS and DNS clearing mechanisms with net position formula.', type: 'short', options: [], answer: 'Net Position = Σ Incoming Payments − Σ Outgoing Payments. RTGS settles gross continuously; DNS nets obligations periodically.', explanation: 'Repeated variant from Slide #1.', topic: 'Payment Rails', marks: 5, source: 'pyq', label: '2024 Final', priority: 'high', slideRef: 'Slide #1', freq: 3 },
      { id: 'smp_q3', question: 'Explain Herstatt Risk in cross-border FX and state which settlement mechanism eliminates it.', type: 'short', options: [], answer: 'Herstatt Risk (settlement risk) occurs when one party delivers currency sold while the counterparty fails to deliver currency bought due to time-zone gaps. Payment-versus-Payment (PvP) eliminates it through atomic simultaneous settlement.', explanation: 'Direct from Slide #2.', topic: 'Cross-Border Settlement', marks: 5, source: 'pyq', label: '2024 Mid', priority: 'high', slideRef: 'Slide #2', freq: 2 },
      { id: 'smp_q4', question: 'Differentiate between Nostro and Vostro accounts.', type: 'short', options: [], answer: 'Nostro: domestic bank account held in a foreign bank in foreign currency ("our money with you"). Vostro: foreign bank account held in a domestic bank in domestic currency ("your money with us").', explanation: 'Direct from Slide #2.', topic: 'Cross-Border Settlement', marks: 2, source: 'pyq', label: '2023 Final', priority: 'high', slideRef: 'Slide #2', freq: 2 },
      { id: 'smp_q5', question: 'Under FATF Recommendation 16 (Travel Rule), what is the transaction threshold requiring originator and beneficiary data?', type: 'mcq', options: ['USD/EUR 500', 'USD/EUR 1,000', 'USD/EUR 5,000', 'USD/EUR 10,000'], answer: 'USD/EUR 1,000', explanation: 'Slide #3 states FATF Travel Rule (Rec. 16) requires originator + beneficiary info above USD/EUR 1,000.', topic: 'AML & Compliance', marks: 2, source: 'pyq', label: '2025 Final', priority: 'high', slideRef: 'Slide #3', freq: 3 },
      { id: 'smp_q6', question: 'What is the minimum ownership percentage to identify an Ultimate Beneficial Owner (UBO) under CDD?', type: 'mcq', options: ['≥ 10%', '≥ 15%', '≥ 25%', '≥ 50%'], answer: '≥ 25%', explanation: 'Slide #3 explicitly defines UBO ≥ 25% ownership.', topic: 'AML & Compliance', marks: 2, source: 'pyq', label: '2023 Final', priority: 'medium', slideRef: 'Slide #3', freq: 1 },
      { id: 'smp_q7', question: 'Design a two-tier Retail CBDC (rCBDC) architecture and contrast it with Wholesale CBDC (wCBDC) and Fiat-Backed Stablecoins.', type: 'long', options: [], answer: 'wCBDC is restricted to banks for interbank settlement; rCBDC is digital legal tender for the public using a two-tier model where central banks issue and commercial banks handle KYC/distribution. Fiat-backed stablecoins maintain 1:1 reserves in cash + short-dated T-bills with RCR ≥ 100%.', explanation: 'Combines Slide #4 definitions and audio emphasis.', topic: 'CBDC & Tokenization', marks: 10, source: 'probable', label: '2026 Predicted', priority: 'high', slideRef: 'Slide #4', freq: 2 },
      { id: 'smp_q8', question: 'Define RTO and RPO and list four core controls in a payment API security stack.', type: 'short', options: [], answer: 'RTO = maximum acceptable downtime after outage. RPO = maximum acceptable data-loss window. API controls: OAuth 2.0, mTLS, rate limiting, and JWS payload signatures.', explanation: 'Direct from Slide #5.', topic: 'Cyber Resilience', marks: 5, source: 'probable', label: '2026 Predicted', priority: 'medium', slideRef: 'Slide #5', freq: 1 },
      { id: 'smp_q9', question: 'Which messaging standard carries structured XML remittance data for modern payment rails?', type: 'mcq', options: ['SWIFT MT103', 'ISO 20022', 'FIX 4.2', 'X.12 Batch'], answer: 'ISO 20022', explanation: 'Slide #1 specifies ISO 20022 as the XML-based messaging standard carrying structured remittance and compliance data.', topic: 'Payment Rails', marks: 2, source: 'pyq', label: '2022 Final', priority: 'medium', slideRef: 'Slide #1', freq: 1 },
      { id: 'smp_q10', question: 'True or False: Banks may notify a customer after filing an STR/SAR so the customer can clarify the transaction.', type: 'tf', options: ['True', 'False'], answer: 'False', explanation: 'Slide #3 strictly prohibits tipping off the customer after filing an STR/SAR.', topic: 'AML & Compliance', marks: 1, source: 'probable', label: '2026 Predicted', priority: 'high', slideRef: 'Slide #3', freq: 1 }
    ],
    practice: [
      { id: 'smp_p1', marks: 2, topic: 'Cross-Border Settlement', priority: 'high', slideRef: 'Slide #2', question: 'Differentiate between a Nostro account and a Vostro account.', modelAnswer: 'A Nostro account is held by a domestic bank in a foreign bank denominated in foreign currency ("our money with you"). A Vostro account is held by a foreign bank in a domestic bank denominated in domestic currency ("your money with us").', keywords: ['domestic bank', 'foreign bank', 'foreign currency', 'domestic currency', 'nostro', 'vostro'], userAnswer: '', evaluation: null, mastered: false },
      { id: 'smp_p2', marks: 2, topic: 'Cyber Resilience', priority: 'medium', slideRef: 'Slide #5', question: 'Define RTO and RPO in payment cyber resilience.', modelAnswer: 'Recovery Time Objective (RTO) is the maximum acceptable downtime to restore a payment service after a disruption. Recovery Point Objective (RPO) is the maximum acceptable data-loss period measured backward from the incident.', keywords: ['recovery time objective', 'downtime', 'recovery point objective', 'data-loss', 'restore'], userAnswer: '', evaluation: null, mastered: false },
      { id: 'smp_p3', marks: 5, topic: 'Payment Rails', priority: 'high', slideRef: 'Slide #1', question: 'Compare Real-Time Gross Settlement (RTGS) and Deferred Net Settlement (DNS). Include the Net Position formula.', modelAnswer: 'RTGS settles each transaction individually and continuously with immediate, irrevocable finality, lowering settlement risk at a higher liquidity cost. DNS aggregates instructions over a clearing cycle and settles only the net multilateral balance using Net Position = Σ Incoming Payments − Σ Outgoing Payments.', keywords: ['individually', 'continuously', 'irrevocable', 'finality', 'net', 'multilateral', 'incoming', 'outgoing', 'liquidity'], userAnswer: '', evaluation: null, mastered: false },
      { id: 'smp_p4', marks: 5, topic: 'AML & Compliance', priority: 'high', slideRef: 'Slide #3', question: 'Summarize CDD, EDD, the FATF Travel Rule (Rec. 16), and STR/SAR obligations with exact thresholds.', modelAnswer: 'CDD verifies customer identity, account purpose, and Ultimate Beneficial Owner (UBO ≥ 25% ownership). EDD applies additional scrutiny to PEPs and high-risk jurisdictions. FATF Travel Rule (Rec. 16) requires originator and beneficiary info for transfers exceeding USD/EUR 1,000. STR/SAR reports must be filed confidentially with the FIU without tipping off the customer.', keywords: ['ubo', '25%', 'pep', '1,000', 'originator', 'beneficiary', 'confidential', 'tipping off', 'fiu'], userAnswer: '', evaluation: null, mastered: false },
      { id: 'smp_p5', marks: 10, topic: 'CBDC & Tokenization', priority: 'high', slideRef: 'Slide #4', question: 'Contrast Wholesale CBDC (wCBDC), two-tier Retail CBDC (rCBDC), and Fiat-Backed Stablecoins. Explain how DvP and the Reserve Coverage Ratio (RCR) manage risk.', modelAnswer: 'Wholesale CBDC (wCBDC) is limited to regulated financial institutions for interbank and securities settlement. Retail CBDC (rCBDC) is public digital legal tender using a two-tier intermediated model where the central bank issues and commercial banks handle KYC and distribution, preventing disintermediation. Fiat-backed stablecoins maintain a 1:1 peg backed by cash and short-dated Treasury bills. Delivery-versus-Payment (DvP) ensures atomic transfer of tokenized asset only when cash settles. Reserve Coverage Ratio (RCR) = High-Quality Liquid Reserves / Circulating Supply must stay ≥ 100%.', keywords: ['interbank', 'two-tier', 'kyc', 'disintermediation', 't-bills', 'atomic', 'dvp', 'reserve coverage ratio', '100%'], userAnswer: '', evaluation: null, mastered: false },
      { id: 'smp_p6', marks: 5, topic: 'Cross-Border Settlement', priority: 'high', slideRef: 'Slide #2', question: 'What is Herstatt Risk? Explain how PvP and Multi-CBDC Bridges reduce cross-border payment risk and cost.', modelAnswer: 'Herstatt Risk (settlement risk) is the risk that one party delivers currency sold while the counterparty fails to deliver currency bought due to time-zone gaps. Payment-versus-Payment (PvP) performs simultaneous, conditional settlement of both FX legs to eliminate principal risk. Multi-CBDC Bridges use a shared ledger for direct central-bank settlement, reducing intermediaries and lowering cost.', keywords: ['settlement risk', 'time-zone', 'pvp', 'simultaneous', 'conditional', 'shared ledger', 'intermediaries'], userAnswer: '', evaluation: null, mastered: false }
    ],
    matrix: null,
    predictions: null,
    blueprint: null,
    history: [
      { id: 'smp_h1', date: 'Sample Run', label: 'GFTN Demo Quiz', total: 4, correct: 3, score: 3, maxScore: 4, durationSec: 112, topics: { 'Payment Rails': { c:1, t:1 }, 'AML & Compliance': { c:1, t:2 }, 'Cross-Border Settlement': { c:1, t:1 } } }
    ],
    missed: [],
    bookmarks: [],
    activeQuiz: null
  };
}

// ============================================================
// STORAGE (IndexedDB + chrome.storage.local + localStorage)
// ============================================================
const DB_NAME = 'CanvasStudyStudioDB_v2', STORE = 'kv', STATE_KEY = 'state';
let idb = null;

function openDB(){
  return new Promise(res => {
    if (!window.indexedDB) return res(null);
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(null);
    } catch(_){ res(null); }
  });
}
const idbGet = k => new Promise(res => {
  if (!idb) return res(null);
  try {
    const r = idb.transaction(STORE, 'readonly').objectStore(STORE).get(k);
    r.onsuccess = () => res(r.result ?? null);
    r.onerror = () => res(null);
  } catch(_){ res(null); }
});
const idbSet = (k, v) => new Promise(res => {
  if (!idb) return res(false);
  try {
    const tx = idb.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(v, k);
    tx.oncomplete = () => res(true);
    tx.onerror = () => res(false);
  } catch(_){ res(false); }
});

const defaultSettings = () => ({
  provider: localStorage.getItem('ss_provider') || 'gemini', // 'gemini' | 'openai' | 'local'
  audioProvider: localStorage.getItem('ss_audio_provider') || 'auto', // 'auto' | 'groq' | 'gemini' | 'openai' | 'stt'
  quotaMode: localStorage.getItem('ss_quota_mode') || 'smart', // 'smart' | 'full'
  geminiKey: localStorage.getItem('gk') || localStorage.getItem('ss_gemini_key') || '',
  geminiModel: localStorage.getItem('gm') || 'auto',
  groqKey: localStorage.getItem('ss_groq_key') || '',
  openaiKey: localStorage.getItem('ss_openai_key') || '',
  openaiModel: localStorage.getItem('ss_openai_model') || 'gpt-4o-mini',
  audioSec: localStorage.getItem('ss_audio_sec') || '120',
  slideSens: localStorage.getItem('ss_slide_sens') || '7',
  speechLang: localStorage.getItem('ss_speech_lang') || 'en-US',
  theme: localStorage.getItem('ss_theme') || 'light'
});
let cfg = defaultSettings();
let discoveredGeminiModels = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-flash-latest'
];
let geminiListed = false, gIdx = 0;

function saveCfg(){
  localStorage.setItem('ss_provider', cfg.provider);
  localStorage.setItem('ss_audio_provider', cfg.audioProvider || 'auto');
  localStorage.setItem('ss_quota_mode', cfg.quotaMode || 'smart');
  localStorage.setItem('gk', cfg.geminiKey);
  localStorage.setItem('ss_gemini_key', cfg.geminiKey);
  localStorage.setItem('gm', cfg.geminiModel);
  localStorage.setItem('ss_groq_key', cfg.groqKey || '');
  localStorage.setItem('ss_openai_key', cfg.openaiKey);
  localStorage.setItem('ss_openai_model', cfg.openaiModel);
  localStorage.setItem('ss_audio_sec', cfg.audioSec || '120');
  localStorage.setItem('ss_slide_sens', cfg.slideSens || '7');
  localStorage.setItem('ss_speech_lang', cfg.speechLang || 'en-US');
  localStorage.setItem('ss_theme', cfg.theme);
  if ($('optAudioSec')) $('optAudioSec').value = cfg.audioSec || '120';
  if ($('optSlideSens')) $('optSlideSens').value = cfg.slideSens || '7';
  if ($('optSpeechLang')) $('optSpeechLang').value = cfg.speechLang || 'en-US';
  if (IS_EXT && chrome.storage?.local){
    chrome.storage.local.set({ ss_settings: cfg });
  }
  updateAiStatusBadge();
  updateQuotaStrip();
}

function getDailyUsage(){
  const today = new Date().toISOString().slice(0, 10);
  try {
    const raw = JSON.parse(localStorage.getItem('ss_daily_usage') || '{}');
    if (raw.date === today) return raw;
  } catch(_){}
  return { date: today, audio: 0, slide: 0 };
}
function trackApiUsage(kind){
  const u = getDailyUsage();
  u[kind] = (u[kind] || 0) + 1;
  try { localStorage.setItem('ss_daily_usage', JSON.stringify(u)); } catch(_){}
  updateQuotaStrip();
}
function activeAudioEngine(){
  const pref = cfg.audioProvider || 'auto';
  if (pref === 'stt') return 'stt';
  if (pref === 'groq' && cfg.groqKey?.trim()) return 'groq';
  if (pref === 'openai' && cfg.openaiKey?.trim()) return 'openai';
  if (pref === 'gemini' && cfg.geminiKey?.trim()) return 'gemini';
  if (cfg.groqKey?.trim()) return 'groq';
  if (cfg.geminiKey?.trim()) return 'gemini';
  if (cfg.openaiKey?.trim()) return 'openai';
  return 'stt';
}
function updateQuotaStrip(){
  const engEl = $('audioEnginePill'), lblEl = $('dailyUsageLbl');
  if (!engEl || !lblEl) return;
  const eng = activeAudioEngine();
  const sec = Number($('optAudioSec')?.value || cfg.audioSec || 120);
  const labelMap = {
    groq: 'Audio: Groq Whisper (~8h/day free)',
    gemini: `Audio: Gemini ${sec>=60?Math.round(sec/60)+'m':sec+'s'} (${Math.ceil(1800/sec)} calls/30m)`,
    openai: 'Audio: OpenAI Whisper-1',
    stt: 'Audio: Free Live STT (0 API calls)'
  };
  engEl.textContent = labelMap[eng] || labelMap.stt;
  const u = getDailyUsage();
  lblEl.textContent = `Today: ${u.audio || 0} audio · ${u.slide || 0} slide calls`;
}

function hasActiveKey(){
  if (cfg.provider === 'gemini') return !!cfg.geminiKey.trim();
  if (cfg.provider === 'openai') return !!cfg.openaiKey.trim();
  return false;
}

function updateAiStatusBadge(){
  const btn = $('btnAiStatus'), lbl = $('aiStatusLbl');
  if (!btn || !lbl) return;
  if (cfg.provider === 'gemini' && cfg.geminiKey.trim()){
    btn.classList.add('live');
    lbl.textContent = cfg.geminiModel === 'auto' ? 'Gemini AI' : cfg.geminiModel.replace('gemini-','G-');
  } else if (cfg.provider === 'openai' && cfg.openaiKey.trim()){
    btn.classList.add('live');
    lbl.textContent = cfg.openaiModel;
  } else {
    btn.classList.remove('live');
    lbl.textContent = 'Local Mode';
  }
}

const emptyState = () => ({
  isSample: false,
  notes: { slides: [], pre: [], masterKp: null },
  videoHistory: [], // [{ id, title, savedAt, slideCount, voiceCount, durationSec, notes }]
  bank: [],
  practice: [],
  matrix: null,
  predictions: null,
  blueprint: null,
  history: [],
  missed: [],
  bookmarks: [],
  activeQuiz: null
});
let activeVideoId = uid('vid');
let activeVideoStartAt = Date.now();
let viewingHistId = null;
let S = emptyState();
let saveTimer = null;

function scheduleSave(){
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistState, 220);
}
async function persistState(){
  updateAllCounters();
  const ok = await idbSet(STATE_KEY, S);
  if (IS_EXT && chrome.storage?.local){
    try {
      const lite = { ...S, notes: { ...S.notes, slides: S.notes.slides.map(sl => ({ ...sl, img: sl.img?.length > 180000 ? '' : sl.img })) } };
      chrome.storage.local.set({ ss_state: lite });
    } catch(_){}
  }
  if (!ok){
    try { localStorage.setItem('ss_state_fb', JSON.stringify(S)); }
    catch(_){
      try {
        localStorage.setItem('ss_state_fb', JSON.stringify({ ...S, notes: { ...S.notes, slides: S.notes.slides.map(sl => ({ ...sl, img: '' })) } }));
      } catch(__){}
    }
  }
}

async function loadState(){
  idb = await openDB();
  let loaded = await idbGet(STATE_KEY);
  if (!loaded && IS_EXT && chrome.storage?.local){
    loaded = await new Promise(res => chrome.storage.local.get(['ss_state','ss_settings'], d => {
      if (d?.ss_settings){ cfg = { ...cfg, ...d.ss_settings }; }
      res(d?.ss_state || null);
    }));
  }
  if (!loaded){
    try { loaded = JSON.parse(localStorage.getItem('ss_state_fb') || 'null'); } catch(_){}
  }
  // Migrate from v1 StudyStudioDB if present
  if (!loaded){
    try {
      const v1 = JSON.parse(localStorage.getItem('studyStudioFallback') || 'null');
      if (v1 && (v1.notes?.slides?.length || v1.bank?.length)) loaded = v1;
    } catch(_){}
  }
  if (loaded && typeof loaded === 'object'){
    S = { ...emptyState(), ...loaded };
    S.notes = { slides: [], pre: [], masterKp: null, ...(loaded.notes || {}) };
    S.videoHistory = Array.isArray(loaded.videoHistory) ? loaded.videoHistory : [];
    S.bank = Array.isArray(loaded.bank) ? loaded.bank : [];
    S.practice = Array.isArray(loaded.practice) ? loaded.practice : [];
    S.history = Array.isArray(loaded.history) ? loaded.history : [];
    S.missed = Array.isArray(loaded.missed) ? loaded.missed : [];
    S.bookmarks = Array.isArray(loaded.bookmarks) ? loaded.bookmarks : [];
  } else {
    // Load rich GFTN sample module immediately on first open!
    S = createSampleState();
    await persistState();
  }
}

// ============================================================
// UNIFIED AI ENGINE (Gemini + OpenAI + Local Zero-Key Fallback)
// ============================================================
async function listGeminiModels(){
  const k = cfg.geminiKey.trim();
  if (!k) throw new Error('Enter your Gemini API key first.');
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    headers: { 'x-goog-api-key': k }
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
  const ok = (j.models || [])
    .filter(m =>
      (m.supportedGenerationMethods || []).includes('generateContent') &&
      /^models\/gemini-/i.test(m.name) &&
      !/omni|image|tts|live|embed|robot|computer|learnlm|vision-old|thinking-exp|audio-dialog|realtime|exp-/i.test(m.name)
    )
    .map(m => m.name.replace('models/', ''));
  const score = n => (
    /gemini-2\.5-flash$/.test(n) ? 0 :
    /gemini-2\.5-flash-lite$/.test(n) ? 1 :
    /gemini-2\.0-flash$/.test(n) ? 2 :
    /gemini-2\.0-flash-lite$/.test(n) ? 3 :
    /gemini-flash-latest$/.test(n) ? 4 :
    /flash/.test(n) ? 5 :
    /2\.5-pro/.test(n) ? 7 : 8
  ) + (/preview|exp/.test(n) ? 10 : 0);
  ok.sort((a,b) => score(a)-score(b) || a.length-b.length);
  if (!ok.length) throw new Error('No Gemini text/multimodal models found for this key.');
  discoveredGeminiModels = ok.slice(0, 10);
  geminiListed = true;
  gIdx = 0;
  return discoveredGeminiModels;
}

// Persisted per-model cooldowns (models returning limit: 0 are skipped for 24h automatically!)
const modelCooldowns = new Map();
try {
  const savedCd = JSON.parse(localStorage.getItem('ss_model_cooldowns') || '{}');
  const now = Date.now();
  Object.entries(savedCd).forEach(([k, exp]) => { if (Number(exp) > now) modelCooldowns.set(k, Number(exp)); });
} catch(_){}
function setModelCooldown(model, ms){
  modelCooldowns.set(model, Date.now() + ms);
  try {
    const obj = {};
    const now = Date.now();
    modelCooldowns.forEach((exp, k) => { if (exp > now) obj[k] = exp; });
    localStorage.setItem('ss_model_cooldowns', JSON.stringify(obj));
  } catch(_){}
}
function shortApiErr(msg){
  const s = String(msg || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (/limit:\s*0\b/i.test(s)) return 'Free-tier quota exhausted (limit 0) — switch model or use Free Groq / Local mode';
  if (/quota|rate.?limit|429/i.test(s)) return 'Gemini free quota reached — try again shortly or use Free Groq / Local mode';
  if (/api key/i.test(s)) return 'Invalid Gemini API key. Check ⚙ Settings.';
  return s.slice(0, 120) || 'AI request failed.';
}

async function callGemini({ system='', text='', media=[], json=false, temperature=0.1, maxTokens=16384, onStatus=()=>{}, fastFail=false }){
  const k = cfg.geminiKey.trim();
  if (!k) throw new Error('Paste your Gemini API key in Settings (⚙) first.');
  // Helper to build prioritized, deduplicated live model list (never pick omni / limit:0 models!)
  const buildModelList = () => {
    const raw = [
      ...(cfg.geminiModel && cfg.geminiModel !== 'auto' ? [cfg.geminiModel] : []),
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
      'gemini-flash-latest',
      ...discoveredGeminiModels
    ];
    const uniq = [...new Set(raw.filter(m => m && !/omni|tts|live|embed|image/i.test(m)))];
    const now = Date.now();
    const ready = uniq.filter(m => (modelCooldowns.get(m) || 0) <= now);
    return ready.length ? ready : uniq;
  };
  let modelList = buildModelList();
  let tried = new Set();
  let useJson = json, rateLimitHits = 0, lastErr = '';
  const parts = [];
  if (text) parts.push({ text });
  media.forEach(m => parts.push({ inlineData: { mimeType: m.mimeType, data: m.data } }));

  const maxAttempts = fastFail ? 5 : 8;
  for (let attempt = 0; attempt < maxAttempts; attempt++){
    let model = modelList.find(m => !tried.has(m));
    if (!model){
      if (fastFail) break;
      tried.clear();
      modelList = buildModelList();
      model = modelList[0];
    }
    tried.add(model);

    const body = {
      contents: [{ parts }],
      generationConfig: { temperature, maxOutputTokens: maxTokens }
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (useJson) body.generationConfig.responseMimeType = 'application/json';
    if (/gemini-2\.5-flash(?!-lite)/.test(model) && (json || media.length)){
      body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    let r, j;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
        body: JSON.stringify(body)
      });
      j = await r.json().catch(() => ({}));
    } catch(netErr){
      lastErr = `Network error: ${netErr.message}`;
      break;
    }

    if (r.ok){
      const respParts = j.candidates?.[0]?.content?.parts || [];
      return respParts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('').trim();
    }

    const msg = j.error?.message || `HTTP ${r.status}`;
    lastErr = `${model}: ${msg}`;

    if (r.status === 400 && /thinking/i.test(msg)){
      delete body.generationConfig.thinkingConfig;
      const r2 = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k }, body: JSON.stringify(body)
      });
      const j2 = await r2.json().catch(() => ({}));
      if (r2.ok){
        return (j2.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('').trim();
      }
    }
    if (r.status === 400 && useJson && /mime|json/i.test(msg)){
      useJson = false;
      tried.delete(model);
      continue;
    }
    if (r.status === 404){
      // Cooldown missing model and ACTUALLY rebuild modelList with live discovered models!
      modelCooldowns.set(model, Date.now() + 10 * 60 * 1000);
      if (!geminiListed){
        try {
          await listGeminiModels();
          modelList = buildModelList();
        } catch(_){}
      }
      continue;
    }
    if (r.status === 429 || r.status === 503){
      rateLimitHits++;
      const isZeroLimit = /limit:\s*0\b/i.test(msg);
      const retrySec = parseFloat((msg.match(/retry in ([\d.]+)s/) || [])[1]) || 45;
      // Models returning limit: 0 on Free Tier are skipped for 24 hours automatically!
      setModelCooldown(model, isZeroLimit ? (24 * 60 * 60 * 1000) : (Math.min(180, Math.max(30, retrySec)) * 1000));
      modelList = buildModelList();
      const nextReady = modelList.find(m => !tried.has(m));
      if (nextReady){
        onStatus(`${model} quota full — switching to ${nextReady}…`, 'warn');
        await sleep(250);
        continue;
      }
      if (fastFail) break;
      const waitSec = Math.min(8, retrySec);
      onStatus(`All Gemini models busy — retrying in ${Math.ceil(waitSec)}s…`, 'warn');
      await sleep(waitSec * 1000);
      continue;
    }
    if (r.status === 400 && /api key/i.test(msg)) throw new Error('Invalid Gemini API key. Check Settings (⚙).');
    if (r.status === 403) throw new Error(`API key permission error: ${shortApiErr(msg)}`);
    throw new Error(shortApiErr(msg));
  }
  throw new Error(rateLimitHits ? shortApiErr(lastErr) : shortApiErr(lastErr || 'No Gemini model responded.'));
}

async function callOpenAI({ system='', text='', media=[], json=false, temperature=0.1 }){
  const k = cfg.openaiKey.trim();
  if (!k) throw new Error('Paste your OpenAI API key in Settings (⚙) first.');
  // Audio goes to Whisper transcription endpoint
  const audioItem = media.find(m => m.mimeType.startsWith('audio/'));
  if (audioItem && !media.some(m => m.mimeType.startsWith('image/'))){
    const bin = atob(audioItem.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = audioItem.mimeType.includes('wav') ? 'wav' : audioItem.mimeType.includes('webm') ? 'webm' : audioItem.mimeType.includes('ogg') ? 'ogg' : audioItem.mimeType.includes('mpeg') ? 'mp3' : 'm4a';
    const fd = new FormData();
    fd.append('file', new Blob([bytes], { type: audioItem.mimeType }), `chunk.${ext}`);
    fd.append('model', 'whisper-1');
    fd.append('response_format', 'text');
    const lang = ($('optSpeechLang')?.value || 'en-US').split('-')[0];
    if (lang) fd.append('language', lang);
    if (text && text.length <= 240) fd.append('prompt', text);
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${k}` }, body: fd
    });
    const txt = await r.text();
    if (!r.ok) throw new Error(`Whisper error ${r.status}: ${txt.slice(0,200)}`);
    return txt.trim();
  }
  const content = [];
  if (text) content.push({ type: 'text', text });
  media.forEach(m => {
    if (m.mimeType.startsWith('image/')){
      content.push({ type: 'image_url', image_url: { url: `data:${m.mimeType};base64,${m.data}` } });
    }
  });
  const body = {
    model: cfg.openaiModel || 'gpt-4o-mini',
    temperature,
    messages: [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content }
    ]
  };
  if (json) body.response_format = { type: 'json_object' };
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k}` },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `OpenAI HTTP ${r.status}`);
  return (j.choices?.[0]?.message?.content || '').trim();
}

async function callGroqWhisper(blob, mimeType, termHint=''){
  const k = (cfg.groqKey || '').trim();
  if (!k) throw new Error('Paste your free Groq API key in Settings (⚙) first.');
  const ext = mimeType.includes('wav') ? 'wav' : mimeType.includes('webm') ? 'webm' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mpeg') ? 'mp3' : 'm4a';
  const fd = new FormData();
  fd.append('file', blob, `lecture.${ext}`);
  fd.append('model', 'whisper-large-v3-turbo');
  fd.append('response_format', 'text');
  const lang = ($('optSpeechLang')?.value || cfg.speechLang || 'en-US').split('-')[0];
  if (lang) fd.append('language', lang);
  if (termHint) fd.append('prompt', termHint.slice(0, 220));
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST', headers: { Authorization: `Bearer ${k}` }, body: fd
  });
  const txt = await r.text();
  if (!r.ok) throw new Error(`Groq Whisper HTTP ${r.status}: ${txt.slice(0,180)}`);
  return txt.trim();
}

async function callAI(opts){
  if (cfg.provider === 'gemini' && cfg.geminiKey.trim()) return callGemini(opts);
  if (cfg.provider === 'openai' && cfg.openaiKey.trim()) return callOpenAI(opts);
  throw new Error('NO_API_KEY');
}

// ============================================================
// NAVIGATION, THEME & COUNTERS
// ============================================================
function applyTheme(t){
  cfg.theme = t;
  document.documentElement.setAttribute('data-theme', t);
  const btn = $('btnTheme');
  if (btn) btn.textContent = t === 'dark' ? '☀️' : '🌙';
}
applyTheme(cfg.theme);
$('btnTheme').onclick = () => { applyTheme(cfg.theme === 'dark' ? 'light' : 'dark'); saveCfg(); };

function switchTab(name){
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'notes') renderNotes();
  if (name === 'history') renderHistoryTab();
  if (name === 'pyq') renderPyqTab();
  if (name === 'quiz') { refreshQuizSetup(); renderWeakTopics(); }
  if (name === 'practice') renderPractice();
}
$('navTabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (b) switchTab(b.dataset.tab);
});

const totalVoiceCount = () => S.notes.pre.length + S.notes.slides.reduce((a,s) => a + (s.voice?.length || 0), 0);
function updateAllCounters(){
  const slN = S.notes.slides.length;
  const vN = totalVoiceCount();
  const pyqN = S.bank.filter(q => q.source === 'pyq').length;
  const probN = S.bank.filter(q => q.source === 'probable').length;
  const mastN = S.practice.filter(p => p.mastered).length;
  $('tabCntScan').textContent = slN + vN;
  $('tabCntNotes').textContent = slN;
  if ($('tabCntHist')) $('tabCntHist').textContent = (S.videoHistory || []).length;
  $('tabCntPyq').textContent = pyqN + probN;
  $('tabCntQuiz').textContent = S.missed.length ? `${S.missed.length}!` : S.history.length;
  $('tabCntPrac').textContent = S.practice.length ? `${mastN}/${S.practice.length}` : '0';
  $('scanCounts').textContent = `${slN} slide${slN===1?'':'s'} · ${vN} voice`;
  $('pyqCountBadge').textContent = `${pyqN} PYQ${pyqN===1?'':'s'} · ${probN} Probable`;
  $('sampleNotice').classList.toggle('hidden', !S.isSample);
  updateAiStatusBadge();
}

// ============================================================
// MODAL & SETTINGS
// ============================================================
function openModal(html){
  $('modalBody').innerHTML = html;
  $('modalBg').classList.add('open');
}
function closeModal(){ $('modalBg').classList.remove('open'); }
$('modalBg').addEventListener('click', e => { if (e.target === $('modalBg')) closeModal(); });

function openSettingsModal(){
  const gemOpts = GEMINI_PRESETS.map(m => `<option value="${esc(m.id)}" ${cfg.geminiModel===m.id?'selected':''}>${esc(m.label)}</option>`).join('');
  const oaiOpts = OPENAI_PRESETS.map(m => `<option value="${esc(m.id)}" ${cfg.openaiModel===m.id?'selected':''}>${esc(m.label)}</option>`).join('');
  openModal(`
    <div class="modal-head">
      <h2>⚙ Settings — AI, Capture &amp; Backup</h2>
      <button class="sm ghost" id="mClose">✕</button>
    </div>
    <div class="small muted" style="margin-bottom:10px">
      Keys stay <b>100% private in your browser</b>. Pre-configured with <b>Smart Quota-Saver</b> so you never hit dead rate-limit errors.
    </div>
    <div class="grid2">
      <label class="fld">Active AI Provider
        <select id="sProv">
          <option value="gemini" ${cfg.provider==='gemini'?'selected':''}>Google Gemini (Video + Audio + Vision)</option>
          <option value="openai" ${cfg.provider==='openai'?'selected':''}>OpenAI (GPT-4o + Whisper Audio)</option>
          <option value="local" ${cfg.provider==='local'?'selected':''}>Free Local Mode (No API Key)</option>
        </select>
      </label>
      <label class="fld">Rate-Limit Mode
        <select id="sQuota">
          <option value="smart" ${cfg.quotaMode!=='full'?'selected':''}>Smart Quota-Saver (Recommended)</option>
          <option value="full" ${cfg.quotaMode==='full'?'selected':''}>Full AI Everywhere</option>
        </select>
      </label>
    </div>

    <div id="sGeminiBox" style="margin-top:10px;display:${cfg.provider==='gemini'?'block':'none'}">
      <label class="fld">Gemini API Key (<a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Get free key at AI Studio ↗</a>)
        <input id="sGemKey" type="password" value="${esc(cfg.geminiKey)}" placeholder="AIza...">
      </label>
      <label class="fld" style="margin-top:8px">Gemini Model Preset
        <select id="sGemModel">${gemOpts}</select>
      </label>
    </div>

    <div id="sOpenAiBox" style="margin-top:10px;display:${cfg.provider==='openai'?'block':'none'}">
      <label class="fld">OpenAI API Key (<a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">OpenAI API Keys ↗</a>)
        <input id="sOaiKey" type="password" value="${esc(cfg.openaiKey)}" placeholder="sk-...">
      </label>
      <label class="fld" style="margin-top:8px">OpenAI Vision/Notes Model (Audio uses Whisper-1 automatically)
        <select id="sOaiModel">${oaiOpts}</select>
      </label>
    </div>

    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
      <div class="xs muted" style="font-weight:700;margin-bottom:6px">UNLIMITED DAILY AUDIO (FOR 10× 30-MIN VIDEOS/DAY)</div>
      <div class="grid2">
        <label class="fld">Audio Transcription Engine
          <select id="sAudioProv">
            <option value="auto" ${(!cfg.audioProvider||cfg.audioProvider==='auto')?'selected':''}>Auto (Groq if set, else Main Provider)</option>
            <option value="groq" ${cfg.audioProvider==='groq'?'selected':''}>Groq Whisper Free (~8 hrs/day! Recommended)</option>
            <option value="gemini" ${cfg.audioProvider==='gemini'?'selected':''}>Gemini Audio (Use 2m/5m chunks below)</option>
            <option value="openai" ${cfg.audioProvider==='openai'?'selected':''}>OpenAI Whisper-1</option>
            <option value="stt" ${cfg.audioProvider==='stt'?'selected':''}>Free Unlimited Live STT (0 API calls)</option>
          </select>
        </label>
        <label class="fld">Free Groq API Key (<a href="https://console.groq.com/keys" target="_blank" rel="noopener">Get key ↗</a>)
          <input id="sGroqKey" type="password" value="${esc(cfg.groqKey || '')}" placeholder="gsk_... (free ~8 hrs audio/day)">
        </label>
      </div>
      <div class="xs muted" style="margin-top:4px">
        Tip: <b>Gemini</b> + <b>5-min chunks</b> = only <b>6 calls per 30m video</b> (60 calls for 10 videos!). Or add a free <b>Groq key</b> for ~8 hours/day of fast Whisper transcription with zero Gemini audio quota.
      </div>
    </div>

    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
      <div class="xs muted" style="font-weight:700;margin-bottom:6px">AUDIO &amp; SLIDE CAPTURE DEFAULTS</div>
      <div class="grid3">
        <label class="fld">Audio Chunk
          <select id="sAudioSec">
            <option value="12" ${cfg.audioSec==='12'?'selected':''}>12s (Live preview)</option>
            <option value="30" ${cfg.audioSec==='30'?'selected':''}>30s (Balanced)</option>
            <option value="60" ${cfg.audioSec==='60'?'selected':''}>60s / 1m (30 calls/30m)</option>
            <option value="120" ${(!cfg.audioSec||cfg.audioSec==='120')?'selected':''}>120s / 2m (15 calls/30m)</option>
            <option value="300" ${cfg.audioSec==='300'?'selected':''}>300s / 5m (6 calls/30m!)</option>
          </select>
        </label>
        <label class="fld">Slide Sensitivity
          <select id="sSlideSens">
            <option value="12" ${cfg.slideSens==='12'?'selected':''}>Low</option>
            <option value="7" ${(!cfg.slideSens||cfg.slideSens==='7')?'selected':''}>Balanced</option>
            <option value="4" ${cfg.slideSens==='4'?'selected':''}>High</option>
          </select>
        </label>
        <label class="fld">Speech Language
          <select id="sSpeechLang">
            <option value="en-US" ${(!cfg.speechLang||cfg.speechLang==='en-US')?'selected':''}>English (US)</option>
            <option value="en-IN" ${cfg.speechLang==='en-IN'?'selected':''}>English (India)</option>
            <option value="en-GB" ${cfg.speechLang==='en-GB'?'selected':''}>English (UK)</option>
            <option value="hi-IN" ${cfg.speechLang==='hi-IN'?'selected':''}>Hindi</option>
          </select>
        </label>
      </div>
    </div>

    <div class="row mt">
      <button class="p" id="sSave">Save Settings</button>
      <button class="soft" id="sTest">Test Connection</button>
      <button class="sm" id="sGoLocal" title="Use instantly with zero API rate limits">⚡ Free Local Mode</button>
    </div>
    <div id="sStatus" class="status"></div>

    <hr style="border:none;border-top:1px solid var(--line);margin:14px 0">
    <div class="row between">
      <div class="row">
        <button class="sm" id="sLoadSample">✨ Load GFTN Sample</button>
        <button class="sm" id="sBackup">Export .json</button>
        <button class="sm" id="sRestore">Import .json</button>
        <input type="file" id="sRestoreFile" accept=".json" style="display:none">
      </div>
      <button class="sm ghost" id="sResetAll" style="color:var(--err)">Reset Everything</button>
    </div>
  `);
  $('mClose').onclick = closeModal;
  $('sProv').onchange = () => {
    const p = $('sProv').value;
    $('sGeminiBox').style.display = p === 'gemini' ? 'block' : 'none';
    $('sOpenAiBox').style.display = p === 'openai' ? 'block' : 'none';
  };
  const syncCfgFromModal = () => {
    cfg.provider = $('sProv').value;
    cfg.audioProvider = $('sAudioProv').value;
    cfg.quotaMode = $('sQuota').value;
    cfg.geminiKey = $('sGemKey').value.trim();
    cfg.geminiModel = $('sGemModel').value;
    cfg.groqKey = $('sGroqKey').value.trim();
    cfg.openaiKey = $('sOaiKey').value.trim();
    cfg.openaiModel = $('sOaiModel').value;
    cfg.audioSec = $('sAudioSec').value;
    cfg.slideSens = $('sSlideSens').value;
    cfg.speechLang = $('sSpeechLang').value;
    saveCfg();
  };
  $('sGoLocal').onclick = () => {
    $('sProv').value = 'local';
    $('sGeminiBox').style.display = 'none';
    $('sOpenAiBox').style.display = 'none';
    syncCfgFromModal();
    sayText('sStatus', '✅ Switched to 100% Free Local Mode — zero API errors or rate limits!', 'ok');
    toast('Free Local Mode enabled!');
  };
  $('sSave').onclick = () => { syncCfgFromModal(); closeModal(); toast('Settings saved!'); };
  $('sTest').onclick = async () => {
    syncCfgFromModal();
    if (cfg.provider === 'local') return sayText('sStatus', 'Local mode needs no API key — ready to use!', 'ok');
    say('sStatus', '<span class="spinner"></span> Testing connection & discovering models…');
    try {
      if (cfg.provider === 'gemini'){
        const found = await listGeminiModels();
        const sel = $('sGemModel');
        const cur = sel.value;
        sel.innerHTML = `<option value="auto">Auto-Detect Best Flash (${esc(found[0])})</option>` +
          found.map(m => `<option value="${esc(m)}" ${cur===m?'selected':''}>${esc(m)}</option>`).join('');
      }
      const reply = await callAI({ text: 'Reply with exactly: OK' });
      sayText('sStatus', `✅ Connected! Reply: ${reply}`, 'ok');
    } catch(e){
      sayText('sStatus', `⚠ ${e.message}`, 'err');
    }
  };
  $('sLoadSample').onclick = async () => {
    if (!confirm('Load the GFTN sample module? This replaces current workspace data.')) return;
    S = createSampleState();
    await persistState();
    renderAll();
    closeModal();
    toast('GFTN sample module loaded!');
  };
  $('sBackup').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' }));
    a.download = `canvas-study-backup-${new Date().toISOString().slice(0,10)}.json`;
    a.click();
    toast('Backup JSON downloaded.');
  };
  $('sRestore').onclick = () => $('sRestoreFile').click();
  $('sRestoreFile').onchange = async e => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      S = { ...emptyState(), ...data, isSample: false };
      await persistState(); renderAll(); closeModal(); toast('Backup restored!');
    } catch(err){ sayText('sStatus', '⚠ Restore failed: ' + err.message, 'err'); }
  };
  $('sResetAll').onclick = async () => {
    if (!confirm('Clear ALL slides, voice notes, PYQs, practice answers, and quiz history?')) return;
    S = emptyState();
    await persistState(); renderAll(); closeModal(); toast('Workspace cleared.');
  };
}
$('btnSettings').onclick = openSettingsModal;
$('btnAiStatus').onclick = openSettingsModal;
$('btnOpenSettingsSample').onclick = openSettingsModal;
$('btnLoadSampleFooter').onclick = async () => {
  S = createSampleState();
  await persistState(); renderAll(); toast('Loaded GFTN Sample Module!');
};
$('btnClearSample').onclick = async () => {
  S = emptyState();
  await persistState(); renderAll(); toast('Fresh workspace ready! Start scanning or paste slides.');
};

// ============================================================
// TRANSCRIPTION QUEUE WITH LIVE LOG & RETRY
// ============================================================
const queueItems = []; // { id, label, status:'queued'|'working'|'ok'|'err', err:'', run:fn }
let queueRunning = false;

function addQueueJob(label, runFn){
  const item = { id: uid('job'), label, status: 'queued', err: '', run: runFn };
  queueItems.unshift(item);
  if (queueItems.length > 30) queueItems.pop();
  renderQueueLog();
  processQueue();
  return item;
}
async function processQueue(){
  if (queueRunning) return;
  queueRunning = true;
  while (true){
    const next = [...queueItems].reverse().find(x => x.status === 'queued');
    if (!next) break;
    next.status = 'working';
    renderQueueLog();
    try {
      await next.run();
      next.status = 'ok';
      next.err = '';
    } catch(e){
      next.status = 'err';
      next.err = e.message === 'NO_API_KEY' ? 'No API key set (open ⚙ Settings)' : e.message;
    }
    renderQueueLog();
    updateAllCounters();
    await sleep(600);
  }
  queueRunning = false;
}
function renderQueueLog(){
  const wrap = $('queueWrap'), log = $('queueLog'), retryBtn = $('btnRetryFailed');
  if (!queueItems.length){ wrap.style.display = 'none'; return; }
  wrap.style.display = 'block';
  const failedCount = queueItems.filter(x => x.status === 'err').length;
  const activeCount = queueItems.filter(x => x.status === 'queued' || x.status === 'working').length;
  $('queueHeader').textContent = `TRANSCRIPTION QUEUE (${activeCount} active · ${failedCount} failed)`;
  retryBtn.style.display = failedCount ? 'inline-flex' : 'none';
  log.innerHTML = queueItems.slice(0, 10).map(it => {
    const ic = it.status === 'ok' ? '✅' : it.status === 'err' ? '❌' : it.status === 'working' ? '<span class="spinner"></span>' : '⏳';
    return `<div class="qlog-item ${it.status}">
      <span>${ic} ${esc(it.label)}${it.err ? ` — <b>${esc(it.err.slice(0,70))}</b>` : ''}</span>
      ${it.status === 'err' ? `<button class="sm ghost" data-retry="${esc(it.id)}" style="padding:1px 6px">Retry</button>` : ''}
    </div>`;
  }).join('');
}
$('queueLog').addEventListener('click', e => {
  const b = e.target.closest('button[data-retry]');
  if (!b) return;
  const it = queueItems.find(x => x.id === b.dataset.retry);
  if (it){ it.status = 'queued'; it.err = ''; renderQueueLog(); processQueue(); }
});
$('btnRetryFailed').onclick = () => {
  queueItems.forEach(x => { if (x.status === 'err'){ x.status = 'queued'; x.err = ''; } });
  renderQueueLog(); processQueue();
};

// ============================================================
// TAB 1: FIXED DUAL VIDEO + AUDIO SCANNER
// ============================================================
let scanStream = null, micStream = null, extScanTimer = null;
let scanVideo = document.createElement('video');
scanVideo.muted = true; scanVideo.playsInline = true;
let scanTimer = null, countdownTimer = null, nextChunkAt = 0;
let isScanning = false, lastSig = null, pendSig = null, blankFrames = 0;

// Web Audio metering (muted GainNode = ZERO feedback!)
let audioCtx = null, analyser = null, analyserData = null, meterRaf = null;
let peakSinceChunk = 0;

// Crisp lossless PCM WAV capture state (16kHz mono 16-bit PCM = highest accuracy for Gemini & Whisper!)
let pcmProc = null, pcmChunks = [], pcmSampleRate = 48000, pcmOverlap = new Float32Array(0);
let rmsSum = 0, rmsSamples = 0, chunkStartTime = 0, chunkRotateTimer = null;
let recActive = false;

// Free Chrome SpeechRecognition (NO API KEY REQUIRED!)
let speechRec = null, speechActive = false, speechCommitted = '';

function ensureNotSample(){
  if (S.isSample){
    S = emptyState();
    renderAll();
  }
}

function setAudioWarning(msg){
  const b = $('audioWarnBanner');
  if (!msg){ b.classList.add('hidden'); return; }
  $('audioWarnMsg').innerHTML = msg;
  b.classList.remove('hidden');
}

function getSlideSens(){ return Number($('optSlideSens').value) || 7; }
function getChunkMs(){ return (Number($('optAudioSec').value) || 12) * 1000; }

function grabVideoFrame(){
  const c = document.createElement('canvas');
  // Higher resolution (up to 1600px) keeps small formulas, subscripts & table numbers razor-sharp
  const scale = Math.min(1, 1600 / scanVideo.videoWidth);
  c.width = Math.max(1, Math.round(scanVideo.videoWidth * scale));
  c.height = Math.max(1, Math.round(scanVideo.videoHeight * scale));
  c.getContext('2d').drawImage(scanVideo, 0, 0, c.width, c.height);
  return c;
}
function frameSig(canvas){
  // Hash only the TOP 86% of the frame so moving video scrubber bars/controls don't trigger fake slides
  const t = document.createElement('canvas'); t.width = 32; t.height = 32;
  const srcH = Math.max(1, Math.round(canvas.height * 0.86));
  t.getContext('2d').drawImage(canvas, 0, 0, canvas.width, srcH, 0, 0, 32, 32);
  const d = t.getContext('2d').getImageData(0, 0, 32, 32).data, g = [];
  for (let i = 0; i < d.length; i += 4) g.push((d[i] + d[i+1] + d[i+2]) / 3);
  return g;
}
const sigDiff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

function handleVideoTick(){
  if (!scanVideo.videoWidth) return;
  const c = grabVideoFrame(), sig = frameSig(c);
  const mean = sig.reduce((a,b) => a+b, 0) / sig.length;
  const spread = sig.reduce((a,b) => a + Math.abs(b-mean), 0) / sig.length;
  if (mean < 8 && spread < 2){
    if (++blankFrames === 4){
      sayText('scanStatus', '⚠ Captured video frames are black (possible DRM). Use Manual Snap / Ctrl+V paste below — audio continues!', 'warn');
    }
    return;
  }
  blankFrames = 0;
  const thresh = getSlideSens();
  if (pendSig){
    if (sigDiff(sig, pendSig) < Math.max(2.5, thresh * 0.45)){
      lastSig = sig; pendSig = null; addSlideFromCanvas(c);
    } else pendSig = sig;
    return;
  }
  if (!lastSig || sigDiff(sig, lastSig) >= thresh) pendSig = sig;
}

function addSlideFromCanvas(canvas, customLabel=''){
  ensureNotSample();
  const n = S.notes.slides.length + 1;
  // Lossless PNG for crisp OCR of formulas/tables; fallback to high-quality JPEG if too big
  let fullUrl = canvas.toDataURL('image/png');
  let fullMime = 'image/png';
  if (fullUrl.length > 3200000){
    fullUrl = canvas.toDataURL('image/jpeg', 0.94);
    fullMime = 'image/jpeg';
  }
  const fullB64 = fullUrl.split(',')[1];
  const th = document.createElement('canvas');
  th.width = Math.min(820, canvas.width);
  th.height = Math.round(canvas.height * th.width / canvas.width);
  th.getContext('2d').drawImage(canvas, 0, 0, th.width, th.height);
  const sl = {
    id: uid('sl'), n,
    time: customLabel || new Date().toLocaleTimeString(),
    img: th.toDataURL('image/jpeg', 0.78),
    text: hasActiveKey() ? '⏳ Transcribing verbatim slide text…' : `Captured Slide #${n}. Add an API key in ⚙ Settings for auto-OCR, or click Edit to type notes.`,
    kp: '', voice: []
  };
  S.notes.slides.push(sl);
  renderNotes();
  scheduleSave();
  if (hasActiveKey()){
    addQueueJob(`Slide #${n}`, async () => {
      trackApiUsage('slide');
      const txt = await callAI({
        system: SYS_SLIDE,
        text: `Transcribe Slide #${n} verbatim. Preserve every heading, bullet, formula, number, and unit. Use Markdown tables when columns are visible.`,
        media: [{ mimeType: fullMime, data: fullB64 }],
        temperature: 0
      });
      sl.text = txt || `[Unclear - Verify Slide #${n}]`;
      renderNotes(); scheduleSave();
    });
  } else {
    toast(`Slide #${n} snapped (set API key in ⚙ for auto-OCR)`);
  }
}

function attachVoiceTranscript(text, label='Audio'){
  const clean = String(text || '').trim();
  if (!clean || /^NO_SPEECH$/i.test(clean) || /^\s*\[?no speech\]?\s*$/i.test(clean)) return;
  ensureNotSample();
  const entry = { id: uid('v'), time: new Date().toLocaleTimeString(), source: label, text: clean };
  const autoAttach = $('optAutoAttachVoice')?.checked !== false;
  if (autoAttach && S.notes.slides.length){
    S.notes.slides[S.notes.slides.length - 1].voice.push(entry);
  } else {
    S.notes.pre.push(entry);
  }
  const box = $('liveTranscriptBox');
  if (box) box.innerHTML = `<span class="pill voice" style="margin-right:4px">🎙 ${esc(entry.time)}</span> ${esc(clean.slice(-280))}`;
  renderNotes();
  scheduleSave();
}

// Downsample Float32 PCM buffer from native rate (e.g. 48000 Hz) to target rate (16kHz short / 12kHz long)
function downsamplePcm(float32, srcRate, targetRate=16000){
  if (srcRate === targetRate) return float32;
  const ratio = srcRate / targetRate;
  const newLen = Math.round(float32.length / ratio);
  const out = new Float32Array(newLen);
  let offsetResult = 0, offsetBuf = 0;
  while (offsetResult < newLen){
    const nextOffsetBuf = Math.round((offsetResult + 1) * ratio);
    let accum = 0, count = 0;
    for (let i = offsetBuf; i < nextOffsetBuf && i < float32.length; i++){
      accum += float32[i];
      count++;
    }
    out[offsetResult] = count ? (accum / count) : 0;
    offsetResult++;
    offsetBuf = nextOffsetBuf;
  }
  return out;
}

// Encode Float32 PCM into a spotless 16-bit PCM WAV Blob
function encodeWav(samples, sr=16000){
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const dv = new DataView(buf);
  const ws = (off, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i)); };
  ws(0, 'RIFF');
  dv.setUint32(4, 36 + samples.length * 2, true);
  ws(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  ws(36, 'data');
  dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++){
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function getActiveSlideTermHint(){
  if (!S.notes.slides.length) return '';
  const sl = S.notes.slides[S.notes.slides.length - 1];
  const heading = (sl.text || '').replace(/^⏳.*$/m, '').split('\n').slice(0, 3).join(' ').replace(/[#*`]/g, '').trim();
  return heading.slice(0, 160);
}

// Start lossless PCM WAV capture + RMS metering on ANY MediaStream with audio tracks
function setupAudioCapture(audioTrackStream, sourceLabel='Tab Audio'){
  teardownAudioOnly();
  const aTracks = audioTrackStream.getAudioTracks();
  if (!aTracks.length){
    $('audioTrackBadge').className = 'pill warn';
    $('audioTrackBadge').textContent = '🔇 No audio track';
    setAudioWarning('<b>No audio track detected!</b> You either shared a Window/Screen instead of a <b>Chrome Tab</b>, or forgot to tick <b>“Also share tab audio”</b>. Click a button to capture voice:');
    return false;
  }
  setAudioWarning('');
  $('audioTrackBadge').className = 'pill ok';
  $('audioTrackBadge').textContent = `🎙 ${sourceLabel} (16kHz PCM)`;
  $('btnFlushAudioNow').disabled = false;

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  audioCtx.resume().catch(() => {});
  pcmSampleRate = audioCtx.sampleRate || 48000;
  pcmChunks = [];
  pcmOverlap = new Float32Array(0);
  peakSinceChunk = 0;
  rmsSum = 0;
  rmsSamples = 0;
  chunkStartTime = Date.now();
  recActive = true;

  const src = audioCtx.createMediaStreamSource(new MediaStream(aTracks));
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyserData = new Uint8Array(analyser.fftSize);

  // Capture raw PCM samples directly — zero container corruption, zero bitrate loss!
  pcmProc = audioCtx.createScriptProcessor(4096, 1, 1);
  pcmProc.onaudioprocess = ev => {
    if (!recActive) return;
    const ch = ev.inputBuffer.getChannelData(0);
    const copy = new Float32Array(ch.length);
    copy.set(ch);
    pcmChunks.push(copy);
    for (let i = 0; i < ch.length; i += 4){
      const v = Math.abs(ch[i]);
      if (v > peakSinceChunk) peakSinceChunk = v;
      rmsSum += ch[i] * ch[i];
      rmsSamples++;
    }
  };

  // Route through muted GainNode so captured tab audio NEVER echoes back into speakers!
  const mute = audioCtx.createGain();
  mute.gain.value = $('optStrictMute')?.checked !== false ? 0 : 1;
  src.connect(analyser);
  src.connect(pcmProc);
  pcmProc.connect(mute);
  mute.connect(audioCtx.destination);

  const drawMeter = () => {
    if (!analyser) return;
    analyser.getByteTimeDomainData(analyserData);
    let sum = 0;
    for (let i = 0; i < analyserData.length; i++){
      const v = (analyserData[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / analyserData.length);
    $('audioMeter').style.width = Math.min(100, rms * 450) + '%';
    meterRaf = requestAnimationFrame(drawMeter);
  };
  drawMeter();

  window.__currentAudioSourceLabel = sourceLabel;
  scheduleNextChunkCountdown();
  return true;
}

function flushPcmChunk(isFinal=false){
  if (!pcmChunks.length) return;
  const grabbed = pcmChunks.splice(0);
  const peak = peakSinceChunk;
  const avgRms = rmsSamples ? Math.sqrt(rmsSum / rmsSamples) : 0;
  peakSinceChunk = 0; rmsSum = 0; rmsSamples = 0;
  const durSec = Math.max(1, Math.round((Date.now() - chunkStartTime) / 1000));
  chunkStartTime = Date.now();

  // Merge captured buffers
  const totalLen = grabbed.reduce((a, b) => a + b.length, 0);
  if (totalLen < pcmSampleRate * (isFinal ? 0.6 : 1.5)) return;
  const merged = new Float32Array(totalLen);
  let off = 0;
  grabbed.forEach(b => { merged.set(b, off); off += b.length; });

  // Strict speech energy gate: skip genuine silence so AI never hallucinates text!
  if (avgRms < 0.003 && peak < 0.02){
    const box = $('liveTranscriptBox');
    if (box && !speechActive){
      box.innerHTML = `<span class="pill">Silence skipped</span> Waiting for speaker voice… (peak ${(peak*100).toFixed(1)}%)`;
    }
    return;
  }

  // Use 12 kHz for long chunks (>= 180s) so 5-min WAV stays ~7.2 MB (well under Gemini & Groq limits!)
  const targetSr = durSec >= 180 ? 12000 : 16000;
  const ds = downsamplePcm(merged, pcmSampleRate, targetSr);
  const overlapMatches = pcmOverlap.length && pcmOverlap._sr === targetSr;
  const baseOverlap = overlapMatches ? pcmOverlap : new Float32Array(0);
  const withOverlap = new Float32Array(baseOverlap.length + ds.length);
  withOverlap.set(baseOverlap, 0);
  withOverlap.set(ds, baseOverlap.length);
  const tailLen = Math.min(Math.round(targetSr * 0.7), ds.length);
  pcmOverlap = ds.slice(ds.length - tailLen);
  pcmOverlap._sr = targetSr;

  // Peak-normalize quiet lecture audio gently for sharper ASR accuracy
  let maxAbs = 0;
  for (let i = 0; i < withOverlap.length; i++){
    const a = Math.abs(withOverlap[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 0.01 && maxAbs < 0.65){
    const gain = Math.min(4.0, 0.78 / maxAbs);
    for (let i = 0; i < withOverlap.length; i++) withOverlap[i] *= gain;
  }

  const wavBlob = encodeWav(withOverlap, targetSr);
  const srcLabel = window.__currentAudioSourceLabel || 'Tab Audio';
  processAudioBlob(wavBlob, 'audio/wav', srcLabel, durSec);
}

function scheduleNextChunkCountdown(){
  clearTimeout(chunkRotateTimer);
  clearInterval(countdownTimer);
  const ms = getChunkMs();
  nextChunkAt = Date.now() + ms;
  $('chunkCountdown').style.display = 'inline-flex';
  const tickCd = () => {
    const left = Math.max(0, Math.ceil((nextChunkAt - Date.now()) / 1000));
    $('chunkCountdown').textContent = `Next voice: ${left}s`;
  };
  tickCd();
  countdownTimer = setInterval(tickCd, 500);
  chunkRotateTimer = setTimeout(() => {
    if (recActive){
      flushPcmChunk(false);
      scheduleNextChunkCountdown();
    }
  }, ms);
}

function flushAudioNow(){
  if (recActive){
    clearTimeout(chunkRotateTimer);
    flushPcmChunk(true);
    scheduleNextChunkCountdown();
    toast('Transcribing buffered PCM audio now…');
  }
}
$('btnFlushAudioNow').onclick = flushAudioNow;

async function blobToBase64(blob){
  return new Promise((res, rej) => {
    const rd = new FileReader();
    rd.onload = () => res(String(rd.result).split(',')[1]);
    rd.onerror = () => rej(new Error('Failed to read audio blob'));
    rd.readAsDataURL(blob);
  });
}

async function processAudioBlob(blob, mimeType, sourceLabel, durSec){
  const ts = new Date().toLocaleTimeString();
  const eng = activeAudioEngine();
  if (eng === 'stt'){
    const box = $('liveTranscriptBox');
    if (box && !speechActive){
      box.innerHTML = `<span class="pill warn">0 API Mode</span> Captured ${durSec}s audio — click <b>🗣 Live STT</b> (free unlimited) or add a free <b>Groq key</b> in <b>⚙ Settings</b> (~8 hrs/day!).`;
    }
    return;
  }
  const termHint = getActiveSlideTermHint();
  const promptText = termHint
    ? `Transcribe all spoken words verbatim. Current slide title (for accurate spelling of technical acronyms ONLY — do NOT invent words not spoken): "${termHint}". Return NO_SPEECH if silent.`
    : 'Transcribe all spoken words verbatim. Return NO_SPEECH only if completely silent.';
  addQueueJob(`Voice ${ts} (${durSec}s · ${eng.toUpperCase()})`, async () => {
    trackApiUsage('audio');
    let txt = '';
    if (eng === 'groq'){
      txt = await callGroqWhisper(blob, mimeType, termHint);
    } else if (eng === 'openai'){
      const b64 = await blobToBase64(blob);
      txt = await callOpenAI({ text: termHint, media: [{ mimeType, data: b64 }] });
    } else {
      const b64 = await blobToBase64(blob);
      txt = await callGemini({
        system: SYS_VOICE,
        text: promptText,
        media: [{ mimeType, data: b64 }],
        temperature: 0
      });
    }
    if (txt && !/^NO_SPEECH$/i.test(txt.trim())){
      attachVoiceTranscript(txt, `${sourceLabel} · ${eng}`);
    }
  });
}

function teardownAudioOnly(){
  if (recActive && pcmChunks.length){
    try { flushPcmChunk(true); } catch(_){}
  }
  recActive = false;
  clearTimeout(chunkRotateTimer);
  clearInterval(countdownTimer);
  cancelAnimationFrame(meterRaf);
  $('chunkCountdown').style.display = 'none';
  $('btnFlushAudioNow').disabled = true;
  if (pcmProc){ try { pcmProc.disconnect(); } catch(_){} pcmProc = null; }
  if (audioCtx){ try { audioCtx.close(); } catch(_){} audioCtx = null; analyser = null; }
  pcmChunks = []; pcmOverlap = new Float32Array(0);
  $('audioMeter').style.width = '0%';
}

// ============================================================
// VIDEO SESSION ARCHIVING (NEVER MERGE NEW VIDEO INTO OLD ONE!)
// ============================================================
function hasRealActiveNotes(){
  return !S.isSample && (S.notes.slides.length > 0 || S.notes.pre.length > 0);
}
function defaultVideoTitle(){
  const inp = ($('inpVideoTitle')?.value || '').trim();
  if (inp) return inp;
  const firstSl = S.notes.slides[0]?.text || '';
  const cleanHead = !isPlaceholderSlideText(firstSl)
    ? firstSl.split('\n')[0].replace(/^#+\s*/, '').replace(/\*\*/g, '').trim().slice(0, 46)
    : '';
  const stamp = new Date().toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  return cleanHead ? `${cleanHead} (${stamp})` : `Video Session — ${stamp}`;
}
function archiveCurrentVideo({ clearActive=false, silent=false }={}){
  if (!hasRealActiveNotes()){
    if (clearActive){
      S.notes = { slides: [], pre: [], masterKp: null };
      activeVideoId = uid('vid');
      activeVideoStartAt = Date.now();
      if ($('inpVideoTitle')) $('inpVideoTitle').value = '';
      lastSig = pendSig = null;
      renderNotes(); scheduleSave();
    }
    return null;
  }
  const snap = {
    id: activeVideoId,
    title: defaultVideoTitle(),
    savedAt: new Date().toLocaleString(),
    slideCount: S.notes.slides.length,
    voiceCount: totalVoiceCount(),
    durationSec: Math.max(1, Math.round((Date.now() - activeVideoStartAt) / 1000)),
    notes: JSON.parse(JSON.stringify(S.notes))
  };
  S.videoHistory = Array.isArray(S.videoHistory) ? S.videoHistory : [];
  const existIdx = S.videoHistory.findIndex(v => v.id === activeVideoId);
  if (existIdx >= 0) S.videoHistory[existIdx] = snap;
  else S.videoHistory.unshift(snap);

  if (clearActive){
    S.notes = { slides: [], pre: [], masterKp: null };
    activeVideoId = uid('vid');
    activeVideoStartAt = Date.now();
    if ($('inpVideoTitle')) $('inpVideoTitle').value = '';
    lastSig = pendSig = null;
    if ($('sessionSavedBanner')) $('sessionSavedBanner').classList.add('hidden');
  }
  scheduleSave();
  updateAllCounters();
  renderNotes();
  if (!silent) toast(`Saved "${snap.title}" (${snap.slideCount} slides, ${snap.voiceCount} voice) to History!`);
  return snap;
}
function startFreshVideoSession(){
  const saved = archiveCurrentVideo({ clearActive: true, silent: true });
  $('sessionSavedBanner')?.classList.add('hidden');
  if (saved) toast(`Archived "${saved.title}" — ready for Slide #1!`);
  else toast('Ready for new video starting at Slide #1!');
  renderAll();
}

function stopAllScanning(){
  isScanning = false;
  clearInterval(scanTimer); scanTimer = null;
  clearInterval(extScanTimer); extScanTimer = null;
  teardownAudioOnly();
  if (scanStream){ scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  $('btnStartScan').textContent = '▶ Start Auto-Scan (Tab Video + Audio)';
  $('btnStartScan').classList.remove('r');
  if (!micStream && !speechActive){
    $('audioTrackBadge').className = 'pill';
    $('audioTrackBadge').textContent = '🔇 Audio idle';
  }
  // Automatically save the completed video into History so nothing is ever lost!
  const saved = archiveCurrentVideo({ clearActive: false, silent: true });
  if (saved && $('sessionSavedBanner')){
    $('sessionSavedMsg').innerHTML = `✅ Saved <b>"${esc(saved.title)}"</b> (${saved.slideCount} slides · ${saved.voiceCount} voice) to <b>History</b>. Your next video will start fresh at <b>Slide #1</b>.`;
    $('sessionSavedBanner').classList.remove('hidden');
  }
  sayText('scanStatus', saved
    ? `Scan stopped & saved to History (${saved.slideCount} slides · ${saved.voiceCount} voice).`
    : 'Scan stopped. Queued items continue finishing above.', 'ok');
  renderHistoryTab();
}

$('btnStartScan').onclick = async () => {
  if (isScanning) return stopAllScanning();
  // Archive previous video & reset Notes to Slide #1 before starting a NEW video!
  if ($('optFreshVideo')?.checked !== false && hasRealActiveNotes()){
    const prev = archiveCurrentVideo({ clearActive: true, silent: true });
    if (prev) toast(`Saved "${prev.title}" to History — new video starts at Slide #1!`);
  } else if (S.isSample){
    S = emptyState();
    activeVideoId = uid('vid');
    activeVideoStartAt = Date.now();
    renderAll();
  } else if (!S.notes.slides.length && !S.notes.pre.length){
    activeVideoId = uid('vid');
    activeVideoStartAt = Date.now();
  }
  $('sessionSavedBanner')?.classList.add('hidden');
  if (!navigator.mediaDevices?.getDisplayMedia){
    return sayText('scanStatus', '⚠ Screen capture unavailable in this view. Open directly in Chrome or use Upload Video / Ctrl+V.', 'err');
  }
  try {
    scanStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 2, max: 5 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
  } catch(e){
    return sayText('scanStatus', '⚠ Capture canceled or blocked: ' + e.message, 'err');
  }
  scanVideo.srcObject = scanStream;
  await scanVideo.play();
  lastSig = pendSig = null; blankFrames = 0; isScanning = true;
  $('btnStartScan').textContent = '■ Stop Auto-Scan';
  $('btnStartScan').classList.add('r');

  const hasAudio = setupAudioCapture(scanStream, 'Tab Audio');
  scanTimer = setInterval(handleVideoTick, 1400);
  scanStream.getVideoTracks()[0].onended = stopAllScanning;

  const eng = activeAudioEngine();
  sayText('scanStatus', hasAudio
    ? `Scanning Slide #1+! Audio: ${eng === 'groq' ? 'Groq Whisper (~8h/day free)' : eng === 'stt' ? 'Free Live STT' : `${Math.round(getChunkMs()/1000)}s chunks (${eng})`}.`
    : 'Scanning slides only — see yellow warning above to enable voice transcription.', hasAudio ? 'ok' : 'warn');
  updateQuotaStrip();
};

$('btnSnapNow').onclick = async () => {
  if (isScanning && scanVideo.videoWidth){
    const c = grabVideoFrame();
    lastSig = frameSig(c); pendSig = null;
    addSlideFromCanvas(c);
    return;
  }
  if (IS_EXT && chrome.runtime?.sendMessage){
    const resp = await extCaptureVisibleTab();
    if (resp) return;
  }
  sayText('scanStatus', 'Start Auto-Scan first, or upload/paste a screenshot (Ctrl+V).', 'warn');
};

// Mic Fallback (Captures lecture playing through speakers!)
async function toggleMicCapture(){
  if (micStream){
    micStream.getTracks().forEach(t => t.stop());
    micStream = null;
    $('btnToggleMic').classList.remove('r');
    $('btnToggleMic').textContent = '🎤 Mic';
    if (!isScanning) teardownAudioOnly();
    toast('Mic capture stopped.');
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    $('btnToggleMic').classList.add('r');
    $('btnToggleMic').textContent = '■ Mic';
    setupAudioCapture(micStream, 'Mic Audio');
    toast('Listening to microphone audio!');
  } catch(e){
    sayText('scanStatus', '⚠ Mic permission denied: ' + e.message, 'err');
  }
}
$('btnToggleMic').onclick = toggleMicCapture;
$('btnFixMic').onclick = toggleMicCapture;

// Free Built-In Web Speech API Live STT (ZERO API KEY NEEDED!)
function toggleFreeSpeech(){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR){
    return sayText('scanStatus', '⚠ Web Speech API not available in this browser. Use Chrome/Edge or add a Gemini key.', 'warn');
  }
  if (speechActive){
    speechActive = false;
    try { speechRec?.stop(); } catch(_){}
    $('btnToggleSpeech').classList.remove('r');
    $('btnToggleSpeech').textContent = '🗣 Live STT';
    if (speechCommitted.trim()){
      attachVoiceTranscript(speechCommitted.trim(), 'Live STT');
      speechCommitted = '';
    }
    toast('Live STT stopped.');
    return;
  }
  speechActive = true;
  speechCommitted = '';
  setAudioWarning('');
  $('btnToggleSpeech').classList.add('r');
  $('btnToggleSpeech').textContent = '■ STT';
  $('audioTrackBadge').className = 'pill ok';
  $('audioTrackBadge').textContent = '🗣 Live STT (Free)';

  const startLoop = () => {
    if (!speechActive) return;
    speechRec = new SR();
    speechRec.continuous = true;
    speechRec.interimResults = true;
    speechRec.lang = $('optSpeechLang').value || 'en-US';
    speechRec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++){
        const res = ev.results[i];
        if (res.isFinal){
          const txt = res[0].transcript.trim();
          if (txt){
            speechCommitted += (speechCommitted ? ' ' : '') + txt;
            // Flush every ~20 words so transcripts appear immediately under the active slide
            if (speechCommitted.split(/\s+/).length >= 18){
              attachVoiceTranscript(speechCommitted, 'Live STT');
              speechCommitted = '';
            }
          }
        } else {
          interim += res[0].transcript;
        }
      }
      $('liveTranscriptBox').innerHTML = `<span class="pulse-dot" style="margin-right:5px"></span>${esc(speechCommitted)} <span class="interim">${esc(interim)}</span>`;
    };
    speechRec.onerror = ev => {
      if (ev.error === 'not-allowed'){
        speechActive = false;
        $('btnToggleSpeech').classList.remove('r');
        $('btnToggleSpeech').textContent = '🗣 Live STT';
        sayText('scanStatus', '⚠ Microphone blocked for Live STT. Allow mic permission in browser bar.', 'err');
      }
    };
    speechRec.onend = () => {
      if (speechCommitted.trim()){ attachVoiceTranscript(speechCommitted, 'Live STT'); speechCommitted = ''; }
      if (speechActive) setTimeout(startLoop, 250);
    };
    try { speechRec.start(); } catch(_){}
  };
  startLoop();
  toast('Free Live Speech-to-Text started!');
}
$('btnToggleSpeech').onclick = toggleFreeSpeech;
$('btnFixSpeech').onclick = toggleFreeSpeech;

// Chrome Extension Hooks (Side Panel active tab scan + Canvas caption scraper!)
if (IS_EXT){
  $('extActionsRow').style.display = 'flex';
  $('modeSubtitle').textContent = 'Chrome Side Panel Mode · Canvas LMS Ready';
}
async function extCaptureVisibleTab(){
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_TAB' }, resp => {
      if (chrome.runtime.lastError || !resp?.dataUrl){
        sayText('scanStatus', '⚠ Tab capture failed: ' + (resp?.error || chrome.runtime.lastError?.message || 'Unknown'), 'err');
        return resolve(false);
      }
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const sc = Math.min(1, 1280 / img.width);
        c.width = Math.round(img.width * sc);
        c.height = Math.round(img.height * sc);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const sig = frameSig(c);
        if (!lastSig || sigDiff(sig, lastSig) >= getSlideSens()){
          lastSig = sig;
          addSlideFromCanvas(c);
        }
        resolve(true);
      };
      img.src = resp.dataUrl;
    });
  });
}
$('btnExtAutoScan').onclick = () => {
  if (extScanTimer){
    clearInterval(extScanTimer); extScanTimer = null;
    $('btnExtAutoScan').textContent = '🪟 Auto-Scan Active Canvas Tab';
    $('btnExtAutoScan').classList.remove('r');
    const saved = archiveCurrentVideo({ clearActive: false, silent: true });
    if (saved && $('sessionSavedBanner')){
      $('sessionSavedMsg').innerHTML = `✅ Saved <b>"${esc(saved.title)}"</b> (${saved.slideCount} slides · ${saved.voiceCount} voice) to <b>History</b>.`;
      $('sessionSavedBanner').classList.remove('hidden');
    }
    renderHistoryTab();
    return;
  }
  if ($('optFreshVideo')?.checked !== false && hasRealActiveNotes()){
    const prev = archiveCurrentVideo({ clearActive: true, silent: true });
    if (prev) toast(`Saved "${prev.title}" to History — new video starts at Slide #1!`);
  } else if (S.isSample){
    S = emptyState(); activeVideoId = uid('vid'); activeVideoStartAt = Date.now(); renderAll();
  }
  $('sessionSavedBanner')?.classList.add('hidden');
  lastSig = null;
  extCaptureVisibleTab();
  extScanTimer = setInterval(extCaptureVisibleTab, 2500);
  $('btnExtAutoScan').textContent = '■ Stop Tab Auto-Scan';
  $('btnExtAutoScan').classList.add('r');
  sayText('scanStatus', 'Auto-scanning active Canvas tab from Slide #1 (skips duplicate slides)!', 'ok');
};
$('btnExtPullCC').onclick = () => {
  chrome.runtime.sendMessage({ type: 'PULL_CANVAS_CAPTIONS' }, resp => {
    if (chrome.runtime.lastError || !resp?.ok){
      return sayText('ccStatus', '⚠ ' + (resp?.error || 'Open a Canvas video tab and try again.'), 'err');
    }
    const text = (resp.captions || '').trim();
    if (!text) return sayText('ccStatus', 'No captions/subtitles found on this tab yet. Enable CC on the player or paste transcript.', 'warn');
    importTranscriptText(text, `Canvas CC (${resp.source || 'DOM'})`);
    sayText('ccStatus', `✅ Imported ${text.split(/\s+/).length} words from ${resp.source || 'Canvas player'}!`, 'ok');
  });
};

// Video / Audio File Upload Transcriber
$('btnUploadMedia').onclick = () => $('mediaFileInput').click();
$('mediaFileInput').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  if (!hasActiveKey()){
    openSettingsModal();
    return sayText('mediaStatus', '⚠ Add a Gemini (or OpenAI for audio) API key in Settings first.', 'warn');
  }
  if (f.size > 19 * 1024 * 1024){
    return sayText('mediaStatus', `⚠ ${f.name} is ${(f.size/1048576).toFixed(1)} MB (>19 MB inline limit). Extract audio as .mp3 or use Live Auto-Scan.`, 'err');
  }
  say('mediaStatus', `<span class="spinner"></span> Transcribing ${esc(f.name)} (${(f.size/1048576).toFixed(1)} MB)…`);
  try {
    const b64 = await blobToBase64(f);
    const mime = f.type || (f.name.endsWith('.mp3') ? 'audio/mpeg' : f.name.endsWith('.wav') ? 'audio/wav' : 'video/mp4');
    const txt = await callAI({
      system: f.type.startsWith('video/')
        ? 'You are a verbatim lecture transcriber. Watch the video AND listen to the audio. Output Markdown sections with timestamps: (1) Exact spoken transcript verbatim, (2) Exact text shown on each visible slide, formulas, definitions, and tables. Never add outside facts.'
        : SYS_VOICE,
      text: `Transcribe this lecture file (${f.name}) completely and verbatim. Include timestamps where helpful.`,
      media: [{ mimeType: mime, data: b64 }],
      temperature: 0,
      onStatus: (m, c) => sayText('mediaStatus', m, c)
    });
    ensureNotSample();
    if (f.type.startsWith('video/')){
      S.notes.slides.push({
        id: uid('sl'), n: S.notes.slides.length + 1, time: f.name,
        img: '', text: txt || `[Unclear - Verify ${f.name}]`, kp: '', voice: []
      });
    } else {
      attachVoiceTranscript(txt, f.name);
    }
    renderNotes(); scheduleSave();
    sayText('mediaStatus', `✅ Transcribed ${f.name} into your Notes tab!`, 'ok');
  } catch(err){
    sayText('mediaStatus', `⚠ ${err.message}`, 'err');
  }
};

// VTT / SRT / TXT Transcript Parser & Importer
function cleanVttSrt(raw){
  return String(raw || '')
    .replace(/^WEBVTT.*$/gm, '')
    .replace(/^\d+\s*$/gm, '')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}.*$/gm, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{2,}/g, '\n')
    .split('\n').map(l => l.trim()).filter(Boolean)
    .filter((l, i, arr) => i === 0 || l !== arr[i-1])
    .join(' ');
}
function importTranscriptText(raw, label='Transcript'){
  const cleaned = cleanVttSrt(raw);
  if (!cleaned) return 0;
  ensureNotSample();
  // Split long transcripts into ~120-word readable segments
  const words = cleaned.split(/\s+/);
  const segSize = 110;
  let added = 0;
  for (let i = 0; i < words.length; i += segSize){
    const chunk = words.slice(i, i + segSize).join(' ');
    attachVoiceTranscript(chunk, label);
    added++;
  }
  toast(`Imported ${added} transcript block(s) into Notes!`);
  return added;
}
$('btnImportCCFile').onclick = () => $('ccFileInput').click();
$('ccFileInput').onchange = async e => {
  const f = e.target.files?.[0]; e.target.value = '';
  if (!f) return;
  const raw = await f.text();
  const n = importTranscriptText(raw, f.name);
  sayText('ccStatus', n ? `✅ Imported ${n} voice blocks from ${f.name}!` : 'File was empty.', n ? 'ok' : 'warn');
};
$('btnPasteCCModal').onclick = () => {
  openModal(`
    <div class="modal-head"><h2>💬 Paste Canvas Captions / Transcript</h2><button class="sm ghost" id="mC">✕</button></div>
    <div class="small muted" style="margin-bottom:6px">Paste raw VTT, SRT, YouTube transcript, or Canvas Studio transcript. Timestamps and duplicates are cleaned automatically.</div>
    <textarea id="mCcText" rows="9" placeholder="Paste transcript or .vtt / .srt text here…"></textarea>
    <div class="row mt" style="justify-content:flex-end">
      <button id="mCancel">Cancel</button>
      <button class="p" id="mImportCc">Import into Notes</button>
    </div>`);
  $('mC').onclick = closeModal; $('mCancel').onclick = closeModal;
  $('mImportCc').onclick = () => {
    const n = importTranscriptText($('mCcText').value, 'Pasted Transcript');
    if (n){ sayText('ccStatus', `✅ Imported ${n} voice blocks!`, 'ok'); closeModal(); switchTab('notes'); }
  };
};

// Manual Slide Upload & Drag-and-Drop / Ctrl+V
function ingestImageFiles(files){
  [...files].filter(f => f.type.startsWith('image/')).forEach(f => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      const sc = Math.min(1, 1400 / img.width);
      c.width = Math.round(img.width * sc);
      c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      addSlideFromCanvas(c);
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(f);
  });
}
$('btnUploadSlide').onclick = () => $('slideFileInput').click();
$('slideFileInput').onchange = e => { ingestImageFiles(e.target.files || []); e.target.value = ''; };
const sDrop = $('slideDrop');
sDrop.onclick = () => $('slideFileInput').click();
['dragover','dragenter'].forEach(ev => sDrop.addEventListener(ev, e => { e.preventDefault(); sDrop.classList.add('drag'); }));
['dragleave','drop'].forEach(ev => sDrop.addEventListener(ev, e => { e.preventDefault(); sDrop.classList.remove('drag'); }));
sDrop.addEventListener('drop', e => ingestImageFiles(e.dataTransfer.files || []));

document.addEventListener('paste', e => {
  if (['INPUT','TEXTAREA'].includes(e.target.tagName)) return;
  const items = [...(e.clipboardData?.items || [])].filter(it => it.type.startsWith('image/'));
  if (items.length){
    ingestImageFiles(items.map(it => it.getAsFile()).filter(Boolean));
    toast('Screenshot pasted & added!');
  }
});

// ============================================================
// TAB 2: NOTES (STRICT VERBATIM + VOICE VIEW + EXPORTS)
// ============================================================
let notesViewMode = 'slides';
$('notesViewSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-view]');
  if (!b) return;
  notesViewMode = b.dataset.view;
  $('notesViewSeg').querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
  renderNotes();
});
$('chkShowThumbs').onchange = renderNotes;
$('notesSearch').oninput = renderNotes;

function compileAllNotesText(){
  const parts = [];
  if (S.notes.pre.length){
    parts.push('## Voice Before First Slide\n' + S.notes.pre.map(v => `[${v.time}] ${v.text}`).join('\n'));
  }
  S.notes.slides.forEach(sl => {
    let b = `## Slide #${sl.n} (${sl.time})\n${sl.text}`;
    if (sl.kp) b += `\n### Key Points\n${sl.kp}`;
    if (sl.voice?.length) b += '\n' + sl.voice.map(v => `[Voice ${v.time}] ${v.text}`).join('\n');
    parts.push(b);
  });
  return parts.join('\n\n');
}

function buildMarkdownExport(){
  let md = `# Study Notes\n\n`;
  if (S.notes.masterKp) md += `## Exact Important Points\n\n${S.notes.masterKp}\n\n---\n\n`;
  if (S.notes.pre.length) md += `## Pre-Slide Audio Transcript\n\n` + S.notes.pre.map(v => `> 🎙 [${v.time}] ${v.text}`).join('\n') + '\n\n';
  md += S.notes.slides.map(sl => {
    let s = `## Slide #${sl.n} (${sl.time})\n\n${sl.text}\n`;
    if (sl.kp) s += `\n### Important Points (Slide #${sl.n})\n\n${sl.kp}\n`;
    if (sl.voice?.length) s += `\n` + sl.voice.map(v => `> 🎙 [${v.time}] ${v.text}`).join('\n') + '\n';
    return s;
  }).join('\n---\n\n');
  return md;
}

function renderNotes(){
  updateAllCounters();
  const qStr = ($('notesSearch').value || '').toLowerCase().trim();
  const showThumbs = $('chkShowThumbs').checked;

  // Master Important Points
  const kpWrap = $('masterKpWrap');
  if (S.notes.masterKp){
    kpWrap.innerHTML = `<div class="card kp-box">
      <div class="row between np" style="margin-bottom:5px">
        <h3 style="margin:0;color:var(--brand-t)">⭐ Exact Important Points &amp; Formulas</h3>
        <div class="row">
          <button class="sm" id="btnCopyKp">Copy</button>
          <button class="sm ghost" id="btnDelKp" style="color:var(--err)">✕</button>
        </div>
      </div>
      <div class="md">${renderMD(S.notes.masterKp)}</div>
    </div>`;
    $('btnCopyKp').onclick = () => navigator.clipboard.writeText(S.notes.masterKp).then(() => toast('Important points copied!'));
    $('btnDelKp').onclick = () => { S.notes.masterKp = null; renderNotes(); scheduleSave(); };
  } else kpWrap.innerHTML = '';

  const out = $('notesOut');
  const allVoice = [
    ...S.notes.pre.map(v => ({ ...v, slideN: null })),
    ...S.notes.slides.flatMap(sl => (sl.voice || []).map(v => ({ ...v, slideN: sl.n })))
  ];

  if (notesViewMode === 'transcript'){
    const filtered = qStr ? allVoice.filter(v => v.text.toLowerCase().includes(qStr)) : allVoice;
    if (!filtered.length){
      out.innerHTML = `<div class="card empty"><b>No voice transcripts yet</b>Enable tab audio, mic, Live STT, or import a <code>.vtt/.srt</code> transcript in the <b>Scan</b> tab.</div>`;
      return;
    }
    out.innerHTML = `<div class="card"><h2>Continuous Audio Transcript (${filtered.length} segments)</h2>
      <div class="voice-list" style="border-top:none;padding-top:0">
        ${filtered.map(v => `<div class="voice-item">
          <div>
            ${v.slideN ? `<span class="pill notes" style="margin-right:4px">Slide #${v.slideN}</span>` : ''}
            <span class="vt">${esc(v.time)}</span>${esc(v.text)}
          </div>
        </div>`).join('')}
      </div>
    </div>`;
    return;
  }

  if (!S.notes.slides.length && !S.notes.pre.length){
    out.innerHTML = `<div class="card empty"><b>No notes captured yet</b>Start Auto-Scan, import Canvas captions, or paste a screenshot with <code>Ctrl+V</code>.</div>`;
    return;
  }

  let html = '';
  if (S.notes.pre.length){
    const pv = qStr ? S.notes.pre.filter(v => v.text.toLowerCase().includes(qStr)) : S.notes.pre;
    if (pv.length){
      html += `<div class="card"><h3>🎙 Pre-Slide Spoken Transcript</h3>
        <div class="voice-list" style="border-top:none;padding-top:0">${pv.map(v => `<div class="voice-item">
          <div><span class="vt">${esc(v.time)}</span>${esc(v.text)}</div>
          <button class="sm ghost np" data-nact="del-pre-v" data-vid="${esc(v.id)}">✕</button>
        </div>`).join('')}</div></div>`;
    }
  }

  S.notes.slides.forEach((sl, idx) => {
    const match = !qStr || sl.text.toLowerCase().includes(qStr) || (sl.kp||'').toLowerCase().includes(qStr) || (sl.voice||[]).some(v => v.text.toLowerCase().includes(qStr));
    if (!match) return;
    html += `<div class="card" id="slide-card-${sl.n}">
      <div class="row between">
        <div class="row">
          <span class="pill notes">Slide #${sl.n}</span>
          <span class="xs muted">${esc(sl.time)}</span>
          ${(sl.voice?.length) ? `<span class="pill voice">🎙 ${sl.voice.length}</span>` : ''}
        </div>
        <div class="row np">
          <button class="sm soft" data-nact="kp" data-idx="${idx}">⭐ Points</button>
          <button class="sm" data-nact="edit" data-idx="${idx}">Edit</button>
          <button class="sm ghost" data-nact="del" data-idx="${idx}" style="color:var(--err)">✕</button>
        </div>
      </div>
      ${(showThumbs && sl.img) ? `<img class="slide-img" src="${esc(sl.img)}" alt="Slide #${sl.n}">` : ''}
      <div class="md" style="margin-top:6px">${renderMD(sl.text)}</div>
      ${sl.kp ? `<div class="kp-box"><div class="xs" style="font-weight:700;color:var(--brand-t);margin-bottom:3px">⭐ Exact Key Points (Slide #${sl.n})</div><div class="md">${renderMD(sl.kp)}</div></div>` : ''}
      ${sl.voice?.length ? `<div class="voice-list">${sl.voice.map(v => `<div class="voice-item">
        <div><span class="vt">🎙 ${esc(v.time)}</span>${esc(v.text)}</div>
        <button class="sm ghost np" data-nact="del-v" data-idx="${idx}" data-vid="${esc(v.id)}">✕</button>
      </div>`).join('')}</div>` : ''}
    </div>`;
  });
  out.innerHTML = html || `<div class="card empty">No slides match "<b>${esc(qStr)}</b>".</div>`;
}

$('notesOut').addEventListener('click', async e => {
  const b = e.target.closest('button[data-nact]');
  if (!b) return;
  const act = b.dataset.nact, idx = Number(b.dataset.idx);
  if (act === 'del-pre-v'){
    S.notes.pre = S.notes.pre.filter(v => v.id !== b.dataset.vid);
    renderNotes(); scheduleSave();
  } else if (act === 'del-v'){
    S.notes.slides[idx].voice = S.notes.slides[idx].voice.filter(v => v.id !== b.dataset.vid);
    renderNotes(); scheduleSave();
  } else if (act === 'del'){
    if (confirm(`Delete Slide #${S.notes.slides[idx].n}?`)){
      S.notes.slides.splice(idx, 1);
      S.notes.slides.forEach((s, i) => s.n = i+1);
      renderNotes(); scheduleSave();
    }
  } else if (act === 'edit'){
    const sl = S.notes.slides[idx];
    openModal(`<div class="modal-head"><h2>Edit Slide #${sl.n}</h2><button class="sm ghost" id="mC">✕</button></div>
      <textarea id="mEdSl" rows="10">${esc(sl.text)}</textarea>
      <div class="row mt" style="justify-content:flex-end"><button id="mCan">Cancel</button><button class="p" id="mSv">Save</button></div>`);
    $('mC').onclick = closeModal; $('mCan').onclick = closeModal;
    $('mSv').onclick = () => { sl.text = $('mEdSl').value; closeModal(); renderNotes(); scheduleSave(); };
  } else if (act === 'kp'){
    const sl = S.notes.slides[idx];
    if (hasActiveKey()){
      b.disabled = true; b.innerHTML = '<span class="spinner"></span>';
      try {
        sl.kp = await callAI({
          system: 'Extract ONLY exact exam-worthy points, definitions, formulas, and numbers from the provided slide and audio. Zero hallucination.',
          text: `Slide #${sl.n}:\n${sl.text}\n\nAudio:\n${(sl.voice||[]).map(v=>v.text).join('\n')}`
        });
      } catch(err){ sayText('notesStatus', '⚠ ' + err.message, 'err'); }
    } else {
      sl.kp = extractLocalKeyPoints(sl.text + '\n' + (sl.voice||[]).map(v=>v.text).join('\n'), `Slide #${sl.n}`);
      toast('Extracted locally (add API key in ⚙ for deeper AI extraction).');
    }
    renderNotes(); scheduleSave();
  }
});

function extractLocalKeyPoints(text, label=''){
  const lines = String(text || '').split(/\n+/).map(l => l.trim()).filter(Boolean);
  const picks = lines.filter(l => /[:=<>≥≤%√Σ]|formula|threshold|defined|must|never|always|important|objective|rule/i.test(l) || /^[-*•]/.test(l)).slice(0, 6);
  return (picks.length ? picks : lines.slice(0, 5)).map(p => `- ${p.replace(/^[-*•#]+\s*/, '')}${label ? ` (${label})` : ''}`).join('\n');
}

$('btnExtractAllKp').onclick = async () => {
  const raw = compileAllNotesText();
  if (!raw.trim()) return sayText('notesStatus', '⚠ Capture or add notes first.', 'warn');
  const btn = $('btnExtractAllKp'); btn.disabled = true;
  const runLocalKp = () => S.notes.slides
    .map(sl => {
      const cleanBody = slideCleanText(sl);
      return cleanBody ? extractLocalKeyPoints(cleanBody, `Slide #${sl.n}`) : '';
    })
    .filter(Boolean)
    .join('\n');

  if (hasActiveKey() && cfg.quotaMode === 'full'){
    say('notesStatus', '<span class="spinner"></span> Compiling exact important points…');
    try {
      trackApiUsage('slide');
      S.notes.masterKp = await callAI({
        system: 'You are a zero-hallucination exam-notes compiler. Copy exact definitions, numbers, formulas, and speaker-emphasized points with (Slide #X) citations.',
        text: `Build a concise Markdown "Exact Important Points" sheet using ONLY these notes:\n\n${raw.slice(0, 100000)}`,
        fastFail: true
      });
      sayText('notesStatus', '✅ Exact important points compiled!', 'ok');
    } catch(e){
      S.notes.masterKp = runLocalKp();
      sayText('notesStatus', `⚡ ${shortApiErr(e.message)} — extracted key points locally instead!`, 'warn');
    }
  } else {
    S.notes.masterKp = runLocalKp();
    sayText('notesStatus', S.notes.masterKp
      ? '✅ Extracted exact key points locally (saves your Gemini quota!).'
      : 'No readable slide or voice text found yet — finish transcribing slides/audio first.', S.notes.masterKp ? 'ok' : 'warn');
  }
  btn.disabled = false; renderNotes(); scheduleSave();
};

$('btnAddManualNote').onclick = () => {
  openModal(`<div class="modal-head"><h2>+ Add Manual Slide / Voice Note</h2><button class="sm ghost" id="mC">✕</button></div>
    <label class="fld">Slide Text (Markdown supported)<textarea id="mN" rows="6" placeholder="Exact slide headings, bullets, formulas…"></textarea></label>
    <label class="fld" style="margin-top:8px">Optional Spoken Audio Transcript<textarea id="mV" rows="3" placeholder="What the instructor said…"></textarea></label>
    <div class="row mt" style="justify-content:flex-end"><button id="mCan">Cancel</button><button class="p" id="mOk">Add Note</button></div>`);
  $('mC').onclick = closeModal; $('mCan').onclick = closeModal;
  $('mOk').onclick = () => {
    const t = $('mN').value.trim(); if (!t) return;
    ensureNotSample();
    const v = $('mV').value.trim();
    S.notes.slides.push({ id: uid('sl'), n: S.notes.slides.length + 1, time: new Date().toLocaleTimeString(), img: '', text: t, kp: '', voice: v ? [{ id: uid('v'), time: 'Manual', text: v }] : [] });
    closeModal(); renderNotes(); scheduleSave(); toast('Note added!');
  };
};
$('btnExportMd').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buildMarkdownExport()], { type: 'text/markdown' }));
  a.download = 'canvas-study-notes.md'; a.click();
};
$('btnExportTxt').onclick = () => {
  const txt = buildMarkdownExport().replace(/[#*`>|]/g, '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }));
  a.download = 'canvas-study-notes.txt'; a.click();
};
$('btnCopyMd').onclick = () => navigator.clipboard.writeText(buildMarkdownExport()).then(() => toast('Copied as Markdown!'));
$('btnPrintPdf').onclick = () => { switchTab('notes'); setTimeout(() => window.print(), 120); };
$('btnNotesToQuiz').onclick = () => { selectQuizSource('notes'); switchTab('quiz'); };
$('btnClearNotes').onclick = () => {
  if (!confirm('Clear ALL slides and audio transcripts?')) return;
  S.notes = { slides: [], pre: [], masterKp: null }; renderNotes(); scheduleSave();
};

function jumpToSlide(slideNum){
  switchTab('notes');
  setTimeout(() => {
    const el = document.getElementById(`slide-card-${slideNum}`);
    if (el){ el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.style.outline = '2px solid var(--brand)'; setTimeout(() => el.style.outline = '', 1800); }
  }, 80);
}

// ============================================================
// PURE-JS .DOCX TEXT EXTRACTOR (Zero external libs!)
// ============================================================
async function extractDocxText(file){
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer);
  let pos = 0;
  while (pos + 30 < buf.length){
    if (dv.getUint32(pos, true) !== 0x04034b50) break; // local file header
    const comp = dv.getUint16(pos + 8, true);
    let compSize = dv.getUint32(pos + 18, true);
    const fnLen = dv.getUint16(pos + 26, true);
    const exLen = dv.getUint16(pos + 28, true);
    const name = new TextDecoder().decode(buf.subarray(pos + 30, pos + 30 + fnLen));
    const dataStart = pos + 30 + fnLen + exLen;
    if (name === 'word/document.xml'){
      const slice = compSize ? buf.subarray(dataStart, dataStart + compSize) : buf.subarray(dataStart);
      let xmlText = '';
      if (comp === 0){
        xmlText = new TextDecoder().decode(slice);
      } else if (comp === 8 && window.DecompressionStream){
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(slice); writer.close();
        const outBuf = await new Response(ds.readable).arrayBuffer();
        xmlText = new TextDecoder().decode(outBuf);
      }
      if (xmlText){
        const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
        const paras = [...doc.getElementsByTagName('w:p')].map(p =>
          [...p.getElementsByTagName('w:t')].map(t => t.textContent).join('')
        ).filter(Boolean);
        return paras.join('\n');
      }
    }
    if (!compSize) break;
    pos = dataStart + compSize;
  }
  throw new Error('Could not read .docx XML. Try saving as .pdf or .txt.');
}

// ============================================================
// TAB 3: PYQ ANALYZER, CROSS-REFERENCE MATRIX & PREDICTIONS
// ============================================================
let pendingPyqFiles = [];

function renderPyqChips(){
  $('pyqFileChips').innerHTML = pendingPyqFiles.map((f,i) => `<span class="file-chip">📄 ${esc(f.name)} <button data-rm="${i}">×</button></span>`).join('');
}
$('pyqFileChips').addEventListener('click', e => {
  const b = e.target.closest('button[data-rm]');
  if (!b) return;
  pendingPyqFiles.splice(Number(b.dataset.rm), 1); renderPyqChips();
});

async function handlePyqFiles(files){
  for (const f of [...files]){
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (ext === 'docx'){
      try {
        const txt = await extractDocxText(f);
        pendingPyqFiles.push({ name: f.name, mime: 'text/plain', textContent: txt });
        toast(`Parsed ${f.name}!`);
      } catch(err){ toast(`⚠ ${f.name}: ${err.message}`, 4000); }
    } else if (['txt','md','csv','json'].includes(ext) || f.type.startsWith('text/')){
      pendingPyqFiles.push({ name: f.name, mime: 'text/plain', textContent: await f.text() });
    } else if (ext === 'pdf' || f.type === 'application/pdf' || f.type.startsWith('image/')){
      const b64 = await blobToBase64(f);
      pendingPyqFiles.push({ name: f.name, mime: f.type || (ext==='pdf'?'application/pdf':'image/jpeg'), dataBase64: b64 });
    } else {
      toast(`Unsupported file: ${f.name}`, 3200);
    }
  }
  renderPyqChips();
}
const pDrop = $('pyqDrop');
pDrop.onclick = () => $('pyqFileInput').click();
$('pyqFileInput').onchange = e => { handlePyqFiles(e.target.files || []); e.target.value = ''; };
['dragover','dragenter'].forEach(ev => pDrop.addEventListener(ev, e => { e.preventDefault(); pDrop.classList.add('drag'); }));
['dragleave','drop'].forEach(ev => pDrop.addEventListener(ev, e => { e.preventDefault(); pDrop.classList.remove('drag'); }));
pDrop.addEventListener('drop', e => handlePyqFiles(e.dataTransfer.files || []));

function localParseQuestions(rawText, kind, label, defTopic){
  const lines = String(rawText || '').split(/\n+/).map(l => l.trim()).filter(Boolean);
  const qs = [];
  for (const line of lines){
    const cleaned = line.replace(/^(?:Q\.?\s*\d+[.):-]*|\d+[.):-]+|[-*•])\s*/i, '').trim();
    if (cleaned.length < 5) continue;
    const mMarks = cleaned.match(/\(?\s*(\d{1,2})\s*(?:marks?|m)\s*\)?/i);
    const isShortTopic = cleaned.length < 40 && !cleaned.endsWith('?') && !/\b(explain|define|describe|compare|list|what|how|why|state)\b/i.test(cleaned);
    qs.push({
      question: isShortTopic ? `Explain ${cleaned} with key definitions and exam points.` : cleaned,
      type: 'short',
      options: [], answer: '', explanation: '', topic: isShortTopic ? cleaned : (defTopic || 'General'),
      marks: mMarks ? Number(mMarks[1]) : null, source: kind, label, priority: 'medium'
    });
  }
  return qs;
}

function addQuestionsToBank(items){
  const seen = new Set(S.bank.map(q => norm(q.question).slice(0,85)));
  let added = 0;
  items.forEach(item => {
    const k = norm(item.question).slice(0,85);
    if (!k || seen.has(k)) return;
    seen.add(k);
    S.bank.push({
      id: uid('q'),
      question: String(item.question || '').trim(),
      type: ['mcq','short','long','tf','fill'].includes(item.type) ? item.type : 'short',
      options: Array.isArray(item.options) ? item.options.map(String) : [],
      answer: String(item.answer || ''),
      explanation: String(item.explanation || ''),
      topic: String(item.topic || 'General').trim() || 'General',
      marks: item.marks != null && item.marks !== '' ? (Number(item.marks) || null) : null,
      source: ['pyq','probable','notes'].includes(item.source) ? item.source : 'pyq',
      label: String(item.label || '').trim(),
      priority: ['high','medium','low'].includes(item.priority) ? item.priority : 'medium',
      slideRef: String(item.slideRef || '').trim(),
      freq: Number(item.freq) || 1
    });
    added++;
  });
  return added;
}

$('btnParsePyq').onclick = async () => {
  const pasted = $('pyqPaste').value.trim();
  if (!pendingPyqFiles.length && !pasted) return sayText('pyqStatus', '⚠ Drop a PDF/DOCX/image/text file or paste questions first.', 'warn');
  const kind = $('upKind').value, label = $('upLabel').value.trim() || (kind==='pyq'?'Uploaded PYQ':'Probable Set'), defTopic = $('upTopic').value.trim();
  const btn = $('btnParsePyq'); btn.disabled = true;

  try {
    let extracted = [];
    const textBundle = [pasted, ...pendingPyqFiles.filter(f => f.textContent).map(f => `\n--- ${f.name} ---\n${f.textContent}`)].filter(Boolean).join('\n');
    const binaryFiles = pendingPyqFiles.filter(f => f.dataBase64);

    if (hasActiveKey()){
      say('pyqStatus', '<span class="spinner"></span> Extracting questions with AI (large PDFs auto-salvage if truncated)…');
      let raw = '';
      try {
        raw = await callAI({
          system: 'Extract exam questions/topics accurately as compact JSON. Keep "explanation" under 15 words so all questions fit cleanly. Do NOT repeat long paragraphs. Schema: {"questions":[{"question":"","type":"mcq|short|long|tf|fill","options":[],"answer":"","explanation":"","topic":"","marks":5,"priority":"high|medium|low"}]}',
          text: `Extract ALL exam questions and topic items faithfully. Keep JSON compact.\nDefault topic: ${defTopic||'auto-detect'}.\n${textBundle}`,
          media: binaryFiles.map(f => ({ mimeType: f.mime, data: f.dataBase64 })),
          json: true, temperature: 0.1, maxTokens: 16384,
          onStatus: (m, c) => sayText('pyqStatus', m, c)
        });
        const parsed = parseJsonSafe(raw);
        extracted = Array.isArray(parsed) ? parsed : (parsed.questions || []);
        if (parsed?._salvaged){
          toast(`Salvaged ${extracted.length} complete questions from large AI response!`);
        }
      } catch(aiErr){
        // Salvage any complete question objects from partial output, then append pasted/DOCX lines
        const salvaged = raw ? salvageJsonObjects(raw) : [];
        const localQs = textBundle ? localParseQuestions(textBundle, kind, label, defTopic) : [];
        extracted = [...salvaged, ...localQs];
        if (!extracted.length) throw aiErr;
        sayText('pyqStatus', `⚠ AI response had a format glitch (${aiErr.message}) — recovered ${extracted.length} question(s)!`, 'warn');
      }
      // Also include pasted text topics if binary PDF succeeded without them
      if (!extracted.length && textBundle){
        extracted = localParseQuestions(textBundle, kind, label, defTopic);
      }
    } else {
      if (binaryFiles.length) sayText('pyqStatus', '⚠ PDF/Image OCR requires an API key in ⚙ Settings. Extracted pasted/DOCX text locally.', 'warn');
      extracted = localParseQuestions(textBundle, kind, label, defTopic);
    }
    const added = addQuestionsToBank(extracted.map(q => ({ ...q, source: kind, label, topic: q.topic || defTopic || 'General' })));
    pendingPyqFiles = []; renderPyqChips(); $('pyqPaste').value = '';
    runLocalCrossRef();
    renderPyqTab(); scheduleSave();
    if (!$('pyqStatus').textContent.startsWith('⚠')){
      sayText('pyqStatus', `✅ Added ${added} new question(s) and updated Cross-Reference Matrix!`, 'ok');
    } else if (added){
      sayText('pyqStatus', `${$('pyqStatus').textContent} Saved ${added} new question(s)!`, 'ok');
    }
  } catch(err){
    sayText('pyqStatus', `⚠ ${err.message}`, 'err');
  } finally { btn.disabled = false; }
};

function findBestSlideForText(text){
  const qKws = new Set(keywordsOf(text, 16));
  if (!S.notes.slides.length || !qKws.size) return { slide: null, score: 0 };
  let best = null, bestScore = 0;
  for (const sl of S.notes.slides){
    const sTxt = (sl.text + ' ' + (sl.voice||[]).map(v=>v.text).join(' ')).toLowerCase();
    let hits = 0;
    qKws.forEach(kw => { if (sTxt.includes(kw)) hits++; });
    if (hits > bestScore){ bestScore = hits; best = sl; }
  }
  return { slide: best, score: bestScore };
}

function isPlaceholderSlideText(txt){
  const t = String(txt || '').trim();
  return !t || /^⏳|^Captured Slide #\d+\. Add an API key/i.test(t);
}
function slideCleanText(sl){
  if (!isPlaceholderSlideText(sl.text)) return sl.text;
  const v = (sl.voice || []).map(x => x.text).join(' ').trim();
  return v || '';
}

function runLocalCrossRef(){
  const pyqs = S.bank.filter(q => q.source === 'pyq' || q.source === 'probable');
  // 1. Cross-reference each slide against PYQs (never treat "⏳ Transcribing..." as a topic!)
  const matrix = S.notes.slides.map(sl => {
    const cleanBody = slideCleanText(sl);
    const slKws = keywordsOf(cleanBody + ' ' + (sl.voice||[]).map(v=>v.text).join(' '), 14);
    const titleLine = cleanBody
      ? cleanBody.split('\n')[0].replace(/^#+\s*/, '').replace(/\*\*/g, '').slice(0, 52)
      : `Slide #${sl.n} (pending OCR)`;
    const matched = pyqs.filter(q => {
      if (q.slideRef && q.slideRef.includes(`#${sl.n}`)) return true;
      const qt = q.question.toLowerCase();
      return slKws.filter(k => qt.includes(k)).length >= 2;
    });
    const totalMarks = matched.reduce((a,q) => a + (q.marks || 2), 0);
    const priority = matched.length >= 2 || totalMarks >= 8 ? 'high' : matched.length === 1 ? 'medium' : 'low';
    return { slideN: sl.n, title: titleLine, hitCount: matched.length, totalMarks, priority, labels: [...new Set(matched.map(q => q.label).filter(Boolean))] };
  });
  S.matrix = matrix;

  // 2. Group repeated questions & predict probable ones
  const freqMap = new Map();
  pyqs.forEach(q => {
    const { slide } = findBestSlideForText(q.question + ' ' + q.topic);
    if (slide && !q.slideRef) q.slideRef = `Slide #${slide.n}`;
    const sClean = slide ? slideCleanText(slide) : '';
    const topicKey = q.topic || (sClean ? sClean.split('\n')[0].replace(/^#+\s*/, '').slice(0,28) : 'General');
    const cur = freqMap.get(topicKey) || { topic: topicKey, count: 0, slideRef: q.slideRef || (slide ? `Slide #${slide.n}` : '—'), years: new Set(), sampleQ: q.question, marks: q.marks || 5 };
    cur.count++;
    if (q.label) cur.years.add(q.label);
    if ((q.marks || 0) > cur.marks) cur.marks = q.marks;
    freqMap.set(topicKey, cur);
  });
  const repeated = [...freqMap.values()].sort((a,b) => b.count - a.count).map(r => ({
    topic: r.topic, count: r.count, slideRef: r.slideRef, years: [...r.years].join(', '), sampleQ: r.sampleQ, marks: r.marks
  }));
  const predicted = S.notes.slides
    .map(sl => {
      const cleanBody = slideCleanText(sl);
      if (!cleanBody) return null;
      const firstBullet = (cleanBody.split('\n').find(l => /^[-*•]/.test(l.trim())) || cleanBody.split('\n')[0] || '').replace(/^[-*•#]+\s*/, '').replace(/\*\*/g, '').slice(0, 90);
      if (!firstBullet || /^⏳/.test(firstBullet)) return null;
      return { slideN: sl.n, question: `Explain and apply: ${firstBullet} (with exact terminology from Slide #${sl.n}).`, slideRef: `Slide #${sl.n}` };
    })
    .filter(Boolean)
    .slice(0, 4);
  S.predictions = { repeated, predicted, updatedAt: new Date().toLocaleTimeString() };
}

$('btnRunMatrix').onclick = async () => {
  if (!S.notes.slides.length && !S.bank.length) return sayText('pyqStatus', '⚠ Add slides or PYQs first.', 'warn');
  runLocalCrossRef();
  if (hasActiveKey() && S.bank.length){
    say('pyqStatus', '<span class="spinner"></span> Building AI Exam Blueprint & Predictions…');
    try {
      const qDump = S.bank.filter(q => q.source !== 'notes').map((q,i) => `${i+1}. [${q.source}|${q.label}|${q.marks||'?'}m] ${q.question}`).join('\n');
      S.blueprint = await callAI({
        system: 'Produce a crisp Markdown Exam Prediction Blueprint comparing PYQs against captured slides.',
        text: `Identify: 1) Must-Study Topics & Weightage, 2) Repeated Patterns, 3) 4 Newly Predicted Probable Questions for this year, 4) Coverage Gaps.\n\nPYQs:\n${qDump}\n\nSLIDES:\n${compileAllNotesText().slice(0, 35000)}`
      });
      sayText('pyqStatus', '✅ Matrix, Predictions & AI Blueprint updated!', 'ok');
    } catch(e){ sayText('pyqStatus', '⚠ Matrix updated locally; AI Blueprint failed: ' + e.message, 'warn'); }
  } else {
    sayText('pyqStatus', '✅ Cross-Reference Matrix & Predictions updated!', 'ok');
  }
  renderPyqTab(); scheduleSave();
};

function renderPyqTab(){
  updateAllCounters();
  const hasStalePred = (S.predictions?.predicted || []).some(p => /⏳|Transcribing verbatim slide/i.test(p.question || ''));
  if ((!S.matrix || hasStalePred) && (S.notes.slides.length || S.bank.length)) runLocalCrossRef();

  // Exam Prediction Dashboard
  const predWrap = $('predictionWrap');
  if (S.predictions && (S.predictions.repeated?.length || S.predictions.predicted?.length)){
    predWrap.innerHTML = `<div class="card">
      <div class="row between"><h2>🔮 Exam Prediction Dashboard</h2><span class="xs muted">Updated ${esc(S.predictions.updatedAt || 'now')}</span></div>
      ${S.predictions.repeated?.length ? `<div class="xs muted" style="font-weight:700;margin:6px 0 4px">REPEATED &amp; HIGH-WEIGHT TOPICS</div>
        ${S.predictions.repeated.slice(0,5).map(r => {
          const slNum = (r.slideRef.match(/\d+/) || [])[0];
          return `<div class="q-item ${r.count>=2?'high':'medium'}" style="padding:8px 10px">
            <div class="row between">
              <b>${esc(r.topic)}</b>
              <div class="row">
                <span class="pill ${r.count>=2?'err':'warn'}">Asked ${r.count}×</span>
                ${slNum ? `<span class="pill notes link" data-jump="${slNum}">${esc(r.slideRef)}</span>` : ''}
              </div>
            </div>
            <div class="xs muted" style="margin-top:2px">${esc(r.sampleQ.slice(0,110))}${r.years ? ` · <i>${esc(r.years)}</i>` : ''}</div>
          </div>`;
        }).join('')}` : ''}
      ${S.predictions.predicted?.length ? `<div class="xs muted" style="font-weight:700;margin:8px 0 4px">NEWLY PREDICTED FOR THIS YEAR</div>
        <ul style="margin:0;padding-left:18px;font-size:12px">
          ${S.predictions.predicted.map(p => `<li style="margin:3px 0">${esc(p.question)} <span class="pill notes link" data-jump="${p.slideN}">${esc(p.slideRef)}</span></li>`).join('')}
        </ul>` : ''}
    </div>`;
  } else predWrap.innerHTML = '';

  // Cross-Reference Matrix
  const matWrap = $('matrixWrap');
  if (S.matrix?.length){
    matWrap.innerHTML = `<div class="card">
      <h2>📊 Slide ↔ PYQ Cross-Reference Matrix</h2>
      <div class="tbl-wrap"><table class="matrix">
        <thead><tr><th>Slide</th><th>Topic</th><th>PYQ Hits</th><th>Priority</th></tr></thead>
        <tbody>
          ${S.matrix.map(row => {
            const badge = row.priority === 'high' ? `<span class="pill err">🔥 High Probability</span>` : row.priority === 'medium' ? `<span class="pill warn">⚡ Medium Priority</span>` : `<span class="pill prob">📘 Low Priority</span>`;
            return `<tr>
              <td><span class="pill notes link" data-jump="${row.slideN}">#${row.slideN}</span></td>
              <td><b>${esc(row.title)}</b>${row.labels.length ? `<div class="xs muted">${esc(row.labels.join(', '))}</div>` : ''}</td>
              <td>${row.hitCount} Q${row.hitCount===1?'':'s'} (${row.totalMarks}m)</td>
              <td>${badge}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table></div>
    </div>`;
  } else matWrap.innerHTML = '';

  // AI Blueprint
  $('blueprintWrap').innerHTML = S.blueprint
    ? `<div class="card kp-box"><h2>📋 AI Exam Blueprint</h2><div class="md">${renderMD(S.blueprint)}</div></div>` : '';

  // Question Bank list
  const search = ($('bankSearch').value || '').toLowerCase();
  const fKind = $('bankFilterKind').value, fPrio = $('bankFilterPrio').value;
  const filtered = S.bank.filter(q => {
    if (fKind !== 'all' && q.source !== fKind) return false;
    if (fPrio !== 'all' && q.priority !== fPrio) return false;
    if (search && !(q.question + ' ' + q.topic + ' ' + q.label).toLowerCase().includes(search)) return false;
    return true;
  });
  $('bankCount').textContent = filtered.length;
  $('bankList').innerHTML = filtered.length ? filtered.map(q => {
    const slNum = (q.slideRef?.match(/\d+/) || [])[0];
    const srcPill = q.source === 'pyq' ? `<span class="pill pyq">PYQ${q.label?' · '+esc(q.label):''}</span>` : q.source === 'probable' ? `<span class="pill prob">Probable</span>` : `<span class="pill notes">Notes</span>`;
    const prioPill = q.priority === 'high' ? '🔥' : q.priority === 'medium' ? '⚡' : '📘';
    return `<div class="q-item ${q.priority}">
      <div class="row between">
        <div class="row">${srcPill}<span class="pill">${esc(q.type.toUpperCase())}</span>${q.marks?`<span class="pill">${q.marks}m</span>`:''}${slNum?`<span class="pill notes link" data-jump="${slNum}">Slide #${slNum}</span>`:''}<span>${prioPill}</span></div>
        <button class="sm ghost" data-bdel="${esc(q.id)}" style="color:var(--err)">✕</button>
      </div>
      <div class="q-text">${esc(q.question)}</div>
      ${q.answer ? `<div class="xs muted"><b>Answer:</b> ${esc(q.answer.slice(0,180))}</div>` : ''}
    </div>`;
  }).join('') : `<div class="empty">No matching questions in bank yet.</div>`;
}
$('tab-pyq').addEventListener('click', e => {
  const j = e.target.closest('[data-jump]');
  if (j) jumpToSlide(Number(j.dataset.jump));
});
$('bankList').addEventListener('click', e => {
  const b = e.target.closest('button[data-bdel]');
  if (!b) return;
  S.bank = S.bank.filter(q => q.id !== b.dataset.bdel);
  runLocalCrossRef(); renderPyqTab(); scheduleSave();
});
$('bankSearch').oninput = renderPyqTab;
$('bankFilterKind').onchange = renderPyqTab;
$('bankFilterPrio').onchange = renderPyqTab;
$('btnClearBank').onclick = () => {
  if (!confirm('Clear all saved PYQs and questions?')) return;
  S.bank = []; S.matrix = null; S.predictions = null; S.blueprint = null;
  renderPyqTab(); scheduleSave();
};
$('btnAddManualQ').onclick = () => {
  openModal(`<div class="modal-head"><h2>+ Add Question to Bank</h2><button class="sm ghost" id="mC">✕</button></div>
    <div class="grid3">
      <label class="fld">Source<select id="mqS"><option value="pyq">PYQ</option><option value="probable">Probable</option><option value="notes">Notes</option></select></label>
      <label class="fld">Priority<select id="mqP"><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>
      <label class="fld">Marks<input id="mqM" type="number" placeholder="5"></label>
    </div>
    <label class="fld" style="margin-top:8px">Question<textarea id="mqQ" rows="3"></textarea></label>
    <label class="fld" style="margin-top:8px">Answer / Key Points<textarea id="mqA" rows="2"></textarea></label>
    <div class="row mt" style="justify-content:flex-end"><button id="mCan">Cancel</button><button class="p" id="mOk">Add</button></div>`);
  $('mC').onclick = closeModal; $('mCan').onclick = closeModal;
  $('mOk').onclick = () => {
    const qText = $('mqQ').value.trim(); if (!qText) return;
    addQuestionsToBank([{ question: qText, answer: $('mqA').value.trim(), source: $('mqS').value, priority: $('mqP').value, marks: $('mqM').value }]);
    runLocalCrossRef(); closeModal(); renderPyqTab(); scheduleSave(); toast('Question added!');
  };
};
$('btnPracticeBank').onclick = () => {
  const qs = S.bank.filter(q => q.options?.length || ['tf','fill','mcq'].includes(q.type));
  if (!qs.length){ selectQuizSource('notes'); switchTab('quiz'); return toast('No objective PYQs yet — switching to notes quiz!'); }
  launchQuiz(qs.slice(0, 12), 'PYQ Bank Drill', 'practice', 0);
  switchTab('quiz');
};

// ============================================================
// TAB 4: INTERACTIVE QUIZ (STRICT SLIDE CITATIONS + WEAK TOPICS)
// ============================================================
let quizSource = 'notes', quizTimerInt = null;
function selectQuizSource(src){
  quizSource = src;
  $('quizSrcGrid').querySelectorAll('.src-opt').forEach(el => el.classList.toggle('on', el.dataset.src === src));
}
$('quizSrcGrid').addEventListener('click', e => {
  const el = e.target.closest('.src-opt');
  if (el) selectQuizSource(el.dataset.src);
});
$('qzTypes').addEventListener('click', e => {
  const c = e.target.closest('.chip-toggle');
  if (!c) return;
  c.classList.toggle('on');
  const lbl = c.textContent.replace(/^✓\s*/, '');
  c.textContent = c.classList.contains('on') ? '✓ ' + lbl : lbl;
});
function getSelectedQuizTypes(){
  return [...$('qzTypes').querySelectorAll('.chip-toggle.on')].map(c => c.dataset.t);
}
function refreshQuizSetup(){
  $('btnResumeQuiz').style.display = (S.activeQuiz && !S.activeQuiz.finished) ? 'inline-flex' : 'none';
}

// Normalize any AI-generated or bank quiz item so grading NEVER fails on "A"/"B"/"true"/index!
function normalizeQuizItem(raw){
  if (!raw || !raw.question) return null;
  let type = String(raw.type || 'mcq').toLowerCase();
  if (!['mcq','tf','fill'].includes(type)) type = Array.isArray(raw.options) && raw.options.length >= 2 ? 'mcq' : 'fill';
  let options = Array.isArray(raw.options) ? raw.options.map(o => String(o ?? '').trim()).filter(Boolean) : [];
  let answer = String(raw.answer ?? '').trim();

  if (type === 'tf'){
    options = ['True', 'False'];
    if (/^(t|true|1|yes)$/i.test(answer)) answer = 'True';
    else if (/^(f|false|0|no)$/i.test(answer)) answer = 'False';
    else answer = 'True';
  } else if (type === 'mcq'){
    if (options.length < 2) type = 'fill';
    else {
      // Map letter/number answers ("B", "b)", "Option C", "2") to the actual option string
      const letterMatch = answer.match(/^(?:option\s*)?([A-D])[\s).:]*$/i);
      if (letterMatch){
        const idx = 'ABCD'.indexOf(letterMatch[1].toUpperCase());
        if (options[idx]) answer = options[idx];
      } else if (/^[1-4]$/.test(answer) && options[Number(answer)-1]){
        answer = options[Number(answer)-1];
      } else if (!options.some(o => norm(o) === norm(answer))){
        const partial = options.find(o => norm(o).includes(norm(answer)) || norm(answer).includes(norm(o)));
        if (partial) answer = partial;
        else if (options[0]) answer = options[0];
      }
    }
  }
  if (!answer) return null;
  return {
    id: raw.id || uid('qz'),
    type,
    question: String(raw.question).trim(),
    options,
    answer,
    explanation: String(raw.explanation || '').trim(),
    slideRef: String(raw.slideRef || '').trim(),
    topic: String(raw.topic || 'General').trim()
  };
}

// Multi-format Local Quiz Generator — works on ANY notes: bold bullets, plain bullets,
// "Term: def", formulas ("X = Y"), markdown tables, AND spoken voice transcripts!
function generateLocalQuiz(count, types){
  const activeTypes = types.length ? types : ['mcq', 'tf', 'fill'];
  const structuredFacts = [];
  const clozeFacts = [];
  const seenKeys = new Set();
  const pushFact = (term, def, slideN, topic, bucket=structuredFacts) => {
    const t = String(term || '').replace(/[*_`#]/g, '').replace(/:$/, '').trim();
    const d = String(def || '').replace(/[*_`]/g, '').trim();
    if (t.length < 2 || t.length > 60 || d.length < 10) return;
    const key = norm(t).slice(0, 40);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    bucket.push({ term: t, def: d.slice(0, 175), slideN, topic: topic || `Slide #${slideN}` });
  };
  const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Extract from ALL slides (Markdown bullets, tables, formulas, plain colons, AND plain sentences)
  S.notes.slides.forEach(sl => {
    const rawText = String(sl.text || '');
    if (/^⏳|^Captured Slide #\d+\. Add an API key/i.test(rawText.trim())) return;
    const topic = (rawText.split('\n')[0] || `Slide #${sl.n}`).replace(/^#+\s*/, '').replace(/[*_`]/g, '').slice(0, 42);
    let slideStructuredBefore = structuredFacts.length;
    rawText.split('\n').forEach(line => {
      const tr = line.trim();
      if (!tr || /^\|[\s:|-]+\|$/.test(tr)) return;
      let m;
      // 1) **Bold Term**: definition
      if ((m = tr.match(/^(?:[-*•]|\d+[.)])?\s*\*\*([^*]{2,55}?):?\*\*\s*[-—:]?\s*(.{10,})$/))){
        pushFact(m[1], m[2], sl.n, topic, structuredFacts);
      }
      // 2) Markdown table row | Term | Description |
      else if ((m = tr.match(/^\|([^|]{2,45})\|([^|]{10,})\|/)) && !/^(control|term|concept|topic|parameter|metric)$/i.test(m[1].trim())){
        pushFact(m[1], m[2], sl.n, topic, structuredFacts);
      }
      // 3) Formula line: Label = expression
      else if ((m = tr.match(/^(?:[-*•]\s*)?([A-Za-z][A-Za-z0-9\s/-]{2,36})\s*=\s*(.{5,})$/))){
        pushFact(m[1], `formula: ${m[1].trim()} = ${m[2].trim()}`, sl.n, topic, structuredFacts);
      }
      // 4) Plain bullet or sentence "Term: definition" or "Term - definition"
      else if ((m = tr.match(/^(?:[-*•]|\d+[.)])?\s*([A-Za-z][A-Za-z0-9\s/()&-]{2,40})\s*(?::|—|–|\s-\s)\s*(.{12,})$/))){
        pushFact(m[1], m[2], sl.n, topic, structuredFacts);
      }
      // 4b) Plain slide bullets / prose sentences (accepts shorter lines & 3+ char acronyms!)
      else if (tr.length >= 16 && !/^#+/.test(tr) && !/^⏳/.test(tr)){
        const clean = tr.replace(/^[-*•\d.)]+\s*/, '').trim();
        const kws = keywordsOf(clean, 4).filter(w => w.length >= 3);
        const target = kws.find(w => /[A-Z0-9]/.test(w) && w.length >= 3) || kws.find(w => w.length >= 4) || kws[0];
        if (target){
          const re = new RegExp('\\b' + escRe(target) + '\\b', 'i');
          if (re.test(clean)) pushFact(target, clean.replace(re, '________'), sl.n, topic, clozeFacts);
        }
      }
    });

    // 5) Spoken voice transcripts (handles BOTH punctuated sentences AND run-on transcripts!)
    (sl.voice || []).forEach(v => {
      const vt = String(v.text || '').trim();
      const parts = vt.split(/(?<=[.!?])\s+/).filter(Boolean);
      const chunks = parts.length > 1 ? parts : (vt.length >= 20 ? vt.match(/.{1,160}(?:\s|$)/g) || [vt] : []);
      chunks.forEach(sent => {
        const s = sent.trim();
        if (s.length < 18 || s.length > 260) return;
        const kws = keywordsOf(s, 4).filter(w => w.length >= 4);
        if (kws.length){
          const target = kws[0];
          const re = new RegExp('\\b' + escRe(target) + '\\b', 'i');
          if (re.test(s)) pushFact(target, s.replace(re, '________'), sl.n, `${topic} (Audio)`, clozeFacts);
        }
      });
    });
    void slideStructuredBefore;
  });

  // 5b) Also extract from masterKp (Important Points) if present
  if (S.notes.masterKp){
    String(S.notes.masterKp).split('\n').forEach(line => {
      const tr = line.trim();
      const m = tr.match(/^(?:[-*•]|\d+[.)])?\s*\*\*([^*]{2,55}?):?\*\*\s*[-—:]?\s*(.{10,})$/);
      if (m) pushFact(m[1], m[2], 0, 'Important Points', structuredFacts);
    });
  }

  // 6) Pre-slide voice transcripts (handles run-on speech too!)
  (S.notes.pre || []).forEach(v => {
    const vt = String(v.text || '').trim();
    const parts = vt.split(/(?<=[.!?])\s+/).filter(Boolean);
    const chunks = parts.length > 1 ? parts : (vt.length >= 20 ? vt.match(/.{1,160}(?:\s|$)/g) || [vt] : []);
    chunks.forEach(sent => {
      const s = sent.trim();
      if (s.length < 18 || s.length > 260) return;
      const kws = keywordsOf(s, 3).filter(w => w.length >= 4);
      if (kws.length){
        const target = kws[0];
        const re = new RegExp('\\b' + escRe(target) + '\\b', 'i');
        if (re.test(s)) pushFact(target, s.replace(re, '________'), 0, 'Spoken Transcript', clozeFacts);
      }
    });
  });

  // Structured terms come FIRST; voice/sentence cloze fills remaining slots!
  const facts = [...structuredFacts, ...clozeFacts];

  const poolTerms = [...new Set(facts.map(f => f.term))];
  const items = [];
  for (let i = 0; i < facts.length && items.length < count; i++){
    const f = facts[i];
    const cite = f.slideN ? `Slide #${f.slideN}` : 'Voice Audio';
    const isCloze = f.def.includes('________');
    let t = activeTypes[i % activeTypes.length] || 'mcq';
    if (t === 'mcq' && poolTerms.length < 3) t = activeTypes.includes('tf') ? 'tf' : 'fill';

    if (t === 'mcq'){
      const distractors = poolTerms.filter(x => norm(x) !== norm(f.term)).sort(() => Math.random()-0.5).slice(0, 3);
      const options = [f.term, ...distractors].sort(() => Math.random()-0.5);
      const qText = isCloze
        ? `From ${cite}, complete the statement: "${f.def}"`
        : `According to ${cite}, which term matches: "${f.def}"?`;
      items.push({ id: uid('qz'), type: 'mcq', question: qText, options, answer: f.term, explanation: `Exact wording (${cite}): ${f.term} — ${f.def.replace('________', f.term)}`, slideRef: cite, topic: f.topic });
    } else if (t === 'tf' && !isCloze){
      const isTrue = i % 2 === 0;
      const alt = facts.find((x, j) => j !== i && !x.def.includes('________'));
      const shownDef = isTrue ? f.def : (alt?.def || f.def);
      const finalTrue = isTrue || shownDef === f.def;
      items.push({ id: uid('qz'), type: 'tf', question: `True or False (${cite}): ${f.term} is defined as "${shownDef}".`, options: ['True','False'], answer: finalTrue ? 'True' : 'False', explanation: `Source (${cite}) states: ${f.term} — ${f.def}`, slideRef: cite, topic: f.topic });
    } else {
      const qText = isCloze
        ? `Fill in the blank (${cite}): ${f.def}`
        : `Fill in the blank (${cite}): ________ refers to ${f.def}.`;
      items.push({ id: uid('qz'), type: 'fill', question: qText, options: [], answer: f.term, explanation: `Exact term from ${cite}: ${f.term}`, slideRef: cite, topic: f.topic });
    }
  }

  // Final safety net 1: include objective questions from PYQ bank if notes yielded fewer than requested
  if (items.length < count && S.bank.length){
    const extra = S.bank.map(normalizeQuizItem).filter(Boolean).filter(q => activeTypes.includes(q.type));
    for (const q of extra){
      if (items.length >= count) break;
      if (!items.some(x => norm(x.question) === norm(q.question))) items.push(q);
    }
  }
  // Final safety net 2: if notes exist in ANY format and items is still empty, create direct recall checks
  if (!items.length){
    S.notes.slides.forEach(sl => {
      if (items.length >= count) return;
      const body = String(sl.text || '').replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim();
      const vtxt = (sl.voice || []).map(v => v.text).join(' ').replace(/\s+/g, ' ').trim();
      const src = body.length >= 12 && !/^⏳/.test(body) ? body : vtxt;
      if (src.length < 10) return;
      const snippet = src.slice(0, 140);
      const words = src.split(/\s+/).filter(w => w.replace(/[^a-zA-Z0-9]/g, '').length >= 4 && !STOP.has(w.toLowerCase()));
      const ansWord = (words[Math.floor(words.length / 3)] || words[0] || '').replace(/[^a-zA-Z0-9%-]/g, '');
      if (ansWord){
        items.push({
          id: uid('qz'), type: 'fill',
          question: `Recall (Slide #${sl.n}): ${snippet.replace(new RegExp('\\b' + escRe(ansWord) + '\\b', 'i'), '________')}`,
          options: [], answer: ansWord,
          explanation: `From Slide #${sl.n}: ${snippet}`, slideRef: `Slide #${sl.n}`, topic: `Slide #${sl.n}`
        });
      }
    });
  }
  return items;
}

async function runStartQuiz(forceLocal=false){
  const count = Number($('qzCount').value) || 8;
  const mode = $('qzMode').value;
  const timerMin = mode === 'exam' ? (Number($('qzTimer').value) || 0) : 0;
  const types = getSelectedQuizTypes();
  if (!types.length) return sayText('qzStatus', '⚠ Select at least one question type.', 'warn');
  const btn = $('btnStartQuiz'); btn.disabled = true;
  const lbtn = $('btnStartLocalQuiz'); if (lbtn) lbtn.disabled = true;
  sayText('qzStatus', '');

  try {
    let qs = [];
    if (quizSource === 'bank'){
      qs = S.bank.map(normalizeQuizItem).filter(Boolean).filter(q => types.includes(q.type));
      if (!qs.length) qs = S.bank.map(normalizeQuizItem).filter(Boolean);
      if (!qs.length) throw new Error('No objective PYQs found yet. Upload PYQs or switch to "From Extracted Notes".');
    } else if (!forceLocal && hasActiveKey()){
      const notes = compileAllNotesText();
      if (!notes.trim()) throw new Error('Capture or add some slide/audio notes first!');
      say('qzStatus', '<span class="spinner"></span> Generating strict slide-cited quiz with AI (auto-switches models on rate limit)…');
      const pyqRef = (quizSource === 'pyq_style' || quizSource === 'mixed') ? S.bank.slice(0,8).map(q => q.question).join('\n') : '';
      try {
        const raw = await callAI({
          system: 'Generate exam questions STRICTLY from the provided slide & audio notes. Zero outside facts. For MCQ, "answer" MUST be the EXACT text of one of the 4 options (never just a letter). Cite exact "Slide #X" in slideRef. Return ONLY valid JSON: {"questions":[{"question":"","type":"mcq","options":["opt1","opt2","opt3","opt4"],"answer":"opt1","explanation":"","slideRef":"Slide #1","topic":""}]}',
          text: `Create exactly ${count} questions using ONLY these types: ${types.join(', ')}.\n${pyqRef ? `Match the phrasing/rigor of these PYQs:\n${pyqRef}\n` : ''}\nNOTES:\n${notes.slice(0, 60000)}`,
          json: true, temperature: 0.2, fastFail: true,
          onStatus: (m, c) => sayText('qzStatus', m, c)
        });
        const parsed = parseJsonSafe(raw);
        const rawList = Array.isArray(parsed) ? parsed : (parsed.questions || parsed.quiz || []);
        qs = rawList.map(normalizeQuizItem).filter(Boolean);
      } catch(aiErr){
        // Instant seamless fallback so rate limits NEVER block the student!
        qs = generateLocalQuiz(count, types);
        if (!qs.length) throw aiErr;
        sayText('qzStatus', `⚡ Gemini busy (${aiErr.message}) — launched instant quiz directly from your exact notes!`, 'warn');
      }
      if (!qs.length){
        qs = generateLocalQuiz(count, types);
        if (!qs.length) throw new Error('Could not extract enough facts from notes yet. Capture more slides/audio or click Load GFTN Sample.');
      }
    } else {
      qs = generateLocalQuiz(count, types);
      if (quizSource === 'mixed'){
        const bankQs = S.bank.map(normalizeQuizItem).filter(Boolean).filter(q => types.includes(q.type)).slice(0, 3);
        qs = [...bankQs, ...qs];
      }
      if (!qs.length) throw new Error('No testable notes found yet! Capture slides/audio or paste notes first.');
      toast(`⚡ Generated ${Math.min(count, qs.length)} instant quiz questions from your notes!`);
    }
    qs = qs.sort(() => Math.random()-0.5).slice(0, count);
    launchQuiz(qs, quizSource === 'bank' ? 'PYQ Drill' : (forceLocal ? 'Instant Slide Quiz' : 'Slide-Cited Quiz'), mode, timerMin);
  } catch(e){
    sayText('qzStatus', '⚠ ' + e.message, 'err');
  } finally {
    btn.disabled = false;
    if (lbtn) lbtn.disabled = false;
  }
}
$('btnStartQuiz').onclick = () => runStartQuiz(false);
if ($('btnStartLocalQuiz')) $('btnStartLocalQuiz').onclick = () => runStartQuiz(true);

$('btnResumeQuiz').onclick = () => {
  if (S.activeQuiz){ $('quizSetupCard').style.display='none'; $('quizResultCard').style.display='none'; $('quizRunCard').style.display='block'; renderQuizQuestion(); }
};

function launchQuiz(questions, label, mode, timerMin){
  clearInterval(quizTimerInt);
  S.activeQuiz = {
    id: uid('run'), label, mode, startedAt: Date.now(), idx: 0,
    timeLeft: timerMin ? timerMin * 60 : 0, finished: false,
    questions: questions.map(q => ({ ...q, id: q.id || uid('qz') })),
    answers: {}
  };
  $('quizSetupCard').style.display = 'none';
  $('quizResultCard').style.display = 'none';
  $('quizRunCard').style.display = 'block';
  if (timerMin > 0){
    $('qrTimer').style.display = 'inline-flex';
    quizTimerInt = setInterval(() => {
      if (!S.activeQuiz || S.activeQuiz.finished) return clearInterval(quizTimerInt);
      S.activeQuiz.timeLeft--;
      $('qrTimer').textContent = fmtTime(S.activeQuiz.timeLeft);
      $('qrTimer').classList.toggle('low', S.activeQuiz.timeLeft <= 60);
      if (S.activeQuiz.timeLeft <= 0) finishQuiz();
    }, 1000);
  } else $('qrTimer').style.display = 'none';
  renderQuizQuestion(); scheduleSave();
}

function renderQuizQuestion(){
  const qz = S.activeQuiz; if (!qz) return;
  const qObj = qz.questions[qz.idx];
  const ans = qz.answers[qObj.id] || {};
  $('qrCounter').textContent = `Q ${qz.idx + 1} / ${qz.questions.length}`;
  $('qrType').textContent = qObj.type.toUpperCase();
  const citeEl = $('qrCite');
  if (qObj.slideRef){ citeEl.style.display = 'inline-flex'; citeEl.textContent = `Source: ${qObj.slideRef}`; }
  else citeEl.style.display = 'none';
  $('qrProgBar').style.width = `${Math.round(((qz.idx + 1) / qz.questions.length) * 100)}%`;

  const isGraded = !!ans.checked;
  let bodyHtml = `<div class="q-text" style="font-size:14px;margin:8px 0 10px">${esc(qObj.question)}</div>`;
  if (qObj.type === 'mcq' || qObj.type === 'tf'){
    const opts = qObj.type === 'tf' ? ['True','False'] : (qObj.options || []);
    bodyHtml += opts.map((opt, i) => {
      const sel = ans.user === opt;
      let cls = sel ? 'selected' : '';
      if (isGraded){
        if (norm(opt) === norm(qObj.answer)) cls = 'correct';
        else if (sel) cls = 'wrong';
      }
      return `<button class="quiz-opt ${cls}" data-opt="${esc(opt)}" ${isGraded && qz.mode==='practice' ? 'disabled' : ''}>
        <span class="k">${qObj.type==='tf' ? (i===0?'T':'F') : 'ABCD'[i]||i+1}</span><span>${esc(opt)}</span>
      </button>`;
    }).join('');
  } else {
    bodyHtml += `<input id="qrFillInp" class="grow" style="width:100%" placeholder="Type your answer…" value="${esc(ans.user || '')}" ${isGraded && qz.mode==='practice' ? 'disabled' : ''}>`;
  }
  $('qrBody').innerHTML = bodyHtml;

  const fb = $('qrFeedback');
  if (isGraded){
    fb.innerHTML = `<div class="feedback ${ans.correct ? 'ok' : 'err'}">
      <b>${ans.correct ? '✅ Correct!' : `❌ Correct Answer: ${esc(qObj.answer)}`}</b>
      ${qObj.explanation ? `<div class="small" style="margin-top:4px">${esc(qObj.explanation)}</div>` : ''}
      ${qObj.slideRef ? `<div class="xs muted" style="margin-top:3px">📖 Source: ${esc(qObj.slideRef)}</div>` : ''}
    </div>`;
  } else fb.innerHTML = '';

  $('btnPrevQ').disabled = qz.idx === 0;
  $('btnCheckQ').style.display = (qz.mode === 'practice' && !isGraded && qObj.type === 'fill') ? 'inline-flex' : 'none';
  $('btnNextQ').style.display = qz.idx < qz.questions.length - 1 ? 'inline-flex' : 'none';
  $('btnSubmitExam').style.display = (qz.idx === qz.questions.length - 1 || qz.mode === 'exam') ? 'inline-flex' : 'none';

  $('qrNav').innerHTML = qz.questions.map((q, i) => {
    const a = qz.answers[q.id];
    const cls = [i===qz.idx?'cur':'', a?.checked ? (a.correct?'ok':'err') : (a?.user?'ans':'')].join(' ');
    return `<button class="${cls}" data-qidx="${i}">${i+1}</button>`;
  }).join('');
}

$('qrBody').addEventListener('click', e => {
  const b = e.target.closest('button[data-opt]');
  if (!b || !S.activeQuiz) return;
  const qObj = S.activeQuiz.questions[S.activeQuiz.idx];
  const pick = b.dataset.opt;
  const correct = norm(pick) === norm(qObj.answer);
  S.activeQuiz.answers[qObj.id] = { user: pick, checked: S.activeQuiz.mode === 'practice', correct };
  renderQuizQuestion(); scheduleSave();
});
$('qrBody').addEventListener('input', e => {
  if (e.target.id === 'qrFillInp' && S.activeQuiz){
    const qObj = S.activeQuiz.questions[S.activeQuiz.idx];
    S.activeQuiz.answers[qObj.id] = { ...(S.activeQuiz.answers[qObj.id]||{}), user: e.target.value };
  }
});
$('btnCheckQ').onclick = () => {
  const qObj = S.activeQuiz.questions[S.activeQuiz.idx];
  const u = ($('qrFillInp')?.value || '').trim();
  const correct = norm(u) === norm(qObj.answer) || (norm(qObj.answer).length >= 4 && norm(u).includes(norm(qObj.answer)));
  S.activeQuiz.answers[qObj.id] = { user: u, checked: true, correct };
  renderQuizQuestion(); scheduleSave();
};
$('btnPrevQ').onclick = () => { if (S.activeQuiz.idx > 0){ S.activeQuiz.idx--; renderQuizQuestion(); } };
$('btnNextQ').onclick = () => { if (S.activeQuiz.idx < S.activeQuiz.questions.length - 1){ S.activeQuiz.idx++; renderQuizQuestion(); } };
$('qrNav').addEventListener('click', e => {
  const b = e.target.closest('button[data-qidx]');
  if (b){ S.activeQuiz.idx = Number(b.dataset.qidx); renderQuizQuestion(); }
});
$('btnQuitQuiz').onclick = () => {
  clearInterval(quizTimerInt);
  $('quizRunCard').style.display = 'none';
  $('quizSetupCard').style.display = 'block';
  refreshQuizSetup();
};
$('btnSubmitExam').onclick = finishQuiz;

function finishQuiz(){
  const qz = S.activeQuiz; if (!qz) return;
  clearInterval(quizTimerInt);
  let correct = 0;
  const topics = {}, missedNow = [];
  qz.questions.forEach(qObj => {
    const a = qz.answers[qObj.id] || { user: '' };
    const isOk = a.checked ? !!a.correct : (norm(a.user) === norm(qObj.answer));
    a.checked = true; a.correct = isOk;
    qz.answers[qObj.id] = a;
    if (isOk) correct++; else missedNow.push(qObj);
    const tp = qObj.topic || 'General';
    topics[tp] = topics[tp] || { c: 0, t: 0 };
    topics[tp].t++; if (isOk) topics[tp].c++;
  });
  const total = qz.questions.length, pct = Math.round((correct / total) * 100);
  const durSec = Math.round((Date.now() - qz.startedAt) / 1000);
  S.history.unshift({ id: qz.id, date: new Date().toLocaleString(), label: qz.label, total, correct, score: correct, maxScore: total, durationSec: durSec, topics });
  const mastered = new Set(qz.questions.filter(q => qz.answers[q.id]?.correct).map(q => norm(q.question)));
  S.missed = S.missed.filter(m => !mastered.has(norm(m.question)));
  const seenM = new Set(S.missed.map(m => norm(m.question)));
  missedNow.forEach(m => { if (!seenM.has(norm(m.question))) S.missed.unshift(m); });
  S.activeQuiz = null;

  $('quizRunCard').style.display = 'none';
  const rc = $('quizResultCard'); rc.style.display = 'block';
  rc.innerHTML = `<div class="row between">
    <div><h2 style="margin:0">Quiz Complete — ${pct}%</h2><div class="xs muted">${correct}/${total} correct · ${fmtTime(durSec)}</div></div>
    <span class="pill ${pct>=70?'ok':pct>=45?'warn':'err'}">${pct>=70?'Great!':'Review Weak Topics'}</span>
  </div>
  <div class="row mt">
    <button class="p sm" id="rNew">New Quiz</button>
    ${missedNow.length ? `<button class="sm soft" id="rRetry">Retry ${missedNow.length} Missed</button>` : ''}
  </div>
  <div style="margin-top:10px">${qz.questions.map((q, i) => {
    const a = qz.answers[q.id];
    return `<div class="feedback ${a.correct?'ok':'err'}" style="margin-bottom:6px">
      <b>Q${i+1}. ${esc(q.question)}</b>
      <div class="xs">Your answer: <b>${esc(a.user || '(blank)')}</b> · Correct: <b>${esc(q.answer)}</b></div>
      <div class="xs muted">${esc(q.explanation || '')} ${q.slideRef ? `(${esc(q.slideRef)})` : ''}</div>
    </div>`;
  }).join('')}</div>`;
  $('rNew').onclick = () => { rc.style.display='none'; $('quizSetupCard').style.display='block'; refreshQuizSetup(); };
  if ($('rRetry')) $('rRetry').onclick = () => launchQuiz(missedNow, 'Missed Retry', 'practice', 0);
  renderWeakTopics(); scheduleSave();
}

function renderWeakTopics(){
  const tMap = {};
  S.history.forEach(h => Object.entries(h.topics || {}).forEach(([k,v]) => {
    tMap[k] = tMap[k] || { c:0, t:0 }; tMap[k].c += v.c||0; tMap[k].t += v.t||0;
  }));
  const entries = Object.entries(tMap).sort((a,b) => (a[1].c/a[1].t) - (b[1].c/b[1].t));
  $('missedCountPill').textContent = `${S.missed.length} missed`;
  $('btnRetryMissed').style.display = S.missed.length ? 'inline-flex' : 'none';
  $('weakTopicsWrap').innerHTML = entries.length ? entries.map(([k,v]) => {
    const p = Math.round((v.c / v.t) * 100);
    return `<div style="margin-bottom:7px"><div class="row between xs"><b>${esc(k)}</b><span>${v.c}/${v.t} (${p}%)</span></div><div class="bar-wrap"><div class="bar-fill ${p>=70?'ok':p>=45?'warn':'err'}" style="width:${p}%"></div></div></div>`;
  }).join('') : `<div class="xs muted">Complete a quiz to track strong vs. weak topics.</div>`;
}
$('btnRetryMissed').onclick = () => {
  if (S.missed.length) launchQuiz(S.missed.slice(0,12), 'Missed Questions', 'practice', 0);
};

// ============================================================
// TAB 5: SUBJECTIVE PRACTICE (2/5/10 MARKS + EVALUATE MY ANSWER)
// ============================================================
function renderPractice(){
  updateAllCounters();
  const fMarks = $('pracFilterMarks').value, fStatus = $('pracFilterStatus').value;
  const masterCount = S.practice.filter(p => p.mastered).length;
  $('pracProgressPill').textContent = `${masterCount} / ${S.practice.length} Mastered`;

  const list = S.practice.filter(p => {
    if (fMarks !== 'all' && String(p.marks) !== fMarks) return false;
    if (fStatus === 'mastered' && !p.mastered) return false;
    if (fStatus === 'review' && p.mastered) return false;
    return true;
  });

  $('pracList').innerHTML = list.length ? list.map(p => {
    const slNum = (p.slideRef?.match(/\d+/) || [])[0];
    const ev = p.evaluation;
    return `<div class="q-item ${p.mastered ? 'mastered' : p.priority}" id="prac-${esc(p.id)}">
      <div class="row between">
        <div class="row">
          <span class="pill brand">${p.marks} Marks</span>
          ${p.topic ? `<span class="pill">${esc(p.topic)}</span>` : ''}
          ${slNum ? `<span class="pill notes link" data-pjump="${slNum}">${esc(p.slideRef)}</span>` : ''}
        </div>
        <button class="sm ${p.mastered ? 'ok' : ''}" data-pmaster="${esc(p.id)}">${p.mastered ? '✓ Mastered' : 'Needs Review'}</button>
      </div>
      <div class="q-text">${esc(p.question)}</div>
      <textarea rows="3" data-pans="${esc(p.id)}" placeholder="Type your exam answer here…">${esc(p.userAnswer || '')}</textarea>
      <div class="row mt-sm">
        <button class="sm p" data-peval="${esc(p.id)}">Evaluate My Answer</button>
        <button class="sm ghost" data-pshow="${esc(p.id)}">Toggle Model Answer</button>
        <button class="sm ghost" data-pdel="${esc(p.id)}" style="margin-left:auto;color:var(--err)">✕</button>
      </div>
      ${ev ? `<div class="feedback ${ev.pct>=70?'ok':ev.pct>=45?'warn':'err'}">
        <div class="row between"><b>Score: ${ev.score} / ${p.marks} (${ev.pct}%)</b><span class="xs">${esc(ev.engine || 'Strict Slide Check')}</span></div>
        <div class="small" style="margin-top:3px">${esc(ev.feedback)}</div>
        ${ev.hit?.length ? `<div class="xs" style="margin-top:5px"><b>Matched Keywords:</b><div class="kw-list">${ev.hit.map(w=>`<span class="kw-hit">✓ ${esc(w)}</span>`).join('')}</div></div>` : ''}
        ${ev.miss?.length ? `<div class="xs" style="margin-top:5px"><b>Missing Keywords / Terms:</b><div class="kw-list">${ev.miss.map(w=>`<span class="kw-miss">✗ ${esc(w)}</span>`).join('')}</div></div>` : ''}
      </div>` : ''}
      <div id="pmodel-${esc(p.id)}" class="feedback" style="display:none;margin-top:7px">
        <b class="xs">Model Answer (${esc(p.slideRef || 'Slide Notes')}):</b>
        <div class="small" style="margin-top:3px">${esc(p.modelAnswer)}</div>
      </div>
    </div>`;
  }).join('') : `<div class="card empty"><b>No practice questions match this filter</b>Click <b>✨ Generate from Notes + PYQs</b> or <b>+ Custom Q</b>.</div>`;
}

$('pracFilterMarks').onchange = renderPractice;
$('pracFilterStatus').onchange = renderPractice;
$('pracList').addEventListener('input', e => {
  const id = e.target.dataset?.pans;
  if (!id) return;
  const p = S.practice.find(x => x.id === id);
  if (p){ p.userAnswer = e.target.value; scheduleSave(); }
});
$('pracList').addEventListener('click', async e => {
  const j = e.target.closest('[data-pjump]');
  if (j) return jumpToSlide(Number(j.dataset.pjump));
  const m = e.target.closest('button[data-pmaster]');
  if (m){
    const p = S.practice.find(x => x.id === m.dataset.pmaster);
    if (p){ p.mastered = !p.mastered; renderPractice(); scheduleSave(); }
    return;
  }
  const sh = e.target.closest('button[data-pshow]');
  if (sh){
    const el = document.getElementById(`pmodel-${sh.dataset.pshow}`);
    if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
    return;
  }
  const dl = e.target.closest('button[data-pdel]');
  if (dl){
    S.practice = S.practice.filter(x => x.id !== dl.dataset.pdel);
    renderPractice(); scheduleSave(); return;
  }
  const evBtn = e.target.closest('button[data-peval]');
  if (evBtn){
    const p = S.practice.find(x => x.id === evBtn.dataset.peval);
    if (!p) return;
    if (!(p.userAnswer || '').trim()) return toast('Type your answer first!');
    evBtn.disabled = true; evBtn.innerHTML = '<span class="spinner"></span> Grading…';
    if (hasActiveKey()){
      try {
        const raw = await callAI({
          system: 'Grade the student answer STRICTLY against the exact slide notes & model answer. Zero outside facts. Return strict JSON: {"score":0,"pct":0,"feedback":"","hit":[],"miss":[]}',
          text: `Question (${p.marks} Marks): ${p.question}\nModel Answer (${p.slideRef}): ${p.modelAnswer}\nRequired Keywords: ${(p.keywords||[]).join(', ')}\n\nStudent Answer:\n${p.userAnswer}`,
          json: true, temperature: 0
        });
        const g = parseJsonSafe(raw);
        p.evaluation = { score: Math.min(p.marks, Number(g.score)||0), pct: Math.min(100, Math.round(Number(g.pct)||0)), feedback: g.feedback || '', hit: g.hit || [], miss: g.miss || [], engine: 'AI Strict Grader' };
      } catch(err){
        p.evaluation = localEvaluateAnswer(p);
        toast('AI failed, graded locally: ' + err.message);
      }
    } else {
      p.evaluation = localEvaluateAnswer(p);
    }
    renderPractice(); scheduleSave();
  }
});

function localEvaluateAnswer(p){
  const ans = (p.userAnswer || '').toLowerCase();
  const kws = (p.keywords?.length ? p.keywords : keywordsOf(p.modelAnswer, 8));
  const hit = kws.filter(k => ans.includes(k.toLowerCase()));
  const miss = kws.filter(k => !ans.includes(k.toLowerCase()));
  const pct = kws.length ? Math.round((hit.length / kws.length) * 100) : 0;
  const score = Math.round((pct / 100) * p.marks * 2) / 2;
  const feedback = pct >= 80
    ? `Strong verbatim match against ${p.slideRef || 'slide notes'}! Key terminology is well covered.`
    : pct >= 50
      ? `Partial answer — review the missing terms below to score full ${p.marks} marks.`
      : `Needs review — compare your response directly against the model answer from ${p.slideRef || 'your slides'}.`;
  return { score, pct, feedback, hit, miss, engine: 'Local Keyword Check' };
}

$('btnGenPractice').onclick = async () => {
  if (!S.notes.slides.length) return sayText('pracStatus', '⚠ Add slide notes first!', 'warn');
  const btn = $('btnGenPractice'); btn.disabled = true;
  if (hasActiveKey()){
    say('pracStatus', '<span class="spinner"></span> Generating 2/5/10-mark subjective questions…');
    try {
      const raw = await callAI({
        system: 'Create subjective exam practice questions strictly from the slide notes and PYQ patterns. Return JSON: {"questions":[{"marks":5,"topic":"","slideRef":"Slide #1","priority":"high","question":"","modelAnswer":"","keywords":["kw1","kw2"]}]}',
        text: `Generate 4 questions (mix of 2, 5, 10 marks).\nNOTES:\n${compileAllNotesText().slice(0, 45000)}`,
        json: true, temperature: 0.2
      });
      const list = (parseJsonSafe(raw).questions || []);
      list.forEach(q => S.practice.unshift({ id: uid('p'), ...q, marks: [2,5,10].includes(Number(q.marks))?Number(q.marks):5, userAnswer:'', evaluation:null, mastered:false }));
      sayText('pracStatus', `✅ Added ${list.length} new subjective practice questions!`, 'ok');
    } catch(e){ sayText('pracStatus', '⚠ ' + e.message, 'err'); }
  } else {
    const sl = S.notes.slides[Math.floor(Math.random()*S.notes.slides.length)];
    const heading = sl.text.split('\n')[0].replace(/^#+\s*/, '');
    S.practice.unshift({
      id: uid('p'), marks: 5, topic: heading.slice(0,30), priority: 'high', slideRef: `Slide #${sl.n}`,
      question: `Explain the exact concepts, definitions, and formulas covered in "${heading}".`,
      modelAnswer: sl.text.replace(/[#*`]/g, '').slice(0, 450),
      keywords: keywordsOf(sl.text, 7), userAnswer: '', evaluation: null, mastered: false
    });
    sayText('pracStatus', '✅ Added a 5-mark practice question locally (add API key for AI generation).', 'ok');
  }
  btn.disabled = false; renderPractice(); scheduleSave();
};

$('btnAddPracticeQ').onclick = () => {
  openModal(`<div class="modal-head"><h2>+ Custom Practice Question</h2><button class="sm ghost" id="mC">✕</button></div>
    <div class="grid2">
      <label class="fld">Marks<select id="cpM"><option value="2">2 Marks</option><option value="5" selected>5 Marks</option><option value="10">10 Marks</option></select></label>
      <label class="fld">Slide Ref<input id="cpS" placeholder="Slide #1"></label>
    </div>
    <label class="fld" style="margin-top:8px">Question<textarea id="cpQ" rows="2"></textarea></label>
    <label class="fld" style="margin-top:8px">Exact Model Answer<textarea id="cpA" rows="4"></textarea></label>
    <div class="row mt" style="justify-content:flex-end"><button id="mCan">Cancel</button><button class="p" id="mOk">Add</button></div>`);
  $('mC').onclick = closeModal; $('mCan').onclick = closeModal;
  $('mOk').onclick = () => {
    const q = $('cpQ').value.trim(), a = $('cpA').value.trim(); if (!q) return;
    S.practice.unshift({ id: uid('p'), marks: Number($('cpM').value), topic: 'Custom', priority: 'high', slideRef: $('cpS').value.trim(), question: q, modelAnswer: a, keywords: keywordsOf(a, 7), userAnswer: '', evaluation: null, mastered: false });
    closeModal(); renderPractice(); scheduleSave(); toast('Custom practice question added!');
  };
};

// Keyboard shortcuts for fast quiz drilling
document.addEventListener('keydown', e => {
  if (!S.activeQuiz || ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) return;
  if (!$('tab-quiz').classList.contains('active')) return;
  if (e.key === 'ArrowRight') $('btnNextQ').click();
  else if (e.key === 'ArrowLeft') $('btnPrevQ').click();
  else if (/^[1-4]$/.test(e.key)){
    const opts = $('qrBody').querySelectorAll('button[data-opt]');
    const target = opts[Number(e.key) - 1];
    if (target && !target.disabled) target.click();
  }
});

// ============================================================
// TAB 3: VIDEO HISTORY (ALL COMPLETED VIDEOS, SLIDES & AUDIO)
// ============================================================
function buildVideoMarkdown(vObj){
  const n = vObj.notes || { slides: [], pre: [], masterKp: null };
  let md = `# ${vObj.title}\n_Saved: ${vObj.savedAt} · ${vObj.slideCount} slides · ${vObj.voiceCount} voice notes_\n\n`;
  if (n.masterKp) md += `## Exact Important Points\n\n${n.masterKp}\n\n---\n\n`;
  if (n.pre?.length) md += `## Pre-Slide Audio Transcript\n\n` + n.pre.map(v => `> 🎙 [${v.time}] ${v.text}`).join('\n') + '\n\n';
  md += (n.slides || []).map(sl => {
    let s = `## Slide #${sl.n} (${sl.time})\n\n${sl.text}\n`;
    if (sl.kp) s += `\n### Key Points (Slide #${sl.n})\n\n${sl.kp}\n`;
    if (sl.voice?.length) s += `\n` + sl.voice.map(v => `> 🎙 [${v.time}] ${v.text}`).join('\n') + '\n';
    return s;
  }).join('\n---\n\n');
  return md;
}

function renderHistoryTab(){
  updateAllCounters();
  const listEl = $('histVideoList');
  if (!listEl) return;
  const arr = Array.isArray(S.videoHistory) ? S.videoHistory : [];
  $('histCountPill').textContent = `${arr.length} Video${arr.length===1?'':'s'}`;
  const qStr = ($('histSearch')?.value || '').toLowerCase().trim();
  const filtered = qStr ? arr.filter(v => {
    if ((v.title || '').toLowerCase().includes(qStr)) return true;
    const allTxt = (v.notes?.pre || []).map(x => x.text).join(' ') + ' ' +
      (v.notes?.slides || []).map(s => s.text + ' ' + (s.voice || []).map(x => x.text).join(' ')).join(' ');
    return allTxt.toLowerCase().includes(qStr);
  }) : arr;

  listEl.innerHTML = filtered.length ? filtered.map(v => {
    const isOpen = viewingHistId === v.id;
    const detailHtml = isOpen ? `<div class="hist-detail">
      ${v.notes?.masterKp ? `<div class="kp-box" style="margin-bottom:8px"><b class="xs" style="color:var(--brand-t)">⭐ Important Points</b><div class="md">${renderMD(v.notes.masterKp)}</div></div>` : ''}
      ${(v.notes?.pre || []).length ? `<div class="voice-list" style="border-top:none;padding-top:0;margin-bottom:8px">${v.notes.pre.map(x => `<div class="voice-item"><div><span class="vt">🎙 ${esc(x.time)}</span>${esc(x.text)}</div></div>`).join('')}</div>` : ''}
      ${(v.notes?.slides || []).map(sl => `<div class="card tight" style="margin-bottom:7px">
        <div class="row between"><span class="pill notes">Slide #${sl.n}</span><span class="xs muted">${esc(sl.time)}</span></div>
        ${sl.img ? `<img class="slide-img" src="${esc(sl.img)}" alt="Slide #${sl.n}" style="max-height:220px">` : ''}
        <div class="md" style="margin-top:4px">${renderMD(sl.text)}</div>
        ${sl.voice?.length ? `<div class="voice-list">${sl.voice.map(x => `<div class="voice-item"><div><span class="vt">🎙 ${esc(x.time)}</span>${esc(x.text)}</div></div>`).join('')}</div>` : ''}
      </div>`).join('')}
    </div>` : '';
    return `<div class="hist-card ${isOpen?'viewing':''}">
      <div class="row between">
        <div style="min-width:0;flex:1">
          <div style="font-weight:800;font-size:13.5px">${esc(v.title)}</div>
          <div class="xs muted">${esc(v.savedAt)} · ${fmtTime(v.durationSec || 0)}</div>
        </div>
        <div class="row">
          <span class="pill notes">${v.slideCount} slides</span>
          <span class="pill voice">${v.voiceCount} voice</span>
        </div>
      </div>
      <div class="row mt-sm">
        <button class="sm p" data-hact="view" data-hid="${esc(v.id)}">${isOpen ? 'Hide Notes' : '👁 View Notes & Audio'}</button>
        <button class="sm soft" data-hact="load" data-hid="${esc(v.id)}">↩ Load Active</button>
        <button class="sm" data-hact="rename" data-hid="${esc(v.id)}">✎ Rename</button>
        <button class="sm" data-hact="export" data-hid="${esc(v.id)}">⬇ .md</button>
        <button class="sm ghost" data-hact="del" data-hid="${esc(v.id)}" style="margin-left:auto;color:var(--err)">✕</button>
      </div>
      ${detailHtml}
    </div>`;
  }).join('') : `<div class="card empty"><b>No archived videos yet</b>When you stop scanning a video (or click <b>Save &amp; New Video</b>), all slides, notes, and voice transcripts are saved here automatically while your next video starts fresh at <b>Slide #1</b>.</div>`;

  // Past Quiz Attempts
  const qHist = S.history || [];
  if ($('histQuizCount')) $('histQuizCount').textContent = qHist.length;
  if ($('histQuizList')){
    $('histQuizList').innerHTML = qHist.length ? qHist.slice(0, 20).map(h => {
      const pct = h.maxScore ? Math.round((h.score / h.maxScore) * 100) : 0;
      return `<div class="qlog-item"><span><b>${esc(h.label)}</b> · ${esc(h.date)}</span><span class="pill ${pct>=70?'ok':pct>=45?'warn':'err'}">${h.score}/${h.maxScore} (${pct}%)</span></div>`;
    }).join('') : `<div class="xs muted">No quiz attempts yet.</div>`;
  }
}

$('histSearch')?.addEventListener('input', renderHistoryTab);
$('btnHistSaveCurrent')?.addEventListener('click', () => {
  const s = archiveCurrentVideo({ clearActive: true });
  if (s) renderHistoryTab();
  else toast('No active notes to archive right now.');
});
$('btnHistClearAll')?.addEventListener('click', () => {
  if (!confirm('Delete ALL archived video sessions from History?')) return;
  S.videoHistory = []; viewingHistId = null; renderHistoryTab(); scheduleSave();
});
$('histVideoList')?.addEventListener('click', e => {
  const b = e.target.closest('button[data-hact]');
  if (!b) return;
  const act = b.dataset.hact, hid = b.dataset.hid;
  const item = (S.videoHistory || []).find(v => v.id === hid);
  if (!item) return;
  if (act === 'view'){
    viewingHistId = viewingHistId === hid ? null : hid;
    renderHistoryTab();
  } else if (act === 'load'){
    if (hasRealActiveNotes() && activeVideoId !== item.id){
      archiveCurrentVideo({ clearActive: false, silent: true });
    }
    S.isSample = false;
    S.notes = JSON.parse(JSON.stringify(item.notes || { slides:[], pre:[], masterKp:null }));
    activeVideoId = item.id;
    activeVideoStartAt = Date.now();
    if ($('inpVideoTitle')) $('inpVideoTitle').value = item.title;
    renderAll(); switchTab('notes'); toast(`Loaded "${item.title}" into Notes!`);
  } else if (act === 'rename'){
    const next = prompt('Rename video session:', item.title);
    if (next && next.trim()){ item.title = next.trim(); renderHistoryTab(); scheduleSave(); }
  } else if (act === 'export'){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buildVideoMarkdown(item)], { type: 'text/markdown' }));
    a.download = `${(item.title || 'video-notes').toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,40)}.md`;
    a.click();
  } else if (act === 'del'){
    if (confirm(`Delete "${item.title}" from History?`)){
      S.videoHistory = S.videoHistory.filter(v => v.id !== hid);
      if (viewingHistId === hid) viewingHistId = null;
      renderHistoryTab(); scheduleSave();
    }
  }
});

$('btnArchiveNow')?.addEventListener('click', startFreshVideoSession);
$('btnStartNextFresh')?.addEventListener('click', startFreshVideoSession);
$('btnOpenHistoryBanner')?.addEventListener('click', () => switchTab('history'));
$('btnNotesSaveNew')?.addEventListener('click', startFreshVideoSession);
$('btnOpenAudioSettings')?.addEventListener('click', openSettingsModal);
$('optAudioSec')?.addEventListener('change', () => { cfg.audioSec = $('optAudioSec').value; saveCfg(); });
$('optSlideSens')?.addEventListener('change', () => { cfg.slideSens = $('optSlideSens').value; saveCfg(); });
$('optSpeechLang')?.addEventListener('change', () => { cfg.speechLang = $('optSpeechLang').value; saveCfg(); });

// ============================================================
// INIT
// ============================================================
function renderAll(){
  updateAllCounters();
  updateQuotaStrip();
  renderNotes();
  renderHistoryTab();
  renderPyqTab();
  refreshQuizSetup();
  renderWeakTopics();
  renderPractice();
}

(async () => {
  await loadState();
  applyTheme(cfg.theme);
  if ($('optAudioSec')) $('optAudioSec').value = cfg.audioSec || '120';
  if ($('optSlideSens')) $('optSlideSens').value = cfg.slideSens || '7';
  if ($('optSpeechLang')) $('optSpeechLang').value = cfg.speechLang || 'en-US';
  renderAll();
  // Only register Service Worker on deployed https:// sites — never cache stale dev scripts on localhost
  if (!IS_EXT && 'serviceWorker' in navigator && location.protocol === 'https:'){
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
})();
})();
