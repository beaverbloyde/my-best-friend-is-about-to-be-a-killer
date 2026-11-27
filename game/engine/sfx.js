/**
 * RETRO TACTILE SFX ENGINE
 * Zero-dependency, low-latency procedural sound synthesizer for clicks, switches, snaps & terminal chimes.
 */
class SFXEngine {
    constructor() {
        this.ctx = null;
        this.enabled = localStorage.getItem('sfx_enabled') !== 'false';
        const savedVol = parseFloat(localStorage.getItem('sfx_volume'));
        this.volume = !isNaN(savedVol) ? Math.max(0, Math.min(1, savedVol)) : 0.45;
        this.lastPlayTime = 0;

        // Auto-resume / init Web Audio Context on first user interaction
        const initAudio = () => {
            if (!this.ctx) {
                try {
                    const AudioCtx = window.AudioContext || window.webkitAudioContext;
                    if (AudioCtx) {
                        this.ctx = new AudioCtx();
                    }
                } catch (e) {
                    console.warn("SFX AudioContext initialization failed:", e);
                }
            }
            if (this.ctx && this.ctx.state === 'suspended') {
                this.ctx.resume();
            }
        };

        ['click', 'touchstart', 'keydown'].forEach(evt => {
            window.addEventListener(evt, initAudio, { once: false, passive: true });
        });

        this.initGlobalDelegation();
    }

    ensureContext() {
        if (!this.ctx) {
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) this.ctx = new AudioCtx();
            } catch (e) {}
        }
        if (this.ctx && this.ctx.state === 'suspended') {
            this.ctx.resume();
        }
        return this.ctx;
    }

    setVolume(vol) {
        this.volume = Math.max(0, Math.min(1, parseFloat(vol) || 0));
        localStorage.setItem('sfx_volume', this.volume);
    }

    setEnabled(enabled) {
        this.enabled = Boolean(enabled);
        localStorage.setItem('sfx_enabled', this.enabled);
    }

    // 1. Tactile Mechanical Microswitch Click (buttons, links, chips, toggles)
    playClick(pitchMultiplier = 1.0, volumeScale = 1.0) {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        // Debounce ultrafast duplicate calls (< 15ms)
        if (now - this.lastPlayTime < 0.015) return;
        this.lastPlayTime = now;

        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.35 * volumeScale, now);
        masterGain.connect(ctx.destination);

        // Click Body (fast pitch-drop transient)
        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1600 * pitchMultiplier, now);
        osc.frequency.exponentialRampToValueAtTime(320 * pitchMultiplier, now + 0.018);

        oscGain.gain.setValueAtTime(1.0, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
        osc.connect(oscGain);
        oscGain.connect(masterGain);

        // Noise snap (mechanical friction)
        const sampleCount = Math.floor(ctx.sampleRate * 0.012);
        const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
        const output = noiseBuffer.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) {
            output[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleCount * 0.3));
        }

        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(3800 * pitchMultiplier, now);
        filter.Q.setValueAtTime(3.5, now);

        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.6, now);
        noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.012);

        noise.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(masterGain);

        osc.start(now);
        osc.stop(now + 0.02);
        noise.start(now);
        noise.stop(now + 0.015);
    }

    // 2. Mechanical Clack / Keystroke (number slots, typing)
    playType() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.28, now);
        masterGain.connect(ctx.destination);

        const randPitch = 0.9 + Math.random() * 0.25;

        // Thump
        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(540 * randPitch, now);
        osc.frequency.exponentialRampToValueAtTime(110, now + 0.025);

        oscGain.gain.setValueAtTime(0.8, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
        osc.connect(oscGain);
        oscGain.connect(masterGain);

        // Click
        const sampleCount = Math.floor(ctx.sampleRate * 0.008);
        const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
        const output = noiseBuffer.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) {
            output[i] = (Math.random() * 2 - 1);
        }

        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.setValueAtTime(4200, now);

        const noiseGain = ctx.createGain();
        noiseGain.gain.setValueAtTime(0.4, now);
        noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.008);

        noise.connect(filter);
        filter.connect(noiseGain);
        noiseGain.connect(masterGain);

        osc.start(now);
        osc.stop(now + 0.03);
        noise.start(now);
        noise.stop(now + 0.01);
    }

    // 2b. VN paragraph step — soft paper slide + low wooden tick
    playVnStep(direction = 1) {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.30, now);
        masterGain.connect(ctx.destination);

        // Filtered noise "paper slide"
        const slideDur = 0.16;
        const sampleCount = Math.floor(ctx.sampleRate * slideDur);
        const noiseBuffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) {
            const env = Math.sin(Math.PI * (i / sampleCount));
            data[i] = (Math.random() * 2 - 1) * env * 0.55;
        }
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(direction > 0 ? 2400 : 1700, now);
        bp.frequency.exponentialRampToValueAtTime(direction > 0 ? 1200 : 2600, now + slideDur);
        bp.Q.setValueAtTime(0.9, now);
        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.5, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + slideDur);
        noise.connect(bp); bp.connect(nGain); nGain.connect(masterGain);

        // Wooden tick body
        const osc = ctx.createOscillator();
        const oGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(direction > 0 ? 420 : 330, now);
        osc.frequency.exponentialRampToValueAtTime(120, now + 0.05);
        oGain.gain.setValueAtTime(0.5, now);
        oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
        osc.connect(oGain); oGain.connect(masterGain);

        noise.start(now); noise.stop(now + slideDur);
        osc.start(now); osc.stop(now + 0.07);
    }

    // 2c. VN typewriter blip — short filtered tick, randomised per character batch
    playVnType() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.16, now);
        masterGain.connect(ctx.destination);

        // Three variants so repeated characters do not sound machine-gunned
        const variant = Math.floor(Math.random() * 3);
        const baseFreq = [2100, 2600, 1750][variant];
        const dur = [0.022, 0.030, 0.018][variant];

        const osc = ctx.createOscillator();
        const oGain = ctx.createGain();
        osc.type = variant === 1 ? 'square' : 'triangle';
        osc.frequency.setValueAtTime(baseFreq * (0.94 + Math.random() * 0.12), now);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55, now + dur);
        oGain.gain.setValueAtTime(0.55, now);
        oGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
        osc.connect(oGain); oGain.connect(masterGain);

        // Tiny ink-scratch noise transient
        const sampleCount = Math.floor(ctx.sampleRate * 0.006);
        const nb = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
        const d = nb.getChannelData(0);
        for (let i = 0; i < sampleCount; i++) d[i] = (Math.random() * 2 - 1) * 0.5;
        const noise = ctx.createBufferSource();
        noise.buffer = nb;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(4500, now);
        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.22, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.006);
        noise.connect(hp); hp.connect(nGain); nGain.connect(masterGain);

        osc.start(now); osc.stop(now + dur + 0.01);
        noise.start(now); noise.stop(now + 0.008);
    }

    // 3. Keyword Snap / Slot Latch (keyword dropped into slot)
    playSnap() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.45, now);
        masterGain.connect(ctx.destination);

        // High mechanical latch click
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'triangle';
        osc1.frequency.setValueAtTime(2200, now);
        osc1.frequency.exponentialRampToValueAtTime(450, now + 0.035);
        gain1.gain.setValueAtTime(1.0, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
        osc1.connect(gain1);
        gain1.connect(masterGain);

        // Low magnetic snap thump
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(320, now + 0.005);
        osc2.frequency.exponentialRampToValueAtTime(80, now + 0.05);
        gain2.gain.setValueAtTime(0.8, now + 0.005);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
        osc2.connect(gain2);
        gain2.connect(masterGain);

        osc1.start(now);
        osc1.stop(now + 0.04);
        osc2.start(now + 0.005);
        osc2.stop(now + 0.055);
    }

    // 4. Pop / Slot Clear / Word Removed
    playPop() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.35, now);
        masterGain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(350, now);
        osc.frequency.exponentialRampToValueAtTime(900, now + 0.03);

        oscGain.gain.setValueAtTime(0.8, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
        osc.connect(oscGain);
        oscGain.connect(masterGain);

        osc.start(now);
        osc.stop(now + 0.035);
    }

    // 5. Open Modal / Window / Dossier (retro relay chirp)
    playOpen() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.3, now);
        masterGain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(400, now);
        osc.frequency.exponentialRampToValueAtTime(950, now + 0.045);

        oscGain.gain.setValueAtTime(0.6, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
        osc.connect(oscGain);
        oscGain.connect(masterGain);

        osc.start(now);
        osc.stop(now + 0.05);
    }

    // 6. Close Modal / Window (downward relay latch)
    playClose() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.28, now);
        masterGain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(750, now);
        osc.frequency.exponentialRampToValueAtTime(280, now + 0.04);

        oscGain.gain.setValueAtTime(0.6, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
        osc.connect(oscGain);
        oscGain.connect(masterGain);

        osc.start(now);
        osc.stop(now + 0.045);
    }

    // 7. Tab / Segment Switch (crisp relay flip)
    playTab() {
        this.playClick(1.25, 0.9);
    }

    // 8. Positive Verification / Evaluation Passed (Soviet terminal chime)
    playSuccess() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.4, now);
        masterGain.connect(ctx.destination);

        // Two harmonized bell tones: D5 (587Hz) -> A5 (880Hz)
        const notes = [
            { freq: 587.33, start: 0, dur: 0.25 },
            { freq: 880.00, start: 0.1, dur: 0.45 }
        ];

        notes.forEach(n => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(n.freq, now + n.start);

            gain.gain.setValueAtTime(0.7, now + n.start);
            gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);

            osc.connect(gain);
            gain.connect(masterGain);

            osc.start(now + n.start);
            osc.stop(now + n.start + n.dur);
        });
    }

    playCorrect() {
        return this.playSuccess();
    }

    // 9. Case / Chapter Unlock Clearance Chime (rich harmonic Soviet bell arpeggio)
    playUnlock() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.45, now);
        masterGain.connect(ctx.destination);

        // 4-note ascending bell chime: F5 (698Hz) -> A5 (880Hz) -> C6 (1046Hz) -> F6 (1397Hz)
        const notes = [
            { freq: 698.46, start: 0, dur: 0.35, gain: 0.65 },
            { freq: 880.00, start: 0.08, dur: 0.4, gain: 0.7 },
            { freq: 1046.50, start: 0.16, dur: 0.55, gain: 0.8 },
            { freq: 1396.91, start: 0.24, dur: 0.85, gain: 0.85 }
        ];

        notes.forEach(n => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(n.freq, now + n.start);

            gain.gain.setValueAtTime(n.gain, now + n.start);
            gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);

            osc.connect(gain);
            gain.connect(masterGain);

            osc.start(now + n.start);
            osc.stop(now + n.start + n.dur);
        });
    }

    // 10. Classified Archive Decryption / Lore Codex Unlock SFX (cryptographic chirps + harmonic arpeggio)
    playLoreUnlock() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.5, now);
        masterGain.connect(ctx.destination);

        // Phase 1: High-speed cryptographic teletype chirp / frequency chatter
        const cipherNotes = [1200, 1600, 1400, 2100, 1850, 2400];
        cipherNotes.forEach((freq, i) => {
            const tStart = now + i * 0.022;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(freq, tStart);
            osc.frequency.exponentialRampToValueAtTime(freq * 0.7, tStart + 0.02);

            const filter = ctx.createBiquadFilter();
            filter.type = 'bandpass';
            filter.frequency.setValueAtTime(freq, tStart);
            filter.Q.setValueAtTime(4.0, tStart);

            gain.gain.setValueAtTime(0.4, tStart);
            gain.gain.exponentialRampToValueAtTime(0.001, tStart + 0.02);

            osc.connect(filter);
            filter.connect(gain);
            gain.connect(masterGain);

            osc.start(tStart);
            osc.stop(tStart + 0.022);
        });

        // Phase 2: Rich resonant Soviet intelligence clearance chime
        const bells = [
            { freq: 523.25, start: 0.12, dur: 0.4, gain: 0.6 },  // C5
            { freq: 659.25, start: 0.20, dur: 0.45, gain: 0.65 }, // E5
            { freq: 783.99, start: 0.28, dur: 0.55, gain: 0.7 },  // G5
            { freq: 1046.50, start: 0.36, dur: 0.7, gain: 0.8 },  // C6
            { freq: 1318.51, start: 0.46, dur: 0.9, gain: 0.85 }  // E6
        ];

        bells.forEach(b => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(b.freq, now + b.start);

            gain.gain.setValueAtTime(b.gain, now + b.start);
            gain.gain.exponentialRampToValueAtTime(0.001, now + b.start + b.dur);

            osc.connect(gain);
            gain.connect(masterGain);

            osc.start(now + b.start);
            osc.stop(now + b.start + b.dur);
        });

        // Deep sub-bass resonance anchor
        const subOsc = ctx.createOscillator();
        const subGain = ctx.createGain();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(130, now + 0.12);
        subOsc.frequency.exponentialRampToValueAtTime(55, now + 0.7);

        subGain.gain.setValueAtTime(0.5, now + 0.12);
        subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

        subOsc.connect(subGain);
        subGain.connect(masterGain);

        subOsc.start(now + 0.12);
        subOsc.stop(now + 0.75);
    }

    // 10. Negative Verification / Rejection Alert (crisp double-pulse warning buzzer)
    playError() {
        if (!this.enabled || this.volume <= 0) return;
        const ctx = this.ensureContext();
        if (!ctx) return;

        const now = ctx.currentTime;
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(this.volume * 0.65, now);
        masterGain.connect(ctx.destination);

        // Pulse 1
        const osc1 = ctx.createOscillator();
        const gain1 = ctx.createGain();
        osc1.type = 'sawtooth';
        osc1.frequency.setValueAtTime(260, now);
        osc1.frequency.exponentialRampToValueAtTime(180, now + 0.08);

        const filter1 = ctx.createBiquadFilter();
        filter1.type = 'lowpass';
        filter1.frequency.setValueAtTime(1200, now);

        gain1.gain.setValueAtTime(0.8, now);
        gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

        osc1.connect(filter1);
        filter1.connect(gain1);
        gain1.connect(masterGain);
        osc1.start(now);
        osc1.stop(now + 0.085);

        // Pulse 2 (slightly lower tone)
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.type = 'sawtooth';
        osc2.frequency.setValueAtTime(200, now + 0.09);
        osc2.frequency.exponentialRampToValueAtTime(140, now + 0.18);

        const filter2 = ctx.createBiquadFilter();
        filter2.type = 'lowpass';
        filter2.frequency.setValueAtTime(1000, now + 0.09);

        gain2.gain.setValueAtTime(0.7, now + 0.09);
        gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

        osc2.connect(filter2);
        filter2.connect(gain2);
        gain2.connect(masterGain);
        osc2.start(now + 0.09);
        osc2.stop(now + 0.185);
    }

    // Global Click Listener for Instant Tactile Feedback on Interactive Elements
    initGlobalDelegation() {
        document.addEventListener('click', (e) => {
            // Find closest interactive element
            const target = e.target.closest(
                'button, .theme-btn, .game-theme-card, .time-btn, .sidebar-tab-btn, .filter-chip, .open-docket-btn, ' +
                '.tray-word, .kw, .slot, .slot-picker-item, .clue-table-trigger-card, .lore-card, ' +
                'input[type="checkbox"], input[type="radio"], select, .chapter-item, .toc-link, .nav-action-btn, a'
            );

            if (!target) return;

            // Specific sounds based on type
            if (target.classList.contains('sidebar-tab-btn') || target.classList.contains('time-btn') || target.classList.contains('filter-chip')) {
                this.playTab();
            } else if (target.classList.contains('kw') || target.classList.contains('tray-word')) {
                this.playClick(1.3, 1.1);
            } else if (target.classList.contains('slot')) {
                this.playClick(1.0, 0.9);
            } else if (target.classList.contains('clue-table-trigger-card') || target.classList.contains('lore-card') || target.classList.contains('open-docket-btn')) {
                this.playOpen();
            } else {
                this.playClick(1.0, 1.0);
            }
        }, { passive: true, capture: true });

        // Input keydown for number slots and typing
        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.classList.contains('num-slot')) {
                if (e.key && e.key.length === 1) {
                    this.playType();
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                    this.playClick(0.8, 0.7);
                }
            }
        }, { passive: true, capture: true });
    }
}

// Global Singleton
window.sfx = new SFXEngine();
