-- Glasses side of the relay, built to use as little charge as possible.
-- Needs no SDK libraries, so it can live on Halo as main.lua and run at power-on.
--
-- Rest state: display off, script parked in frame.standby(), Bluetooth still up.
-- A card lights a few green pixels for some seconds, then it is dark again. With options it is an ask.
-- Whatever lights up has the info bar at the top: time, battery, and how many cards wait.
-- A press in the dark lights only that. Each further press goes past what is
-- on the screen: to the next page, option, or card that waits, and round again. Holding it on the
-- bar listens for a command, and on a card it replies. A double press goes back to the bar, and from
-- there out. Between cards the bar stays, until nothing was pressed for a while.
-- The wearer can swap these three, and give them to taps on the frame as well.
-- The phone turns the voice into words, and the server decides what they mean.
-- At every full and half hour the info bar lights up by itself, by the glasses' own clock.
-- It is brought up to date only while it is lit. In the dark nothing is asked or sent.
--
-- Only Bluetooth data, the button, a tap on the frame and the mic wake Halo. The packet
-- that wakes it may be lost, and so may the button press (it always is in the
-- emulator, never on the glasses), so both cases are handled.

local CARD_S = 4        -- how long a card stays lit
local ASK_S = 8         -- how long an ask, or a card with more pages, waits for a press
local READ = 20         -- characters read in a second. What takes longer than these two to read stays lit until then
local BAR_S = 10        -- how long the info bar stays lit after the last press
local HALF_HOUR_S = 5   -- how long it stays lit at a full or half hour
local TALK_S = 30       -- how long the wearer can speak
local GLANCE_S = 3      -- how long to wait for the reply to a glance, or to what the wearer said
local CHECK_S = 0       -- timed wake for iPhone notifications; 0 = off
local HOLD_S = 1        -- a long press takes at least this long
local CLICK_S = 0.4     -- a short press is reported this long after it began, or later
local LATE_S = 1.5      -- a hold reported this soon after the light went out was meant for what was lit
local TAP_S = 1.2       -- taps are reported this long after the first one: the chip waits for a third
local WAKE_S = 1        -- the press that woke Halo is reported this soon after its release
local BRIGHTNESS = 25   -- percent; Halo's default is 50. Tune on real glasses
local INTERVAL_MS = 120 -- slower Bluetooth check-ins while idle; the phone decides
local INK = 9           -- palette colour 9 + 1, green: one lit colour channel instead of white's three
local COLS, LINE_H, PAGE_LINES = 20, 16, 10 -- the round display holds 20 on the narrowest of these lines
-- The info bar: the time at the very top, and in one row below it the battery and what waits. Their
-- places from the top. Cards never reach up to where it ends
local ROWS, BAR_END = { 18, 32 }, 42
-- All the bar can write, 7 rows of 8 dots each, pictograms included. The same as SMALL in shared/contract.ts
local FULL, MAIL, NO_PHONE = '\x01', '\x08', '\x0c'
local MIC = '\x7f' -- among the letters of cards
local NEXT_CARD = 'Next card' -- the last choice of a question while something else waits, as in shared/contract.ts
local SMALL = {
    ['0'] = '\x3C\x42\x42\x42\x42\x42\x3C', ['1'] = '\x10\x30\x10\x10\x10\x10\x38',
    ['2'] = '\x3C\x42\x02\x0C\x30\x40\x7E', ['3'] = '\x3C\x42\x02\x1C\x02\x42\x3C',
    ['4'] = '\x04\x0C\x14\x24\x7E\x04\x04', ['5'] = '\x7E\x40\x7C\x02\x02\x42\x3C',
    ['6'] = '\x1C\x20\x40\x7C\x42\x42\x3C', ['7'] = '\x7E\x02\x04\x08\x08\x10\x10',
    ['8'] = '\x3C\x42\x42\x3C\x42\x42\x3C', ['9'] = '\x3C\x42\x42\x3E\x02\x04\x38',
    [':'] = '\x00\x18\x18\x00\x18\x18\x00', ['+'] = '\x00\x10\x10\x7C\x10\x10\x00',
    ['-'] = '\x00\x00\x00\x3C\x00\x00\x00',
    [' '] = ('\0'):rep(7),
    [FULL] = '\x18\x3C\x24\x24\x24\x24\x3C', [MAIL] = '\xFE\xC6\xAA\x92\x82\x82\xFE',
    [NO_PHONE] = '\xF0\x95\x92\x95\x90\x90\xF0',
}

-- The letters of cards, as in shared/text13.json: the built-in ones are either too small or too large.
-- From space on, 13 rows of 8 dots each
local FONT = ('00000000000000000000000000000010101010101010001000000000242424000000000000000000000024247E247E2424000000' ..
    '0000103C5050381414781000000000225224080810242A44000000000000304848304A443A000000001010100000000000000000' ..
    '0000040808101010080804000000002010100808081010200000000024187E18240000000000000000000010107C101000000000' ..
    '000000000000000000383040000000000000007C0000000000000000000000000000001038100000000202040810204080800000' ..
    '00001824424242424224180000000010305010101010107C000000003C424202041820407E000000007E0204081C0202423C0000' ..
    '0000040C142444447E0404000000007E40405C620202423C000000001C2040405C6242423C000000007E02040808101020200000' ..
    '00003C4242423C4242423C000000003C4242463A0202043800000000000010381000001038100000000000103810000038304000' ..
    '0000020408102010080402000000000000007E00007E000000000000402010080408102040000000003C42420204080800080000' ..
    '00003C42424E52564A403C0000000018244242427E42424200000000784442447844424478000000003C424040404040423C0000' ..
    '0000784442424242424478000000007E404040784040407E000000007E4040407840404040000000003C424040404E42463A0000' ..
    '0000424242427E42424242000000007C101010101010107C000000001F0404040404044438000000004244485060504844420000' ..
    '000040404040404040407E000000008282C6AA929282828200000000424262524A46424242000000003C424242424242423C0000' ..
    '00007C4242427C40404040000000003C4242424242524A3C020000007C4242427C50484442000000003C4240403C0202423C0000' ..
    '0000FE10101010101010100000000042424242424242423C000000008282444444282828100000000082828282929292AA440000' ..
    '000082824428102844828200000000828244281010101010000000007E020408102040407E000000003C202020202020203C0000' ..
    '0000808040201008040202000000007808080808080808780000000010284400000000000000000000000000000000000000FE00' ..
    '0010080000000000000000000000000000003C023E42463A000000004040405C624242625C000000000000003C424040423C0000' ..
    '00000202023A464242463A000000000000003C427E40423C000000001C2220207C20202020000000000000003A444438403C423C' ..
    '00004040405C62424242420000000000100030101010107C000000000004000C0404040444443800004040404448704844420000' ..
    '000030101010101010107C00000000000000EC9292929282000000000000005C6242424242000000000000003C424242423C0000' ..
    '00000000005C6242625C40404000000000003A4642463A02020200000000005C2220202020000000000000003C42300C423C0000' ..
    '00000020207C202020221C0000000000000044444444443A000000000000004444442828100000000000000082829292AA440000' ..
    '000000000042241818244200000000000000424242463A02423C00000000007E040810207E000000000E101008300810100E0000' ..
    '000010101010101010101000000000700808100C10080870000000002454480000000000000000000018242424A599423C183C00'):gsub('..', function(byte) return string.char(tonumber(byte, 16)) end)

local CARD, INFO_BAR, EVENT = 0x0a, 0x0c, 0x20 -- message codes
-- Of a card: confirm the answer, it has more pages, show it again when nothing waits, it is part of a question
local CONFIRM, MORE, KEEP, QUESTION = 1, 2, 4, 8
local TIME, TALK, BATTERY, WAITING, HOURS24, CHIME = 1, 2, 4, 8, 16, 32 -- what the bar shows, and what else is on

local pending, last_seq = nil, nil -- message to show next, newest seq seen
local last                         -- the last card to keep
-- What each input does: 'single' = on to the next one, 'long' = speak or choose, 'double' = back, nil = nothing.
-- In the order of INPUTS in shared/contract.ts. The phone says if the wearer chose differently
local INPUTS = { 'press', 'hold', 'double press', 'tap', 'double tap', 'triple tap' }
local TOOK = { CLICK_S, HOLD_S, CLICK_S, TAP_S, TAP_S, TAP_S } -- an input began at least this long before its report
local KINDS = { 'single', 'long', 'double' }
local moves = { 'single', 'long', 'double' }
local asking = false               -- a question is on, and a tap can't answer it
local heard = false                -- a message arrived since the last standby
local press                        -- the press that a lit screen is waiting for
local lit_at                       -- tick at which the screen was lit; nil = dark
local pressed                      -- what a press or tap while dark asked for
local used                         -- tick of the last press since the light came on; nil = none
local watch                        -- called while a screen waits for a press
local late = false                 -- a card's time was just up, and a hold may still be under way
local bare = false                 -- nothing is lit but the bar
local by_itself = false            -- the light came on for the half hour, not for a press or a message
local bar                          -- the bar as it is drawn; nil = not drawn
local charge                       -- the battery when the light came on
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

-- The first input that does this, or the other. As in shared/contract.ts
local function input_for(kind, other)
    for i, name in ipairs(INPUTS) do
        if moves[i] and (moves[i] == kind or moves[i] == other) then return name end
    end
end

-- Only for iPhone notifications: the lines of cards come ready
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

-- Same result as barParts() in shared/contract.ts, for what is known so far
local function bar_parts()
    local time, row = '', {}
    if show & TIME > 0 then
        time = '--:--' -- until the phone sets the clock, a press still lights something
        if offset then
            local now = frame.time.date(frame.time.utc() + offset)
            if show & HOURS24 > 0 then time = ('%02d:%02d'):format(now.hour, now.minute)
            else time = ('%d:%02d'):format((now.hour + 11) % 12 + 1, now.minute) end
        end
    end
    if show & BATTERY > 0 then row[1] = FULL .. ('%d'):format(charge) end
    if not frame.bluetooth.is_connected() then
        row[#row + 1] = NO_PHONE
    elseif show & WAITING > 0 and questions then
        local n = questions + cards
        if n > 0 or time == '' and #row == 0 then row[#row + 1] = MAIL .. (n > 9 and '9+' or n) end
    end
    return { time, table.concat(row, '  ') }
end

-- Draws the bar if it changed
local function draw_bar()
    local parts = bar_parts()
    local all = table.concat(parts, '\n')
    if all == bar then return end
    bar = all
    frame.display.rect(1, 1, 256, BAR_END - 1, 0, true)
    for i, part in ipairs(parts) do
        local dots = {}
        for row = 1, 7 do -- one picture, like a line of a card
            for char in part:gmatch('.') do dots[#dots + 1] = SMALL[char]:sub(row, row) end
        end
        if part ~= '' then frame.display.bitmap(128 - #part * 4, ROWS[i], #part * 8, 2, INK, table.concat(dots)) end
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
    lit_at, bar = nil, nil
    frame.display.clear(0)
    frame.display.power_save(true)
end

-- Returns 'single', 'double' or 'long', or nil if time ran out or a new message came
local function wait_press(seconds, busy)
    press = nil
    for _ = 1, seconds * 10 do
        if press or (pending and not busy) then break end
        draw_bar()
        if watch then watch() end
        nap()
    end
    return press
end

-- The same for something to read or answer. When its time is up the bar stays, if the last press was
-- not long ago. A hold is only reported at its end, so one that began just before still counts
local function wait_here(seconds)
    if wait_press(seconds) or pending then return press end
    if used and ticks - used < BAR_S * 10 then light({}) else dark() end
    late = true
    for _ = 1, LATE_S * 10 do
        if press or pressed or pending then break end
        if lit_at then draw_bar() end
        nap()
    end
    late = false
    return press
end

-- Waits for a message with only the bar lit. False if none came, or if a double press ended it
local function await()
    light({})
    press = nil
    for _ = 1, GLANCE_S * 10 do
        if pending then return true end
        if press == 'double' then break end
        draw_bar()
        nap()
    end
    return false
end

-- Sends the phone what the wearer says until a press, then waits for a quick answer. `seq` is the
-- card they reply to, or 0. A message that comes meanwhile waits. True if a double press
-- dropped it
local function talk(seq)
    light({ MIC, input_for('single', 'long') .. ' = send' })
    send('talk ' .. seq)
    if wait_press(TALK_S, true) == 'double' then
        send('hush ' .. seq)
        return true
    end
    send('said ' .. seq)
    await()
    return false
end

-- Long enough to read all of a message, and at least `least`
local function time_for(message, least)
    return math.max(least, (message.size or 0) / READ)
end

-- The wearer left a question, or its time ran out
local function put_off(seq, key)
    asking = false
    send((key and 'later ' or 'timeout ') .. seq)
end

-- These two return 'single' if the wearer wants to go on, and 'double' to go back
local function show_card(card)
    local key
    if card.keep then last = card end
    repeat
        light(card.lines)
        key = wait_here(time_for(card, card.more and ASK_S or CARD_S))
    until key ~= 'long' or card.question or show & TALK == 0 or not talk(card.seq or 0)
    if card.question and key == 'long' then return 'single' end -- there is nothing to choose yet, so on to the options
    if card.question and key ~= 'single' then put_off(card.seq, key) end
    return key ~= 'long' and key or nil
end

local function show_ask(ask)
    local lines, options = ask.lines, ask.options
    local first, choice, on, key = #lines + 1, 1, nil, nil -- `on`: the number of the choice to go on
    -- The options on the lines the server gave them, filled up with spaces to begin below each other
    local function mark()
        local row, wide = first - 1, 0
        for i, option in ipairs(options) do
            option = (i == choice and '> ' or '  ') .. option
            if ask.beside[i] then
                lines[row] = lines[row] .. ' ' .. option
            else
                row = row + 1
                lines[row] = option
            end
            wide = math.max(wide, #lines[row])
        end
        for i = first, row do lines[i] = lines[i] .. (' '):rep(wide - #lines[i]) end
    end
    -- The server keeps a line free for this. For a question that came by itself the count comes later
    local function offer_next()
        if on or not questions or questions + cards < 2 then return end
        on = #options + 1
        options[on] = NEXT_CARD
        mark()
        return true
    end
    mark()
    offer_next()
    light(lines)
    while true do
        watch = function() if offer_next() then draw(lines, 1) end end -- one line more covers all of what was there
        key = wait_here(time_for(ask, ASK_S))
        watch = nil
        if key == 'single' then -- round and round: only a double press leaves
            choice = choice % #options + 1
            mark()
            if lit_at and not bare then draw(lines, first) else light(lines) end -- a late one brings it back
        elseif key == 'long' and choice ~= on and ask.confirm then
            light({ 'Send?', options[choice], input_for('long') .. ' = yes' })
            key = wait_here(ASK_S) or 'later'
            if key == 'long' or key == 'later' then break end
            light(lines) -- any other press is back
        else
            break
        end
    end
    if key == 'long' and choice ~= on then
        asking = false
        send(('answer %d %d'):format(ask.seq, choice - 1))
        if questions then questions = math.max(0, questions - 1) end
        return nil
    end
    put_off(ask.seq, key)
    if key ~= 'long' then return key == 'double' and key or nil end
    if left == 0 then left = questions + cards - 1 end -- all were gone past, so round again
    return 'single'
end

-- Asks the phone for the next one that waits, or for the next page if there is `more`, with only the
-- bar lit. False if none came
local function ask_for_next(more)
    -- When the phone said how many wait and all were shown, there is no need to ask
    if left == 0 and not more or not frame.bluetooth.is_connected() then return false end
    send('glance')
    if not await() then return false end
    if more then return true end
    if left then left = left - 1 end
    if cards and not pending.question then cards = math.max(0, cards - 1) end
    return true
end

-- What waits is not known until the phone says so
local function ask_what_waits()
    questions, cards, left = nil, nil, nil
    send(('bar %d'):format(charge))
end

-- Lights the screen, for a message that came, a press or the half hour, until it is dark again
local function be_lit()
    local key, some, more, open -- the number of a question whose next page is still to come
    charge = frame.battery_level() // 1
    questions, cards, left = nil, nil, nil -- for a message the phone says it by itself
    used = pressed and ticks
    if not pending then
        ask_what_waits()
        key = pressed == 'long' and pressed or nil
        light({}) -- at once, with what the glasses know
    end
    while true do
        if pending then
            if open and key == 'single' then put_off(open) end -- this came before its next page was asked for
            local message = pending
            asking = message.question -- before it stops being pending: the info bar may come right now
            pending = nil
            some, more = true, message.more
            if message.options then key = show_ask(message) else key = show_card(message) end
            open = message.question and more and message.seq
        elseif key == 'single' then
            key = nil
            if not ask_for_next(more) then
                if press == 'double' then key = press else left = 0 end
                if open then
                    put_off(open, key)
                elseif not key and not some and last then
                    some, last.more = true, nil -- its other pages are gone
                    key = show_card(last)
                end
                more, open = nil, nil
            end
        elseif key == 'long' and show & TALK > 0 and frame.bluetooth.is_connected() then
            key = nil
            talk(0)
        elseif not lit_at or key == 'double' and bare then
            break
        else -- the bar stays until nothing was pressed for a while
            if not bare then light({}) end
            if left == 0 then -- everything was gone past: the round begins again, with what waits by now
                some = nil
                ask_what_waits()
            end
            more, open = nil, nil
            key = pressed or wait_press(used and BAR_S - (ticks - used) / 10 or HALF_HOUR_S)
            pressed = nil
            if not key and not pending then break end
        end
    end
    dark()
end

-- Callbacks only take notes; the loop at the end does the work. They run
-- between Lua instructions, so never in the middle of a frame.sleep(). -------

frame.bluetooth.receive_callback(function(data)
    local code, size = data:byte(1), #data - 3
    if size < 1 or data:byte(2) * 256 + data:byte(3) ~= size then return end
    local message = { seq = data:byte(4), size = size - 2 }
    if code == CARD and size > 2 then -- a page of it, as lines that fit, and the options
        local flags, text, options = data:byte(5), data:sub(6):match('^([^\x1f]*)(.*)$')
        message.beside = {} -- the options that go on the same line as the one before
        message.confirm, message.more, message.keep = flags & CONFIRM > 0, flags & MORE > 0, flags & KEEP > 0
        message.lines = {}
        for line in text:gmatch('[^\n]+') do table.insert(message.lines, line) end
        for sign, option in options:gmatch('([\x1e\x1f])([^\x1e\x1f]+)') do
            message.options = message.options or {}
            table.insert(message.options, option)
            message.beside[#message.options] = sign == '\x1e'
        end
        message.question = flags & QUESTION > 0
    elseif code == INFO_BAR then
        local utc, minutes, asks, infos, chosen = data:sub(5):match('^(%d+) (-?%d+) (%d+) (%d+) (%d%d%d%d%d%d)$')
        if not utc then return end
        heard = true
        frame.time.zone('+00:00') -- the offset comes with the message, and changes with summer time
        frame.time.utc(tonumber(utc))
        show, offset, questions, cards = data:byte(4), minutes * 60, tonumber(asks), tonumber(infos)
        left = questions + cards
        if asking or pending and pending.question then left = left - 1 end -- the one that is lit is one of them
        for i = 1, #INPUTS do moves[i] = KINDS[tonumber(chosen:sub(i, i))] end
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

-- `input` is a place in INPUTS. The first three are the button, the rest are taps
local function on_press(input)
    local kind, tap = moves[input], input > 3
    if not tap then
        -- The press that woke Halo already lit the bar, whatever it does: it is not an answer
        local waking = woke_at and ticks - woke_at <= (WAKE_S + (input == 2 and HOLD_S or 0)) * 10
        woke_at = nil
        if waking then
            if kind == 'long' and lit_at and bare then press, used = kind, ticks end -- it was meant from the dark on
            return
        end
        if not lit_at then early = true end
    end
    if not kind or tap and kind == 'long' and asking then return end
    used = ticks
    if late and (tap or input == 2 or kind == 'long') then
        press = kind
    elseif not lit_at then
        if kind ~= 'double' then pressed = kind end
    elseif ticks - lit_at >= TOOK[input] * 10 then -- else it began before this was lit
        if late then pressed = kind else press = press or kind end -- late: only the bar is lit by now
    end
end
for i, name in ipairs({ 'single', 'long', 'double' }) do
    frame.button[name](function() on_press(i) end)
end
-- Listening costs nothing extra: in standby the chip looks for taps in any case. Without a working
-- sensor the button still does everything
local TAPS = { single = 4, double = 5, triple = 6 }
pcall(frame.imu.tap_callback, function(name) on_press(TAPS[name]) end)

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
    send(('bar %d'):format(frame.battery_level() // 1))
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
    elseif source == 'imu' and (moves[4] or moves[5] or moves[6]) then
        nap() -- time for the callback
    elseif source == 'ble' and not heard then
        send('awake')
        for _ = 1, 10 do
            if heard then break end
            nap()
        end
    end
    -- Whatever woke it. Not if the clock was just set far ahead, or if there is something else to show
    by_itself = due and not pending and not pressed and frame.time.utc() >= due and frame.time.utc() < due + 60
    -- 'imu': the callback says which tap it was, if that does anything. Else it goes straight back to
    -- standby, as after any other 'timeout'
end

dark()
print('ready')

while true do
    if pending or pressed or by_itself then
        be_lit()
        by_itself = false
    elseif notice then
        pending, notice = { lines = fit(notice, PAGE_LINES), keep = true }, nil
    elseif uids[1] then
        fetch_notification()
    else
        rest()
    end
end
