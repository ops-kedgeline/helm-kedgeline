"""Brilliant's own libraries work here: upload an app, send text, get a photo back."""
import asyncio
import io

from brilliant_msg import RxPhoto, TxCaptureSettings, TxPlainText
from halo_emulator import EmulatorBrilliantMsg, HaloEmulator
from PIL import Image

APP = """
local data = require('data.min')
local camera = require('camera.min')
local plain_text = require('plain_text.min')
frame.display.power_save(false)
print(0)
while true do
    for _, item in ipairs(data.process_raw_items()) do
        if item[1] == 0x0a then
            local t = plain_text.parse_plain_text(item[2])
            frame.display.text(t.string, 60, 120, 0xFFFFFF)
        elseif item[1] == 0x0d then
            frame.camera.power_save(false) -- asleep after every start
            camera.capture_and_send(camera.parse_capture_settings(item[2]))
            frame.camera.power_save(true)
        end
    end
    frame.sleep(0.05)
end
"""


def test_sdk_text_and_photo_round_trip(tmp_path):
    app = tmp_path / "sdk_app.lua"
    app.write_text(APP)

    async def run():
        emu = HaloEmulator(print_handler=None)
        frame = EmulatorBrilliantMsg(emu)
        await frame.connect()
        try:
            await frame.upload_stdlua_libs(["data", "camera", "plain_text"])
            await frame.upload_frame_app(str(app), "sdk_app.lua")
            await frame.start_frame_app("sdk_app", await_print=True)
            before = emu.get_framebuffer().tobytes()
            await frame.send_message(0x0A, TxPlainText("Hi").pack())
            await asyncio.sleep(0.4)
            assert emu.get_framebuffer().tobytes() != before

            photo = RxPhoto(upright=False)
            photos = await photo.attach(frame)
            await frame.send_message(0x0D, TxCaptureSettings(resolution=640).pack())
            return await asyncio.wait_for(photos.get(), 10)
        finally:
            await frame.stop_frame_app()
            await frame.disconnect()

    jpeg = asyncio.run(run())
    assert Image.open(io.BytesIO(jpeg)).size == (640, 480)
