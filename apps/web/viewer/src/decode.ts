// Octets d'un fichier texte en caractères (D-127). Mêmes règles que le serveur, qui a reconnu un texte : UTF-16 s'il
// porte sa marque, UTF-8 s'il se lit sans faute, sinon l'ancien encodage de Windows, encore courant.
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
