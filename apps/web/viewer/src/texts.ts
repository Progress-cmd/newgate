// Textes des pages de visionneuse (maquettes, § 7.2) : dictionnaire propre, sans rien partager avec l'appli.
export type Lang = 'fr' | 'en';

const fr = {
  titleImage: "Aperçu d'image",
  titlePdf: 'Aperçu PDF',
  controls: 'Affichage',
  regionImage: 'Image',
  regionPdf: 'Contenu du document',
  alt: "Aperçu de l'image",
  zoomOut: 'Réduire',
  zoomIn: 'Agrandir',
  actualSize: 'Taille réelle',
  page: 'Page',
  ofPages: 'sur {n}',
  loading: 'Chargement…',
  imageShown: 'Image affichée',
  pdfShownOne: 'PDF affiché, 1 page',
  pdfShownMany: 'PDF affiché, {n} pages',
  passwordTitle: 'Ce PDF est protégé par un mot de passe',
  password: 'Mot de passe',
  unlock: 'Afficher le document',
  wrongPassword: 'Mot de passe incorrect.',
  failed: "Impossible d'afficher ce fichier.",
  imageRemoved: 'Une image trop grande n’est pas affichée. Téléchargez le fichier pour la voir.',
  hide: 'Masquer',
  outsideFrame: "Cette page s'ouvre seulement depuis Fichiers.",
};

const en: typeof fr = {
  titleImage: 'Image preview',
  titlePdf: 'PDF preview',
  controls: 'View',
  regionImage: 'Image',
  regionPdf: 'Document content',
  alt: 'Image preview',
  zoomOut: 'Zoom out',
  zoomIn: 'Zoom in',
  actualSize: 'Actual size',
  page: 'Page',
  ofPages: 'of {n}',
  loading: 'Loading…',
  imageShown: 'Image displayed',
  pdfShownOne: 'PDF displayed, 1 page',
  pdfShownMany: 'PDF displayed, {n} pages',
  passwordTitle: 'This PDF is password protected',
  password: 'Password',
  unlock: 'Show document',
  wrongPassword: 'Incorrect password.',
  failed: 'This file cannot be displayed.',
  imageRemoved: 'An image that is too large is not shown. Download the file to see it.',
  hide: 'Hide',
  outsideFrame: 'This page only opens from Files.',
};

export type TextKey = keyof typeof fr;
export const TEXTS: Readonly<Record<Lang, typeof fr>> = { fr, en };
