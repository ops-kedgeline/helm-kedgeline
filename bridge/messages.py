"""The bytes exchanged with the glasses."""

CARD, ASK, INFO_BAR, PAGE, EVENT = 0x0A, 0x0B, 0x0C, 0x0D, 0x20
INFO_BAR_FLAGS = {"time": 1, "talk": 2, "battery": 4, "waiting": 8, "hours24": 16, "chime": 32}
INPUTS = ("press", "hold", "double_press", "tap", "double_tap", "triple_tap")  # both as in shared/contract.ts
MOVES = ("none", "next", "speak", "back")
SEPARATOR = b"\x1f"
ARGUMENTS = {"awake": 0, "bar": 1, "glance": 0, "got": 2, "answer": 2, "later": 1, "timeout": 1, "talk": 1, "said": 1, "hush": 1}


def encode(seq: int, card: dict) -> bytes:
    """A card, or a page of ready lines, as one packet. The server already fits text to the screen; the cuts
    here only make sure that nothing can go over the 200 bytes of a packet."""
    if card["kind"] == "ask":
        parts = [_ascii(card["text"], 120), *(_ascii(o, 11) for o in card["options"][:3])]
        payload = bytes([seq, 1 if card["confirm"] else 0]) + SEPARATOR.join(parts)
        return _packet(ASK, payload)
    return _packet(PAGE if card["kind"] == "page" else CARD, bytes([seq]) + _ascii(card["text"], 190))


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
