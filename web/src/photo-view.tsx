import { useEffect, useRef, useState } from "react";
import type { Photo } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { paint } from "./photo.ts";

/** Fetches a photo and shows it. */
export function PhotoView({ api, id, onDeleted }: { api: Api; id: string; onDeleted: () => void }) {
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let current = true;
    api.photo(id).then(
      (found) => current && setPhoto(found),
      (caught) => current && setProblem(`The photo could not be loaded. ${reason(caught)}`),
    );
    return () => {
      current = false;
    };
  }, [api, id]);
  useEffect(() => {
    if (photo && canvas.current) paint(canvas.current, photo.image).catch(() => setProblem("The photo could not be drawn."));
  }, [photo]);

  async function remove() {
    setBusy(true);
    try {
      await api.deletePhoto(photo!.id);
      setPhoto(null);
      onDeleted();
    } catch (caught) {
      setProblem(`Not deleted. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <>
      {photo && (
        <figure className="photo">
          <canvas ref={canvas} role="img" aria-label={photo.note ? `Photo: ${photo.note}` : "Photo without a note"} />
          <figcaption>
            <span dir="auto">{photo.note ?? "No note"}</span>
            <button className="quiet" disabled={busy} onClick={() => void remove()}>Delete photo</button>
          </figcaption>
        </figure>
      )}
      {problem && <p role="alert" className="problem">{problem}</p>}
    </>
  );
}
