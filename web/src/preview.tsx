import { useEffect, useMemo, useRef } from "react";
import { MIC, inWords } from "../../shared/contract.ts";
import { SIZE, lightScore, render } from "./render.ts";

/** The glasses' round display with these lines and the bar on it, and what they cost in light. */
export function Preview({ lines, bar = [] }: { lines: string[]; bar?: string[] }) {
  const key = JSON.stringify([lines, bar]);
  const pixels = useMemo(() => render(...(JSON.parse(key) as [string[], string[]])), [key]);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const image = context.createImageData(SIZE, SIZE);
    pixels.forEach((lit, i) => {
      image.data[i * 4 + 1] = lit * 255;
      image.data[i * 4 + 3] = 255;
    });
    context.putImageData(image, 0, 0);
  }, [pixels]);

  const words = [inWords(bar), ...lines.map((line) => line.trim())].filter(Boolean).join(" / ").replace(MIC, "microphone");
  return (
    <figure className="preview">
      <canvas ref={canvas} width={SIZE} height={SIZE} role="img" aria-label={words ? `Glasses show: ${words}` : "Glasses are dark"} />
      <figcaption>Light {(lightScore(pixels) * 100).toFixed(2)}%</figcaption>
    </figure>
  );
}
