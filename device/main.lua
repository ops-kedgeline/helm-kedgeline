-- Glasses side of the relay, built to use as little charge as possible.
-- Needs no SDK libraries, so it can live on Halo as main.lua and run at power-on.
--
-- Rest state: display off, script parked in frame.standby(), Bluetooth still up.
-- A card or an ask lights a few green pixels for some seconds, then it is dark again.
-- A press in the dark lights the bar across the top. Each further press goes past what is
-- on the screen, to the next one that waits, or scrolls the to-do list. Holding it on the bar
-- listens for a command, and on a card or the list it replies. A double press goes back, or out.
-- The phone turns the voice into words, and the server decides what they mean.
-- At every full and half hour the time lights up by itself, from the glasses' own clock.
--
-- Only Bluetooth data, the button, a tap on the frame and the mic wake Halo. The packet
-- that wakes it may be lost, and so may the button press (it always is in the
-- emulator, never on the glasses), so both cases are handled.

local CARD_S = 4        -- how long a card stays lit
local ASK_S = 8         -- how long an ask or a page of the to-do list waits for a press
local WATCH_S = 4       -- how long the bar stays lit by itself
local CHIME_S = 10      -- how long the time stays lit at a full or half hour
local TALK_S = 30       -- how long the wearer can speak
local GLANCE_S = 3      -- how long to wait for the reply to a glance, or to what the wearer said
local CHECK_S = 0       -- timed wake for iPhone notifications; 0 = off
local HOLD_S = 1        -- a long press takes at least this long
local WAKE_S = 1        -- the press that woke Halo is reported this soon after its release
local BRIGHTNESS = 25   -- percent; Halo's default is 50. Tune on real glasses
local INTERVAL_MS = 120 -- slower Bluetooth check-ins while idle; the phone decides
local GREEN = 0x00FF00  -- one lit colour channel instead of white's three
local INK = 9           -- the same for pictures: 1 bit a dot, in palette colour 9 + 1
local COLS, LINE_H, CARD_LINES, ASK_LINES = 20, 16, 4, 3
-- The bar follows the round edge: the time at the very top, then the battery, questions and
-- cards. From the middle, and from the top. Cards never reach up to where it ends
local ARC, BAR_END = { { 0, 18 }, { -54, 42 }, { 0, 34 }, { 54, 42 } }, 52
-- Pictograms, one character each in a line. The same dots as ICONS in shared/contract.ts
local FULL, QUESTION, HELD, NOTHING, NO_PHONE = '\x01', '\x07', '\x08', '\x0b', '\x0c'
local MIC = '\x7f' -- among the letters of cards
local ICONS = {
    [FULL] = '\x18\x3C\x24\x24\x3C\x3C\x3C',
    [QUESTION] = '\x7C\x82\xBA\x82\x7C\x30\x20', [HELD] = '\xFE\xC6\xAA\x92\x82\x82\xFE',
    [NOTHING] = '\x00\x01\x02\x84\x48\x30\x00', [NO_PHONE] = '\xF0\x95\x92\x95\x90\x90\xF0',
}

-- The letters of cards, as in shared/text13.json: the built-in ones are either too small or too large.
-- From space on, 13 rows of 8 dots each
local FONT = ('0000000000000000000000000000181818181818180018180000006C6C6C6C000000000000000000006C6CFEFE6CFEFE6C6C0000' ..
    '00107CD6D0F07C1E16D67C100000E6A6EC181830306ECACE00000000000078CCCC78CECC7E000000181818180000000000000000' ..
    '000C1830306060603030180C0000603018180C0C0C18183060000000001010FE38386C4400000000000018187E7E181800000000' ..
    '000000000000003C1C1C1830000000000000007E0000000000000000000000000000183C180000000206060C183060C0C0800000' ..
    '00386CC6C6C6C6C6C66C380000001838781818181818187E0000007CC6C6060C183060C0FE000000FE060C183C060606C67C0000' ..
    '000C1C3C6CCCCCFE0C0C0C000000FEC0C0FCE6060606C67C0000003C60C0C0FCE6C6C6E67C000000FE06060C1818303030300000' ..
    '007CC6C6C67CC6C6C6C67C0000007CCEC6C6CE7E06060C780000000000183C180000183C180000000000183C18003C1C1C183000' ..
    '0000060C18306030180C06000000000000007E00007E0000000000006030180C060C1830600000007CC6C6060C18180018180000' ..
    '00007CFECEDED2D2DEE07E000000387CC6C6C6FEC6C6C6C6000000FC6666667C66666666FC0000007CE6C6C0C0C0C0C6E67C0000' ..
    '00FC6666666666666666FC000000FEC0C0C0F8C0C0C0C0FE000000FEC0C0C0F8C0C0C0C0C00000007CC6C6C0C0C0CEC6C67C0000' ..
    '00C6C6C6C6FEC6C6C6C6C60000003C18181818181818183C0000000E060606060606C6C67C000000C6C6CCD8F0F0D8CCC6C60000' ..
    '00C0C0C0C0C0C0C0C0C2FE000000C6C6EEFED6C6C6C6C6C6000000C6C6E6E6F6DECECEC6C60000007CC6C6C6C6C6C6C6C67C0000' ..
    '00FCC6C6C6C6FCC0C0C0C00000007CC6C6C6C6C6C6C6DE7C060000FCC6C6C6FCF8CCCCC6C60000007CC6C6C07C0606C6C67C0000' ..
    '007E181818181818181818000000C6C6C6C6C6C6C6C6C67C000000C6C6C6C6446C6C383810000000C6C6C6C6C6C6D6D6FE6C0000' ..
    '00C6C66C6C38386C6CC6C60000006666663C3C1818181818000000FE06060C183060C0C0FE0000007C6060606060606060607C00' ..
    '0080C0C06030180C0606020000007C0C0C0C0C0C0C0C0C0C7C000010386CC600000000000000000000000000000000000000FE00' ..
    '0030180C000000000000000000000000007C067EC6C6CE76000000C0C0C0DCE6C6C6C6E6DC0000000000007CE6C0C0C0E67C0000' ..
    '0006060676CEC6C6C6CE760000000000007CC6C6FEC0C67C0000003C66606060FC606060600000000000007ECCCCCC78F07CC67C' ..
    '00C0C0C0DCE6C6C6C6C6C60000000018180038181818183C000000000606000E06060606C6C67C00C0C0C0CCD8F0F0D8CCC60000' ..
    '003818181818181818183C0000000000006CFED6D6C6C6C6000000000000DCE6C6C6C6C6C60000000000007CC6C6C6C6C67C0000' ..
    '00000000DCE6C6C6C6E6DCC0C00000000076CEC6C6C6CE76060600000000DCE6C0C0C0C0C00000000000007CC660380CC67C0000' ..
    '0060606060FC606060663C000000000000C6C6C6C6C6CE76000000000000C6C6C6C66C6C38000000000000C6C6C6D6D6FE6C0000' ..
    '00000000C6C66C386CC6C6000000000000C6C6C6C6CE7606C67C00000000FE0C183060C0FE0000001E3030301870183030301E00' ..
    '0018181818181818181818000000780C0C0C180E180C0C0C7800000072FE9C000000000000000000183C3C3CBD99423C187E0000'):gsub('..', function(byte) return string.char(tonumber(byte, 16)) end)

local CARD, ASK, WATCH, PAGE, EVENT = 0x0a, 0x0b, 0x0c, 0x0d, 0x20 -- message codes
local TIME, TALK, BATTERY, WAITING, HOURS24, CHIME = 1, 2, 4, 8, 16, 32 -- what the bar shows, and what else is on

local pending, last_seq = nil, nil -- message to show next, newest seq seen
local last                         -- the last info card
local heard = false                -- a message arrived since the last standby
local press                        -- the press that a lit screen is waiting for
local lit_at                       -- tick at which the screen was lit; nil = dark
local pressed                      -- how the button was pressed while dark
local bare = false                 -- nothing is lit but the bar
local looking = false              -- the wearer pressed for this light, so the bar is up
local chiming = false              -- the bar is up by itself, with only the time
local bar                          -- the bar as it is drawn; nil = not drawn
local charge                       -- the battery when the wearer pressed
local show = TIME | TALK | BATTERY | WAITING | HOURS24
local offset                       -- seconds from UTC to the wearer's time; nil = the clock was never set
local asked = false                -- the phone was asked for the time since the script started
local questions, cards             -- how many wait; nil = not known (yet)
local left                         -- how many of those the wearer has not gone past; nil = not known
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
        local dots = {}
        for row = 1, 13 do -- a letter is one byte wide, so a line is one picture
            for _, code in ipairs({ lines[i]:byte(1, -1) }) do
                dots[#dots + 1] = FONT:sub((code - 32) * 13 + row, (code - 32) * 13 + row)
            end
        end
        frame.display.rect(1, y, 256, LINE_H, 0, true)
        frame.display.bitmap(128 - #lines[i] * 4, y, #lines[i] * 8, 2, INK, table.concat(dots))
    end
end

local function count(n)
    return n > 9 and '9+' or n
end

-- Same result as barParts() in shared/contract.ts, for what is known so far
local function bar_parts()
    local time, battery, middle, right = '', '', '', ''
    if chiming or show & TIME > 0 then
        time = '--:--' -- until the phone sets the clock, a press still lights something
        if offset then
            local now = frame.time.date(frame.time.utc() + offset)
            if show & HOURS24 > 0 then time = ('%02d:%02d'):format(now.hour, now.minute)
            else time = ('%d:%02d'):format((now.hour + 11) % 12 + 1, now.minute) end
        end
    end
    if chiming then return { time } end
    if show & BATTERY > 0 then battery = FULL .. ('%d'):format(charge) end
    if not frame.bluetooth.is_connected() then
        middle = NO_PHONE
    elseif show & WAITING > 0 and questions then
        if questions > 0 then middle = QUESTION .. count(questions) end
        if cards > 0 then right = HELD .. count(cards) end
        if questions + cards == 0 then middle = NOTHING end
    end
    return { time, battery, middle, right }
end

-- Draws the bar if it should be up and it changed
local function draw_bar()
    if not looking and not chiming then return end
    local parts = bar_parts()
    local all = table.concat(parts, ' ')
    if all == bar then return end
    bar = all
    frame.display.rect(1, 1, 256, BAR_END - 1, 0, true)
    for i, part in ipairs(parts) do
        local x, y = 128 + ARC[i][1] - #part * 4, ARC[i][2]
        if part ~= '' then frame.display.text((part:gsub('%c', ' ')), x, y, GREEN) end
        for at, icon in part:gmatch('()(%c)') do
            frame.display.bitmap(x + (at - 1) * 8, y, 8, 2, INK, ICONS[icon])
        end
    end
end

-- Lights the screen with these lines below the bar
local function light(lines)
    if lit_at then
        frame.display.rect(1, BAR_END, 256, 256 - BAR_END, 0, true)
    else
        frame.display.power_save(false)
        -- The setting is saved to flash, so only write it when it differs
        if frame.display.brightness() ~= BRIGHTNESS then
            frame.display.brightness(BRIGHTNESS)
        end
        frame.display.clear(0)
    end
    lit_at, pressed, bare = ticks, nil, #lines == 0
    draw_bar()
    draw(lines, 1)
end

local function dark()
    lit_at, bar, looking = nil, nil, false
    frame.display.clear(0)
    frame.display.power_save(true)
end

-- Returns 'single', 'double' or 'long', or nil if time ran out or a new message came
local function wait_press(seconds, busy)
    press = nil
    for _ = 1, seconds * 10 do
        if press or (pending and not busy) then break end
        draw_bar()
        nap()
    end
    return press
end

-- From now on the bar is up. What waits is not known until the phone says so
local function look()
    if looking then return end
    looking, charge = true, frame.battery_level() // 1
    questions, cards, left = nil, nil, nil
end

-- Waits for a message with only the bar lit. False if none came
local function await()
    light({})
    for _ = 1, GLANCE_S * 10 do
        if pending then return true end
        draw_bar()
        nap()
    end
    return false
end

-- Sends the phone what the wearer says until a press, then waits for a quick answer. `seq` is the
-- card or page they reply to, or 0. A message that comes meanwhile waits. True if a double press
-- dropped it
local function talk(seq)
    light({ MIC, 'press = send' })
    send('talk ' .. seq)
    if wait_press(TALK_S, true) == 'double' then
        send('hush ' .. seq)
        return true
    end
    send('said ' .. seq)
    look()
    await()
    return false
end

-- These two return 'single' if the wearer wants to go on
local function show_card(card)
    local lines, key = card.lines or fit(card.text, CARD_LINES), nil
    if #lines == 0 then return end
    if not card.lines then last = card end
    repeat
        light(lines)
        key = wait_press(card.lines and ASK_S or CARD_S)
    until key ~= 'long' or show & TALK == 0 or not talk(card.seq or 0)
    if key ~= 'single' then return end
    if card.lines then -- the list goes round, whatever else waits
        look()
        left = nil
    end
    return key
end

local function show_ask(ask)
    local lines = fit(ask.text, ASK_LINES)
    local row, choice, key = #lines + 1, 1, nil
    lines[row] = '> ' .. ask.options[choice]
    light(lines)
    while true do
        key = wait_press(ASK_S)
        if key == 'single' and choice < #ask.options then
            choice = choice + 1
            lines[row] = '> ' .. ask.options[choice]
            draw(lines, row)
        elseif key == 'long' and ask.confirm then
            light({ 'Send?', ask.options[choice], 'hold = yes' })
            key = wait_press(ASK_S) or 'later'
            if key == 'long' or key == 'later' then break end
            light(lines) -- any other press is back
        else
            break -- past the last option is past the ask
        end
    end
    if key == 'long' then send(('answer %d %d'):format(ask.seq, choice - 1))
    elseif key then send('later ' .. ask.seq)
    else send('timeout ' .. ask.seq) end
    return key == 'single' and key or nil
end

-- Asks the phone for the next one that waits, with only the bar lit. False if none came
local function ask_for_next()
    -- When the phone said how many wait and all were shown, there is no need to ask
    if left == 0 or not frame.bluetooth.is_connected() then return false end
    send('glance')
    if not await() then return false end
    if left then left = left - 1 end
    if cards and not pending.options and not pending.lines then cards = math.max(0, cards - 1) end
    return true
end

-- Lights the screen, for a message that came or because of a press, until it is dark again
local function be_lit()
    local key, some
    if pressed and not pending then
        look()
        send(('watch %d'):format(charge))
        key = pressed
        light({}) -- at once, with what the glasses know. The phone's reply fills in the rest
        if key ~= 'long' then key = wait_press(WATCH_S) end
        if key == 'long' and show & TALK > 0 and frame.bluetooth.is_connected() then talk(0) end
    end
    while true do
        if pending then
            local message = pending
            pending = nil
            some = true
            if message.options then key = show_ask(message) else key = show_card(message) end
        elseif key == 'single' and looking then
            key = nil
            if not ask_for_next() and not some and last then
                some = true
                key = show_card(last)
            end
        else
            break
        end
    end
    dark()
    pressed = nil
end

-- Shows the time by itself. A press goes on as if the glasses were dark, and a message ends it
local function chime()
    chiming = true
    light({})
    local key = wait_press(CHIME_S)
    chiming = false
    if key == 'single' or key == 'long' then pressed = key else dark() end
end

-- Callbacks only take notes; the loop at the end does the work. They run
-- between Lua instructions, so never in the middle of a frame.sleep(). -------

frame.bluetooth.receive_callback(function(data)
    local code, size = data:byte(1), #data - 3
    if size < 1 or data:byte(2) * 256 + data:byte(3) ~= size then return end
    local message = { seq = data:byte(4) }
    if code == CARD then
        message.text = data:sub(5)
    elseif code == PAGE then -- of the to-do list, or a note. Its lines are ready
        message.lines = {}
        for line in data:sub(5):gmatch('[^\n]+') do table.insert(message.lines, line) end
    elseif code == ASK and size > 1 then
        message.confirm = data:byte(5) & 1 == 1
        message.options = {}
        for part in data:sub(6):gmatch('[^\x1f]+') do
            if message.text then table.insert(message.options, part)
            else message.text = part end
        end
        if #message.options == 0 then return end
    elseif code == WATCH then
        local utc, minutes, asks, infos = data:sub(5):match('^(%d+) (-?%d+) (%d+) (%d+)$')
        if not utc then return end
        heard = true
        frame.time.zone('+00:00') -- the offset comes with the message, and changes with summer time
        frame.time.utc(tonumber(utc))
        show, offset, questions, cards = data:byte(4), minutes * 60, tonumber(asks), tonumber(infos)
        left = questions + cards
        return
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
    -- The press that woke Halo already lit the bar: it is not an answer
    local waking = woke_at and ticks - woke_at <= WAKE_S * 10 + held
    woke_at = nil
    if waking then
        if kind == 'long' and looking and bare then press = kind end -- it was held from the dark on
        return
    end
    if not lit_at then
        early = true
        if kind ~= 'double' then pressed = kind end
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

-- The clock is unknown after a restart, and without it nothing can light up on the half hour
local function ask_the_time()
    if offset or asked or not frame.bluetooth.is_connected() then return end
    asked = true -- once: if the reply gets lost, the next press asks again
    send(('watch %d'):format(frame.battery_level() // 1))
    for _ = 1, GLANCE_S * 10 do
        if offset or pending or pressed then break end
        nap()
    end
end

local function rest()
    slow_the_link()
    ask_the_time()
    heard, early = false, false
    -- Checked again right before sleeping: a callback may have run meanwhile
    if pending or pressed or uids[1] then return end
    local wait, due = CHECK_S, nil
    if show & CHIME > 0 and offset then
        local now = frame.time.utc()
        due = ((now + offset) // 1800 + 1) * 1800 - offset
        wait = math.ceil(due - now) -- never 0, which would mean for ever
        if CHECK_S > 0 then wait = math.min(wait, CHECK_S) end
    end
    frame.standby(wait)
    local source = frame.wakeup_source()
    if source == 'button' then
        pressed = pressed or 'single'
        if not early then woke_at = ticks end
    elseif source == 'ble' and not heard then
        send('awake')
        for _ = 1, 10 do
            if heard then break end
            nap()
        end
    end
    -- Whatever woke it. Not if the clock was just set far ahead, or if there is something else to show
    if due and not pending and not pressed and frame.time.utc() >= due and frame.time.utc() < due + 60 then chime() end
    -- 'imu' (a tap or a knock) and any other 'timeout' go straight back to standby
end

dark()
frame.display.set_font(0, 8, 1) -- for the bar
print('ready')

while true do
    if pending or pressed then
        be_lit()
    elseif notice then
        local text = notice
        notice = nil
        show_card({ text = text })
        dark()
    elseif uids[1] then
        fetch_notification()
    else
        rest()
    end
end
