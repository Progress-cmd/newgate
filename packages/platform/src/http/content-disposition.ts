// Content-Disposition (RFC 6266, RFC 8187) : un téléchargement, sauf `inline` demandé.

const ASCII_SAFE = /[^\x20-\x7e]|["\\]/gu;
// attr-char de RFC 8187 : ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~"
const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;

function encodeExtended(value: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(value)) {
    const char = String.fromCharCode(byte);
    out +=
      byte < 0x80 && ATTR_CHAR.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

export function contentDisposition(
  name: string,
  disposition: 'attachment' | 'inline' = 'attachment',
): string {
  const fallback = name.replace(ASCII_SAFE, '_');
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeExtended(name)}`;
}
