import { afterEach, expect, it, vi } from "vitest";
import { PHOTO_MAX_BYTES } from "../../shared/contract.ts";
import { paint, shrink } from "../src/photo.ts";

const context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
const close = vi.fn();
let sizes: number[]; // of the JPEG at each quality
const tried: number[] = [];

function browser(width: number, height: number) {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width, height, close })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, _type, quality) => {
    tried.push(quality!);
    done(new Blob([new Uint8Array(sizes.shift()!).fill(255)]));
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  context.drawImage.mockClear();
  tried.length = 0;
});

it("fits a picture into the size of the glasses' camera, whole and never larger", async () => {
  for (const [from, to] of [[[4000, 3000], [640, 480]], [[3000, 4000], [360, 480]], [[100, 50], [100, 50]], [[9000, 3], [640, 1]]]) {
    browser(from[0], from[1]);
    sizes = [2];
    expect(await shrink(new Blob())).toBe("//8=");
    expect(context.drawImage.mock.lastCall!.slice(1)).toEqual([0, 0, ...to]);
  }
});

it("lowers the quality until the server will take it, and says when nothing helps", async () => {
  browser(640, 480);
  sizes = [PHOTO_MAX_BYTES + 1, PHOTO_MAX_BYTES];
  expect(atob(await shrink(new Blob()))).toHaveLength(PHOTO_MAX_BYTES);
  expect(tried).toEqual([0.8, 0.6]);
  sizes = Array(4).fill(PHOTO_MAX_BYTES + 1);
  await expect(shrink(new Blob())).rejects.toThrow("could not be made small enough");
});

it("refuses a file that is not a picture", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new DOMException("no"); }));
  await expect(shrink(new Blob(["text"]))).rejects.toThrow("cannot read that file");
});

it("paints a photo at its own size", async () => {
  browser(320, 200);
  const canvas = document.createElement("canvas");
  await paint(canvas, btoa("\xff\xd8\xff"));
  expect([canvas.width, canvas.height]).toEqual([320, 200]);
  const blob = vi.mocked(createImageBitmap).mock.lastCall![0] as Blob;
  expect([blob.type, blob.size]).toEqual(["image/jpeg", 3]);
});
