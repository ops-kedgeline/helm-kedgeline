"""The real server, the real agent tools, the real bridge and the real glasses
script in the emulator. Nothing here is a stand-in, and no wait is shortened."""
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import wait_for
from stack import Bridge, Server, Wearer, call, switch_on, tool


@pytest.fixture
def server(tmp_path):
    with Server(tmp_path) as running:
        yield running.url


@pytest.fixture
def bridge(server):
    """The glasses in the emulator, connected to the server through the bridge."""
    bridge = Bridge(server)
    bridge.wearer = Wearer(bridge.emulator, answers=False)
    with bridge:
        yield bridge


@pytest.fixture
def halo(bridge):
    return bridge.emulator


def dark(emu):
    return emu._display.power_save()


def goes_dark(emu):
    """Ten seconds after the last press."""
    return wait_for(lambda: dark(emu), 13)


def test_an_agent_asks_and_a_long_press_answers(server, halo):
    with ThreadPoolExecutor() as pool:
        asked = pool.submit(tool, server, "ask_user", question="Ship build 42?", options=["Yes", "No"], confirm=True)
        assert wait_for(lambda: not dark(halo))
        time.sleep(0.5)
        halo.inject_button_single()  # Yes -> No
        time.sleep(1.5)  # a hold must begin after the screen was lit
        assert not asked.done()  # looking never answers
        halo.inject_button_long()  # choose No
        time.sleep(1.5)
        assert not asked.done()  # nor does choosing, until it is confirmed
        halo.inject_button_long()  # Send? -> yes
        answer = asked.result(15)
    assert (answer["answer"], answer["answer_index"]) == ("No", 1)
    card = call(f"{server}/v1/cards/{answer['id']}")
    assert (card["status"], card["answer"], card["answered_via"]) == ("answered", 1, "glasses")
    assert goes_dark(halo)


def test_a_webhook_waits_in_the_dark_until_the_button_is_pressed(server, halo):
    hook = call(f"{server}/v1/hooks", {"name": "github", "template": "{{repo.name}} {{action}}"})
    sent = call(server + hook["path"], {"repo": {"name": "halo"}, "action": "merged"}, token=None)
    assert sent["status"] == "held"
    time.sleep(1)
    assert dark(halo)
    halo.inject_button_single()  # the info bar
    assert wait_for(lambda: not dark(halo))
    time.sleep(1.5)
    assert call(f"{server}/v1/cards/{sent['id']}")["status"] == "held"  # counted, not shown
    halo.inject_button_single()  # what waits
    assert wait_for(lambda: call(f"{server}/v1/cards/{sent['id']}")["status"] == "delivered")
    status = call(f"{server}/v1/status")
    assert status["counts"]["held"] == 0
    assert wait_for(lambda: call(f"{server}/v1/status")["device"]["battery"] == 85)


def test_an_answer_on_the_web_reaches_the_agent(server, halo):
    with ThreadPoolExecutor() as pool:
        asked = pool.submit(tool, server, "ask_user", question="Lunch at 1?", options=["Yes", "No"])
        assert wait_for(lambda: not dark(halo))
        ask = call(f"{server}/v1/cards?questions=true")["cards"][0]
        call(f"{server}/v1/cards/{ask['id']}/answer", {"option": 0})
        answer = asked.result(15)
    assert (answer["id"], answer["answer"]) == (ask["id"], "Yes")
    halo.inject_button_long()  # too late: the first answer stands
    time.sleep(1.5)
    assert call(f"{server}/v1/cards/{ask['id']}")["answered_via"] == "web"


def say(bridge, words):
    """Hold, speak and press. The button takes 0.4 s to report a press, so none comes sooner after a light."""
    time.sleep(1.5)
    bridge.emulator.inject_button_long()
    assert wait_for(lambda: bridge.wearer.lines[-1:] == ["press = send"])
    time.sleep(0.6)
    bridge.hear(words)
    bridge.emulator.inject_button_single()


def shows(bridge, *lines):
    """Without the spaces that fill the lines up."""
    return wait_for(lambda: [line.rstrip() for line in bridge.wearer.lines[-len(lines):]] == list(lines))


def test_say_todo_scroll_and_reply_to_a_page(server, bridge):
    switch_on(server, "todo")
    halo = bridge.emulator
    texts = ["Ask the harbour master about our berth", "Buy rope for the anchor and a new lantern", "Mend the sail before the storm comes in",
             "Paint the name on the bow again"]
    todos = call(f"{server}/v1/todos", {"add": texts})["todos"]
    first = ["- Ask the harbour", "  master about our", "  berth", "- Buy rope for the", "  anchor and a new", "  lantern",
             "- Mend the sail", "  before the storm", "  comes in", "1/2"]
    second = ["- Paint the name on", "  the bow again", "2/2"]
    halo.inject_button_single()
    say(bridge, "Todo.")
    for page in first, second, first:
        assert shows(bridge, *page), bridge.wearer.lines
        time.sleep(0.6)
        halo.inject_button_single()
    assert shows(bridge, *second)
    time.sleep(1.5)
    halo.inject_button_long()
    assert shows(bridge, "press = send")
    time.sleep(0.6)
    halo.inject_button_double()  # never mind
    assert shows(bridge, *second), "back to the page"
    say(bridge, "This one is done")
    message = call(f"{server}/v1/responses/next?source=agent&wait=5")["response"]
    assert (message["text"], message["card"]["module"]) == ("This one is done", "todo")
    assert message["context"] == {"todos": [{"id": t["id"], "text": t["text"]} for t in todos], "on": [todos[3]["id"]]}
    assert goes_dark(halo)
    entries = call(f"{server}/v1/log")["entries"]
    assert [e["note"] for e in entries if e["what"] in ("command", "said")] == ["This one is done", "Todo."]


def test_the_wake_word_reaches_the_agents_and_other_words_get_a_hint(server, bridge):
    bridge.emulator.inject_button_single()
    say(bridge, "helm, is the build done?")
    message = call(f"{server}/v1/responses/next?source=agent&wait=5")["response"]
    assert (message["text"], message["card"], message["context"]) == ("is the build done?", None, None)
    assert goes_dark(bridge.emulator)
    bridge.emulator.inject_button_single()
    say(bridge, "is the build done?")
    assert wait_for(lambda: "helm" in " ".join(bridge.wearer.lines)), bridge.wearer.lines
    assert call(f"{server}/v1/responses/next?source=agent")["response"] is None
    assert goes_dark(bridge.emulator)
    assert call(f"{server}/v1/log")["entries"][0]["what"] == "unheard"


def test_an_empty_list_and_a_list_that_is_off(server, bridge):
    bridge.emulator.inject_button_single()
    say(bridge, "todo")
    assert shows(bridge, "To-dos are off")
    assert goes_dark(bridge.emulator)
    switch_on(server, "todo")
    bridge.emulator.inject_button_single()
    say(bridge, "to do")
    assert shows(bridge, "Nothing to do")
    say(bridge, "Add rope")
    assert call(f"{server}/v1/responses/next?source=agent&wait=5")["response"]["context"] == {"todos": [], "on": []}


def test_controls_chosen_on_the_website_work_on_the_frame(server, bridge):
    halo, url = bridge.emulator, f"{server}/v1/info-bar"
    chosen = {"press": "next", "hold": "back", "double_press": "speak", "tap": "next", "double_tap": "speak", "triple_tap": "back"}
    # No light by itself at the full and half hour: the clock is the real one, and this looks at a dark screen
    call(url, call(url) | {"controls": chosen, "chime": False}, method="PUT")
    halo.inject_button_single()  # the glasses take the choice over with the bar
    assert wait_for(lambda: not dark(halo)) and goes_dark(halo)
    halo.inject_imu_tap("single")
    time.sleep(1)
    assert dark(halo), "taps are switched off"
    switch_on(server, "taps")
    halo.inject_button_single()
    assert wait_for(lambda: not dark(halo)) and goes_dark(halo)
    time.sleep(1)
    halo.inject_imu_tap("single")  # the emulator loses the event that wakes it
    time.sleep(0.05)
    halo.inject_imu_tap("single")
    assert wait_for(lambda: not dark(halo))
    time.sleep(1.5)
    halo.inject_imu_tap("triple")
    assert wait_for(lambda: dark(halo), 1), "well before the bar goes out by itself"


def test_an_agent_gets_the_answer_with_its_own_context(server, bridge):
    """Without waiting for it, as a connector would."""
    asked = {"text": "Tea is ready", "options": ["OK", "Again"], "source": "kettle", "context": {"minutes": 5}}
    call(f"{server}/v1/cards", asked)
    assert shows(bridge, "Tea is ready", "> OK", "  Again")
    time.sleep(1.5)
    bridge.emulator.inject_button_single()
    assert shows(bridge, "  OK", "> Again")
    bridge.emulator.inject_button_long()
    response = call(f"{server}/v1/responses/next?source=kettle&wait=5")["response"]
    assert (response["option"], response["text"], response["context"]) == ("Again", None, {"minutes": 5})
    assert response["card"]["text"] == "Tea is ready"


def test_a_long_question_is_read_to_its_end_and_answered(server, bridge):
    text = ("Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. It can be undone for a day, and nobody is "
            "signed in right now. The last one took 3 tries, because the database was busy. Ship it now all the same?")
    asked = call(f"{server}/v1/cards", {"text": text, "options": ["Ship it", "Wait", "Ask later"], "source": "builds"})
    assert shows(bridge, "1/2"), bridge.wearer.lines
    time.sleep(1.5)
    bridge.emulator.inject_button_single()
    assert shows(bridge, "the same?", "> Ship it", "  Wait", "  Ask later"), bridge.wearer.lines
    time.sleep(1.5)
    bridge.emulator.inject_button_long()
    response = call(f"{server}/v1/responses/next?source=builds&wait=8")["response"]
    assert (response["option"], response["card"]["id"]) == ("Ship it", asked["id"])
    log = [e["what"] for e in call(f"{server}/v1/log")["entries"]]
    assert log.count("shown") == 1 and "timeout" not in log


def test_a_long_card_goes_on_with_the_next_press(server, bridge):
    text = ("The storm comes in from the west tonight. Take the sails down before eight, double the mooring lines, and tie up every loose rope on deck. "
            "High water is at twenty to twelve, so the last boat goes ashore at eleven. The cook keeps the soup warm until then.")
    call(f"{server}/v1/cards", {"text": text, "source": "weather", "urgency": "high"})
    assert shows(bridge, "at twenty to twelve, so", "the last boat goes", "1/2"), bridge.wearer.lines
    time.sleep(1.5)
    bridge.emulator.inject_button_single()
    assert shows(bridge, "ashore at eleven.", "The cook keeps the soup", "warm until then.", "2/2"), bridge.wearer.lines
