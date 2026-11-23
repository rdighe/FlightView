// A small MIME reader for the email importer: headers (with RFC 2047 encoded words), nested multipart bodies,
// forwarded messages (message/rfc822), quoted-printable and base64, and charsets. It keeps only what booking
// parsing needs: the readable text and HTML. Attachments are skipped.

const bytesToBin = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s; };
const binToBytes = bin => { const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i) & 255; return u8; };
const decodeText = (bin, charset) => {
  const cs = String(charset || 'utf-8').toLowerCase().replace(/^(us-)?ascii$/, 'utf-8');
  try { return new TextDecoder(cs).decode(binToBytes(bin)); } catch { return new TextDecoder().decode(binToBytes(bin)); }
};
const qp = bin => bin.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const b64 = s => { try { return atob(s.replace(/[^A-Za-z0-9+/=]/g, '')); } catch { return ''; } };

/** Decode RFC 2047 words ("=?UTF-8?Q?Caf=C3=A9?=") in a header value. */
export function headerText(v) {
  return String(v || '').replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs, enc, txt) => decodeText(enc.toUpperCase() === 'B' ? b64(txt) : qp(txt.replace(/_/g, ' ')), cs));
}

/** "United Airlines <Receipts@united.com>" -> {name: 'United Airlines', email: 'receipts@united.com'} */
export function parseAddress(v) {
  const s = headerText(v).trim();
  const m = /<([^<>@\s]+@[^<>\s]+)>/.exec(s) || /([^\s<>"',;:]+@[^\s<>"',;:]+)/.exec(s);
  const email = (m ? m[1] : '').toLowerCase().replace(/^mailto:/, '');
  const name = (m && m.index > 0 ? s.slice(0, m.index) : '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
  return { name, email };
}

/** Readable text from HTML: block ends become line breaks, table cells are separated, entities decoded. */
export function htmlToText(h) {
  return String(h || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|table|section|article|header|footer|blockquote)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, '  ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&rarr;|&#8594;|&#x2192;/gi, '→')
    .replace(/&ndash;|&#8211;/gi, '–').replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, '&').replace(/&[a-z]+;/gi, ' ')
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function headersOf(head) {
  const H = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':'); if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (!(k in H)) H[k] = v; else if (k === 'received' || k === 'authentication-results') H[k] += '\n' + v;
  }
  return H;
}
const param = (v, name) => new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(v || '')?.slice(1).find(Boolean) || '';

/**
 * Parse a raw message (Uint8Array, ArrayBuffer or a binary string).
 * Returns {headers, from, to, subject, date, text, html, forwarded: [{headers}]}; text and html are lists of parts.
 */
export function parseMime(raw) {
  const bin = typeof raw === 'string' ? raw : bytesToBin(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
  const out = { headers: {}, text: [], html: [], forwarded: [] };
  const walk = (part, depth) => {
    if (depth > 8) return;
    const cut = part.search(/\r?\n\r?\n/);
    const head = cut < 0 ? part : part.slice(0, cut), body = cut < 0 ? '' : part.slice(cut).replace(/^\r?\n\r?\n/, '');
    const H = headersOf(head);
    if (depth === 0) out.headers = H; else if (H.from && H.subject) out.forwarded.push({ headers: H });
    const ct = (H['content-type'] || 'text/plain').toLowerCase(), cte = (H['content-transfer-encoding'] || '').toLowerCase().trim();
    if (ct.startsWith('multipart/')) {
      const boundary = param(H['content-type'], 'boundary'); if (!boundary) return;
      const pieces = body.split('--' + boundary);
      for (const p of pieces.slice(1)) { if (p.startsWith('--')) break; walk(p.replace(/^[ \t]*\r?\n/, ''), depth + 1); }
      return;
    }
    if (ct.startsWith('message/rfc822')) return walk(cte === 'base64' ? b64(body) : cte === 'quoted-printable' ? qp(body) : body, depth + 1);
    if (/attachment/i.test(H['content-disposition'] || '')) return;
    const decoded = cte === 'base64' ? b64(body) : cte === 'quoted-printable' ? qp(body) : body;
    const charset = param(H['content-type'], 'charset');
    if (ct.startsWith('text/plain')) out.text.push(decodeText(decoded, charset));
    else if (ct.startsWith('text/html')) out.html.push(decodeText(decoded, charset));
  };
  walk(bin, 0);
  const h = out.headers;
  return { ...out, from: parseAddress(h.from), to: parseAddress(h.to), subject: headerText(h.subject || ''), date: h.date || '' };
}

/** The best readable text of a parsed message: the plain part, unless the HTML has clearly more in it. */
export function mailText(mail) {
  const text = mail.text.join('\n').trim(), html = htmlToText(mail.html.join('\n'));
  return html.length > text.length * 1.5 + 200 || !text ? html || text : text;
}

/**
 * The original sender of a forwarded booking, from a forwarded rfc822 part or the "Forwarded message" block in the
 * text ("From: United Airlines <receipts@united.com>"). Null when the mail was not forwarded.
 */
export function forwardedFrom(mail, text) {
  const f = mail.forwarded[0]?.headers?.from;
  if (f) return parseAddress(f);
  const m = /(?:forwarded message|begin forwarded message|original message|weitergeleitete nachricht|message transf[eé]r[eé]|mensaje reenviado)[^\n]*\n(?:[^\n]*\n){0,3}?\s*(?:from|von|de)\s*:\s*([^\n]+)/i.exec(text || '');
  return m ? parseAddress(m[1]) : null;
}
