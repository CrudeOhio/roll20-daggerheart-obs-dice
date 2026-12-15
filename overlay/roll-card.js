/**
 * Componente reutilizable de tarjeta de tirada Roll20 / Demiplane Daggerheart.
 * Compartido por tarjeta persistente (persist=1), tarjeta temporal (persist=0) y modo combinado.
 */
(function (global) {
    'use strict';

    const MAX_CARD_QUEUE = 20;

    const config = {
        persist: false,
        delayMs: 2000,
        queueDelayMs: 2500,
        durationMs: 9000,
        scale: 1
    };

    const cardQueue = [];
    let isProcessing = false;
    let stepTimer = null;
    let hideTimer = null;

    function createDieIconElement(die) {
        const role = die.role || 'generic';
        const dieType = (die.type || 'd6').toLowerCase();

        const styleMap = {
            hope: { fill: '#f5be58', line: '#ffffff', textClass: 'dh-die-value--dark' },
            fear: { fill: '#216eb5', line: '#ffffff', textClass: 'dh-die-value--light' },
            advantage: { fill: '#16a34a', line: '#ffffff', textClass: 'dh-die-value--light' },
            disadvantage: { fill: '#dc2626', line: '#ffffff', textClass: 'dh-die-value--light' },
            damage: { fill: '#7f1d1d', line: '#fca5a5', textClass: 'dh-die-value--light' },
            rally: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' },
            standard: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' },
            generic: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' }
        };
        const st = styleMap[role] || styleMap.generic;

        const shapes = {
            d12: `<polygon points="50,5 76,14 93,36 93,64 76,86 50,95 24,86 7,64 7,36 24,14" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
                  <polygon points="50,24 75,42 65,72 35,72 25,42" fill="none" stroke="${st.line}" stroke-width="2.5" stroke-linejoin="round"/>
                  <line x1="50" y1="5" x2="50" y2="24" stroke="${st.line}" stroke-width="2.5"/>
                  <line x1="93" y1="36" x2="75" y2="42" stroke="${st.line}" stroke-width="2.5"/>
                  <line x1="76" y1="86" x2="65" y2="72" stroke="${st.line}" stroke-width="2.5"/>
                  <line x1="24" y1="86" x2="35" y2="72" stroke="${st.line}" stroke-width="2.5"/>
                  <line x1="7" y1="36" x2="25" y2="42" stroke="${st.line}" stroke-width="2.5"/>`,
            d6: `<polygon points="50,8 88,28 88,72 50,92 12,72 12,28" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
                 <polyline points="12,28 50,48 88,28" fill="none" stroke="${st.line}" stroke-width="2.5"/>
                 <line x1="50" y1="48" x2="50" y2="92" stroke="${st.line}" stroke-width="2.5"/>`,
            d4: `<polygon points="50,10 90,82 10,82" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
                 <line x1="50" y1="10" x2="50" y2="82" stroke="${st.line}" stroke-width="2"/>`,
            d8: `<polygon points="50,6 90,50 50,94 10,50" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
                 <polygon points="50,6 76,50 50,94 24,50" fill="none" stroke="${st.line}" stroke-width="2.5"/>
                 <line x1="10" y1="50" x2="90" y2="50" stroke="${st.line}" stroke-width="2"/>`,
            d20: `<polygon points="50,6 88,28 88,72 50,94 12,72 12,28" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
                  <polygon points="50,20 78,68 22,68" fill="none" stroke="${st.line}" stroke-width="2.5" stroke-linejoin="round"/>
                  <line x1="50" y1="6" x2="50" y2="20" stroke="${st.line}" stroke-width="2"/>
                  <line x1="88" y1="72" x2="78" y2="68" stroke="${st.line}" stroke-width="2"/>
                  <line x1="12" y1="72" x2="22" y2="68" stroke="${st.line}" stroke-width="2"/>`
        };

        const svgInner = shapes[dieType] || shapes[role === 'hope' || role === 'fear' ? 'd12' : 'd6'];
        const wrap = document.createElement('div');
        wrap.className = 'dh-die-icon';
        wrap.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">${svgInner}</svg><span class="dh-die-value ${st.textClass}">${die.value}</span>`;
        return wrap;
    }

    function show(payload) {
        const uiContainer = document.getElementById('ui-container');
        const outcomeCard = document.getElementById('outcome-card');
        const sourceEl = document.getElementById('roll-source');
        const nameEl = document.getElementById('roll-name');
        const rerollEl = document.getElementById('roll-reroll');
        const outcomePill = document.getElementById('outcome-pill');
        const charBadge = document.getElementById('character-badge');
        const breakdownEl = document.getElementById('dice-breakdown');
        const totalValEl = document.getElementById('total-val');

        if (!uiContainer || !outcomeCard) return;

        charBadge.innerText = payload.character || 'Jugador';
        sourceEl.innerText = payload.rollSource || payload.rollType || 'DAGGERHEART';
        nameEl.innerText = payload.rollLabel || payload.title || 'TIRADA';
        totalValEl.innerText = payload.total ?? '-';

        const isReroll = payload.isReroll === true
            || /\breroll\b/i.test(payload.rollLabel || '')
            || /\breroll\b/i.test(payload.title || '');
        if (rerollEl) {
            rerollEl.classList.toggle('hidden', !isReroll);
        }

        const isDuality = payload.isDuality === true
            || payload.outcome === 'HOPE'
            || payload.outcome === 'FEAR'
            || payload.outcome === 'CRITICAL';

        breakdownEl.innerHTML = '';
        const diceList = payload.dice || [];
        diceList.forEach((die) => {
            breakdownEl.appendChild(createDieIconElement(die));
        });

        if (typeof payload.modifier === 'number') {
            const modSpan = document.createElement('span');
            modSpan.className = 'dh-mod-text';
            modSpan.innerText = payload.modifier >= 0 ? `+${payload.modifier}` : `${payload.modifier}`;
            breakdownEl.appendChild(modSpan);
        }

        outcomeCard.className = 'outcome-card';
        if (isDuality) {
            outcomeCard.classList.add('has-outcome-tab');
            if (payload.outcome === 'CRITICAL') {
                outcomeCard.classList.add('critical-theme');
                outcomePill.innerText = 'CRITICAL SUCCESS';
            } else if (payload.outcome === 'HOPE') {
                outcomeCard.classList.add('hope-theme');
                outcomePill.innerText = 'WITH HOPE';
            } else {
                outcomeCard.classList.add('fear-theme');
                outcomePill.innerText = 'WITH FEAR';
            }
            outcomePill.classList.remove('hidden');
        } else {
            outcomePill.innerText = '';
            outcomePill.classList.add('hidden');
            if (payload.rollType === 'DAMAGE' || payload.outcome === 'DAMAGE') {
                outcomeCard.classList.add('damage-theme');
            } else if (payload.rollType === 'RALLY' || payload.outcome === 'RALLY') {
                outcomeCard.classList.add('rally-theme');
            } else {
                outcomeCard.classList.add('standard-theme');
            }
        }

        uiContainer.classList.remove('hidden');
    }

    function clearTimers() {
        if (stepTimer) {
            clearTimeout(stepTimer);
            stepTimer = null;
        }
        if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
        }
    }

    function clear(preserveCard = false) {
        if (preserveCard) return;

        const uiContainer = document.getElementById('ui-container');
        if (uiContainer) {
            uiContainer.classList.add('hidden');
            uiContainer.classList.remove('card-swap-out', 'card-swap-in');
        }

        cardQueue.length = 0;
        isProcessing = false;
        clearTimers();
    }

    function processNextInQueue(isFirstInBatch) {
        if (cardQueue.length === 0) {
            isProcessing = false;
            return;
        }

        isProcessing = true;
        const nextPayload = cardQueue.shift();
        const uiContainer = document.getElementById('ui-container');

        const runStepC = () => {
            const onHoldComplete = () => {
                stepTimer = null;
                if (cardQueue.length > 0) {
                    processNextInQueue(false);
                } else {
                    isProcessing = false;
                    if (!config.persist) {
                        const remainingMs = Math.max(0, config.durationMs - config.queueDelayMs);
                        if (remainingMs === 0) {
                            clear(false);
                        } else {
                            hideTimer = setTimeout(() => {
                                clear(false);
                            }, remainingMs);
                        }
                    }
                }
            };

            if (config.queueDelayMs > 0) {
                stepTimer = setTimeout(onHoldComplete, config.queueDelayMs);
            } else {
                onHoldComplete();
            }
        };

        const runStepB = () => {
            stepTimer = null;
            if (!uiContainer) {
                isProcessing = false;
                return;
            }

            const isCurrentlyVisible = !uiContainer.classList.contains('hidden');
            if (isCurrentlyVisible) {
                uiContainer.classList.remove('card-swap-in');
                uiContainer.classList.add('card-swap-out');

                stepTimer = setTimeout(() => {
                    stepTimer = null;
                    show(nextPayload);
                    uiContainer.classList.remove('card-swap-out');
                    void uiContainer.offsetWidth;
                    uiContainer.classList.add('card-swap-in');
                    runStepC();
                }, 180);
            } else {
                uiContainer.classList.remove('card-swap-out', 'card-swap-in');
                show(nextPayload);
                runStepC();
            }
        };

        const preWaitMs = isFirstInBatch ? config.delayMs : 0;
        if (preWaitMs > 0) {
            stepTimer = setTimeout(runStepB, preWaitMs);
        } else {
            runStepB();
        }
    }

    function enqueue(payload) {
        if (cardQueue.length >= MAX_CARD_QUEUE) {
            cardQueue.shift();
        }
        cardQueue.push(payload);
        if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
        }
        if (!isProcessing) {
            processNextInQueue(true);
        }
    }

    function renderImmediate(payload) {
        clearTimers();
        isProcessing = false;
        const uiContainer = document.getElementById('ui-container');
        if (uiContainer) {
            uiContainer.classList.remove('card-swap-out', 'card-swap-in');
        }
        show(payload);
    }

    function configure(opts = {}) {
        config.persist = Boolean(opts.persist);
        if (typeof opts.delayMs === 'number' && !Number.isNaN(opts.delayMs)) {
            config.delayMs = Math.max(0, opts.delayMs);
        }
        if (typeof opts.queueDelayMs === 'number' && !Number.isNaN(opts.queueDelayMs)) {
            config.queueDelayMs = Math.min(15000, Math.max(0, opts.queueDelayMs));
        }
        if (typeof opts.durationMs === 'number' && !Number.isNaN(opts.durationMs)) {
            config.durationMs = Math.max(1000, opts.durationMs);
        }
        if (typeof opts.scale === 'number' && !Number.isNaN(opts.scale)) {
            config.scale = Math.min(2.0, Math.max(0.5, opts.scale));
        }

        document.documentElement.style.setProperty('--card-scale', String(config.scale));
        document.body.classList.toggle('persist-card', config.persist);
    }

    global.RollCardComponent = {
        configure,
        show,
        renderImmediate,
        enqueue,
        clear
    };
})(window);
