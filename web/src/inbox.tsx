import { useRef, useState } from "react";
import type { Card } from "../../shared/contract.ts";
import { reason } from "./api.ts";
import { ago, expiry, fullTime, gateReason, isOpen, outcome, statusLabel } from "./format.ts";
import type { Filter, Note, ServerState } from "./server-state.ts";

const FILTERS: [Filter, string][] = [["all", "All"], ["held", "Held"], ["dropped", "Dropped"]];
const EMPTY: Record<Filter, string> = {
  all: "No cards yet. Agents and webhooks add them, or you can send one from the studio.",
  held: "Nothing is held.",
  dropped: "Nothing has been dropped.",
};

export function Inbox({ server, now }: { server: ServerState; now: number }) {
  const { questions, recent, filter, notes } = server;
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreProblem, setMoreProblem] = useState("");
  const above = new Set(questions.map((card) => card.id));
  const rows = recent?.filter((card) => filter !== "all" || !above.has(card.id));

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
          <h2 id="questions">Questions</h2>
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

      <section aria-labelledby="recent">
        <div className="section-head">
          <h2 id="recent">Recent</h2>
          <div className="segments" role="group" aria-label="Filter recent cards">
            {FILTERS.map(([value, label]) => (
              <button key={value} aria-pressed={filter === value} onClick={() => server.setFilter(value)}>{label}</button>
            ))}
          </div>
        </div>
        {rows === undefined ? (
          <p className="empty">{server.error ? "Not loaded." : "Loading cards."}</p>
        ) : rows.length === 0 ? (
          <p className="empty">{EMPTY[filter]}</p>
        ) : (
          <ul className="list">
            {rows.map((card) => (
              <li key={card.id}>
                <Row card={card} note={notes[card.id]} now={now} onDismiss={() => void server.dismiss(card)} />
              </li>
            ))}
          </ul>
        )}
        {server.hasMore && (
          <button onClick={() => void more()} disabled={loadingMore}>{loadingMore ? "Loading" : "Load older cards"}</button>
        )}
        {moreProblem && <p role="alert" className="problem">{moreProblem}</p>}
      </section>
    </>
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
        {card.kind === "info" && isOpen(card) && (
          <button className="quiet" onClick={onDismiss} aria-label={`Dismiss ${card.text}`}>Dismiss</button>
        )}
      </p>
      <Facts card={card} now={now}><span>{gateReason(card)}</span></Facts>
      {card.body && (
        <details>
          <summary>Full text</summary>
          <div className="body" dir="auto">{card.body}</div>
        </details>
      )}
      {note?.problem && <p role="alert" className="problem">{note.problem}</p>}
    </div>
  );
}
