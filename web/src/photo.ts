// Turns any picture into what the glasses' camera would take, and draws one from the server.
import { PHOTO_HEIGHT, PHOTO_MAX_BYTES, PHOTO_WIDTH } from "../../shared/contract.ts";

/** A base64 JPEG that the server accepts. The picture is never made larger, and nothing is cut off. */
export async function shrink(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("This browser cannot read that file as a picture.");
  });
  const scale = Math.min(1, PHOTO_WIDTH / picture.width, PHOTO_HEIGHT / picture.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff"; // a JPEG has no see-through parts, and would make them black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  for (const quality of [0.8, 0.6, 0.4, 0.2]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= PHOTO_MAX_BYTES) return toBase64(new Uint8Array(await blob.arrayBuffer()));
  }
  throw new Error("That picture could not be made small enough.");
}

/** On a canvas, because the page's security policy allows no pictures from elsewhere. */
export async function paint(canvas: HTMLCanvasElement, image: string): Promise<void> {
  const bytes = Uint8Array.from(atob(image), (char) => char.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext("2d")!.drawImage(picture, 0, 0);
  picture.close();
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}
