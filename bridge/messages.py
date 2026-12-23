"""The bytes exchanged with the glasses. See "Messages between bridge and glasses"
in docs/contract.md."""

CARD, ASK, EVENT = 0x0A, 0x0B, 0x20
SEPARATOR = b"\x1f"
ARGUMENTS = {"awake": 0, "glance": 0, "got": 2, "answer": 2, "later": 1, "timeout": 1}


def encode(seq: int, card: dict) -> bytes:
    """A card as one packet. The server already fits text to the screen; the cuts
    here only make sure that nothing can go over the 200 bytes of a packet."""
    if card["kind"] == "ask":
        parts = [_ascii(card["text"], 120), *(_ascii(o, 11) for o in card["options"][:3])]
        payload = bytes([seq, 1 if card["confirm"] else 0]) + SEPARATOR.join(parts)
        return _packet(ASK, payload)
    return _packet(CARD, bytes([seq]) + _ascii(card["text"], 190))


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
