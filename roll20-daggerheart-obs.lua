--[[
  Roll20 Daggerheart 3D Dice Overlay - Puente HTTP nativo para OBS Studio
  Cero dependencias externas: usa LuaJIT FFI + Winsock2 (ws2_32.dll) integrado en Windows/OBS.
]]

local obs = obslua
local ffi = require("ffi")

ffi.cdef[[
    typedef uintptr_t SOCKET;
    typedef unsigned short u_short;
    typedef unsigned int u_int;
    typedef unsigned long u_long;

    typedef struct {
        char data[512];
    } DH_WSADATA;

    struct dh_sockaddr_in {
        short sin_family;
        u_short sin_port;
        u_int sin_addr;
        char sin_zero[8];
    };

    int WSAStartup(u_short wVersionRequested, DH_WSADATA *lpWSAData);
    int WSACleanup(void);
    int WSAGetLastError(void);

    SOCKET socket(int af, int type, int protocol);
    int setsockopt(SOCKET s, int level, int optname, const char *optval, int optlen);
    int ioctlsocket(SOCKET s, long cmd, u_long *argp);
    int bind(SOCKET s, const struct dh_sockaddr_in *name, int namelen);
    int listen(SOCKET s, int backlog);
    SOCKET accept(SOCKET s, void *addr, int *addrlen);
    int recv(SOCKET s, char *buf, int len, int flags);
    int send(SOCKET s, const char *buf, int len, int flags);
    int closesocket(SOCKET s);

    u_short htons(u_short hostshort);
    u_int inet_addr(const char *cp);
]]

local ws2 = ffi.load("ws2_32")

local AF_INET = 2
local SOCK_STREAM = 1
local IPPROTO_TCP = 6
local SOL_SOCKET = 0xFFFF
local SO_REUSEADDR = 0x0004
local FIONBIO = -2147195266 -- 0x8004667E signed 32-bit
local WSAEWOULDBLOCK = 10035
local INVALID_SOCKET = ffi.cast("SOCKET", -1)

-- Configuración y estado del servidor
local cfg_port = 19455
local cfg_dice_source_name = "Daggerheart - Dados 3D"
local cfg_card_source_name = "Daggerheart - Tarjeta Tirada"
local cfg_dice_width = 1920
local cfg_dice_height = 1080
local cfg_dice_size = 180
local cfg_card_delay = 2000
local cfg_auto_create = true

local wsa_initialized = false
local server_socket = nil
local active_port = nil
local timer_active = false
local clients = {}

local roll_seq = 0
local latest_roll_json = nil

-- ---------------------------------------------------------------------------
-- Utilidades de archivos y rutas
-- ---------------------------------------------------------------------------

local function get_overlay_dir()
    return script_path() .. "overlay/"
end

local function read_local_file(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local content = f:read("*all")
    f:close()
    return content
end

local function get_content_type(path)
    if path:match("%.html$") then return "text/html; charset=utf-8" end
    if path:match("%.js$") then return "application/javascript; charset=utf-8" end
    if path:match("%.css$") then return "text/css; charset=utf-8" end
    if path:match("%.json$") then return "application/json; charset=utf-8" end
    if path:match("%.png$") then return "image/png" end
    if path:match("%.svg$") then return "image/svg+xml" end
    return "application/octet-stream"
end

-- ---------------------------------------------------------------------------
-- Respuestas HTTP y enrutador
-- ---------------------------------------------------------------------------

local function build_http_response(status_line, content_type, body)
    local payload = body or ""
    local headers = {
        "HTTP/1.1 " .. status_line,
        "Content-Type: " .. content_type,
        "Content-Length: " .. tostring(#payload),
        "Cache-Control: no-store, no-cache, must-revalidate",
        "Access-Control-Allow-Origin: *",
        "Access-Control-Allow-Methods: GET, POST, OPTIONS",
        "Access-Control-Allow-Headers: Content-Type",
        "Access-Control-Allow-Private-Network: true",
        "Connection: close",
        "",
        ""
    }
    return table.concat(headers, "\r\n") .. payload
end

local function handle_http_request(method, raw_path, body)
    if method == "OPTIONS" then
        return build_http_response("204 No Content", "text/plain; charset=utf-8", "")
    end

    local path = raw_path:match("^([^?]+)") or raw_path
    local query = raw_path:match("%?(.*)$") or ""

    if method == "GET" and path == "/health" then
        local json = string.format('{"ok":true,"seq":%d,"port":%d}', roll_seq, active_port or cfg_port)
        return build_http_response("200 OK", "application/json; charset=utf-8", json)
    end

    if method == "POST" and path == "/roll" then
        local trimmed = (body or ""):match("^%s*(.-)%s*$")
        if trimmed == "" or trimmed:sub(1, 1) ~= "{" then
            return build_http_response("400 Bad Request", "application/json; charset=utf-8", '{"ok":false,"error":"invalid_json"}')
        end
        roll_seq = roll_seq + 1
        latest_roll_json = trimmed
        obs.script_log(obs.LOG_INFO, string.format("[Daggerheart] Tirada #%d recibida (%d bytes)", roll_seq, #trimmed))
        local json = string.format('{"ok":true,"seq":%d}', roll_seq)
        return build_http_response("200 OK", "application/json; charset=utf-8", json)
    end

    if method == "GET" and path == "/latest" then
        local since = tonumber(query:match("since=(%d+)")) or 0
        if latest_roll_json ~= nil and roll_seq > since then
            local json = string.format('{"seq":%d,"roll":%s}', roll_seq, latest_roll_json)
            return build_http_response("200 OK", "application/json; charset=utf-8", json)
        end
        local json = string.format('{"seq":%d,"roll":null}', roll_seq)
        return build_http_response("200 OK", "application/json; charset=utf-8", json)
    end

    if method == "GET" then
        local rel = path
        if rel == "/" then rel = "/index.html" end
        -- Evitar directory traversal
        if rel:find("%.%.") then
            return build_http_response("403 Forbidden", "text/plain; charset=utf-8", "Forbidden")
        end
        local file_path = get_overlay_dir() .. rel:sub(2)
        local content = read_local_file(file_path)
        if content then
            return build_http_response("200 OK", get_content_type(file_path), content)
        end
        return build_http_response("404 Not Found", "text/plain; charset=utf-8", "Not Found: " .. rel)
    end

    return build_http_response("405 Method Not Allowed", "text/plain; charset=utf-8", "Method Not Allowed")
end

-- ---------------------------------------------------------------------------
-- Servidor TCP no bloqueante (Winsock2 FFI)
-- ---------------------------------------------------------------------------

local function set_nonblocking(sock)
    local mode = ffi.new("u_long[1]", 1)
    ws2.ioctlsocket(sock, FIONBIO, mode)
end

local function close_all_clients()
    for i = #clients, 1, -1 do
        ws2.closesocket(clients[i].sock)
        table.remove(clients, i)
    end
end

local function stop_server()
    close_all_clients()
    if server_socket ~= nil then
        ws2.closesocket(server_socket)
        server_socket = nil
    end
    active_port = nil
end

local function start_server(port)
    stop_server()

    if not wsa_initialized then
        local wsa_data = ffi.new("DH_WSADATA")
        if ws2.WSAStartup(0x0202, wsa_data) ~= 0 then
            obs.script_log(obs.LOG_ERROR, "[Daggerheart] WSAStartup falló.")
            return false
        end
        wsa_initialized = true
    end

    local sock = ws2.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
    if sock == INVALID_SOCKET then
        obs.script_log(obs.LOG_ERROR, "[Daggerheart] No se pudo crear el socket TCP.")
        return false
    end

    local reuse = ffi.new("int[1]", 1)
    ws2.setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, ffi.cast("const char*", reuse), ffi.sizeof("int"))
    set_nonblocking(sock)

    local addr = ffi.new("struct dh_sockaddr_in")
    addr.sin_family = AF_INET
    addr.sin_port = ws2.htons(port)
    addr.sin_addr = ws2.inet_addr("127.0.0.1")

    if ws2.bind(sock, addr, ffi.sizeof(addr)) ~= 0 then
        local err = ws2.WSAGetLastError()
        obs.script_log(obs.LOG_ERROR, string.format("[Daggerheart] Error en bind() puerto %d (WSA %d).", port, err))
        ws2.closesocket(sock)
        return false
    end

    if ws2.listen(sock, 16) ~= 0 then
        obs.script_log(obs.LOG_ERROR, "[Daggerheart] Error en listen().")
        ws2.closesocket(sock)
        return false
    end

    server_socket = sock
    active_port = port
    obs.script_log(obs.LOG_INFO, string.format("[Daggerheart] Servidor HTTP activo en http://127.0.0.1:%d/", port))
    return true
end

local function send_all(sock, data)
    local total = #data
    local sent = 0
    while sent < total do
        local chunk = data:sub(sent + 1)
        local n = ws2.send(sock, chunk, #chunk, 0)
        if n <= 0 then break end
        sent = sent + n
    end
end

local function try_process_client(client)
    local buf = client.buf
    local header_end = buf:find("\r\n\r\n", 1, true)
    if not header_end then
        return false
    end

    local header_str = buf:sub(1, header_end - 1)
    local content_length = tonumber(header_str:match("[Cc]ontent%-[Ll]ength:%s*(%d+)")) or 0
    local body_start = header_end + 4
    local current_body_len = #buf - body_start + 1

    if current_body_len < content_length then
        return false
    end

    local request_line = header_str:match("^([^\r\n]+)") or ""
    local method, raw_path = request_line:match("^(%S+)%s+(%S+)")
    local body = buf:sub(body_start, body_start + content_length - 1)

    local resp
    if method and raw_path then
        resp = handle_http_request(method, raw_path, body)
    else
        resp = build_http_response("400 Bad Request", "text/plain; charset=utf-8", "Bad Request")
    end

    send_all(client.sock, resp)
    return true
end

local function poll_server()
    if server_socket == nil then return end

    -- Aceptar conexiones pendientes sin bloquear
    for _ = 1, 8 do
        local client_sock = ws2.accept(server_socket, nil, nil)
        if client_sock == INVALID_SOCKET then
            break
        end
        set_nonblocking(client_sock)
        table.insert(clients, { sock = client_sock, buf = "", ticks = 0 })
    end

    -- Leer peticiones activas
    local recv_buf = ffi.new("char[8192]")
    for i = #clients, 1, -1 do
        local c = clients[i]
        c.ticks = c.ticks + 1
        local close_it = false

        for _ = 1, 4 do
            local n = ws2.recv(c.sock, recv_buf, 8192, 0)
            if n > 0 then
                c.buf = c.buf .. ffi.string(recv_buf, n)
                if try_process_client(c) then
                    close_it = true
                    break
                end
            elseif n == 0 then
                close_it = true
                break
            else
                local err = ws2.WSAGetLastError()
                if err ~= WSAEWOULDBLOCK then
                    close_it = true
                end
                break
            end
        end

        -- Timeout de seguridad (~3 segundos a 50ms/tick)
        if not close_it and c.ticks > 60 then
            close_it = true
        end

        if close_it then
            ws2.closesocket(c.sock)
            table.remove(clients, i)
        end
    end
end

-- ---------------------------------------------------------------------------
-- Gestión automática de la Fuente de Navegador en OBS
-- ---------------------------------------------------------------------------

local function ensure_browser_source(source_name, overlay_url, width, height)
    if source_name == "" then return false end

    local existing = obs.obs_get_source_by_name(source_name)

    if existing ~= nil then
        local settings = obs.obs_source_get_settings(existing)
        local current_url = obs.obs_data_get_string(settings, "url")
        local current_w = obs.obs_data_get_int(settings, "width")
        local current_h = obs.obs_data_get_int(settings, "height")
        if current_url ~= overlay_url or current_w ~= width or current_h ~= height then
            obs.obs_data_set_string(settings, "url", overlay_url)
            obs.obs_data_set_bool(settings, "is_local_file", false)
            obs.obs_data_set_int(settings, "width", width)
            obs.obs_data_set_int(settings, "height", height)
            obs.obs_source_update(existing, settings)
            obs.script_log(obs.LOG_INFO, string.format("[Daggerheart] Fuente '%s' actualizada: %s", source_name, overlay_url))
        end
        obs.obs_data_release(settings)
        obs.obs_source_release(existing)
        return true
    end

    local current_scene_source = obs.obs_frontend_get_current_scene()
    if current_scene_source == nil then
        return false
    end

    local scene = obs.obs_scene_from_source(current_scene_source)
    if scene ~= nil then
        local settings = obs.obs_data_create()
        obs.obs_data_set_bool(settings, "is_local_file", false)
        obs.obs_data_set_string(settings, "url", overlay_url)
        obs.obs_data_set_int(settings, "width", width)
        obs.obs_data_set_int(settings, "height", height)
        obs.obs_data_set_bool(settings, "shutdown", false)
        obs.obs_data_set_bool(settings, "restart_when_active", false)

        local browser_source = obs.obs_source_create("browser_source", source_name, settings, nil)
        if browser_source ~= nil then
            obs.obs_scene_add(scene, browser_source)
            obs.obs_source_release(browser_source)
            obs.script_log(obs.LOG_INFO, string.format("[Daggerheart] Fuente creada en la escena actual: %s (%dx%d)", source_name, width, height))
        end
        obs.obs_data_release(settings)
    end

    obs.obs_source_release(current_scene_source)
    return true
end

local function ensure_all_sources()
    local dice_url = string.format("http://127.0.0.1:%d/?obs=1&mode=dice&size=%d", cfg_port, cfg_dice_size)
    local card_url = string.format("http://127.0.0.1:%d/?obs=1&mode=card&delay=%d", cfg_port, cfg_card_delay)
    ensure_browser_source(cfg_dice_source_name, dice_url, cfg_dice_width, cfg_dice_height)
    ensure_browser_source(cfg_card_source_name, card_url, 520, 220)
end

local function refresh_existing_source_urls()
    local dice_url = string.format("http://127.0.0.1:%d/?obs=1&mode=dice&size=%d", cfg_port, cfg_dice_size)
    local card_url = string.format("http://127.0.0.1:%d/?obs=1&mode=card&delay=%d", cfg_port, cfg_card_delay)

    local dice_src = cfg_dice_source_name ~= "" and obs.obs_get_source_by_name(cfg_dice_source_name) or nil
    if dice_src ~= nil then
        local s = obs.obs_source_get_settings(dice_src)
        if obs.obs_data_get_string(s, "url") ~= dice_url
            or obs.obs_data_get_int(s, "width") ~= cfg_dice_width
            or obs.obs_data_get_int(s, "height") ~= cfg_dice_height then
            obs.obs_data_set_string(s, "url", dice_url)
            obs.obs_data_set_int(s, "width", cfg_dice_width)
            obs.obs_data_set_int(s, "height", cfg_dice_height)
            obs.obs_source_update(dice_src, s)
        end
        obs.obs_data_release(s)
        obs.obs_source_release(dice_src)
    end

    local card_src = cfg_card_source_name ~= "" and obs.obs_get_source_by_name(cfg_card_source_name) or nil
    if card_src ~= nil then
        local s = obs.obs_source_get_settings(card_src)
        if obs.obs_data_get_string(s, "url") ~= card_url then
            obs.obs_data_set_string(s, "url", card_url)
            obs.obs_source_update(card_src, s)
        end
        obs.obs_data_release(s)
        obs.obs_source_release(card_src)
    end
end

local function on_setup_source_clicked(props, prop)
    ensure_all_sources()
    return false
end

local function on_test_roll_clicked(props, prop)
    roll_seq = roll_seq + 1
    latest_roll_json = string.format(
        '{"id":%d,"system":"daggerheart","isDuality":true,"rollType":"TRAIT","rollSource":"Agility","rollLabel":"Trait Roll","character":"Tegan Sapphire","title":"Agility - Trait Roll","outcome":"HOPE","outcomeLabel":"ÉXITO CON ESPERANZA","hopeValue":10,"fearValue":4,"modifier":2,"isCritical":false,"total":16,"dice":[{"type":"d12","role":"hope","value":10},{"type":"d12","role":"fear","value":4}]}',
        os.time() * 1000
    )
    obs.script_log(obs.LOG_INFO, string.format("[Daggerheart] Tirada de prueba #%d enviada al overlay.", roll_seq))
    return false
end

local function on_frontend_event(event)
    if event == obs.OBS_FRONTEND_EVENT_FINISHED_LOADING then
        if cfg_auto_create then
            ensure_all_sources()
        end
    end
end

-- ---------------------------------------------------------------------------
-- Hooks estándar de OBS Scripting
-- ---------------------------------------------------------------------------

function script_description()
    return [[
<h3>Daggerheart 3D Dice Overlay (Roll20 -> OBS)</h3>
<p>Inicia un puente HTTP local sin dependencias externas (<code>127.0.0.1</code>) para recibir las tiradas del Userscript de Roll20 y mostrar el overlay 3D en OBS.</p>
<p><b>Uso rápido:</b></p>
<ol>
  <li>Deja este script añadido en <i>Herramientas -> Scripts</i>.</li>
  <li>La fuente de navegador se creará automáticamente en tu escena actual (o pulsa el botón inferior).</li>
  <li>Tira dados en Roll20 con el Userscript activo.</li>
</ol>
]]
end

function script_properties()
    local props = obs.obs_properties_create()
    obs.obs_properties_add_int(props, "port", "Puerto HTTP local", 1024, 65535, 1)
    obs.obs_properties_add_text(props, "dice_source_name", "Fuente de Dados 3D", obs.OBS_TEXT_DEFAULT)
    obs.obs_properties_add_int(props, "dice_width", "Ancho de la fuente de Dados (px)", 300, 3840, 20)
    obs.obs_properties_add_int(props, "dice_height", "Alto de la fuente de Dados (px)", 300, 2160, 20)
    obs.obs_properties_add_int(props, "dice_size", "Tamaño de los dados (px)", 60, 400, 10)
    obs.obs_properties_add_text(props, "card_source_name", "Fuente de Tarjeta (Pop-up)", obs.OBS_TEXT_DEFAULT)
    obs.obs_properties_add_int(props, "card_delay", "Retardo de la Tarjeta (ms)", 0, 5000, 100)
    obs.obs_properties_add_bool(props, "auto_create", "Crear/actualizar fuentes automáticamente al iniciar OBS")
    obs.obs_properties_add_button(props, "btn_setup_source", "Crear / Actualizar Fuentes en Escena Actual", on_setup_source_clicked)
    obs.obs_properties_add_button(props, "btn_test_roll", "Enviar Tirada de Prueba al Overlay", on_test_roll_clicked)
    return props
end

function script_defaults(settings)
    obs.obs_data_set_default_int(settings, "port", 19455)
    obs.obs_data_set_default_string(settings, "dice_source_name", "Daggerheart - Dados 3D")
    obs.obs_data_set_default_int(settings, "dice_width", 1920)
    obs.obs_data_set_default_int(settings, "dice_height", 1080)
    obs.obs_data_set_default_int(settings, "dice_size", 180)
    obs.obs_data_set_default_string(settings, "card_source_name", "Daggerheart - Tarjeta Tirada")
    obs.obs_data_set_default_int(settings, "card_delay", 2000)
    obs.obs_data_set_default_bool(settings, "auto_create", true)
end

function script_update(settings)
    local new_port = obs.obs_data_get_int(settings, "port")
    if new_port < 1024 or new_port > 65535 then new_port = 19455 end

    cfg_dice_source_name = obs.obs_data_get_string(settings, "dice_source_name")
    cfg_card_source_name = obs.obs_data_get_string(settings, "card_source_name")
    cfg_dice_width = math.min(3840, math.max(300, obs.obs_data_get_int(settings, "dice_width")))
    cfg_dice_height = math.min(2160, math.max(300, obs.obs_data_get_int(settings, "dice_height")))
    cfg_dice_size = math.min(400, math.max(60, obs.obs_data_get_int(settings, "dice_size")))
    cfg_card_delay = obs.obs_data_get_int(settings, "card_delay")
    cfg_auto_create = obs.obs_data_get_bool(settings, "auto_create")

    if new_port ~= active_port or server_socket == nil then
        cfg_port = new_port
        start_server(cfg_port)
    end

    refresh_existing_source_urls()
end

function script_load(settings)
    obs.obs_frontend_add_event_callback(on_frontend_event)
    if not timer_active then
        obs.timer_add(poll_server, 50)
        timer_active = true
    end
end

function script_unload()
    if timer_active then
        obs.timer_remove(poll_server)
        timer_active = false
    end
    stop_server()
    if wsa_initialized then
        ws2.WSACleanup()
        wsa_initialized = false
    end
    obs.script_log(obs.LOG_INFO, "[Daggerheart] Servidor HTTP detenido.")
end
