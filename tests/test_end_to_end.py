"""The real server, the real agent tools, the real bridge and the real glasses
script in the emulator. Nothing here is a stand-in, and no wait is shortened."""
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import wait_for
from stack import Bridge, Server, call, tool


@pytest.fixture
def server(tmp_path):
    with Server(tmp_path) as running:
        yield running.url


@pytest.fixture
def halo(server):
    """The glasses in the emulator, connected to the server through the bridge."""
    with Bridge(server) as bridge:
        yield bridge.emulator


def dark(emu):
    return emu._display.power_save()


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
    assert wait_for(lambda: dark(halo))


def test_a_webhook_waits_in_the_dark_until_the_button_is_pressed(server, halo):
    hook = call(f"{server}/v1/hooks", {"name": "github", "template": "{{repo.name}} {{action}}"})
    sent = call(server + hook["path"], {"repo": {"name": "halo"}, "action": "merged"}, token=None)
    assert sent["status"] == "held"
    time.sleep(1)
    assert dark(halo)
    halo.inject_button_single()  # the watch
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
        ask = call(f"{server}/v1/cards?kind=ask")["cards"][0]
        call(f"{server}/v1/cards/{ask['id']}/answer", {"option": 0})
        answer = asked.result(15)
    assert (answer["id"], answer["answer"]) == (ask["id"], "Yes")
    halo.inject_button_long()  # too late: the first answer stands
    time.sleep(1.5)
    assert call(f"{server}/v1/cards/{ask['id']}")["answered_via"] == "web"
