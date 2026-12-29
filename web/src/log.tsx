import { useRef, useState } from "react";
import { type Card, type LogEntry, isQuestion } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { ago, clockTime, day, expiry, fullTime, gateReason, isOpen, logLine, outcome, statusLabel } from "./format.ts";
import { PhotoView } from "./photo-view.tsx";
import type { Filter, Note, ServerState } from "./server-state.ts";

const FILTERS: [Filter, string][] = [["all", "Everything"], ["held", "Held"], ["dropped", "Dropped"]];
const EMPTY: Record<Filter, string> = {
  all: "Nothing is written yet. To see how it works, send something from the Simulator.",
  held: "Nothing is held.",
  dropped: "Nothing has been dropped.",
};

export function Log({ api, server, now }: { api: Api; server: ServerState; now: number }) {
  const { questions, recent, log, filter, notes } = server;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreProblem, setMoreProblem] = useState("");
  const loading = <p className="empty">{server.error ? "Not loaded." : "Loading the log."}</p>;

  async function more() {
    setLoadingMore(true);
    setMoreProblem("");
    try {
      await server.loadMore();
    } catch (caught) {
      setMoreProblem(reason(caught));
    }
    setLoadingMore(false);
  }

  return (
    <>
      <section aria-labelledby="questions">
        <div className="section-head">
          <h2 id="questions">Waiting for your answer</h2>
          {questions.some((card) => !isOpen(card)) && (
            <button className="quiet" onClick={server.clearClosed}>Clear closed</button>
          )}
        </div>
        {questions.length > 0 ? (
          <ul className="list">
            {questions.map((card) => (
              <li key={card.id}>
                <Question card={card} note={notes[card.id]} now={now} server={server} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">{server.checkedAt === null ? (server.error ? "Not loaded." : "Loading questions.") : "No open questions."}</p>
        )}
      </section>

      <section aria-labelledby="entries">
        <div className="section-head">
          <h2 id="entries">Entries</h2>
          <div className="segments" role="group" aria-label="Filter the log">
            {FILTERS.map(([value, label]) => (
              <button key={value} aria-pressed={filter === value} onClick={() => server.setFilter(value)}>{label}</button>
            ))}
          </div>
        </div>
        {filter === "all" ? (
          log === null ? loading
          : log.length === 0 ? <p className="empty">{EMPTY.all}</p>
          : <Entries entries={log} api={api} server={server} />
        ) : (
          recent === null ? loading
          : recent.length === 0 ? <p className="empty">{EMPTY[filter]}</p>
          : <ul className="list">
              {recent.map((card) => (
                <li key={card.id}>
                  <Row card={card} note={notes[card.id]} now={now} onDismiss={() => void server.dismiss(card)} />
                </li>
              ))}
            </ul>
        )}
        {server.hasMore && (
          <button className="more" onClick={() => void more()} disabled={loadingMore}>{loadingMore ? "Loading" : "Load older entries"}</button>
        )}
        {moreProblem && <p role="alert" className="problem">{moreProblem}</p>}
      </section>
    </>
  );
}

/** The log itself, newest first, with a heading for each day. */
export function Entries({ entries, api, server }: { entries: LogEntry[]; api: Api; server: ServerState }) {
  const days: { name: string; entries: LogEntry[] }[] = [];
  for (const entry of entries) {
    const name = day(entry.at);
    if (days.at(-1)?.name !== name) days.push({ name, entries: [] });
    days.at(-1)!.entries.push(entry);
  }
  return days.map(({ name, entries }) => (
    <div key={name} className="day">
      <h3>{name}</h3>
      <ol>
        {entries.map((entry) => <li key={entry.id}><Entry entry={entry} api={api} server={server} /></li>)}
      </ol>
    </div>
  ));
}

function Entry({ entry, api, server }: { entry: LogEntry; api: Api; server: ServerState }) {
  const [open, setOpen] = useState(false);
  const { card, photo_id } = entry;
  const { words, said, remark } = logLine(entry);
  const problem = card && entry.what === "arrived" && !isQuestion(card) ? server.notes[card.id]?.problem : undefined;
  return (
    <div className={`entry ${entry.what}`}>
      <time dateTime={entry.at} title={fullTime(entry.at)}>{clockTime(entry.at)}</time>
      <div>
        <p>
          {words}{said && <> <span className="quoted" dir="auto">{said}</span></>}
          {entry.drill && <> <span className="drill">simulated</span></>}
        </p>
        {remark && <p className="remark">{remark}</p>}
        {card && entry.what === "arrived" && !isQuestion(card) && isOpen(card) && (
          <button className="quiet" onClick={() => void server.dismiss(card)} aria-label={`Dismiss ${card.text}`}>Dismiss</button>
        )}
        {card?.body && <FullText body={card.body} />}
        {photo_id && (
          <details onToggle={(event) => setOpen(event.currentTarget.open)}>
            <summary>See the photo</summary>
            {open && <PhotoView api={api} id={photo_id} onDeleted={() => void server.refresh()} />}
          </details>
        )}
        {problem && <p role="alert" className="problem">{problem}</p>}
      </div>
    </div>
  );
}

function FullText({ body }: { body: string }) {
  return (
    <details>
      <summary>Full text</summary>
      <div className="body" dir="auto">{body}</div>
    </details>
  );
}

function Facts({ card, now, children }: { card: Card; now: number; children?: React.ReactNode }) {
  return (
    <p className="facts">
      <span dir="auto">{card.source}</span>
      <time dateTime={card.created_at} title={fullTime(card.created_at)}>{ago(card.created_at, now)}</time>
      {card.urgency !== "normal" && gateReason(card) !== `${card.urgency} urgency` && <span>{card.urgency} urgency</span>}
      {card.repeats > 0 && <span>repeated {card.repeats === 1 ? "once" : `${card.repeats} times`}</span>}
      {children}
    </p>
  );
}

function Question({ card, note, now, server }: { card: Card; note?: Note; now: number; server: ServerState }) {
  const [choice, setChoice] = useState<number | null>(null);
  const article = useRef<HTMLElement>(null);
  const open = isOpen(card);
  const titleId = `q-${card.id}`;

  function send(option: number) {
    setChoice(null);
    article.current?.focus(); // the buttons are about to go
    void server.answer(card, option);
  }

  return (
    <article ref={article} tabIndex={-1} aria-labelledby={titleId} className={open ? "question" : "question closed"}>
      <h3 id={titleId} dir="auto">{card.text}</h3>
      <Facts card={card} now={now}>
        {open && <span title={card.expires_at ? fullTime(card.expires_at) : undefined}>{expiry(card.expires_at, now)}</span>}
        {open && <span>{card.status === "delivered" ? "shown on the glasses" : card.status === "held" ? `held, ${gateReason(card)}` : "on its way to the glasses"}</span>}
      </Facts>
      {card.body && <div className="body" dir="auto" tabIndex={0} role="group" aria-label="Full text">{card.body}</div>}
      {open && choice === null && (
        <div className="actions">
          {card.options.map((option, index) => (
            <button key={index} onClick={() => (card.confirm ? setChoice(index) : send(index))}>{option}</button>
          ))}
          <button className="quiet" onClick={() => {
            article.current?.focus();
            void server.dismiss(card);
          }}>Dismiss</button>
        </div>
      )}
      {open && choice !== null && (
        <div className="actions" role="group" aria-label="Confirm your answer">
          <span>Send “{card.options[choice]}”?</span>
          {/* Cancel comes first and has focus, so a double click or a held Enter key sends nothing. */}
          <button autoFocus onClick={() => {
            setChoice(null);
            article.current?.focus();
          }}>Cancel</button>
          <button className="primary" onClick={() => send(choice)}>Yes, send {card.options[choice]}</button>
        </div>
      )}
      <p aria-live="polite" className="outcome">{!open && `${outcome(card)}${note?.sending ? " (sending)" : ""}`}</p>
      {note?.problem && <p role="alert" className="problem">{note.problem}</p>}
    </article>
  );
}

function Row({ card, note, now, onDismiss }: { card: Card; note?: Note; now: number; onDismiss: () => void }) {
  return (
    <div className={card.status === "dropped" || card.status === "dismissed" || card.status === "expired" ? "row spent" : "row"}>
      <p className="row-text" dir="auto">{card.text}</p>
      <p className="row-status">
        {card.status === "answered" ? outcome(card) : statusLabel(card)}
        {!isQuestion(card) && isOpen(card) && (
          <button className="quiet" onClick={onDismiss} aria-label={`Dismiss ${card.text}`}>Dismiss</button>
        )}
      </p>
      <Facts card={card} now={now}><span>{gateReason(card)}</span></Facts>
      {card.body && <FullText body={card.body} />}
      {note?.problem && <p role="alert" className="problem">{note.problem}</p>}
    </div>
  );
}
