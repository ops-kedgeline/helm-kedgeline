"""The bytes exchanged with the glasses."""

CARD, INFO_BAR, EVENT = 0x0A, 0x0C, 0x20
CONFIRM, MORE, KEEP, QUESTION = 1, 2, 4, 8  # flags of a card
INFO_BAR_FLAGS = {"time": 1, "talk": 2, "battery": 4, "waiting": 8, "hours24": 16, "chime": 32}
INPUTS = ("press", "hold", "double_press", "tap", "double_tap", "triple_tap")  # both as in shared/contract.ts
MOVES = ("none", "next", "speak", "back")
NEW_LINE, BESIDE = b"\x1f", b"\x1e"  # before an option: on a line of its own, or next to the one before
OPTION_MAX = 18  # as in shared/contract.ts
PACKET_MAX = 240  # bytes. A full page needs 238, and this still goes out as one radio packet
ARGUMENTS = {"awake": 0, "bar": 1, "glance": 0, "got": 2, "answer": 2, "later": 1, "timeout": 1, "talk": 1, "said": 1, "hush": 1}


def encode(seq: int, card: dict, page: int = 0) -> bytes:
    """One page of a ScreenCard as one packet. The server already fits text to the screen; the cuts
    here only make sure that nothing can go over PACKET_MAX."""
    question = bool(card["options"])
    signs = [sign for count in card["rows"] for sign in [NEW_LINE, *[BESIDE] * (count - 1)]]
    options = b"".join(sign + _ascii(option, OPTION_MAX) for sign, option in zip(signs, card["options"]))
    if has_more(card, page):  # they come with the last page
        options = b""
    text = _ascii(card["pages"][page], PACKET_MAX - 5 - len(options))
    flags = CONFIRM * card["confirm"] + MORE * has_more(card, page) + QUESTION * question
    if card["id"] and page == 0 and not question and not card["loops"]:
        flags += KEEP
    return _packet(CARD, bytes([seq, flags]) + text + options)


def has_more(card: dict, page: int) -> bool:
    """Next stays in this card."""
    return card["loops"] or page + 1 < len(card["pages"])


def encode_info_bar(info_bar: dict) -> bytes:
    """What the glasses need for their info bar, and what each press and tap does: one digit each."""
    settings = info_bar["show"] | {"talk": info_bar["talk"]}
    flags = sum(bit for name, bit in INFO_BAR_FLAGS.items() if settings[name])
    numbers = (info_bar["utc"], info_bar["offset_min"], info_bar["questions"], info_bar["cards"])
    moves = "".join(str(MOVES.index(info_bar["controls"][name])) for name in INPUTS)
    return _packet(INFO_BAR, bytes([flags]) + " ".join(map(str, (*numbers, moves))).encode())


def _ascii(text: str, limit: int) -> bytes:
    return text[:limit].encode("ascii", "replace")


def _packet(code: int, payload: bytes) -> bytes:
    return bytes([code]) + len(payload).to_bytes(2, "big") + payload


def parse(data: bytes) -> tuple | None:
    """b" got 7 85" -> ("got", 7, 85). None for anything that is not ours, such
    as the script's print() output."""
    if data[:1] != bytes([EVENT]):
        return None
    try:
        name, *numbers = data[1:].decode("ascii").split()
        numbers = [int(n) for n in numbers]
    except ValueError:
        return None
    return (name, *numbers) if ARGUMENTS.get(name) == len(numbers) else None
