// ==UserScript==
// @name         Roll20 and Demiplane Daggerheart 3D Dice Interceptor
// @namespace    https://violentmonkey.github.io/
// @version      1.1.1
// @description  3D Dice overlay interceptor for Roll20 and Demiplane Daggerheart rolls (OBS Lua HTTP Bridge)
// @author       CrudeOhio
// @match        https://app.roll20.net/editor/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=roll20.net
// @updateURL    https://raw.githubusercontent.com/CrudeOhio/roll20-daggerheart-obs-dice/main/userscript/roll20-daggerheart-interceptor.user.js
// @downloadURL  https://raw.githubusercontent.com/CrudeOhio/roll20-daggerheart-obs-dice/main/userscript/roll20-daggerheart-interceptor.user.js
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(function () {
    'use strict';

    // Evitar ejecución dentro de iframes (ej. ficha de Demiplane embebida)
    if (window.top !== window.self) return;

    const OBS_BASE_URL = 'http://127.0.0.1:19455';
    const OBS_ENDPOINT = `${OBS_BASE_URL}/roll`;
    const OBS_HEALTH_URL = `${OBS_BASE_URL}/health`;
    const HYDRATION_QUIET_MS = 1200;
    const HYDRATION_MAX_WAIT_MS = 10000;
    const MAX_PROCESSED_IDS = 500;

    console.log('[Daggerheart 3D Interceptor] Script v1.1.1 inicializado.');

    const channel = new BroadcastChannel('daggerheart_obs_dice');
    const processedIds = new Set();
    const processedIdQueue = [];
    let historyHydrated = false;
    let hydrationDebounceTimer = null;
    let hydrationMaxTimer = null;

    /**
     * Actualiza el indicador visual de estado de conexión con OBS en el panel flotante.
     */
    function setConnectionStatus(state, detail = '') {
        const dot = document.getElementById('dh-obs-status-dot');
        if (!dot) return;

        if (state === 'ok') {
            dot.style.background = '#22c55e';
            dot.style.boxShadow = '0 0 8px #22c55e';
            dot.title = detail || 'OBS conectado (HTTP 2xx)';
        } else if (state === 'error') {
            dot.style.background = '#ef4444';
            dot.style.boxShadow = '0 0 8px #ef4444';
            dot.title = detail || 'OBS no responde en ' + OBS_ENDPOINT;
        } else {
            dot.style.background = '#f59e0b';
            dot.style.boxShadow = '0 0 8px #f59e0b';
            dot.title = detail || 'Esperando primera tirada...';
        }
    }

    /**
     * Genera una descripción legible en consola para verificar la tirada rápidamente.
     */
    function describeRollPayload(payload) {
        const mod = typeof payload.modifier === 'number' ? payload.modifier : 0;
        const modStr = mod >= 0 ? `+${mod}` : `${mod}`;
        const rerollTag = payload.isReroll ? ' (REROLL)' : '';

        if (payload.isDuality) {
            const extraDice = (payload.dice || []).filter((d) => d.role !== 'hope' && d.role !== 'fear');
            const extraPart = extraDice.length > 0
                ? ', ' + extraDice.map((d) => `${d.role}(${d.type}): ${d.value}`).join(', ')
                : '';
            return `[${payload.rollType} / Dualidad] ${payload.title}${rerollTag} | ${payload.character} | Hope: ${payload.hopeValue}, Fear: ${payload.fearValue}${extraPart}, Mod: ${modStr} => Total: ${payload.total} (${payload.outcome})`;
        }

        const diceList = (payload.dice || []).map((d) => `${d.type}: ${d.value}`).join(', ');
        return `[${payload.rollType} / Estándar] ${payload.title}${rerollTag} | ${payload.character} | Dados: ${diceList}, Mod: ${modStr} => Total: ${payload.total}`;
    }

    function handleHttpResponseStatus(status) {
        if (status >= 200 && status < 300) {
            setConnectionStatus('ok', `OBS conectado (HTTP ${status})`);
        } else {
            setConnectionStatus('error', `OBS respondió HTTP ${status}`);
        }
    }

    /**
     * Comprueba al iniciar si el servidor HTTP de OBS está escuchando para actualizar el LED.
     */
    function checkObsHealth() {
        if (typeof GM_xmlhttpRequest === 'function') {
            GM_xmlhttpRequest({
                method: 'GET',
                url: OBS_HEALTH_URL,
                timeout: 2000,
                onload: (res) => handleHttpResponseStatus(res.status),
                onerror: () => setConnectionStatus('error', 'No se pudo conectar con OBS en ' + OBS_BASE_URL),
                ontimeout: () => setConnectionStatus('error', 'Timeout conectando con OBS')
            });
            return;
        }

        fetch(OBS_HEALTH_URL, { cache: 'no-store' })
            .then((res) => handleHttpResponseStatus(res.status))
            .catch(() => setConnectionStatus('error', 'No se pudo conectar con OBS en ' + OBS_BASE_URL));
    }

    /**
     * Envía la tirada al BroadcastChannel local y al servidor HTTP embebido en OBS Lua.
     */
    function sendRollData(rollPayload) {
        console.log(
            `[Daggerheart 3D Interceptor] Enviando tirada a OBS | ${describeRollPayload(rollPayload)}`,
            rollPayload
        );
        channel.postMessage(rollPayload);

        const body = JSON.stringify(rollPayload);

        if (typeof GM_xmlhttpRequest === 'function') {
            GM_xmlhttpRequest({
                method: 'POST',
                url: OBS_ENDPOINT,
                headers: {
                    'Content-Type': 'application/json'
                },
                data: body,
                timeout: 3000,
                onload: (res) => handleHttpResponseStatus(res.status),
                onerror: () => {
                    setConnectionStatus('error', 'No se pudo conectar con OBS en ' + OBS_ENDPOINT);
                },
                ontimeout: () => {
                    setConnectionStatus('error', 'Timeout conectando con OBS');
                }
            });
            return;
        }

        fetch(OBS_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body
        })
            .then((res) => handleHttpResponseStatus(res.status))
            .catch(() => {
                setConnectionStatus('error', 'No se pudo conectar con OBS en ' + OBS_ENDPOINT);
            });
    }

    /**
     * Resuelve el nombre del jugador/personaje subiendo por hermanos anteriores si Roll20 agrupó mensajes.
     */
    function resolveCharacterName(msgElement) {
        if (!msgElement) return 'Jugador';

        const directBy = msgElement.querySelector('.by');
        if (directBy && directBy.textContent.trim()) {
            return directBy.textContent.replace(/:\s*$/, '').trim();
        }

        let prev = msgElement.previousElementSibling;
        while (prev) {
            if (prev.classList && prev.classList.contains('message')) {
                const prevBy = prev.querySelector('.by');
                if (prevBy && prevBy.textContent.trim()) {
                    return prevBy.textContent.replace(/:\s*$/, '').trim();
                }
            }
            prev = prev.previousElementSibling;
        }

        if (msgElement.dataset && msgElement.dataset.playername) {
            return msgElement.dataset.playername.trim();
        }

        return 'Jugador';
    }

    /**
     * Clasifica el tipo semántico de tirada a partir de .dice-history-item-name.
     */
    function classifyRollType(nameText = '', isDamage = false) {
        if (isDamage || /damage/i.test(nameText)) return 'DAMAGE';
        if (/attack/i.test(nameText)) return 'ATTACK';
        if (/spellcast/i.test(nameText)) return 'SPELLCAST';
        if (/trait/i.test(nameText)) return 'TRAIT';
        if (/reaction/i.test(nameText)) return 'REACTION';
        if (/rally/i.test(nameText)) return 'RALLY';
        if (/feature/i.test(nameText)) return 'FEATURE';

        const normalized = nameText
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
        return normalized || 'STANDARD';
    }

    /**
     * Detecta el tipo de dado (d4, d6, d8, d10, d12, d20, d100) a partir de las clases CSS o img[alt].
     */
    function detectDieType(dieEl, alt) {
        const classMatch = Array.from(dieEl.classList).find((cls) => /^history-item-result__die--d\d+$/i.test(cls));
        if (classMatch) {
            return classMatch.split('--').pop().toLowerCase();
        }
        const altMatch = alt.match(/\bd(4|6|8|10|12|20|100)\b/i);
        if (altMatch) {
            return 'd' + altMatch[1];
        }
        return 'd6';
    }

    /**
     * Construye el payload estandarizado para tiradas de Dualidad (Esperanza/Miedo).
     */
    function createDaggerheartPayload({
        character,
        rollType = 'TRAIT',
        rollSource = '',
        rollLabel = 'Trait Roll',
        title = '',
        hopeVal,
        fearVal,
        extraDice = [],
        modifier = 0,
        explicitTotal = null,
        explicitOutcome = null,
        isReroll = false,
        messageId = null
    }) {
        const isCritical = explicitOutcome === 'CRITICAL' || hopeVal === fearVal;
        const isHopeOutcome = explicitOutcome === 'HOPE' || (!isCritical && hopeVal > fearVal);

        let outcome = 'FEAR';
        let outcomeLabel = 'WITH FEAR';

        if (isCritical) {
            outcome = 'CRITICAL';
            outcomeLabel = 'CRITICAL SUCCESS';
        } else if (isHopeOutcome) {
            outcome = 'HOPE';
            outcomeLabel = 'WITH HOPE';
        }

        const dice = [
            { type: 'd12', role: 'hope', value: hopeVal },
            { type: 'd12', role: 'fear', value: fearVal },
            ...extraDice
        ];

        const extraSum = extraDice.reduce((sum, d) => {
            return sum + (d.role === 'disadvantage' ? -d.value : d.value);
        }, 0);
        const calculatedTotal = hopeVal + fearVal + extraSum + modifier;
        const finalTotal = explicitTotal !== null && !Number.isNaN(explicitTotal) ? explicitTotal : calculatedTotal;
        const resolvedTitle = title || [rollSource, rollLabel].filter(Boolean).join(' - ') || 'Tirada Daggerheart';

        return {
            id: Date.now(),
            messageId: messageId || null,
            timestamp: new Date().toISOString(),
            system: 'daggerheart',
            isDuality: true,
            rollType,
            rollSource,
            rollLabel,
            character: character || 'Jugador',
            title: resolvedTitle,
            outcome,
            outcomeLabel,
            hopeValue: hopeVal,
            fearValue: fearVal,
            modifier,
            isCritical,
            isReroll: Boolean(isReroll),
            total: finalTotal,
            dice
        };
    }

    /**
     * Construye el payload estandarizado para tiradas Estándar sin Esperanza/Miedo (Daño, Rally, Feature, etc.).
     */
    function createStandardRollPayload({
        character,
        rollType = 'STANDARD',
        rollSource = '',
        rollLabel = '',
        title = '',
        dice = [],
        modifier = 0,
        explicitTotal = null,
        isReroll = false,
        messageId = null
    }) {
        const diceSum = dice.reduce((sum, d) => sum + d.value, 0);
        const finalTotal = explicitTotal !== null && !Number.isNaN(explicitTotal) ? explicitTotal : diceSum + modifier;
        const resolvedTitle = title || [rollSource, rollLabel].filter(Boolean).join(' - ') || 'Tirada Estándar';

        return {
            id: Date.now(),
            messageId: messageId || null,
            timestamp: new Date().toISOString(),
            system: 'daggerheart',
            isDuality: false,
            rollType,
            rollSource,
            rollLabel,
            character: character || 'Jugador',
            title: resolvedTitle,
            outcome: rollType,
            outcomeLabel: '',
            hopeValue: null,
            fearValue: null,
            modifier,
            isCritical: false,
            isReroll: Boolean(isReroll),
            total: finalTotal,
            dice
        };
    }

    /**
     * Parsea una tarjeta real de Roll20 / Demiplane Daggerheart (Dualidad o Estándar).
     */
    function parseDaggerheartCard(msgElement) {
        if (!msgElement) return null;

        const messageEl = msgElement.classList?.contains('message')
            ? msgElement
            : msgElement.closest('.message') || msgElement;

        const card = messageEl.querySelector('.demiplane-dice-roll-daggerheart-character') ||
            (messageEl.classList?.contains('demiplane-dice-roll-daggerheart-character') ? messageEl : null);

        if (!card) return null;

        const historyEl = card.querySelector('.dice-roller-history') || card;
        const character = resolveCharacterName(messageEl);

        // Título y clasificación semántica
        const rollSource = card.querySelector('.dice-history-item-name--source')?.textContent?.trim() || '';
        const rollLabel = card.querySelector('.dice-history-item-name')?.textContent?.trim() || '';
        const innerNameContainer = card.querySelector('.dice-history-item-name-container--inner');
        const isReroll = innerNameContainer
            ? Array.from(innerNameContainer.children).some((child) => {
                if (child.querySelector('.dice-history-item-name') || child.classList.contains('dice-history-item-name')) {
                    return false;
                }
                return /\breroll\b/i.test(child.textContent || '');
            })
            : false;
        const title = [rollSource, rollLabel].filter(Boolean).join(' - ') || 'Tirada Daggerheart';

        const isDamage = Boolean(card.querySelector('.dice-history-container--damage')) ||
            /damage/i.test(rollLabel);
        const rollType = classifyRollType(rollLabel, isDamage);

        // Total
        const totalRaw = card.querySelector('.dice-history-item-result-value')?.textContent?.trim() || '';
        const parsedTotal = parseInt(totalRaw, 10);
        const explicitTotal = Number.isNaN(parsedTotal) ? null : parsedTotal;

        // Modificador estático
        const modRaw = card.querySelector('.dice-history-item-static-modifier')?.textContent?.trim() || '0';
        const parsedMod = parseInt(modRaw, 10);
        const modifier = Number.isNaN(parsedMod) ? 0 : parsedMod;

        let hopeVal = null;
        let fearVal = null;
        const extraDice = [];
        const allDice = [];

        const standardRole = rollType === 'DAMAGE'
            ? 'damage'
            : rollType === 'RALLY'
                ? 'rally'
                : 'standard';

        const dieElements = card.querySelectorAll('.history-item-result__die');
        dieElements.forEach((dieEl) => {
            const labelText = dieEl.querySelector('.history-item-result__label')?.textContent?.trim() || '';
            const value = parseInt(labelText, 10);
            if (Number.isNaN(value)) return;

            const alt = (dieEl.querySelector('img')?.getAttribute('alt') || '').toLowerCase();
            const isHope = dieEl.classList.contains('history-item-result__die--hope') || alt === 'hope';
            const isFear = dieEl.classList.contains('history-item-result__die--fear') || alt === 'fear';

            if (isHope && hopeVal === null) {
                hopeVal = value;
                allDice.push({ type: 'd12', role: 'hope', value });
            } else if (isFear && fearVal === null) {
                fearVal = value;
                allDice.push({ type: 'd12', role: 'fear', value });
            } else {
                let role = standardRole;
                if (dieEl.classList.contains('history-item-result__die--disadvantage') || alt === 'disadvantage') {
                    role = 'disadvantage';
                } else if (dieEl.classList.contains('history-item-result__die--advantage') || alt === 'advantage') {
                    role = 'advantage';
                }
                const dieObj = { type: detectDieType(dieEl, alt), role, value };
                extraDice.push(dieObj);
                allDice.push(dieObj);
            }
        });

        const messageId = messageEl.getAttribute?.('data-messageid') ||
            messageEl.getAttribute?.('data-advancedrollid') ||
            null;

        // 1. Tirada de Dualidad (Hope + Fear): Attack, Spellcast, Trait, Reaction, etc.
        if (hopeVal !== null && fearVal !== null) {
            let explicitOutcome = null;
            if (historyEl.classList.contains('dice-roller-history--critical-success')) {
                explicitOutcome = 'CRITICAL';
            } else if (historyEl.classList.contains('dice-roller-history--roll-with-hope')) {
                explicitOutcome = 'HOPE';
            } else if (historyEl.classList.contains('dice-roller-history--roll-with-fear')) {
                explicitOutcome = 'FEAR';
            }

            return createDaggerheartPayload({
                character,
                rollType,
                rollSource,
                rollLabel,
                title,
                hopeVal,
                fearVal,
                extraDice,
                modifier,
                explicitTotal,
                explicitOutcome,
                isReroll,
                messageId
            });
        }

        // 2. Tirada Estándar sin Dualidad: Damage, Rally Die, Feature Roll, etc.
        if (allDice.length > 0) {
            return createStandardRollPayload({
                character,
                rollType,
                rollSource,
                rollLabel,
                title,
                dice: allDice,
                modifier,
                explicitTotal,
                isReroll,
                messageId
            });
        }

        return null;
    }

    /**
     * Marca un mensaje como procesado para evitar duplicados.
     */
    function markAsProcessed(msgElement) {
        const messageEl = msgElement.classList?.contains('message')
            ? msgElement
            : msgElement.closest('.message') || msgElement;

        if (messageEl.dataset) {
            messageEl.dataset.dhProcessed = 'true';
        }
        const dedupKey = messageEl.getAttribute?.('data-messageid') ||
            messageEl.getAttribute?.('data-advancedrollid');
        if (dedupKey && !processedIds.has(dedupKey)) {
            processedIds.add(dedupKey);
            processedIdQueue.push(dedupKey);
            if (processedIdQueue.length > MAX_PROCESSED_IDS) {
                processedIds.delete(processedIdQueue.shift());
            }
        }
    }

    /**
     * Comprueba si un mensaje ya fue procesado.
     */
    function isAlreadyProcessed(msgElement) {
        const messageEl = msgElement.classList?.contains('message')
            ? msgElement
            : msgElement.closest('.message') || msgElement;

        if (messageEl.dataset?.dhProcessed === 'true') return true;

        const dedupKey = messageEl.getAttribute?.('data-messageid') ||
            messageEl.getAttribute?.('data-advancedrollid');
        return Boolean(dedupKey && processedIds.has(dedupKey));
    }

    /**
     * Completa la fase de hidratación inicial del historial de Firebase.
     */
    function completeHydration() {
        if (historyHydrated) return;
        historyHydrated = true;
        if (hydrationDebounceTimer) {
            clearTimeout(hydrationDebounceTimer);
            hydrationDebounceTimer = null;
        }
        if (hydrationMaxTimer) {
            clearTimeout(hydrationMaxTimer);
            hydrationMaxTimer = null;
        }
        console.log('[Daggerheart 3D Interceptor] Historial sincronizado. Escuchando tiradas nuevas.');
    }

    /**
     * Reinicia el temporizador de silencio durante la carga inicial del chat de Firebase.
     */
    function bumpHydrationDebounce() {
        if (historyHydrated) return;
        if (hydrationDebounceTimer) clearTimeout(hydrationDebounceTimer);
        hydrationDebounceTimer = setTimeout(completeHydration, HYDRATION_QUIET_MS);
    }

    /**
     * Procesa un nodo nuevo del chat y envía la tirada si procede.
     */
    function handleChatMessage(msgElement) {
        if (!msgElement || isAlreadyProcessed(msgElement)) return;

        if (!historyHydrated) {
            markAsProcessed(msgElement);
            bumpHydrationDebounce();
            return;
        }

        const payload = parseDaggerheartCard(msgElement);
        if (!payload) return;

        markAsProcessed(msgElement);
        sendRollData(payload);
    }

    /**
     * Inicia el MutationObserver sobre #textchat .content esperando hasta 30 intentos.
     */
    function initObserver(attempt = 0) {
        const textchat = document.querySelector('#textchat .content') || document.querySelector('#textchat');

        if (!textchat) {
            if (attempt < 30) {
                setTimeout(() => initObserver(attempt + 1), 500);
            } else {
                console.warn('[Daggerheart 3D Interceptor] No se encontró #textchat tras 30 intentos.');
            }
            return;
        }

        // Marcar mensajes existentes al iniciar sin enviarlos
        textchat.querySelectorAll('.message, [data-messageid], .demiplane-dice-roll-daggerheart-character')
            .forEach(markAsProcessed);

        // Esperar a que Firebase termine de hidratar el historial antes de emitir tiradas nuevas
        hydrationMaxTimer = setTimeout(completeHydration, HYDRATION_MAX_WAIT_MS);
        bumpHydrationDebounce();

        const observer = new MutationObserver((mutations) => {
            const batchTargets = [];

            mutations.forEach((mutation) => {
                mutation.addedNodes.forEach((node) => {
                    if (node.nodeType !== Node.ELEMENT_NODE) return;

                    if (
                        node.classList?.contains('message') ||
                        node.classList?.contains('demiplane-dice-roll-daggerheart-character')
                    ) {
                        batchTargets.push(node);
                    } else {
                        const nested = node.querySelectorAll?.(
                            '.message, .demiplane-dice-roll-daggerheart-character'
                        );
                        nested?.forEach((el) => batchTargets.push(el));
                    }
                });
            });

            if (batchTargets.length === 0) return;

            // Si llegan >2 tarjetas de golpe en un mismo lote tras sincronizar (ej. cargar historial completo), ignorar envío
            if (historyHydrated) {
                const rollCardsInBatch = batchTargets.filter((el) =>
                    el.classList?.contains('demiplane-dice-roll-daggerheart-character') ||
                    el.querySelector?.('.demiplane-dice-roll-daggerheart-character')
                );
                if (rollCardsInBatch.length > 2) {
                    batchTargets.forEach(markAsProcessed);
                    return;
                }
            }

            batchTargets.forEach(handleChatMessage);
        });

        observer.observe(textchat, { childList: true, subtree: true });
        console.log('[Daggerheart 3D Interceptor] Observando tiradas nuevas en #textchat.');
    }

    /**
     * Detecta si Roll20 está usando el tema oscuro (Dark) o claro (Light).
     */
    function detectRoll20DarkTheme() {
        const cls = `${document.documentElement.className} ${document.body.className}`.toLowerCase();
        if (cls.includes('dark')) return true;

        const ref = document.querySelector('.ui-dialog-titlebar') || document.querySelector('#rightsidebar');
        if (ref) {
            const bg = getComputedStyle(ref).backgroundColor;
            const m = bg.match(/\d+/g);
            if (m && m.length >= 3) {
                const lum = (Number(m[0]) * 299 + Number(m[1]) * 587 + Number(m[2]) * 114) / 1000;
                return lum < 128;
            }
        }
        return false;
    }

    /**
     * Aplica al widget el estilo Light o Dark de las cabeceras de Roll20.
     */
    function applyWidgetTheme(widget) {
        if (!widget) return;
        const isDark = detectRoll20DarkTheme();
        const titleEl = document.getElementById('dh-obs-title');
        const btnEl = document.getElementById('dh-btn-resend-last');

        if (isDark) {
            widget.style.background = '#0a0a0c';
            widget.style.border = '1px solid #27272a';
            widget.style.boxShadow = '0 4px 18px rgba(0, 0, 0, 0.65)';
            if (titleEl) titleEl.style.color = '#f4f4f5';
            if (btnEl) btnEl.style.color = '#a1a1aa';
        } else {
            widget.style.background = '#ffffff';
            widget.style.border = '1px solid #e2e8f0';
            widget.style.boxShadow = '0 4px 16px rgba(15, 23, 42, 0.14)';
            if (titleEl) titleEl.style.color = '#1f2430';
            if (btnEl) btnEl.style.color = '#52525b';
        }
        widget.dataset.dhDark = isDark ? '1' : '0';
    }

    /**
     * Ajusta la posición del widget dentro de los límites visibles de la ventana.
     */
    function applyClampedPosition(widget, left, top) {
        const rect = widget.getBoundingClientRect();
        const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
        const clampedLeft = Math.min(maxLeft, Math.max(8, left));
        const clampedTop = Math.min(maxTop, Math.max(8, top));

        widget.style.right = 'auto';
        widget.style.bottom = 'auto';
        widget.style.left = `${clampedLeft}px`;
        widget.style.top = `${clampedTop}px`;
        return { left: clampedLeft, top: clampedTop };
    }

    /**
     * Panel flotante minimalista integrado con la estética Light/Dark de Roll20 y arrastrable.
     */
    function createObsStatusWidget() {
        if (document.getElementById('dh-obs-widget')) return;

        const STORAGE_POS_KEY = 'dh_obs_widget_pos';
        const widget = document.createElement('div');
        widget.id = 'dh-obs-widget';
        widget.style.cssText = `
            position: fixed;
            bottom: 18px;
            right: 18px;
            z-index: 99999;
            border-radius: 10px;
            padding: 8px 12px;
            font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: inline-flex;
            gap: 10px;
            align-items: center;
            transition: background 0.2s ease, border-color 0.2s ease;
            user-select: none;
            cursor: grab;
            touch-action: none;
        `;

        widget.innerHTML = `
            <span id="dh-obs-status-dot" title="Esperando primera tirada..." style="width:9px;height:9px;border-radius:50%;background:#f59e0b;box-shadow:0 0 6px #f59e0b;display:inline-block;flex-shrink:0;"></span>
            <span id="dh-obs-title" style="font-size:13px;font-weight:600;letter-spacing:0.4px;white-space:nowrap;">OBS DADOS 3D</span>
            <button id="dh-btn-resend-last" type="button" title="Reenviar última tirada a OBS" aria-label="Reenviar última tirada a OBS" style="background:transparent;border:none;border-radius:6px;width:26px;height:26px;padding:0;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background 0.15s ease, transform 0.15s ease;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
                    <polyline points="21 3 21 9 15 9"/>
                </svg>
            </button>
        `;

        document.body.appendChild(widget);
        applyWidgetTheme(widget);

        // Restaurar última posición guardada
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_POS_KEY) || 'null');
            if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
                applyClampedPosition(widget, saved.left, saved.top);
            }
        } catch (e) {
            // Ignorar si localStorage no está disponible
        }

        // Arrastrar al pulsar en cualquier zona fuera del botón de reenvío
        let dragState = null;
        widget.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (e.target.closest('#dh-btn-resend-last')) return;

            const rect = widget.getBoundingClientRect();
            dragState = {
                pointerId: e.pointerId,
                offsetX: e.clientX - rect.left,
                offsetY: e.clientY - rect.top
            };
            widget.style.cursor = 'grabbing';
            widget.setPointerCapture?.(e.pointerId);
        });

        widget.addEventListener('pointermove', (e) => {
            if (!dragState || e.pointerId !== dragState.pointerId) return;
            applyClampedPosition(widget, e.clientX - dragState.offsetX, e.clientY - dragState.offsetY);
        });

        const endDrag = (e) => {
            if (!dragState || e.pointerId !== dragState.pointerId) return;
            widget.releasePointerCapture?.(e.pointerId);
            widget.style.cursor = 'grab';
            const pos = applyClampedPosition(
                widget,
                parseFloat(widget.style.left) || widget.getBoundingClientRect().left,
                parseFloat(widget.style.top) || widget.getBoundingClientRect().top
            );
            try {
                localStorage.setItem(STORAGE_POS_KEY, JSON.stringify(pos));
            } catch (err) {
                // Ignorar
            }
            dragState = null;
        };

        widget.addEventListener('pointerup', endDrag);
        widget.addEventListener('pointercancel', endDrag);

        window.addEventListener('resize', () => {
            if (widget.style.left && widget.style.top) {
                applyClampedPosition(widget, parseFloat(widget.style.left), parseFloat(widget.style.top));
            }
        });

        // Observar cambios de tema Light/Dark en Roll20
        const themeObserver = new MutationObserver(() => applyWidgetTheme(widget));
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });

        const resendBtn = document.getElementById('dh-btn-resend-last');
        resendBtn.onmouseenter = () => {
            const isDark = widget.dataset.dhDark === '1';
            resendBtn.style.background = isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.08)';
        };
        resendBtn.onmouseleave = () => {
            resendBtn.style.background = 'transparent';
        };
        resendBtn.onclick = () => {
            resendBtn.style.transform = 'rotate(180deg)';
            setTimeout(() => { resendBtn.style.transform = 'rotate(0deg)'; }, 180);

            const cards = document.querySelectorAll('#textchat .demiplane-dice-roll-daggerheart-character');
            const lastCard = cards[cards.length - 1];
            if (!lastCard) {
                console.warn('[Daggerheart 3D Interceptor] No hay tiradas Daggerheart en el chat.');
                return;
            }
            const payload = parseDaggerheartCard(lastCard);
            if (payload) {
                sendRollData(payload);
            }
        };

        checkObsHealth();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initObserver();
            createObsStatusWidget();
        });
    } else {
        initObserver();
        createObsStatusWidget();
    }
})();
