import { afterEach, expect, it, vi } from "vitest";
import { paint } from "../src/photo.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("paints a photo at its own size", async () => {
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 320, height: 200, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
  const canvas = document.createElement("canvas");
  await paint(canvas, btoa("\xff\xd8\xff"));
  expect([canvas.width, canvas.height]).toEqual([320, 200]);
  const blob = vi.mocked(createImageBitmap).mock.lastCall![0] as Blob;
  expect([blob.type, blob.size]).toEqual(["image/jpeg", 3]);
});
