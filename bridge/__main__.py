"""python -m bridge [--headless]

Runs the glasses in Brilliant's emulator and connects them to the server.
Keys in the window: Space = click, D = double click, L = long press.
To speak after a long press, type here and press Enter, then click in the window.
On the info bar, begin with "helm" to reach the agents, or type "todo" for the list.
"""
import argparse
import logging
import os
import sys
import threading

from .api import Api
from .link import EmulatorLink
from .relay import Relay


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m bridge", description=__doc__.split("\n\n")[1])
    parser.add_argument("--headless", action="store_true", help="no window")
    headless = parser.parse_args().headless
    url = os.environ.get("HELM_API_URL", "http://localhost:8787")
    token = os.environ.get("HELM_DEVICE_TOKEN")
    if not token:
        sys.exit("Set HELM_DEVICE_TOKEN to the server's DEVICE_TOKEN.")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")

    link = EmulatorLink()
    relay = Relay(Api(url, token), link)
    stop = threading.Event()

    def work() -> None:
        try:
            relay.run()
        finally:
            stop.set()  # also after a crash: never leave a window that does nothing

    # The window needs the main thread, and Ctrl+C only reaches the main thread
    worker = threading.Thread(target=work, name="relay", daemon=True)
    worker.start()
    threading.Thread(target=lambda: [relay.hear(line.strip()) for line in sys.stdin], name="voice", daemon=True).start()
    logging.getLogger("bridge").info("connected to the emulator, server is %s", url)
    try:
        if headless:
            while not stop.wait(0.5):
                pass
        else:
            link.run_window(stop)
    except KeyboardInterrupt:
        pass
    relay.stop()
    worker.join(3)
    link.close()


if __name__ == "__main__":
    main()
