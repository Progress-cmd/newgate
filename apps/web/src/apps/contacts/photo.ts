// Photo choisie par la personne : recadrée au carré, réduite et réécrite en JPEG dans le navigateur.
// L'image envoyée ne porte donc ni le lieu ni l'appareil de la prise de vue (EXIF).

/** Côté de la photo gardée : assez pour l'écran d'un téléphone qui appelle. */
const SIDE = 512;
/** Limite du serveur (modules/contacts/src/domain/photo.ts). */
const MAX_BYTES = 256 * 1024;

const jpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob === null) reject(new Error('Photo illisible'));
        else resolve(blob);
      },
      'image/jpeg',
      quality,
    );
  });

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.onerror = () => {
      reject(new Error('Photo illisible'));
    };
    reader.readAsDataURL(blob);
  });

export interface SquarePhoto {
  blob: Blob;
  /** Adresse `data:` pour la montrer tout de suite : la CSP n'accepte ni `blob:` ni un autre site. */
  url: string;
}

/** Échoue si le navigateur ne sait pas lire l'image. */
export async function squarePhoto(file: File): Promise<SquarePhoto> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const side = Math.min(image.width, image.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(side, SIDE);
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('Photo illisible');
    // Un PNG transparent deviendrait noir en JPEG.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    let blob = await jpeg(canvas, 0.85);
    if (blob.size > MAX_BYTES) blob = await jpeg(canvas, 0.5);
    return { blob, url: await dataUrl(blob) };
  } finally {
    image.close();
  }
}
