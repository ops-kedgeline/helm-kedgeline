import { useEffect, useMemo, useRef } from "react";
import { type Line, MAX_LIGHT } from "../../shared/contract.ts";
import { SIZE, lightScore, render } from "./render.ts";

/** The glasses' round display with these lines on it, and what they cost in light. */
export function Preview({ lines }: { lines: Line[] }) {
  const key = JSON.stringify(lines);
  const pixels = useMemo(() => render(JSON.parse(key)), [key]);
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

  const light = lightScore(pixels);
  const over = light > MAX_LIGHT;
  const words = lines.map((line) => (typeof line === "string" ? line : line.big));
  return (
    <figure className="preview">
      <canvas ref={canvas} width={SIZE} height={SIZE} role="img" aria-label={words.length ? `Glasses show: ${words.join(" / ")}` : "Glasses are dark"} />
      <figcaption>
        <span className={over ? "problem" : undefined}>
          Light {(light * 100).toFixed(2)}% of {MAX_LIGHT * 100}% allowed{over && ". Too bright, use fewer or thinner letters."}
        </span>
        <span className="meter" aria-hidden="true">
          <span className={over ? "over" : undefined} style={{ width: `${Math.min(100, (light / MAX_LIGHT) * 100)}%` }} />
        </span>
      </figcaption>
    </figure>
  );
}
