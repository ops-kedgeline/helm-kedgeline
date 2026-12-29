/** On a canvas, because the page's security policy allows no pictures from elsewhere. */
export async function paint(canvas: HTMLCanvasElement, image: string): Promise<void> {
  const bytes = Uint8Array.from(atob(image), (char) => char.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext("2d")!.drawImage(picture, 0, 0);
  picture.close();
}
