import { Fragment } from "react";
import { type Bar, LINE_H, SCREEN_H, SCREEN_W, inWords, widthOf } from "../../shared/contract.ts";
import { type Page, type Picture, draw } from "./render.ts";

const BRIGHT = "#5dff88";
const DIM = "#35b85a";
/** On 24 by 24 dots. */
const PICTURES: Record<Picture["name"], string> = {
  battery: "M2 6h16v12H2zM18 10h4v4h-4M6 10h7v4H6z",
  mail: "M2 5h20v14H2zM2 6l10 8 10-8",
  mic: "M9 2h6v12H9zM4 11a8 8 0 0 0 16 0M12 19v4M7 23h10",
  wheel: "M12 4.2a7.8 7.8 0 1 1 0 15.6a7.8 7.8 0 1 1 0-15.6M12 6a6 6 0 1 1 0 12a6 6 0 1 1 0-12M12 9.8a2.2 2.2 0 1 1 0 4.4a2.2 2.2 0 1 1 0-4.4M12 1v8.8M12 14.2v8.8M1 12h8.8M14.2 12h8.8M4.2 4.2l6.2 6.2M13.6 13.6l6.2 6.2M19.8 4.2l-6.2 6.2M10.4 13.6l-6.2 6.2",
};

/** What is on the glasses, for those who can't see it. */
function words(page: Page | null, bar: Bar | null): string {
  const side = page?.side.map((line, i) => (i === page.chosen ? "> " : "") + line) ?? [];
  const all = [bar && inWords(bar), ...(page?.text.split("\n") ?? []).map((line) => line.trim()), page?.mic && "microphone", page?.wheel && "wheel", ...side].filter(Boolean);
  return all.length ? `Glasses show: ${all.join(" / ")}` : "Glasses are dark";
}

/** The glasses' display. The letters are the browser's own, each line as wide as on the glasses. */
export function Preview({ page = null, bar = null }: { page?: Page | null; bar?: Bar | null }) {
  const { boxes, pictures } = draw(page, bar);
  return (
    <figure className="preview">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${SCREEN_W} ${SCREEN_H}`} role="img" aria-label={words(page, bar)} fontFamily="Arial, Helvetica, sans-serif" fontSize="19" fill="none" strokeWidth="2">
        <path fill="#000" d={`M0 0h${SCREEN_W}v${SCREEN_H}H0z`} />
        {pictures.map(({ name, x, y, size }) => (
          <path key={name} d={PICTURES[name]} stroke={name === "mic" || name === "wheel" ? BRIGHT : DIM} strokeWidth={name === "wheel" ? 48 / size : undefined} transform={`translate(${x} ${y}) scale(${size / 24})`} />
        ))}
        {boxes.map(({ x, y, text, dim, frame }) => (
          <Fragment key={`${x} ${y}`}>
            {frame && <rect x={x - 9} y={y - 2} width={frame + 8} height={LINE_H + 4} rx="6" stroke={BRIGHT} />}
            {text.split("\n").map((line, i) => {
              const shown = line.trimStart(); // spaces at the start are not drawn, so the line begins further on
              return <text key={i} x={x + widthOf(line) - widthOf(shown)} y={y + 20 + i * LINE_H} textLength={widthOf(shown)} fill={dim ? DIM : BRIGHT}>{shown}</text>;
            })}
          </Fragment>
        ))}
      </svg>
    </figure>
  );
}
