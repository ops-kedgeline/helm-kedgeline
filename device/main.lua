-- Glasses side of the relay, built to use as little charge as possible.
-- Needs no SDK libraries, so it can live on Halo as main.lua and run at power-on.
-- Messages and behaviour: docs/contract.md. Why it is built this way: docs/battery-rules.md
--
-- Rest state: display off, script parked in frame.standby(), Bluetooth still up.
-- A card or an ask lights a few green pixels for some seconds, then it is dark again.
--
-- Only Bluetooth data, the button, motion and the mic wake Halo. The packet
-- that wakes it may be lost, and so may the button press (it always is in the
-- emulator, never on the glasses), so both cases are handled.

local CARD_S = 4        -- how long a card stays lit
local ASK_S = 8         -- how long an ask waits for a press
local GLANCE_S = 3      -- how long to wait in the dark for the reply to a glance
local CHECK_S = 0       -- timed wake for iPhone notifications; 0 = off
local HOLD_S = 1        -- a long press takes at least this long
local WAKE_S = 1        -- the press that woke Halo is reported this soon after its release
local BRIGHTNESS = 25   -- percent; Halo's default is 50. Tune on real glasses
local INTERVAL_MS = 120 -- slower Bluetooth check-ins while idle; the phone decides
local GREEN = 0x00FF00  -- one lit colour channel instead of white's three
local COLS, LINE_H, CARD_LINES, ASK_LINES = 13, 22, 4, 3

local CARD, ASK, EVENT = 0x0a, 0x0b, 0x20 -- message codes

local pending, last_seq = nil, nil -- message to show next, newest seq seen
local last                         -- text of the last info card
local heard = false                -- a message arrived since the last standby
local press                        -- the press that a lit screen is waiting for
local lit_at                       -- tick at which the screen was lit; nil = dark
local glance = false               -- pressed while dark: ask for news
local woke_at                      -- tick of a button wake whose press is still to come
local early = false                -- that press came before we knew what woke us
local uids, notice = {}, nil       -- iPhone notifications to fetch, text of one to show

local ticks = 0 -- tenths of a second spent waiting; a clock that nobody can set
local function nap()
    frame.sleep(0.1)
    ticks = ticks + 1
end

local function send(words)
    if frame.bluetooth.is_connected() then
        pcall(frame.bluetooth.send, string.char(EVENT) .. words)
    end
end

-- Text -------------------------------------------------------------------

-- Same result as fit() in shared/contract.ts
local function fit(text, max)
    local lines = {}
    for paragraph in text:gmatch('[^\n]+') do
        local line = ''
        for word in paragraph:gmatch('[^ ]+') do
            if line == '' then line = word
            elseif #line + 1 + #word <= COLS then line = line .. ' ' .. word
            else lines[#lines + 1], line = line, word end
            while #line > COLS do -- a word wider than the screen is cut
                lines[#lines + 1], line = line:sub(1, COLS), line:sub(COLS + 1)
            end
        end
        if line ~= '' then lines[#lines + 1] = line end
    end
    if #lines <= max then return lines end
    lines[max] = lines[max]:sub(1, COLS - 2) .. '..'
    return table.move(lines, 1, max, 1, {})
end

-- Screen -----------------------------------------------------------------

-- Draws lines from number `first` on, centred, over whatever was there
local function draw(lines, first)
    local top = 128 - #lines * LINE_H // 2
    for i = first, #lines do
        local y = top + (i - 1) * LINE_H
        frame.display.rect(1, y, 256, LINE_H, 0, true)
        frame.display.text(lines[i], 128 - #lines[i] * 8, y, GREEN)
    end
end

local function light(lines)
    frame.display.power_save(false)
    -- The setting is saved to flash, so only write it when it differs
    if frame.display.brightness() ~= BRIGHTNESS then
        frame.display.brightness(BRIGHTNESS)
    end
    frame.display.clear(0)
    frame.display.set_font(0, 16, 1)
    draw(lines, 1)
    lit_at, glance = ticks, false
end

local function dark()
    lit_at = nil
    frame.display.clear(0)
    frame.display.power_save(true)
end

-- Returns 'single', 'double' or 'long', or nil if time ran out or a new message came
local function wait_press(seconds)
    press = nil
    for _ = 1, seconds * 10 do
        if press or pending then break end
        nap()
    end
    return press
end

local function show_card(text)
    local lines = fit(text, CARD_LINES)
    if #lines == 0 then return end
    last = text
    light(lines)
    wait_press(CARD_S)
    dark()
end

local function show_ask(ask)
    local lines = fit(ask.text, ASK_LINES)
    local row, choice, key = #lines + 1, 1, nil
    lines[row] = '> ' .. ask.options[choice]
    light(lines)
    while true do
        key = wait_press(ASK_S)
        if key ~= 'single' then break end
        choice = choice % #ask.options + 1
        lines[row] = '> ' .. ask.options[choice]
        draw(lines, row)
    end
    if key == 'long' and ask.confirm then
        light({ 'Send?', ask.options[choice], 'hold = yes' })
        if wait_press(ASK_S) ~= 'long' then key = 'double' end
    end
    dark()
    if key == 'long' then send(('answer %d %d'):format(ask.seq, choice - 1))
    elseif key == 'double' then send('later ' .. ask.seq)
    else send('timeout ' .. ask.seq) end
end

local function ask_for_news()
    if frame.bluetooth.is_connected() then
        send('glance')
        for _ = 1, GLANCE_S * 10 do
            if pending then break end
            nap()
        end
    end
    glance = false
    if not pending and last then show_card(last) end
end

-- Callbacks only take notes; the loop at the end does the work. They run
-- between Lua instructions, so never in the middle of a frame.sleep(). -------

frame.bluetooth.receive_callback(function(data)
    local code, size = data:byte(1), #data - 3
    if size < 1 or data:byte(2) * 256 + data:byte(3) ~= size then return end
    local message = { seq = data:byte(4) }
    if code == CARD then
        message.text = data:sub(5)
    elseif code == ASK and size > 1 then
        message.confirm = data:byte(5) & 1 == 1
        message.options = {}
        for part in data:sub(6):gmatch('[^\x1f]+') do
            if message.text then table.insert(message.options, part)
            else message.text = part end
        end
        if #message.options == 0 then return end
    else
        return
    end
    heard = true
    send(('got %d %d'):format(message.seq, frame.battery_level() // 1))
    if message.seq ~= last_seq then
        last_seq, pending = message.seq, message
    end
end)

local function on_press(kind)
    local held = kind == 'long' and HOLD_S * 10 or 0
    -- The press that woke Halo already asked for news: it is not an answer
    local waking = woke_at and ticks - woke_at <= WAKE_S * 10 + held
    woke_at = nil
    if waking then return end
    if not lit_at then
        early = true
        if kind == 'single' then glance = true end
    elseif ticks - lit_at >= held then -- else the hold began before the screen was lit
        press = press or kind
    end
end
for _, kind in ipairs({ 'single', 'double', 'long' }) do
    frame.button[kind](function() on_press(kind) end)
end

-- iPhone notifications ---------------------------------------------------
-- They do not wake Halo, so it looks for them every CHECK_S seconds.

if CHECK_S > 0 then -- registering is what subscribes, and that costs radio time
    frame.ancs.notification_callback(function(e)
        if e.event == 'added' and not e.pre_existing then uids[#uids + 1] = e.uid end
    end)
    frame.ancs.attributes_callback(function(r)
        if r.error then return end
        local text = (r.title or '') .. ' ' .. (r.message or '')
        notice = text:gsub('[\xc0-\xff][\x80-\xbf]*', '?'):gsub('[^\x20-\x7e\n]', ' ')
    end)
end

local function fetch_notification()
    local ok, why = frame.ancs.get_notification_attributes(uids[1], { title = 32, message = 64 })
    if ok or why ~= 'busy' then table.remove(uids, 1) end
    for _ = 1, 10 do -- the reply comes back within a second or not at all
        if notice then return end
        nap()
    end
end

-- Rest -------------------------------------------------------------------

local slowed = false
local function slow_the_link()
    if not frame.bluetooth.is_connected() then slowed = false
    elseif not slowed then
        slowed = pcall(frame.bluetooth.connection_interval, INTERVAL_MS)
    end
end

local function rest()
    slow_the_link()
    heard, early = false, false
    -- Checked again right before sleeping: a callback may have run meanwhile
    if pending or glance or uids[1] then return end
    frame.standby(CHECK_S)
    local source = frame.wakeup_source()
    if source == 'button' then
        glance = true
        if not early then woke_at = ticks end
    elseif source == 'ble' and not heard then
        send('awake')
        for _ = 1, 10 do
            if heard then break end
            nap()
        end
    end
    -- 'imu' (any head movement) and 'timeout' go straight back to standby
end

dark()
print('ready')

while true do
    if pending then
        local message = pending
        pending = nil
        if message.options then show_ask(message) else show_card(message.text) end
    elseif glance then
        ask_for_news()
    elseif notice then
        local text = notice
        notice = nil
        show_card(text)
    elseif uids[1] then
        fetch_notification()
    else
        rest()
    end
end
