"""Moves cards from the server to the glasses, one at a time, and reports back.

Two threads. `run` owns the glasses. `_poll` waits for the next card on the
server and hands it over. The server gives out the same card until it is
reported as delivered, so a card that comes at a bad moment is dropped here
and fetched again later. What the wearer says is sent from a thread of its own,
and the server's reply to it is handed over in the same way.
"""
import logging
import queue
import random
import threading
import time
import uuid

from .api import Api, Refused, Unavailable
from .link import Link
from .messages import encode, encode_info_bar, has_more, parse

POLL_WAIT_S = 25  # how long the server may hold a request for the next card
RESEND_S = 2  # no answer from the glasses: send again
TRIES = 3
TALK_S = 32  # device/main.lua lets the wearer speak for 30 s
CARD_LIT_S, PAGE_LIT_S, READ = 5, 9, 20  # device/main.lua shows a card for 4 s, one with more pages for 8 s, and any for as long as it takes to read. A little more on a slow clock
ASK_LIMIT_S = 120  # an ask with no outcome by then was lost, e.g. the glasses restarted
AWAY_S = 30  # the glasses did not answer at all: pause before the next card
GLANCE_MAX_AGE_S = 10  # an older press is forgotten: don't light up out of the blue
RETRY_S, RETRY_MAX_S = 1, 30  # after a network error; doubles each time

WORDS_MAX = 500  # as in shared/contract.ts
OUTCOMES = ("answer", "later", "timeout")  # the ways an ask ends on the glasses

log = logging.getLogger("bridge")


class Relay:
    def __init__(self, api: Api, link: Link) -> None:
        self._api = api
        self._link = link
        # (time, words) from the glasses, (round, card) from the server, None to stop, and
        # (time, ("reply", card)): what the server made of what the wearer did at that time
        self._inbox: queue.Queue = queue.Queue()
        self._stop = threading.Event()
        self._round = 0  # goes up when a card is done; older cards are stale
        self._wanted = threading.Event()  # the poller may fetch a card
        self._wanted.set()
        self._away_until = 0.0
        # A random start: after a restart the glasses should not mistake our
        # first message for a repeat of the last one
        self._seq = random.randrange(255)
        self._glance_id: str | None = None
        self._seen: list[str] = []  # questions the wearer went past since the light came on
        # The card nobody confirmed, (card id, text), and its number. It may have
        # been shown all the same, with only the receipts lost
        self._unsure: tuple[tuple, int] | None = None
        self._outcomes: dict[int, tuple] = {}  # number -> what the wearer did, however late
        self._about: dict[int, dict] = {}  # number -> what a reply to it carries
        self._words: list[str] = []  # said since the wearer began to speak
        self._quiet = threading.Event()  # the wearer is not speaking
        self._quiet.set()
        self._replies: list[tuple] = []  # came while something was shown: for right after it
        self._card: dict | None = None  # the one the wearer is in
        self._page = 0  # and where in it

    def run(self) -> None:
        """Returns after stop()."""
        self._link.start(self._from_glasses)
        threading.Thread(target=self._poll, name="poll", daemon=True).start()
        while (item := self._inbox.get()) is not None:
            when, what = item
            if isinstance(what, dict):
                self._hear_out()
                if when == self._round:
                    self._show(what)
                self._wanted.set()
            elif time.monotonic() - when < GLANCE_MAX_AGE_S:
                if what[0] == "bar":
                    self._info_bar(what[1])
                elif what[0] == "glance":
                    self._next()
                elif what[0] == "reply":
                    self._show(what[1], asked_for=True)
            elif what[0] == "reply":
                log.warning("the reply came too late to show: %s", what[1])

    def stop(self) -> None:
        self._stop.set()
        self._wanted.set()
        self._quiet.set()
        self._inbox.put(None)

    def _from_glasses(self, data: bytes) -> None:
        if words := parse(data):
            log.info("glasses: %s", " ".join(map(str, words)))
            if words[0] in OUTCOMES:
                self._outcomes[words[1]] = words
            if words[0] == "talk":
                self._words = []
                self._quiet.clear()
            elif words[0] in ("said", "hush"):
                self._quiet.set()
            if words[0] == "said":
                self._send_words(words[1])
            self._inbox.put((time.monotonic(), words))

    def hear(self, words: str) -> None:
        """What the wearer says. Until there is a microphone, it is typed in the terminal."""
        self._words.append(words)

    def _send_words(self, seq: int) -> None:
        text = " ".join(self._words).strip()
        self._words = []
        if not text:
            log.info("nothing was said")
            return
        event = {"type": "said", "text": text[:WORDS_MAX]} | self._about.get(seq, {})
        said_at = time.monotonic()

        def send() -> None:
            if card := self._report(**event):
                self._inbox.put((said_at, ("reply", card)))

        # On its own thread: the relay may be in the middle of a card
        threading.Thread(target=send, name="words", daemon=True).start()

    def _hear_out(self) -> None:
        """Wait while the wearer speaks. The glasses keep one message until then, not two."""
        self._quiet.wait(TALK_S)
        self._quiet.set()  # also if the glasses went away in the middle

    def _poll(self) -> None:
        while not self._stop.is_set():
            self._wanted.wait()
            self._stop.wait(max(0, self._away_until - time.monotonic()))
            started = self._round
            card = self._until_answered(lambda: self._api.next_card(POLL_WAIT_S), forever=True)
            if card:
                self._wanted.clear()
                self._inbox.put((started, card))

    # Glasses ---------------------------------------------------------------

    def _info_bar(self, battery: int) -> None:
        """The info bar is lit already, by a press or the half hour."""
        self._seen, self._card = [], None
        self._send_info_bar(battery)

    def _send_info_bar(self, battery: int) -> None:
        """What waits, for glasses that are lit. If this gets lost, the next light asks again."""
        if info_bar := self._until_answered(lambda: self._api.info_bar(battery)):
            self._link.send(encode_info_bar(info_bar))

    def _next(self) -> None:
        """The next page, or the next one that waits."""
        if self._card and has_more(self._card, self._page):
            self._show(self._card, (self._page + 1) % len(self._card["pages"]), asked_for=True)
        else:
            self._glance()

    def _glance(self) -> None:
        # The id is kept until the glasses have the reply. If something fails,
        # the next glance gets the same reply instead of losing it.
        self._glance_id = self._glance_id or str(uuid.uuid4())
        reply = self._until_answered(lambda: self._api.glance(self._glance_id, self._seen))
        if reply and reply["card"] is None and len(self._seen) > 1:  # round again, to all but the one that was just up
            self._seen, self._glance_id = self._seen[-1:], str(uuid.uuid4())
            reply = self._until_answered(lambda: self._api.glance(self._glance_id, self._seen))
        if reply and (reply["card"] is None or self._show(reply["card"], asked_for=True)):
            self._glance_id = None

    def _show(self, card: dict, page: int = 0, asked_for: bool = False) -> bool:
        """Show a page of a card, wait until the glasses are dark again and report what
        happened. False if the glasses did not answer.
        `asked_for`: the wearer pressed the button and expects to see it.
        The server is told only what it doesn't know: that a card lit up by itself, or that
        a question is open again."""
        card_id, question = card["id"], bool(card["options"])
        # Before it is sent: if only the receipts get lost, the wearer goes on from it all the same
        self._card, self._page = card, page
        try:
            got = self._deliver(card, page, asked_for)
            if got is None:
                log.warning("the glasses do not answer, next card in %s s", AWAY_S)
                self._away_until = time.monotonic() + AWAY_S
                if question and page:  # it was on the glasses, but not to its end
                    self._report(type="timeout", card_id=card_id)
                return False
            self._hear_out()  # it is lit only after that
            shown_at = time.monotonic()
            if question and page == 0 or not asked_for:
                battery = {"battery": got[2]} if got[0] == "got" else {}
                self._report(type="delivered", card_id=card_id, **battery)
            if not asked_for:  # it came by itself, so nobody asked for the info bar yet
                self._seen = []
                if got[0] == "got":
                    self._send_info_bar(got[2])
            if question:
                if page == 0:
                    self._seen.append(card_id)
                self._report_outcome(card_id, got[1], has_more(card, page))
            else:
                lit = max(PAGE_LIT_S if has_more(card, page) else CARD_LIT_S, len(card["pages"][page]) / READ + 1)
                self._wait_for((), None, shown_at + lit)
            return True
        finally:
            self._round += 1
            self._wanted.set()
            while self._replies:
                self._inbox.put(self._replies.pop(0))

    def _deliver(self, card: dict, page: int, asked_for: bool) -> tuple | None:
        """Returns the glasses' ("got", seq, battery), or an outcome, which
        proves the same, or None."""
        same = card["id"], encode(0, card, page)
        if self._unsure and self._unsure[0] == same:
            seq = self._unsure[1]
            if seq in self._outcomes:  # the wearer dealt with it while we thought they were away
                self._unsure = None
                return self._outcomes[seq]
        else:
            seq = None
        if seq is None or asked_for:
            seq = self._seq = self._seq % 255 + 1
            self._outcomes.pop(seq, None)
        self._about[seq] = {"card_id": card["id"], "page": page} if card["id"] else {}
        packet = encode(seq, card, page)
        for _ in range(TRIES):
            log.info("to glasses: #%d %r", seq, card["pages"][page])
            self._link.send(packet)
            words = self._wait_for(("got", "awake", *OUTCOMES), seq, time.monotonic() + RESEND_S)
            if words and words[0] != "awake":
                self._unsure = None
                return words
        self._unsure = same, seq
        return None

    def _report_outcome(self, card_id: str, seq: int, more: bool) -> None:
        """`more`: the wearer may also go on to the question's next page, and nothing is decided yet."""
        deadline = time.monotonic() + ASK_LIMIT_S
        words = self._outcomes.get(seq) or self._wait_for((*OUTCOMES, "glance") if more else OUTCOMES, seq, deadline)
        if words and words[0] == "glance":
            self._inbox.put((time.monotonic(), words))  # for run()
        elif words and words[0] == "answer":
            if card := self._report(type="answer", card_id=card_id, option=words[2]):
                self._inbox.put((self._round + 1, card))  # the glasses go dark now, so it lights up by itself
        else:
            self._report(type=words[0] if words else "timeout", card_id=card_id)

    def _wait_for(self, names: tuple, seq: int | None, deadline: float) -> tuple | None:
        """The next of these words about this seq, or None once time is up or
        the glasses turn out to be dark already (a press)."""
        while (left := deadline - time.monotonic()) > 0:
            try:
                item = self._inbox.get(timeout=left)
            except queue.Empty:
                return None
            if item is None:
                self._inbox.put(None)  # for run()
                return None
            _, words = item
            if isinstance(words, dict):
                continue  # a card for later: it will be fetched again
            if words[0] == "reply":
                self._replies.append(item)
                continue
            if words[0] in names and words[1:2] in ((), (seq,)):
                return words
            if words[0] in ("bar", "glance", "talk") and "got" not in names:
                self._inbox.put(item)  # for run(); before "got", our message is the reply
                return None
        return None

    # Server ----------------------------------------------------------------

    def _report(self, **event) -> dict | None:
        """Returns the card the server wants to show for it, if any."""
        event["event_id"] = str(uuid.uuid4())
        reply = self._until_answered(lambda: self._api.event(event), forever=True)
        return reply and reply.get("card")

    def _until_answered(self, call, forever: bool = False):
        """Make a call again and again until the server is reachable. None if
        it refuses, if we stop, or, unless `forever`, after GLANCE_MAX_AGE_S."""
        started, pause = time.monotonic(), RETRY_S
        while not self._stop.is_set():
            try:
                return call()
            except Refused as error:
                log.error("server refused: %s", error)
                return None
            except Unavailable as error:
                log.warning("server unavailable: %s", error)
                if not forever and time.monotonic() - started > GLANCE_MAX_AGE_S:
                    return None
                self._stop.wait(pause)
                pause = min(pause * 2, RETRY_MAX_S)
        return None
