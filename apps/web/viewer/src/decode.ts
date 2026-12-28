// Octets d'un fichier texte en caractères (D-127). Mêmes règles que le serveur, qui a reconnu un texte : UTF-16 s'il
// porte sa marque, UTF-8 s'il se lit sans faute ou presque, sinon l'ancien encodage de Windows, encore courant.
export function decodeText(bytes: Uint8Array): string {
  // Les vieux fichiers DOS finissent par une marque, qui n'est pas du texte.
  const text = decoded(bytes);
  return text.endsWith('\u001a') ? text.slice(0, -1) : text;
}

function decoded(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const marked = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const loose = new TextDecoder('utf-8').decode(bytes);
    if (marked) return loose;
    const wrong = loose.match(/\ufffd/g)?.length ?? 0;
    // Plus d'accents bien écrits que de fautes : de l'UTF-8 abîmé, pas un autre encodage.
    if ((loose.match(/[^\0-\x7f\ufffd]/gu)?.length ?? 0) > wrong) return loose;
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
