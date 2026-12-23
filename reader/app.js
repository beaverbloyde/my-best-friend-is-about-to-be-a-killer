/* ==========================================================================
   36th SOT Reader - Application Logic
   ========================================================================== */

(function () {
    if (typeof history !== 'undefined' && 'scrollRestoration' in history) {
        history.scrollRestoration = 'manual';
    }
    let isResettingProgression = false;
    let isLoadingDocument = false;

    // 1. Path Resolver: Adapt depending on whether we run from /reader/ or the root
    const pathname = window.location.pathname;
    const isSubFolder = pathname.includes('/reader/') || pathname.endsWith('/reader') || pathname.includes('/reader');
    const basePath = isSubFolder ? '../' : './';

    // 2. State Management
    let docList = [];
    let totalNovelWords = '0';
    let activeDocPath = '';
    let focusedParagraphIndex = -1;

    // 2b. Visual Novel Mode engine
    const VnMode = {
        active: false,
        index: 0,
        blocks: [],
        layer: null,
        prepared: new Map(),
        typing: false,
        transitioning: false,
        suppressScrollSync: false,
        startAtTitle: false,
        loadedPath: null,
        typeTimer: null,
        blipTimer: null,
        isActive() { return this.active; },
        selector() {
            return '#document-body p, #document-body h1, #document-body h2, #document-body h3, #document-body h4, #document-body h5, #document-body h6, #document-body .scene-divider';
        },
        // The footnotes block is hidden in VN mode; its inner <p> tags must not
        // count as story paragraphs or the stepper runs off the end into them.
        collect() {
            return Array.from(document.querySelectorAll(this.selector()))
                .filter(el => !el.closest('.footnotes-section'));
        },
        storageKey() { return 'chronos_vn_index_' + activeDocPath; },
        // Progress is shared across modes: one index per document, written by both
        // the VN stepper and the normal/Zen scroll handler.
        progressKey() { return 'chronos_para_index_' + activeDocPath; },
        rememberProgress(i) {
            try { localStorage.setItem(this.progressKey(), String(i)); } catch (e) {}
        },
        recallProgress() {
            const v = parseInt(localStorage.getItem(this.progressKey()) || '-1', 10);
            return Number.isNaN(v) ? -1 : v;
        },
        // Index of the block nearest the reading line — used when entering VN from
        // normal/Zen mode so the reader lands where they left off.
        // Index of the block the reader is actually looking at: the one whose box
        // covers the reading line. Nearest-centre was off by one whenever the
        // current paragraph's centre sat above the line.
        readingLine() { return window.innerHeight * 0.4; },
        indexAtReadingLine() {
            const blocks = this.collect();
            if (!blocks.length) return 0;
            const target = this.readingLine();
            for (let i = 0; i < blocks.length; i++) {
                const r = blocks[i].getBoundingClientRect();
                if (r.height === 0 && r.width === 0) continue;
                if (r.top <= target && r.bottom >= target) return i;
            }
            // Line falls in a gap (between blocks): fall back to nearest centre.
            let best = 0, bestDist = Infinity;
            blocks.forEach((b, i) => {
                const r = b.getBoundingClientRect();
                if (r.height === 0 && r.width === 0) return;
                const d = Math.abs((r.top + r.height / 2) - target);
                if (d < bestDist) { bestDist = d; best = i; }
            });
            return best;
        },
        typeStepMs() { return Number(settings.vnTypeSpeed) || 0; },
        stepSfxOn() { return settings.vnStepSfx !== false; },
        typeSfxOn() { return settings.vnTypeSfx !== false; },
        bloomSec() { return Number(settings.vnBloomDuration) || 0; },

        // Wrap every character of a block in a span so it can bloom in sequence.
        prepare(el) {
            if (this.prepared.has(el)) return;
            this.prepared.set(el, el.innerHTML);
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            let idx = 0;
            nodes.forEach(node => {
                const text = node.nodeValue;
                if (!text) return;
                const frag = document.createDocumentFragment();
                for (const ch of text) {
                    const span = document.createElement('span');
                    span.className = 'vn-ch';
                    span.style.setProperty('--i', idx++);
                    span.textContent = ch;
                    frag.appendChild(span);
                }
                node.parentNode.replaceChild(frag, node);
            });
            el.style.setProperty('--vn-chars', String(idx));
        },

        restore() {
            // Restores the exact HTML captured by prepare(); content is same-origin project text, not user input.
            this.prepared.forEach((html, el) => { el.innerHTML = html; });
            this.prepared.clear();
        },

        finishTyping() {
            if (this.typeTimer) { clearTimeout(this.typeTimer); this.typeTimer = null; }
            if (this.blipTimer) { clearTimeout(this.blipTimer); this.blipTimer = null; }
            this.blocks.forEach(b => b.classList.remove('vn-typing'));
            this.typing = false;
        },

        init() {
            this.transitioning = true;
            this.restore();
            this.blocks = this.collect();
            // A chapter opened while VN is active always begins at its title; the
            // cross-mode bookmark only applies when toggling modes in place.
            if (this.startAtTitle) {
                this.startAtTitle = false;
                this.index = 0;
                this.rememberProgress(0);
            } else {
                const saved = this.recallProgress();
                const start = saved >= 0 ? saved : this.indexAtReadingLine();
                this.index = Math.max(0, Math.min(this.blocks.length - 1, start));
            }
            this.active = true;
            document.body.classList.add('vn-mode');
            document.body.classList.remove('zen-mode');
            if (!this.layer) {
                // No full-screen overlay: a transparent layer would swallow clicks on
                // the exit button and footnote superscripts. Listen on the wrapper instead.
                this.layer = document.getElementById('document-wrapper');
                this.layer?.addEventListener('click', (e) => this.onLayerClick(e));
            }
            document.getElementById('vn-exit-btn')?.classList.remove('hidden');
            document.getElementById('zen-settings-btn')?.classList.remove('hidden');
            document.getElementById('zen-shortcuts-btn')?.classList.remove('hidden');
            document.getElementById('zen-search-btn')?.classList.remove('hidden');
            this.show(this.index, true);
        },

        destroy() {
            this.finishTyping();
            this.transitioning = true;
            this.active = false;
            // Position is restored by the caller (setZenMode / setVnMode) through
            // scrollBlockToReadingLine. Doing it here as well caused two competing
            // rAF scrolls, which is what made the paragraph drift upward.
            document.body.classList.remove('vn-mode');
            document.getElementById('vn-exit-btn')?.classList.add('hidden');
            document.getElementById('vn-prev-chapter')?.classList.add('hidden');
            document.getElementById('vn-next-chapter')?.classList.add('hidden');
            if (!settings.zenEnabled) {
                document.getElementById('zen-settings-btn')?.classList.add('hidden');
                document.getElementById('zen-shortcuts-btn')?.classList.add('hidden');
                document.getElementById('zen-search-btn')?.classList.add('hidden');
            }
            this.blocks.forEach(b => b.classList.remove('vn-hidden'));
            this.restore();
            this.blocks = [];
            this.index = 0;
            setTimeout(() => { this.transitioning = false; }, 120);
        },

        show(i, immediate = false) {
            if (!this.blocks.length) return;
            this.finishTyping();
            this.index = Math.max(0, Math.min(this.blocks.length - 1, i));
            this.blocks.forEach((b, idx) => b.classList.toggle('vn-hidden', idx !== this.index));
            localStorage.setItem(this.storageKey(), String(this.index));
            this.rememberProgress(this.index);
            this.updateChapterNav();

            const el = this.blocks[this.index];
            if (el) {
                this.prepare(el);
                el.scrollIntoView({ block: 'center', behavior: immediate ? 'auto' : 'smooth' });
                const step = this.typeStepMs();
                const bloom = this.bloomSec();
                if (!immediate && step > 0 && bloom > 0) {
                    el.classList.remove('vn-typing');
                    void el.offsetWidth;
                    el.style.setProperty('--vn-type-step', String(step));
                    el.style.setProperty('--vn-bloom-duration', `${bloom}s`);
                    el.classList.add('vn-typing');
                    this.typing = true;
                    const chars = Number(el.style.getPropertyValue('--vn-chars')) || 0;
                    if (this.typeSfxOn() && window.sfx && step > 0) {
                        const blipEvery = Math.max(2, Math.round(28 / Math.max(step, 1) * 3));
                        let played = 0;
                        const blip = () => {
                            if (!this.typing) return;
                            window.sfx.playVnType();
                            played += blipEvery;
                            if (played < chars) this.blipTimer = setTimeout(blip, blipEvery * step);
                        };
                        this.blipTimer = setTimeout(blip, step * 2);
                    }
                    this.typeTimer = setTimeout(() => {
                        el.classList.remove('vn-typing');
                        this.typing = false;
                        this.typeTimer = null;
                        this.blipTimer = null;
                    }, chars * step + bloom * 1000 + 60);
                }
            }
            // In VN mode the reader never scrolls to 75%, so mark the chapter read on the last block
            if (this.index >= this.blocks.length - 1) markChapterAsRead(activeDocPath);
        },
        // Chapter arrows are hidden at the ends and never wrap to an empty block.
        updateChapterNav() {
            const prevBtn = document.getElementById('vn-prev-chapter');
            const nextBtn = document.getElementById('vn-next-chapter');
            const prevChapter = document.getElementById('prev-chapter-btn');
            const nextChapter = document.getElementById('next-chapter-btn');
            // Arrows appear ONLY at the boundaries: prev on the first paragraph,
            // next on the last. They are the chapter exit, not a paragraph stepper.
            const atStart = this.index <= 0;
            const atEnd = this.index >= this.blocks.length - 1;
            if (prevBtn) {
                const hidden = !atStart || !prevChapter || prevChapter.disabled;
                prevBtn.classList.toggle('hidden', hidden);
            }
            if (nextBtn) {
                const hidden = !atEnd || !nextChapter || nextChapter.disabled;
                nextBtn.classList.toggle('hidden', hidden);
            }
        },
        next() { if (this.typing) { this.finishTyping(); return; } this.stepSfx(1); this.show(this.index + 1); },
        stepSfx(dir) { if (this.stepSfxOn() && window.sfx) window.sfx.playVnStep(dir); },
        prev() { if (this.typing) { this.finishTyping(); return; } this.stepSfx(-1); this.show(this.index - 1); },
        onLayerClick(e) {
            // Never advance when the reader is interacting with a footnote or other control.
            const interactive = e.target.closest('.footnote-ref, .footnote-back, button, a, input, select, textarea, #footnote-tooltip, #vn-exit-btn');
            if (interactive) return;
            if (!this.active) return;
            // Character spans sit on top of footnote superscripts, so hit-test the rects too.
            const onFootnote = Array.from(document.querySelectorAll('.footnote-ref')).some(ref => {
                const r = ref.getBoundingClientRect();
                return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
            });
            if (onFootnote) return;
            const mid = window.innerWidth / 2;
            if (e.clientX >= mid) this.next(); else this.prev();
        }
    };
    let focusedResultIndex = -1;
    let chapterMetadata = {
        povs: new Set(),
        focuses: new Set(),
        characters: new Set(),
        mentions: new Set(),
        tags: new Set()
    };
    let footnoteMap = {};
    let encounteredFootnotes = [];

    // Dynamic alias map: handle -> Set of lowercase alias strings
    let dynamicAliases = {};

    // Dynamically loaded tags index from novelWriter metadata
    let tagsIndex = {};

    // Dynamic Chapter & Case Gating & Progression System
    const DEFAULT_PROGRESSION_RULES = (typeof LogosProgression !== "undefined" && LogosProgression.getRules) ? LogosProgression.getRules() : {
        'content/27601e10419ce.md': {
            targetType: 'chapter',
            targetTitle: 'Chapter 1.1: Crime in the Future',
            requires: {
                type: 'case',
                id: 'chapter_01_morning_routine',
                title: 'Case 1: Morning Routine',
                url: `${basePath}game/?case=cases/chapter_01_morning_routine.json`,
                teaser: 'Solve Case 1: Morning Routine to unlock Chapter 1.1.'
            }
        },
        'chapter_01_award_ceremony': {
            targetType: 'case',
            targetTitle: 'Case 2: The Conferral Ceremony',
            requires: {
                type: 'chapter',
                id: 'content/27601e10419ce.md',
                title: 'Chapter 1.1: Crime in the Future',
                url: 'index.html?file=content%2F27601e10419ce.md',
                teaser: 'Read Chapter 1.1 in the Novel Reader to unlock this conferral ceremony investigation.'
            }
        },
        'content/8e0179d6fe5e5.md': {
            targetType: 'chapter',
            targetTitle: 'Chapter 1.2: The Man on the News',
            requires: {
                type: 'case',
                id: 'chapter_01_award_ceremony',
                title: 'Case 2: The Conferral Ceremony',
                url: `${basePath}game/?case=cases/chapter_01_award_ceremony.json`,
                teaser: 'Solve Case 2: The Conferral Ceremony to unlock Chapter 1.2.'
            }
        },
        'chapter_01_the_man_on_the_news': {
            targetType: 'case',
            targetTitle: 'Case 3: The Man on the News',
            requires: {
                type: 'chapter',
                id: 'content/8e0179d6fe5e5.md',
                title: 'Chapter 1.2: The Man on the News',
                url: 'index.html?file=content%2F8e0179d6fe5e5.md',
                teaser: 'Read Chapter 1.2 in the Novel Reader to unlock this suspect reconstruction investigation.'
            }
        },
        'content/1bd7b006c55ac.md': {
            targetType: 'chapter',
            targetTitle: 'Chapter 1.3: The Charred Body',
            requires: {
                type: 'case',
                id: 'chapter_01_the_man_on_the_news',
                title: 'Case 3: The Man on the News',
                url: `${basePath}game/?case=cases/chapter_01_the_man_on_the_news.json`,
                teaser: 'Solve Case 3: The Man on the News to unlock Chapter 1.3.'
            }
        },
        'content/9d0d0bb96c432.md': {
            targetType: 'chapter',
            targetTitle: 'Chapter 1.4: Prime Suspect',
            requires: {
                type: 'chapter',
                id: 'content/1bd7b006c55ac.md',
                title: 'Chapter 1.3: The Charred Body',
                url: 'index.html?file=content%2F1bd7b006c55ac.md',
                teaser: 'Read Chapter 1.3 in the Novel Reader to unlock Chapter 1.4.'
            }
        }
    };

    let progressionRules = Object.assign({}, DEFAULT_PROGRESSION_RULES);

    async function loadProgressionRules() {
        const casesBasePath = `${basePath}game/cases/`;
        if (typeof LogosProgression !== "undefined") {
            try {
                progressionRules = await LogosProgression.loadRules(`${casesBasePath}progression.json`);
                return progressionRules;
            } catch (e) {
                console.warn("LogosProgression loadRules failed, falling back to fetch:", e);
            }
        }
        try {
            const res = await fetch(`${casesBasePath}progression.json?t=${Date.now()}`);
            if (res.ok) {
                const data = await res.json();
                if (data && Array.isArray(data.rules)) {
                    progressionRules = {};
                    data.rules.forEach(rule => {
                        const target = rule.target || rule.chapter || rule.case;
                        if (!target) return;

                        let req = rule.requires;
                        if (!req) {
                            if (rule.requiresCase) {
                                const cleanCaseId = rule.requiresCase.replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');
                                req = {
                                    type: 'case',
                                    id: rule.requiresCase,
                                    title: rule.caseTitle || `Case ${rule.requiresCase}`,
                                    url: `${basePath}game/?case=cases/${cleanCaseId}.json`,
                                    teaser: rule.teaser || 'Solve the case investigation to unlock.'
                                };
                            } else if (rule.requiresChapter) {
                                req = {
                                    type: 'chapter',
                                    id: rule.requiresChapter,
                                    title: rule.chapterTitle || 'Previous Chapter',
                                    url: `index.html?file=${encodeURIComponent(rule.requiresChapter)}`,
                                    teaser: rule.teaser || 'Read the required chapter to unlock.'
                                };
                            }
                        } else if (req && !req.url) {
                            const cleanCaseId = (req.id || '').replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');
                            req.url = req.type === 'case'
                                ? `${basePath}game/?case=cases/${cleanCaseId}.json`
                                : `index.html?file=${encodeURIComponent(req.id)}`;
                        }

                        if (req) {
                            const ruleObj = {
                                targetType: rule.targetType || (target.endsWith('.md') ? 'chapter' : 'case'),
                                targetTitle: rule.targetTitle || '',
                                requires: req
                            };
                            progressionRules[target] = ruleObj;
                            const cleanTarget = target.replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');
                            progressionRules[cleanTarget] = ruleObj;
                        }
                    });
                }
            }
        } catch (e) {
            console.warn("Could not load dynamic cases/progression.json:", e);
        }
        return progressionRules;
    }

    function isChapterUnlocked(path) {
        if (typeof LogosProgression !== "undefined") {
            return LogosProgression.isChapterUnlocked(path);
        }
        if (!path) return true;
        const cleanPath = path.replace(/^[./]+/, '').replace(/^\.\.\//, '');
        const rawPath = cleanPath.replace(/^content\//, '');
        if (
            localStorage.getItem(`chapter_unlocked_${path}`) === 'true' ||
            localStorage.getItem(`chapter_unlocked_${cleanPath}`) === 'true' ||
            localStorage.getItem(`chapter_unlocked_${rawPath}`) === 'true' ||
            localStorage.getItem(`chapter_unlocked_content/${rawPath}`) === 'true'
        ) {
            return true;
        }

        const rule = progressionRules[path] || 
                     progressionRules[cleanPath] || 
                     progressionRules[rawPath] || 
                     progressionRules[`content/${rawPath}`];
        if (!rule || !rule.requires) return true;

        const req = rule.requires;
        if (req.type === 'chapter' || (req.id && req.id.endsWith('.md'))) {
            const reqPath = req.id.replace(/^[./]+/, '');
            const rawReqPath = reqPath.replace(/^content\//, '');
            const legacyPath = reqPath.replace(/\.md$/, '.nwd');
            const legacyRaw = rawReqPath.replace(/\.md$/, '.nwd');
            return localStorage.getItem(`chapter_read_${req.id}`) === 'true' ||
                   localStorage.getItem(`chapter_read_${reqPath}`) === 'true' ||
                   localStorage.getItem(`chapter_read_${rawReqPath}`) === 'true' ||
                   localStorage.getItem(`chapter_read_content/${rawReqPath}`) === 'true' ||
                   localStorage.getItem(`chapter_read_${legacyPath}`) === 'true' ||
                   localStorage.getItem(`chapter_read_${legacyRaw}`) === 'true' ||
                   localStorage.getItem(`chapter_read_content/${legacyRaw}`) === 'true';
        }
        const reqCaseId = (req.id || "").replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');
        return localStorage.getItem(`case_solved_${reqCaseId}`) === 'true' ||
               localStorage.getItem(`case_solved_${req.id}`) === 'true';
    }

    let unlockToastTimeout;

    function showUnlockToast(title, url, type = 'chapter') {
        const toast = document.getElementById('unlock-toast');
        if (!toast) return;

        const badgeEl = document.getElementById('unlock-toast-badge');
        const titleEl = document.getElementById('unlock-toast-title');
        const btnEl = document.getElementById('unlock-toast-btn');

        if (badgeEl) {
            if (type === 'case') {
                badgeEl.innerText = 'CASE UNLOCKED';
            } else if (type === 'chapter') {
                badgeEl.innerText = 'CHAPTER UNLOCKED';
            } else {
                badgeEl.innerText = 'CONTENT UNLOCKED';
            }
        }

        if (titleEl) {
            titleEl.innerText = title;
        }
        if (btnEl) {
            btnEl.href = url || '#';
            btnEl.innerText = type === 'case' ? 'Launch Case ↵' : 'Read Chapter ↵';
            if (type === 'case') {
                btnEl.onclick = null;
            } else {
                btnEl.onclick = (e) => {
                    if (url && url.includes('file=')) {
                        e.preventDefault();
                        const targetPath = new URLSearchParams(url.split('?')[1]).get('file');
                        if (targetPath) {
                            hideUnlockToast();
                            navigateToDocument(targetPath);
                        }
                    }
                };
            }
        }

        toast.classList.remove('hidden');
        try {
            if (window.sfx) {
                if (typeof window.sfx.playUnlock === 'function') {
                    window.sfx.playUnlock();
                } else if (typeof window.sfx.playSuccess === 'function') {
                    window.sfx.playSuccess();
                }
            }
        } catch (e) {}
        clearTimeout(unlockToastTimeout);
        unlockToastTimeout = setTimeout(() => {
            hideUnlockToast();
        }, 8000);
    }

    function hideUnlockToast() {
        const toast = document.getElementById('unlock-toast');
        if (toast) toast.classList.add('hidden');
    }

    function markChapterAsRead(path) {
        if (!path || !path.endsWith('.md')) return;
        if (!isChapterUnlocked(path)) return;
        autoCollectAllChapterKeywords(path);
        const cleanPath = path.replace(/^[./]+/, '');
        const alreadyRead = localStorage.getItem(`chapter_read_${path}`) === 'true' ||
                            localStorage.getItem(`chapter_read_${cleanPath}`) === 'true';
        if (!alreadyRead) {
            if (typeof LogosProgression !== "undefined") {
                LogosProgression.markChapterRead(path);
            } else {
                localStorage.setItem(`chapter_read_${path}`, 'true');
                localStorage.setItem(`chapter_read_${cleanPath}`, 'true');
            }

            // Find what was unlocked by completing this chapter
            const newlyUnlocked = [];
            const allRules = (typeof LogosProgression !== "undefined" && LogosProgression.getRules) ? LogosProgression.getRules() : progressionRules;
            const rawPath = cleanPath.replace(/^content\//, '');

            Object.entries(allRules).forEach(([target, rule]) => {
                if (!rule || !rule.requires) return;
                const req = rule.requires;
                const reqId = req.id ? req.id.replace(/^[./]+/, '') : '';
                const cleanReqId = reqId.replace(/^content\//, '');

                if (req.type === 'chapter' && (req.id === path || reqId === cleanPath || cleanReqId === rawPath)) {
                    const isCase = rule.targetType === 'case' || (!target.endsWith('.md') && !target.includes('/'));
                    const cleanTarget = target.replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');

                    if (!newlyUnlocked.some(u => u.target === target || (cleanTarget && u.target === cleanTarget))) {
                        newlyUnlocked.push({
                            target: target,
                            targetType: isCase ? 'case' : 'chapter',
                            targetTitle: rule.targetTitle || target,
                            url: isCase ? `${basePath}game/?case=cases/${cleanTarget}.json` : `index.html?file=${encodeURIComponent(target)}`
                        });
                    }
                }
            });

            // Re-render sidebar navigation with highlight pulse
            renderNavigation(newlyUnlocked.map(u => u.target));
            setupPrevNextButtons();

            // Display toast notification if items were unlocked
            if (newlyUnlocked.length > 0) {
                const first = newlyUnlocked[0];
                const typeLabel = first.targetType === 'case' ? 'New Case Unlocked' : 'New Chapter Unlocked';
                showUnlockToast(`${typeLabel}: ${first.targetTitle || 'Next Segment'}`, first.url, first.targetType);
            } else {
                // If it's a regular chapter without custom rules, check if next chapter became available
                const novels = docList.filter(item => item.class === 'NOVEL');
                const novelHashes = new Set(novels.map(item => item.hash));
                const rootChapters = novels.filter(item => !novelHashes.has(item.parentHash));
                const currentIndex = rootChapters.findIndex(n => n.path === path);
                if (currentIndex !== -1 && currentIndex < rootChapters.length - 1) {
                    const nextDoc = rootChapters[currentIndex + 1];
                    if (isChapterUnlocked(nextDoc.path)) {
                        showUnlockToast(`Chapter Unlocked: ${nextDoc.title}`, `index.html?file=${encodeURIComponent(nextDoc.path)}`, 'chapter');
                    }
                }
            }
        }
    }

    // Autocomplete Font Search lists
    const SYSTEM_FONTS = [
        "Arial", "Arial Black", "Bookman Old Style", "Comic Sans MS", 
        "Courier New", "Georgia", "Garamond", "Helvetica", "Impact", 
        "Lucida Console", "Lucida Sans Unicode", "Palatino Linotype", 
        "Segoe UI", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana"
    ];

    const POPULAR_GOOGLE_FONTS = [
        "Roboto", "Open Sans", "Lato", "Montserrat", "Playfair Display", 
        "Merriweather", "Oswald", "Source Sans Pro", "PT Sans", "PT Serif", 
        "EB Garamond", "Lora", "Noto Sans", "Noto Serif", "Nunito", "Poppins", 
        "Crimson Text", "Alegreya", "Cardo", "Cormorant Garamond", "Neuton", 
        "Domine", "Cinzel", "Inconsolata", "Courier Prime", "Bitter", "Cabin", 
        "Fira Sans", "Josefin Sans", "Libre Baskerville", "Libre Franklin", 
        "Mulish", "Quicksand", "Rubik", "Spectral", "Titillium Web", "Work Sans"
    ];

    let availableFonts = {
        "Preset Fonts": ["Lora", "Inter", "JetBrains Mono", "System Default"],
        "Web Safe Fonts": SYSTEM_FONTS,
        "Google Fonts": POPULAR_GOOGLE_FONTS
    };

    let localFontsList = [];

    function getStoredFontFamily() {
        const stored = localStorage.getItem('reader-font-family');
        if (!stored) return 'Lora';
        if (stored === 'var(--font-lora)') return 'Lora';
        if (stored === 'var(--font-inter)') return 'Inter';
        if (stored === 'var(--font-mono)') return 'JetBrains Mono';
        if (stored === 'system-ui') return 'System Default';
        if (stored === 'custom') {
            return localStorage.getItem('reader-custom-font') || 'Lora';
        }
        return stored;
    }

    // 3. Initialize Settings
    const settings = {
        theme: localStorage.getItem('reader-theme') || 'soviet-amber',
        fontFamily: getStoredFontFamily(),
        fontSize: parseInt(localStorage.getItem('reader-font-size')) || 18,
        lineHeight: parseFloat(localStorage.getItem('reader-line-height')) || 1.6,
        maxWidth: parseInt(localStorage.getItem('reader-max-width')) || 750,
        speechEnabled: localStorage.getItem('reader-speech-enabled') !== 'false',
        highlightMode: localStorage.getItem('reader-highlight-mode') || 'text-only',
        epaperTransition: localStorage.getItem('reader-epaper-transition') !== 'false',
        epaperDuration: parseFloat(localStorage.getItem('reader-epaper-duration')) || 0.50,
        displayProfile: localStorage.getItem('reader-display-profile') || 'clean',
        displayIntensity: parseInt(localStorage.getItem('reader-display-intensity') || '65', 10),
        displaySpeed: parseInt(localStorage.getItem('reader-display-speed') || '2', 10),
        zenEnabled: localStorage.getItem('reader-zen-enabled') === 'true',
        spotlightEnabled: localStorage.getItem('reader-spotlight-enabled') === 'true',
        spotlightSize: parseInt(localStorage.getItem('reader-spotlight-size')) || 3,
        vnEnabled: localStorage.getItem('reader-vn-enabled') === 'true',
        vnTypeSpeed: parseInt(localStorage.getItem('reader-vn-type-speed') || '12', 10),
        vnBloomDuration: parseFloat(localStorage.getItem('reader-vn-bloom-duration') || '0.35'),
        vnFontSize: parseInt(localStorage.getItem('reader-vn-font-size') || '22', 10),
        vnStepSfx: localStorage.getItem('reader-vn-step-sfx') !== 'false',
        vnTypeSfx: localStorage.getItem('reader-vn-type-sfx') !== 'false',
        autoScrollEnabled: localStorage.getItem('reader-auto-scroll-enabled') === 'true',
        autoScrollSpeed: parseFloat(localStorage.getItem('reader-auto-scroll-speed') || '20'),
        vnAutoEnabled: localStorage.getItem('reader-vn-auto-enabled') === 'true',
        vnAutoWpm: parseInt(localStorage.getItem('reader-vn-auto-wpm') || '200', 10),
        vnAutoBase: parseFloat(localStorage.getItem('reader-vn-auto-base') || '0.8'),
        vnAutoScale: localStorage.getItem('reader-vn-auto-scale') !== 'false'
    };



    // Helper to dynamically load a Google Font
    function loadGoogleFont(fontName) {
        if (!fontName || fontName === 'System Default') return;
        const apiFontName = fontName.trim().replace(/\s+/g, '+');
        const linkId = `gfont-${apiFontName.toLowerCase()}`;
        if (document.getElementById(linkId)) return;
        
        const link = document.createElement('link');
        link.id = linkId;
        link.rel = 'stylesheet';
        link.href = `https://fonts.googleapis.com/css2?family=${apiFontName}:ital,wght@0,300;0,400;0,500;0,700;1,300;1,400;1,700&display=swap`;
        document.head.appendChild(link);
    }

    // Apply active settings values to the DOM and CSS variables
    function applySettings() {
        // Apply Theme Class to Body
        document.body.className = '';
        document.body.classList.add(`theme-${settings.theme}`);
        
        // Apply CSS custom variables
        const root = document.documentElement;
        root.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
        root.style.setProperty('--reader-line-height', settings.lineHeight);
        root.style.setProperty('--reader-max-width', `${settings.maxWidth}px`);
        
        // Dynamic custom font resolution
        let activeFont = settings.fontFamily;
        if (activeFont === 'Lora') {
            activeFont = 'var(--font-lora)';
        } else if (activeFont === 'Inter') {
            activeFont = 'var(--font-inter)';
        } else if (activeFont === 'JetBrains Mono') {
            activeFont = 'var(--font-mono)';
        } else if (activeFont === 'System Default' || activeFont === 'system-ui') {
            activeFont = 'system-ui';
        } else {
            // It's a custom font, load it dynamically from Google Fonts if needed
            loadGoogleFont(settings.fontFamily);
        }
        root.style.setProperty('--reader-font-family', activeFont);

        // Apply Highlight Mode to reader container
        const reader = document.getElementById('document-body');
        reader.className = '';
        if (settings.speechEnabled) {
            reader.classList.add(`speech-mode-${settings.highlightMode}`);
        } else {
            reader.classList.add('speech-disabled');
        }

        // Update settings controls values
        const fontSearchInput = document.getElementById('font-search-input');
        if (fontSearchInput) {
            fontSearchInput.value = settings.fontFamily;
        }
        document.getElementById('font-size-slider').value = settings.fontSize;
        document.getElementById('font-size-value').innerText = `${settings.fontSize}px`;
        document.getElementById('line-height-slider').value = settings.lineHeight;
        document.getElementById('line-height-value').innerText = settings.lineHeight;
        document.getElementById('container-width-slider').value = settings.maxWidth;
        document.getElementById('container-width-value').innerText = `${settings.maxWidth}px`;
        document.getElementById('speech-styling-toggle').checked = settings.speechEnabled;
        document.getElementById('highlight-mode-select').value = settings.highlightMode;

        // Highlight Mode select container visibility
        const highlightModeContainer = document.getElementById('highlight-mode-container');
        if (settings.speechEnabled) {
            highlightModeContainer.style.display = 'flex';
        } else {
            highlightModeContainer.style.display = 'none';
        }

        // Zen Mode and Spotlight settings checked state
        const zenToggle = document.getElementById('zen-mode-toggle');
        if (zenToggle) zenToggle.checked = settings.zenEnabled;
        const spotlightToggle = document.getElementById('spotlight-toggle');
        if (spotlightToggle) spotlightToggle.checked = settings.spotlightEnabled;

        // Visual Novel Mode is mutually exclusive with Zen Mode
        const vnToggle = document.getElementById('vn-mode-toggle');
        if (vnToggle) vnToggle.checked = settings.vnEnabled;
        const vnTypeSlider = document.getElementById('vn-type-speed-slider');
        if (vnTypeSlider) vnTypeSlider.value = settings.vnTypeSpeed;
        const vnTypeVal = document.getElementById('vn-type-speed-val');
        if (vnTypeVal) vnTypeVal.innerText = `${settings.vnTypeSpeed}ms`;
        const vnBloomSlider = document.getElementById('vn-bloom-duration-slider');
        if (vnBloomSlider) vnBloomSlider.value = settings.vnBloomDuration;
        const vnBloomVal = document.getElementById('vn-bloom-duration-val');
        if (vnBloomVal) vnBloomVal.innerText = `${Number(settings.vnBloomDuration).toFixed(2)}s`;
        const vnOptionsContainer = document.getElementById('vn-options-container');
        if (vnOptionsContainer) vnOptionsContainer.style.display = settings.vnEnabled ? 'block' : 'none';
        document.documentElement.style.setProperty('--vn-font-size', `${settings.vnFontSize}px`);
        const vnFontSlider = document.getElementById('vn-font-size-slider');
        if (vnFontSlider) vnFontSlider.value = settings.vnFontSize;
        const vnFontVal = document.getElementById('vn-font-size-val');
        if (vnFontVal) vnFontVal.innerText = `${settings.vnFontSize}px`;
        const vnStepSfxToggle = document.getElementById('vn-step-sfx-toggle');
        if (vnStepSfxToggle) vnStepSfxToggle.checked = settings.vnStepSfx;
        const vnTypeSfxToggle = document.getElementById('vn-type-sfx-toggle');
        if (vnTypeSfxToggle) vnTypeSfxToggle.checked = settings.vnTypeSfx;
        const vnAutoToggle = document.getElementById('vn-auto-toggle');
        if (vnAutoToggle) vnAutoToggle.checked = settings.vnAutoEnabled;
        const vnAutoOptions = document.getElementById('vn-auto-options');
        if (vnAutoOptions) vnAutoOptions.style.display = settings.vnAutoEnabled ? 'block' : 'none';
        const vnAutoWpmSlider = document.getElementById('vn-auto-wpm-slider');
        if (vnAutoWpmSlider) vnAutoWpmSlider.value = settings.vnAutoWpm;
        const vnAutoWpmVal = document.getElementById('vn-auto-wpm-val');
        if (vnAutoWpmVal) vnAutoWpmVal.innerText = `${settings.vnAutoWpm} wpm`;
        const vnAutoBaseSlider = document.getElementById('vn-auto-base-slider');
        if (vnAutoBaseSlider) vnAutoBaseSlider.value = settings.vnAutoBase;
        const vnAutoBaseVal = document.getElementById('vn-auto-base-val');
        if (vnAutoBaseVal) vnAutoBaseVal.innerText = `${Number(settings.vnAutoBase).toFixed(1)}s`;
        const vnAutoScaleToggle = document.getElementById('vn-auto-scale-toggle');
        if (vnAutoScaleToggle) vnAutoScaleToggle.checked = settings.vnAutoScale;
        const autoScrollToggle = document.getElementById('auto-scroll-toggle');
        if (autoScrollToggle) autoScrollToggle.checked = settings.autoScrollEnabled;
        const autoScrollOptions = document.getElementById('auto-scroll-options');
        if (autoScrollOptions) autoScrollOptions.style.display = settings.autoScrollEnabled ? 'block' : 'none';
        const autoScrollSlider = document.getElementById('auto-scroll-speed-slider');
        if (autoScrollSlider) autoScrollSlider.value = settings.autoScrollSpeed;
        const autoScrollVal = document.getElementById('auto-scroll-speed-val');
        if (autoScrollVal) autoScrollVal.innerText = `${settings.autoScrollSpeed}s`;
        if (settings.vnEnabled && settings.zenEnabled) {
            settings.zenEnabled = false;
            localStorage.setItem('reader-zen-enabled', 'false');
            if (zenToggle) zenToggle.checked = false;
        }
        document.body.classList.toggle('vn-mode', settings.vnEnabled);
        updateAutoIndicator();
        if (settings.vnEnabled) {
            document.body.classList.remove('zen-mode');
        }

        // Apply Zen Mode class to body and display exit button
        if (settings.zenEnabled) {
            document.body.classList.add('zen-mode');
            document.getElementById('zen-exit-btn')?.classList.remove('hidden');
            document.getElementById('zen-shortcuts-btn')?.classList.remove('hidden');
            document.getElementById('zen-search-btn')?.classList.remove('hidden');
            document.getElementById('zen-settings-btn')?.classList.remove('hidden');
            const spotlightRow = document.getElementById('spotlight-row');
            if (spotlightRow) spotlightRow.style.display = 'flex';
        } else {
            document.body.classList.remove('zen-mode');
            document.getElementById('zen-exit-btn')?.classList.add('hidden');
            if (!settings.vnEnabled) {
                // VN mode keeps its own shortcuts/search/settings buttons visible.
                document.getElementById('zen-shortcuts-btn')?.classList.add('hidden');
                document.getElementById('zen-search-btn')?.classList.add('hidden');
                document.getElementById('zen-settings-btn')?.classList.add('hidden');
            }
            const spotlightRow = document.getElementById('spotlight-row');
            if (spotlightRow) spotlightRow.style.display = 'none';
        }

        // Apply Spotlight class to body and spotlight size dropdown visibility
        const spotlightSizeContainer = document.getElementById('spotlight-size-container');
        const spotlightSizeSelect = document.getElementById('spotlight-size-select');
        
        if (spotlightSizeSelect) spotlightSizeSelect.value = settings.spotlightSize;

        if (settings.zenEnabled && settings.spotlightEnabled) {
            document.body.classList.add('spotlight-enabled');
            if (spotlightSizeContainer) spotlightSizeContainer.style.display = 'block';
            triggerSpotlightUpdate();
        } else {
            document.body.classList.remove('spotlight-enabled');
            if (spotlightSizeContainer) spotlightSizeContainer.style.display = 'none';
            document.querySelectorAll('.scroll-active, .scroll-neighbor-1, .scroll-neighbor-2').forEach(p => {
                p.classList.remove('scroll-active');
                p.classList.remove('scroll-neighbor-1');
                p.classList.remove('scroll-neighbor-2');
            });
        }

        // E-Paper Transition checkbox state and duration
        const epaperToggle = document.getElementById('epaper-transition-toggle');
        if (epaperToggle) epaperToggle.checked = settings.epaperTransition;

        const epaperDurationSlider = document.getElementById('epaper-duration-slider');
        const epaperDurationVal = document.getElementById('epaper-duration-val');
        const epaperDurationContainer = document.getElementById('epaper-duration-container');
        if (epaperDurationSlider) epaperDurationSlider.value = settings.epaperDuration;
        if (epaperDurationVal) epaperDurationVal.innerText = `${Number(settings.epaperDuration).toFixed(2)}s`;
        if (epaperDurationContainer) epaperDurationContainer.style.display = settings.epaperTransition ? 'block' : 'none';
        document.documentElement.style.setProperty('--epaper-bloom-duration', `${settings.epaperDuration}s`);

        // Display Glass & Hardware Profile
        document.body.classList.remove(
            'display-profile-mesh',
            'display-profile-plasma',
            'display-profile-epaper',
            'display-profile-microfiche',
            'display-profile-frost',
            'display-profile-crt',
            'crt-static'
        );

        const profile = settings.displayProfile || 'clean';
        if (profile !== 'clean') {
            document.body.classList.add(`display-profile-${profile}`);
        }

        const displayIntensity = typeof settings.displayIntensity === 'number' ? settings.displayIntensity : 65;
        const intensityOpacity = (displayIntensity / 100).toFixed(2);
        document.documentElement.style.setProperty('--display-intensity', intensityOpacity);

        const speedIdx = typeof settings.displaySpeed === 'number' ? Math.max(0, Math.min(4, settings.displaySpeed)) : 2;
        const speedMap = [null, '14s', '7s', '3.5s', '1.8s'];
        const speedLabels = ['Static', 'Slow (14s)', 'Normal (7s)', 'Fast (3.5s)', 'Rapid (1.8s)'];

        if (speedIdx === 0) {
            document.body.classList.add('crt-static');
        } else {
            document.documentElement.style.setProperty('--display-speed', speedMap[speedIdx]);
        }

        document.querySelectorAll('.reader-profile-card').forEach(card => {
            card.classList.toggle('active', card.dataset.profile === profile);
        });

        const profileControls = document.getElementById('reader-profile-controls');
        if (profileControls) {
            profileControls.style.display = profile === 'clean' ? 'none' : 'flex';
        }

        const speedRow = document.getElementById('reader-display-speed-row');
        if (speedRow) {
            speedRow.style.display = profile === 'crt' ? 'block' : 'none';
        }

        const readerIntensitySlider = document.getElementById('reader-display-intensity-slider');
        const readerIntensityVal = document.getElementById('reader-display-intensity-val');
        if (readerIntensitySlider && parseInt(readerIntensitySlider.value, 10) !== displayIntensity) {
            readerIntensitySlider.value = displayIntensity;
        }
        if (readerIntensityVal) readerIntensityVal.innerText = `${displayIntensity}%`;

        const readerSpeedSlider = document.getElementById('reader-display-speed-slider');
        const readerSpeedVal = document.getElementById('reader-display-speed-val');
        if (readerSpeedSlider && parseInt(readerSpeedSlider.value, 10) !== speedIdx) {
            readerSpeedSlider.value = speedIdx;
        }
        if (readerSpeedVal) readerSpeedVal.innerText = speedLabels[speedIdx];

        // Update Theme selector buttons active state
        document.querySelectorAll('.theme-btn').forEach(btn => {
            btn.classList.remove('active');
            if (btn.dataset.theme === settings.theme) {
                btn.classList.add('active');
            }
        });
    }

    function saveSettings() {
        localStorage.setItem('reader-theme', settings.theme);
        localStorage.setItem('reader-font-family', settings.fontFamily);
        localStorage.setItem('reader-font-size', settings.fontSize);
        localStorage.setItem('reader-line-height', settings.lineHeight);
        localStorage.setItem('reader-max-width', settings.maxWidth);
        localStorage.setItem('reader-speech-enabled', settings.speechEnabled);
        localStorage.setItem('reader-highlight-mode', settings.highlightMode);
        localStorage.setItem('reader-epaper-transition', settings.epaperTransition);
        localStorage.setItem('reader-epaper-duration', settings.epaperDuration);
        localStorage.setItem('reader-display-profile', settings.displayProfile);
        localStorage.setItem('reader-display-intensity', settings.displayIntensity);
        localStorage.setItem('reader-display-speed', settings.displaySpeed);
        localStorage.setItem('reader-zen-enabled', settings.zenEnabled);
        localStorage.setItem('reader-spotlight-enabled', settings.spotlightEnabled);
        localStorage.setItem('reader-spotlight-size', settings.spotlightSize);
        localStorage.setItem('reader-vn-enabled', settings.vnEnabled);
        localStorage.setItem('reader-vn-type-speed', settings.vnTypeSpeed);
        localStorage.setItem('reader-vn-bloom-duration', settings.vnBloomDuration);
        localStorage.setItem('reader-vn-font-size', settings.vnFontSize);
        localStorage.setItem('reader-vn-step-sfx', settings.vnStepSfx);
        localStorage.setItem('reader-vn-type-sfx', settings.vnTypeSfx);
        localStorage.setItem('reader-auto-scroll-enabled', settings.autoScrollEnabled);
        localStorage.setItem('reader-auto-scroll-speed', settings.autoScrollSpeed);
        localStorage.setItem('reader-vn-auto-enabled', settings.vnAutoEnabled);
        localStorage.setItem('reader-vn-auto-wpm', settings.vnAutoWpm);
        localStorage.setItem('reader-vn-auto-base', settings.vnAutoBase);
        localStorage.setItem('reader-vn-auto-scale', settings.vnAutoScale);
    }

    function switchSidebarTab(tabName) {
        const tabManuscript = document.getElementById('tab-manuscript');
        const tabLore = document.getElementById('tab-lore');
        const manuscriptPanel = document.getElementById('manuscript-panel');
        const lorePanel = document.getElementById('lore-panel');
        if (!tabManuscript || !tabLore) return;
        
        if (tabName === 'manuscript') {
            tabManuscript.classList.add('active');
            tabLore.classList.remove('active');
            manuscriptPanel.classList.add('active');
            lorePanel.classList.remove('active');
        } else if (tabName === 'lore') {
            tabLore.classList.add('active');
            tabManuscript.classList.remove('active');
            lorePanel.classList.add('active');
            manuscriptPanel.classList.remove('active');
        }
    }

    // 5. Sidebar & Navigation Tabs
    function initTabs() {
        const tabManuscript = document.getElementById('tab-manuscript');
        const tabLore = document.getElementById('tab-lore');
        const manuscriptPanel = document.getElementById('manuscript-panel');
        const lorePanel = document.getElementById('lore-panel');

        tabManuscript.addEventListener('click', () => {
            tabManuscript.classList.add('active');
            tabLore.classList.remove('active');
            manuscriptPanel.classList.add('active');
            lorePanel.classList.remove('active');
        });

        tabLore.addEventListener('click', () => {
            tabLore.classList.add('active');
            tabManuscript.classList.remove('active');
            lorePanel.classList.add('active');
            manuscriptPanel.classList.remove('active');
        });

        // Sidebar collapsible controls (Desktop + Mobile)
        const sidebarToggle = document.getElementById('sidebar-toggle-btn');
        const sidebarClose = document.getElementById('sidebar-close-btn');
        const sidebar = document.getElementById('sidebar');

        // Set initial state based on window size
        if (window.innerWidth < 900) {
            sidebar.classList.add('collapsed');
        } else {
            sidebar.classList.remove('collapsed');
        }

        sidebarToggle.addEventListener('click', () => {
            sidebar.classList.toggle('collapsed');
        });

        sidebarClose.addEventListener('click', () => {
            sidebar.classList.add('collapsed');
        });
    }

    // 6. Settings Drawer Controls
    function initDrawer() {
        const toggleBtn = document.getElementById('settings-toggle-btn');
        const closeBtn = document.getElementById('settings-close-btn');
        const backdrop = document.getElementById('settings-backdrop');
        const drawer = document.getElementById('settings-drawer');

        function openDrawer() {
            drawer.classList.add('visible');
            backdrop.classList.add('visible');
        }

        function closeDrawer() {
            drawer.classList.remove('visible');
            backdrop.classList.remove('visible');
        }

        toggleBtn.addEventListener('click', openDrawer);
        closeBtn.addEventListener('click', closeDrawer);
        backdrop.addEventListener('click', closeDrawer);

        // Theme buttons
        document.querySelectorAll('.theme-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                settings.theme = btn.dataset.theme;
                applySettings();
                saveSettings();
            });
        });

        // Searchable Autocomplete Font Input & Scan
        const fontInput = document.getElementById('font-search-input');
        const fontDropdown = document.getElementById('font-search-results');
        const scanBtn = document.getElementById('scan-local-fonts-btn');
        
        if (fontInput && fontDropdown) {
            fontInput.addEventListener('focus', () => {
                renderFontSuggestions(fontInput.value);
                fontDropdown.classList.add('open');
            });
            
            fontInput.addEventListener('input', (e) => {
                renderFontSuggestions(e.target.value);
                fontDropdown.classList.add('open');
            });

            fontInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    selectFont(fontInput.value);
                }
            });
            
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.font-search-wrapper')) {
                    fontDropdown.classList.remove('open');
                }
            });
        }
        
        if (scanBtn) {
            scanBtn.addEventListener('click', () => {
                scanLocalFonts();
            });
        }

        // Font Size Slider
        document.getElementById('font-size-slider').addEventListener('input', (e) => {
            settings.fontSize = parseInt(e.target.value);
            applySettings();
            saveSettings();
        });

        // Line Height Slider
        document.getElementById('line-height-slider').addEventListener('input', (e) => {
            settings.lineHeight = parseFloat(e.target.value);
            applySettings();
            saveSettings();
        });

        // Max Width Slider
        document.getElementById('container-width-slider').addEventListener('input', (e) => {
            settings.maxWidth = parseInt(e.target.value);
            applySettings();
            saveSettings();
        });

        // Speech Toggle
        document.getElementById('speech-styling-toggle').addEventListener('change', (e) => {
            settings.speechEnabled = e.target.checked;
            applySettings();
            saveSettings();
        });

        // Highlight Mode Select
        document.getElementById('highlight-mode-select').addEventListener('change', (e) => {
            settings.highlightMode = e.target.value;
            applySettings();
            saveSettings();
        });

        // Electro-Cellulose E-Paper Transition
        const epaperToggle = document.getElementById('epaper-transition-toggle');
        const epaperDurationContainer = document.getElementById('epaper-duration-container');
        const epaperDurationSlider = document.getElementById('epaper-duration-slider');
        const epaperDurationVal = document.getElementById('epaper-duration-val');

        if (epaperToggle) {
            epaperToggle.addEventListener('change', (e) => {
                settings.epaperTransition = e.target.checked;
                if (epaperDurationContainer) {
                    epaperDurationContainer.style.display = settings.epaperTransition ? 'block' : 'none';
                }
                saveSettings();
                if (settings.epaperTransition) {
                    triggerEpaperRefresh();
                }
            });
        }

        if (epaperDurationSlider) {
            let previewDebounceTimer = null;
            epaperDurationSlider.addEventListener('input', (e) => {
                const val = parseFloat(e.target.value);
                settings.epaperDuration = val;
                if (epaperDurationVal) {
                    epaperDurationVal.innerText = `${val.toFixed(2)}s`;
                }
                document.documentElement.style.setProperty('--epaper-bloom-duration', `${val}s`);
                saveSettings();

                // Live preview with light debounce
                clearTimeout(previewDebounceTimer);
                previewDebounceTimer = setTimeout(() => {
                    triggerEpaperRefresh();
                }, 150);
            });
        }

        // Display Hardware Profile Cards
        document.querySelectorAll('.reader-profile-card').forEach(btn => {
            btn.addEventListener('click', () => {
                const profile = btn.dataset.profile;
                if (profile) {
                    settings.displayProfile = profile;
                    applySettings();
                    saveSettings();
                }
            });
        });

        // Display Profile Intensity Slider
        const readerIntensitySlider = document.getElementById('reader-display-intensity-slider');
        if (readerIntensitySlider) {
            readerIntensitySlider.addEventListener('input', (e) => {
                settings.displayIntensity = parseInt(e.target.value, 10);
                applySettings();
                saveSettings();
            });
        }

        // Display Profile Motion Speed Slider
        const readerSpeedSlider = document.getElementById('reader-display-speed-slider');
        if (readerSpeedSlider) {
            readerSpeedSlider.addEventListener('input', (e) => {
                settings.displaySpeed = parseInt(e.target.value, 10);
                applySettings();
                saveSettings();
            });
        }

        // Tactile SFX Controls
        const sfxToggle = document.getElementById('reader-sfx-toggle');
        const sfxSlider = document.getElementById('reader-sfx-volume-slider');
        const sfxVal = document.getElementById('reader-sfx-volume-val');

        if (sfxToggle && window.sfx) {
            sfxToggle.checked = window.sfx.enabled;
            sfxToggle.addEventListener('change', (e) => {
                window.sfx.setEnabled(e.target.checked);
            });
        }

        if (sfxSlider && window.sfx) {
            sfxSlider.value = Math.round(window.sfx.volume * 100);
            if (sfxVal) sfxVal.innerText = `${sfxSlider.value}%`;
            sfxSlider.addEventListener('input', (e) => {
                const vol = parseInt(e.target.value, 10) / 100;
                window.sfx.setVolume(vol);
                if (sfxVal) sfxVal.innerText = `${e.target.value}%`;
            });
        }

        // Case and chapter progression management buttons
        const relockBtn = document.getElementById('relock-cases-btn');
        if (relockBtn) {
            relockBtn.addEventListener('click', () => {
                isResettingProgression = true;
                window.isProgressionResetting = true;
                clearTimeout(saveScrollTimeout);
                const wrapper = document.getElementById('document-wrapper');
                if (wrapper) wrapper.scrollTop = 0;

                if (typeof LogosSaveManager !== "undefined") {
                    LogosSaveManager.resetGlobalProgress();
                } else {
                    Object.keys(localStorage).forEach(key => {
                        if (key.startsWith('case_solved_') || key.startsWith('case_unlocked_') || key.startsWith('chapter_read_') || key.startsWith('chapter_unlocked_') || key.startsWith('deduction_engine_save_') || key.startsWith('chapter_keywords_') || key.startsWith('chronos_bookmark_') || key === 'chronos_bookmark_path' || key === 'chronos_bookmark_ratio') {
                            localStorage.removeItem(key);
                        }
                    });
                    if ('scrollRestoration' in history) {
                        history.scrollRestoration = 'manual';
                    }
                    window.location.href = window.location.pathname;
                }
            });
        }

        // Save Data Export & Import Handlers
        const exportSaveBtn = document.getElementById('reader-export-save-btn');
        if (exportSaveBtn) {
            exportSaveBtn.addEventListener('click', () => {
                exportSaveData();
            });
        }

        const importSaveInput = document.getElementById('reader-import-save-input');
        if (importSaveInput) {
            importSaveInput.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) {
                    importSaveData(file);
                }
                e.target.value = '';
            });
        }
    }

    function getSaveDataSnapshot() {
        // 1. Cases Progression
        const cases = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('deduction_engine_save_')) {
                const caseId = key.replace('deduction_engine_save_', '');
                try {
                    const caseData = JSON.parse(localStorage.getItem(key));
                    if (caseData && typeof caseData === 'object') {
                        caseData.solved = localStorage.getItem(`case_solved_${caseId}`) === 'true' || Boolean(caseData.solved);
                        cases[caseId] = caseData;
                    }
                } catch (e) {}
            } else if (key && key.startsWith('case_solved_')) {
                const caseId = key.replace('case_solved_', '');
                if (!cases[caseId]) {
                    cases[caseId] = {
                        caseId: caseId,
                        solved: localStorage.getItem(key) === 'true'
                    };
                } else {
                    cases[caseId].solved = localStorage.getItem(key) === 'true';
                }
            }
        }

        // 2. Chapters Progression
        const chapters = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('chapter_keywords_')) {
                const path = key.replace('chapter_keywords_', '');
                if (!chapters[path]) chapters[path] = {};
                try {
                    chapters[path].collectedKeywords = JSON.parse(localStorage.getItem(key)) || [];
                } catch (e) {
                    chapters[path].collectedKeywords = [];
                }
            } else if (key && key.startsWith('chapter_read_')) {
                const path = key.replace('chapter_read_', '');
                if (!chapters[path]) chapters[path] = {};
                chapters[path].read = localStorage.getItem(key) === 'true';
            }
        }

        // 3. Window Layouts
        const windowLayouts = {};
        const docketW = localStorage.getItem('docket_width');
        const docketH = localStorage.getItem('docket_height');
        if (docketW || docketH) {
            windowLayouts.docket = {
                width: docketW ? parseInt(docketW, 10) : null,
                height: docketH ? parseInt(docketH, 10) : null
            };
        }
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key) continue;
            const loreMatch = key.match(/^lore_(.+)_(width|height)$/);
            if (loreMatch) {
                const id = `lore_${loreMatch[1]}`;
                if (!windowLayouts[id]) windowLayouts[id] = {};
                windowLayouts[id][loreMatch[2]] = parseInt(localStorage.getItem(key), 10);
            }
            const tableMatch = key.match(/^table_(.+)_(width|height)$/);
            if (tableMatch) {
                const id = `table_${tableMatch[1]}`;
                if (!windowLayouts[id]) windowLayouts[id] = {};
                windowLayouts[id][tableMatch[2]] = parseInt(localStorage.getItem(key), 10);
            }
        }

        // 4. Reader Settings & Bookmark
        const reader = {
            bookmark: {
                path: localStorage.getItem('chronos_bookmark_path') || null,
                paragraphIndex: VnMode.recallProgress()
            },
            settings: {
                theme: localStorage.getItem('reader-theme') || 'soviet-amber',
                fontFamily: localStorage.getItem('reader-font-family') || 'lora',
                customFont: localStorage.getItem('reader-custom-font') || 'Lora',
                fontSize: parseInt(localStorage.getItem('reader-font-size') || '18', 10),
                lineHeight: parseFloat(localStorage.getItem('reader-line-height') || '1.6'),
                maxWidth: parseInt(localStorage.getItem('reader-max-width') || '750', 10),
                speechEnabled: localStorage.getItem('reader-speech-enabled') !== 'false',
                highlightMode: localStorage.getItem('reader-highlight-mode') || 'text-only',
                epaperTransition: localStorage.getItem('reader-epaper-transition') !== 'false',
                epaperDuration: parseFloat(localStorage.getItem('reader-epaper-duration') || '0.50'),
                vnEnabled: localStorage.getItem('reader-vn-enabled') === 'true',
                vnTypeSpeed: parseInt(localStorage.getItem('reader-vn-type-speed') || '12', 10),
                vnBloomDuration: parseFloat(localStorage.getItem('reader-vn-bloom-duration') || '0.35'),
                displayProfile: localStorage.getItem('reader-display-profile') || 'clean',
                displayIntensity: parseInt(localStorage.getItem('reader-display-intensity') || '65', 10),
                displaySpeed: parseInt(localStorage.getItem('reader-display-speed') || '2', 10),
                zenEnabled: localStorage.getItem('reader-zen-enabled') === 'true',
                spotlightEnabled: localStorage.getItem('reader-spotlight-enabled') === 'true',
                spotlightSize: parseInt(localStorage.getItem('reader-spotlight-size') || '3', 10),
                vnEnabled: localStorage.getItem('reader-vn-enabled') === 'true',
                autoScrollEnabled: localStorage.getItem('reader-auto-scroll-enabled') === 'true',
                autoScrollSpeed: parseFloat(localStorage.getItem('reader-auto-scroll-speed') || '20'),
                vnAutoEnabled: localStorage.getItem('reader-vn-auto-enabled') === 'true',
                vnAutoWpm: parseInt(localStorage.getItem('reader-vn-auto-wpm') || '200', 10),
                vnAutoBase: parseFloat(localStorage.getItem('reader-vn-auto-base') || '0.8'),
                vnAutoScale: localStorage.getItem('reader-vn-auto-scale') !== 'false'
            }
        };

        // 5. Game Settings
        const game = {
            selectedCase: localStorage.getItem('case_selected') || null,
            tutorialSuppressed: localStorage.getItem('deduction_engine_tutorial_suppressed') === 'true',
            windowLayouts: windowLayouts,
            settings: {
                theme: localStorage.getItem('game-theme') || 'soviet-amber',
                fontSize: parseInt(localStorage.getItem('game-font-size') || '13', 10),
                lineHeight: parseFloat(localStorage.getItem('game-line-height') || '1.5'),
                fontFamily: localStorage.getItem('game-font-family') || "'IBM Plex Mono', monospace",
                displayProfile: localStorage.getItem('game-display-profile') || (localStorage.getItem('game-scanlines') === 'true' ? 'crt' : 'clean'),
                displayIntensity: parseInt(localStorage.getItem('game-display-intensity') || '65', 10),
                displaySpeed: parseInt(localStorage.getItem('game-display-speed') || '2', 10)
            }
        };

        // 6. Audio Settings
        const audioPositions = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('bgm_pos_')) {
                const trackId = key.replace('bgm_pos_', '');
                audioPositions[trackId] = parseFloat(localStorage.getItem(key) || '0');
            }
        }

        const audio = {
            sfxEnabled: localStorage.getItem('sfx_enabled') !== 'false',
            sfxVolume: parseFloat(localStorage.getItem('sfx_volume') || '0.45'),
            bgmVolume: parseFloat(localStorage.getItem('bgm_volume') || '0.35'),
            bgmTrackId: localStorage.getItem('bgm_track_id') || 'sb_the_long_dark',
            bgmIsPlaying: localStorage.getItem('bgm_is_playing') === 'true',
            bgmPositions: audioPositions
        };

        return {
            app: "LOGOS-3",
            version: "2.2",
            schemaVersion: 2,
            exportedAt: new Date().toISOString(),
            progression: {
                cases,
                chapters
            },
            reader,
            game,
            audio
        };
    }

    function exportSaveData() {
        const payload = getSaveDataSnapshot();
        const jsonStr = JSON.stringify(payload, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const now = new Date();
        const dateStr = now.toISOString().slice(0, 10);
        const timeStr = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0') + String(now.getSeconds()).padStart(2, '0');
        const filename = `logos3_save_${dateStr}_${timeStr}.json`;

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function restoreSaveData(parsed) {
        if (!parsed || typeof parsed !== 'object') {
            throw new Error("Invalid file content.");
        }

        let count = 0;

        // Structured Schema (schemaVersion: 2)
        if (parsed.progression || parsed.reader || parsed.game || parsed.audio) {
            // Restore Cases
            if (parsed.progression?.cases) {
                Object.entries(parsed.progression.cases).forEach(([caseId, cData]) => {
                    if (cData && typeof cData === 'object') {
                        if (cData.solved) {
                            localStorage.setItem(`case_solved_${caseId}`, 'true');
                        }
                        localStorage.setItem(`deduction_engine_save_${caseId}`, JSON.stringify(cData));
                        count++;
                    }
                });
            }

            // Restore Chapters
            if (parsed.progression?.chapters) {
                Object.entries(parsed.progression.chapters).forEach(([path, chData]) => {
                    if (chData && typeof chData === 'object') {
                        if (chData.read) {
                            localStorage.setItem(`chapter_read_${path}`, 'true');
                        }
                        if (Array.isArray(chData.collectedKeywords)) {
                            localStorage.setItem(`chapter_keywords_${path}`, JSON.stringify(chData.collectedKeywords));
                        }
                        count++;
                    }
                });
            }

            // Restore Reader
            if (parsed.reader) {
                if (parsed.reader.bookmark?.path) {
                    localStorage.setItem('chronos_bookmark_path', parsed.reader.bookmark.path);
                    const importedIdx = parsed.reader.bookmark.paragraphIndex;
                    if (Number.isInteger(importedIdx) && importedIdx >= 0) {
                        VnMode.rememberProgress(importedIdx);
                    }
                    localStorage.removeItem('chronos_bookmark_ratio');
                    count++;
                }
                if (parsed.reader.settings) {
                    const readerKeyMap = {
                        theme: 'reader-theme',
                        fontFamily: 'reader-font-family',
                        customFont: 'reader-custom-font',
                        fontSize: 'reader-font-size',
                        lineHeight: 'reader-line-height',
                        maxWidth: 'reader-max-width',
                        speechEnabled: 'reader-speech-enabled',
                        highlightMode: 'reader-highlight-mode',
                        epaperTransition: 'reader-epaper-transition',
                        epaperDuration: 'reader-epaper-duration',
                        displayProfile: 'reader-display-profile',
                        displayIntensity: 'reader-display-intensity',
                        displaySpeed: 'reader-display-speed',
                        zenEnabled: 'reader-zen-enabled',
                        spotlightEnabled: 'reader-spotlight-enabled',
                        spotlightSize: 'reader-spotlight-size',
                        vnEnabled: 'reader-vn-enabled',
                        vnTypeSpeed: 'reader-vn-type-speed',
                        vnBloomDuration: 'reader-vn-bloom-duration',
                        vnFontSize: 'reader-vn-font-size',
                        vnStepSfx: 'reader-vn-step-sfx',
                        vnTypeSfx: 'reader-vn-type-sfx',
                        autoScrollEnabled: 'reader-auto-scroll-enabled',
                        autoScrollSpeed: 'reader-auto-scroll-speed',
                        vnAutoEnabled: 'reader-vn-auto-enabled',
                        vnAutoWpm: 'reader-vn-auto-wpm',
                        vnAutoBase: 'reader-vn-auto-base',
                        vnAutoScale: 'reader-vn-auto-scale'
                    };
                    Object.entries(parsed.reader.settings).forEach(([k, v]) => {
                        const sk = readerKeyMap[k] || `reader-${k}`;
                        localStorage.setItem(sk, String(v));
                        count++;
                    });
                }
            }

            // Restore Game
            if (parsed.game) {
                if (parsed.game.selectedCase) {
                    localStorage.setItem('case_selected', parsed.game.selectedCase);
                    count++;
                }
                if (parsed.game.tutorialSuppressed !== undefined) {
                    localStorage.setItem('deduction_engine_tutorial_suppressed', String(parsed.game.tutorialSuppressed));
                    count++;
                }
                if (parsed.game.windowLayouts) {
                    Object.entries(parsed.game.windowLayouts).forEach(([winId, dims]) => {
                        if (winId === 'docket') {
                            if (dims.width) localStorage.setItem('docket_width', String(dims.width));
                            if (dims.height) localStorage.setItem('docket_height', String(dims.height));
                        } else {
                            if (dims.width) localStorage.setItem(`${winId}_width`, String(dims.width));
                            if (dims.height) localStorage.setItem(`${winId}_height`, String(dims.height));
                        }
                        count++;
                    });
                }
                if (parsed.game.settings) {
                    const gameKeyMap = {
                        theme: 'game-theme',
                        fontSize: 'game-font-size',
                        lineHeight: 'game-line-height',
                        fontFamily: 'game-font-family',
                        displayProfile: 'game-display-profile',
                        displayIntensity: 'game-display-intensity',
                        displaySpeed: 'game-display-speed'
                    };
                    Object.entries(parsed.game.settings).forEach(([k, v]) => {
                        const sk = gameKeyMap[k] || `game-${k}`;
                        localStorage.setItem(sk, String(v));
                        count++;
                    });
                }
            }

            // Restore Audio
            if (parsed.audio) {
                if (parsed.audio.sfxEnabled !== undefined) localStorage.setItem('sfx_enabled', String(parsed.audio.sfxEnabled));
                if (parsed.audio.sfxVolume !== undefined) localStorage.setItem('sfx_volume', String(parsed.audio.sfxVolume));
                if (parsed.audio.bgmVolume !== undefined) localStorage.setItem('bgm_volume', String(parsed.audio.bgmVolume));
                if (parsed.audio.bgmTrackId !== undefined) localStorage.setItem('bgm_track_id', String(parsed.audio.bgmTrackId));
                if (parsed.audio.bgmIsPlaying !== undefined) localStorage.setItem('bgm_is_playing', String(parsed.audio.bgmIsPlaying));
                if (parsed.audio.bgmPositions) {
                    Object.entries(parsed.audio.bgmPositions).forEach(([tId, pos]) => {
                        localStorage.setItem(`bgm_pos_${tId}`, String(pos));
                    });
                }
                count++;
            }
        } else {
            // Flat Data fallback
            const flatData = parsed.data || parsed.storageData || parsed;
            Object.entries(flatData).forEach(([k, v]) => {
                if (typeof v === 'string') {
                    localStorage.setItem(k, v);
                    count++;
                } else if (v !== null && v !== undefined) {
                    localStorage.setItem(k, JSON.stringify(v));
                    count++;
                }
            });
        }

        if (count === 0) {
            throw new Error("No recognized LOGOS-3 save parameters found in this file.");
        }

        return count;
    }

    function importSaveData(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const parsed = JSON.parse(e.target.result);
                const count = restoreSaveData(parsed);

                alert(`✓ Save data successfully restored (${count} parameters). Reloading...`);
                window.location.reload();
            } catch (err) {
                alert(`⚠️ Error importing save file: ${err.message || err}`);
            }
        };
        reader.onerror = () => {
            alert("⚠️ Could not read the selected file.");
        };
        reader.readAsText(file);
    }

    async function loadTagsIndex() {
        try {
            const res = await fetch(`${basePath}meta/index.json?t=${Date.now()}`);
            if (res.ok) {
                const data = await res.json();
                tagsIndex = data["novelWriter.tagsIndex"] || {};
            }
        } catch (e) {
            console.error("Failed to load meta/index.json:", e);
        }
    }

    let projectStructure = {};

    // 7. Load and Parse ToC (directly from nwProject.nwx)
    function loadTableOfContents() {
        if (window.location.protocol === 'file:') {
            const bodyContainer = document.getElementById('document-body');
            bodyContainer.innerHTML = `
                <div class="loader" style="text-align:center; padding:40px; color:var(--text-primary);">
                    <div style="font-size: 40px; margin-bottom: 20px;">⚠️</div>
                    <h3>Browser Security (CORS) Restriction</h3>
                    <p style="margin: 15px 0; max-width: 500px; line-height: 1.5; font-size: 14px; color: var(--text-secondary);">
                        Browsers restrict loading files via <code>fetch()</code> when opening pages directly from the file system (using <code>file://</code>).
                    </p>
                    <div style="text-align: left; background: var(--bg-tertiary); padding: 18px; border-radius: var(--border-radius-md); border: 1px solid var(--border-color); font-size: 13px; max-width: 500px; line-height: 1.6;">
                        <strong style="color:var(--accent);">To view the reader locally, run a local web server:</strong><br>
                        1. Open a terminal in the project directory.<br>
                        2. Run: <code>python3 -m http.server 8000</code><br>
                        3. Open: <a href="http://localhost:8000/reader/" target="_blank" style="color:var(--accent); text-decoration: underline;">http://localhost:8000/reader/</a><br><br>
                        <strong style="color:var(--accent);">Or host it on GitHub:</strong><br>
                        Push this project to a GitHub repository and enable GitHub Pages in the repository settings!
                    </div>
                </div>
            `;
            document.getElementById('chapters-list').innerHTML = '<li class="nav-placeholder">Run a server to load chapters</li>';
            document.getElementById('current-chapter-title').innerText = 'Local Preview Restriction';
            return;
        }

        Promise.all([loadTagsIndex(), loadProgressionRules()]).finally(async () => {
            try {
                const res = await fetch(`${basePath}nwProject.nwx?t=${Date.now()}`);
                if (!res.ok) throw new Error('nwProject.nwx could not be found.');
                const text = await res.text();
                
                const parser = new DOMParser();
                const xmlDoc = parser.parseFromString(text, 'text/xml');

                // Extract project name dynamically
                const projectNameNode = xmlDoc.querySelector('project > name');
                if (projectNameNode) {
                    const projectName = projectNameNode.textContent.trim();
                    document.title = `${projectName} Reader`;
                    const logoTitleNode = document.querySelector('.logo-title');
                    if (logoTitleNode) {
                        logoTitleNode.textContent = projectName.toUpperCase();
                    }
                }
                
                const contentNode = xmlDoc.getElementsByTagName('content')[0];
                if (contentNode) {
                    totalNovelWords = contentNode.getAttribute('novelWords') || '0';
                }
                
                const items = xmlDoc.getElementsByTagName('item');
                
                projectStructure = {};
                for (let i = 0; i < items.length; i++) {
                    const item = items[i];
                    const handle = item.getAttribute('handle');
                    const parent = item.getAttribute('parent');
                    const type = item.getAttribute('type');
                    const className = item.getAttribute('class');
                    const layout = item.getAttribute('layout') || '';
                    
                    const nameNode = item.getElementsByTagName('name')[0];
                    const name = nameNode ? nameNode.textContent : '';
                    
                    projectStructure[handle] = {
                        handle,
                        parent,
                        type,
                        class: className,
                        layout,
                        name,
                        children: []
                    };
                }
                
                // Helper to check if item is in trash
                function isTrash(handle) {
                    let current = projectStructure[handle];
                    while (current) {
                        if (current.class === 'TRASH') return true;
                        current = projectStructure[current.parent];
                    }
                    return false;
                }
                
                // Build docList directly from XML elements
                docList = Object.values(projectStructure)
                    .filter(item => item.type === 'FILE' && !isTrash(item.handle))
                    .map(item => ({
                        hash: item.handle,
                        path: `content/${item.handle}.md`,
                        class: item.class,
                        layout: item.layout,
                        title: item.name,
                        parentHash: item.parent,
                        children: []
                    }));
                
                // Build hierarchy parent-children links in projectStructure
                for (const item of Object.values(projectStructure)) {
                    if (item.parent && projectStructure[item.parent]) {
                        projectStructure[item.parent].children.push(item);
                    }
                }
                
                initializeNovelStructure();
                buildDynamicAliases();
                renderNavigation();
                handleRoute(); // Load default file or route from URL parameter
                
            } catch (err) {
                console.error(err);
                document.getElementById('chapters-list').innerHTML = `
                    <li class="nav-placeholder" style="color:red">Failed to load project files: ${err.message}</li>
                `;
            }
        });
    }

    // Link parent-children relationships for NOVEL items in docList
    function initializeNovelStructure() {
        const novels = docList.filter(d => d.class === 'NOVEL');
        novels.forEach(item => {
            const parent = docList.find(p => p.hash === item.parentHash);
            if (parent) {
                parent.children.push(item);
            }
        });
    }

    // Resolves human-readable categories by walking up folder hierarchy
    function getLoreCategoryName(item) {
        let currentHash = item.parentHash;
        let pathParts = [];

        while (currentHash && projectStructure[currentHash]) {
            const node = projectStructure[currentHash];
            if (node.type === 'FOLDER' || node.type === 'ROOT') {
                pathParts.unshift(node.name);
            }
            currentHash = node.parent;
        }

        if (pathParts.length > 0) {
            // Join category path: e.g. "History > World 8" or "Characters > Former 36th SOT Members"
            return pathParts.join(' > ');
        }

        // Fallback to class name if no parent hierarchy
        return `${item.class} Notes`;
    }

    // Group and render sidebar items
    function renderNavigation(justUnlockedPaths = []) {
        const chaptersList = document.getElementById('chapters-list');
        const loreCategories = document.getElementById('lore-categories');

        chaptersList.innerHTML = '';
        loreCategories.innerHTML = '';

        const novels = docList.filter(item => item.class === 'NOVEL');
        const novelHashes = new Set(novels.map(item => item.hash));
        
        // Filter chapters: only display top-level chapters/folders
        const rootChapters = novels.filter(item => !novelHashes.has(item.parentHash));
        const loreItems = docList.filter(item => item.class !== 'NOVEL');

        // Render Chapters
        rootChapters.forEach(ch => {
            const li = document.createElement('li');
            li.className = 'nav-item';
            li.dataset.path = ch.path;

            const req = (typeof LogosProgression !== "undefined" && LogosProgression.getRule)
                ? LogosProgression.getRule(ch.path)
                : (progressionRules[ch.path] || progressionRules[ch.path.replace(/^[./]+/, '')]);
            const unlocked = isChapterUnlocked(ch.path);
            const cleanChPath = ch.path.replace(/^[./]+/, '');
            const isRead = localStorage.getItem(`chapter_read_${ch.path}`) === 'true' ||
                           localStorage.getItem(`chapter_read_${cleanChPath}`) === 'true';

            let statusSubtitle = ch.layout;
            if (req && req.requires) {
                if (!unlocked) {
                    li.classList.add('locked-nav-item');
                    statusSubtitle = req.requires.type === 'chapter' ? '🔒 Chapter Required' : '🔒 Case Required';
                } else {
                    li.classList.add('unlocked-nav-item');
                    statusSubtitle = isRead ? '✓ Completed' : (req.requires.type === 'chapter' ? '✓ Chapter Unlocked' : '✓ Case Solved');
                }
            } else if (isRead) {
                li.classList.add('unlocked-nav-item');
                statusSubtitle = '✓ Completed';
            }

            if (ch.path === activeDocPath) {
                li.classList.add('active');
            }

            if (justUnlockedPaths && justUnlockedPaths.includes(ch.path)) {
                li.classList.add('just-unlocked');
            }

            li.innerHTML = `
                <span class="nav-item-title">${req && !unlocked ? '🔒 ' : ''}${ch.title}</span>
                <span class="nav-item-subtitle">${statusSubtitle}</span>
            `;
            li.addEventListener('click', () => navigateToDocument(ch.path));
            chaptersList.appendChild(li);
        });

        // Group and Render Lore items
        const groupedLore = {};
        loreItems.forEach(item => {
            const category = getLoreCategoryName(item);
            if (!groupedLore[category]) {
                groupedLore[category] = [];
            }
            groupedLore[category].push(item);
        });

        for (const [category, items] of Object.entries(groupedLore)) {
            const groupDiv = document.createElement('div');
            groupDiv.className = 'lore-group';

            // Category header
            const header = document.createElement('div');
            header.className = 'lore-group-header';
            header.innerText = category;
            groupDiv.appendChild(header);

            // Item list
            const ul = document.createElement('ul');
            ul.className = 'nav-list';

            items.forEach(item => {
                const li = document.createElement('li');
                li.className = 'nav-item';
                li.dataset.path = item.path;
                li.innerHTML = `
                    <span class="nav-item-title">${item.title}</span>
                    <span class="nav-item-subtitle">${item.layout}</span>
                `;
                li.addEventListener('click', () => navigateToDocument(item.path));
                ul.appendChild(li);
            });

            groupDiv.appendChild(ul);
            loreCategories.appendChild(groupDiv);
        }

        // Setup search functionality
        initSearch();
    }

    // Search bar filter
    function initSearch() {
        const searchInput = document.getElementById('search-input');
        
        searchInput.addEventListener('input', (e) => {
            const query = e.target.value.toLowerCase().trim();
            
            document.querySelectorAll('.nav-item').forEach(item => {
                const title = item.querySelector('.nav-item-title').innerText.toLowerCase();
                const subtitle = item.querySelector('.nav-item-subtitle').innerText.toLowerCase();
                
                if (title.includes(query) || subtitle.includes(query)) {
                    item.style.display = 'flex';
                } else {
                    item.style.display = 'none';
                }
            });

            // Hide lore groups if all their items are hidden
            document.querySelectorAll('.lore-group').forEach(group => {
                const visibleItems = Array.from(group.querySelectorAll('.nav-item')).filter(i => i.style.display !== 'none');
                if (visibleItems.length === 0 && query !== '') {
                    group.style.display = 'none';
                } else {
                    group.style.display = 'block';
                }
            });
        });
    }

    // URL State Routing
    function handleRoute() {
        const params = new URLSearchParams(window.location.search);
        let rawParam = params.get('file') || params.get('doc');

        if (rawParam) {
            let pathParam = rawParam;
            try { pathParam = decodeURIComponent(rawParam); } catch (e) {}
            const clean = pathParam.replace(/^[./]+/, '');
            const rawHash = clean.replace(/^content\//, '').replace(/\.(nwd|md)$/, '');
            const match = docList.find(item => 
                item.path === pathParam || 
                item.path === clean || 
                item.path === `content/${clean}` || 
                item.hash === rawHash ||
                item.path === `content/${rawHash}.md`
            );
            if (match) {
                loadDocument(match.path);
                return;
            }
        }

        // Try loading from bookmark first if no explicit URL file param is set
        const savedRaw = localStorage.getItem('chronos_bookmark_path');
        const savedPath = savedRaw ? savedRaw.replace(/\.nwd$/, '.md') : null;
        if (savedPath && docList.some(item => item.path === savedPath)) {
            navigateToDocument(savedPath);
        } else if (docList.length > 0) {
            // Load the first NOVEL chapter by default
            const firstNovel = docList.find(item => item.class === 'NOVEL');
            if (firstNovel) {
                navigateToDocument(firstNovel.path);
            } else {
                loadDocument(docList[0].path);
            }
        }
    }

    function navigateToDocument(path) {
        // Close sidebar on mobile
        document.getElementById('sidebar').classList.add('collapsed');

        // Update URL
        const url = new URL(window.location);
        url.searchParams.set('file', path);
        window.history.pushState({}, '', url);

        loadDocument(path);
    }

    // 8. Fetch, Parse, and Render File (Consolidating sub-scenes dynamically)
    async function loadDocument(path) {
        isLoadingDocument = true;
        activeDocPath = path;
        focusedParagraphIndex = -1;
        const bodyContainer = document.getElementById('document-body');
        const wrapper = document.getElementById('document-wrapper');
        if (wrapper) wrapper.scrollTop = 0;
        
        const activeDoc = docList.find(d => d.path === path);
        if (activeDoc) {
            if (activeDoc.class === 'NOVEL') {
                switchSidebarTab('manuscript');
            } else {
                switchSidebarTab('lore');
            }
        }
        
        // Update active sidebar selection
        document.querySelectorAll('.nav-item').forEach(item => {
            item.classList.remove('active');
            if (item.dataset.path === path) {
                item.classList.add('active');
            }
        });

        document.getElementById('current-chapter-title').innerText = activeDoc ? activeDoc.title : '36th SOT';

        // Check if chapter is locked behind an unsolved case or unread chapter
        if (!isChapterUnlocked(path)) {
            const rule = (typeof LogosProgression !== "undefined" && LogosProgression.getRule)
                ? LogosProgression.getRule(path)
                : (progressionRules[path] || progressionRules[path.replace(/^[./]+/, '')]);
            const req = rule ? rule.requires : null;
            const activeDoc = docList.find(d => d.path === path);
            const isCaseReq = !req || req.type === 'case';
            
            let actionUrl = req?.url;
            if (isCaseReq) {
                const caseId = req?.id || '';
                const cleanCaseId = caseId.replace(/^[./]+/, '').replace(/^cases\//, '').replace(/\.json$/, '');
                actionUrl = cleanCaseId ? `${basePath}game/?case=cases/${cleanCaseId}.json` : `${basePath}game/`;
            } else if (req?.id) {
                actionUrl = `index.html?file=${encodeURIComponent(req.id)}`;
            } else {
                actionUrl = 'index.html';
            }

            bodyContainer.innerHTML = `
                <div class="chapter-locked-screen">
                    <div class="locked-security-banner">
                        <span style="color: var(--accent);">☭</span>
                        <span>MVD COGNITIVE CLEARANCE REQUIRED // SECURITY LEVEL 2</span>
                    </div>
                    <div class="locked-icon">🔒</div>
                    <h2 class="locked-chapter-title">${activeDoc ? activeDoc.title : 'Restricted Chapter'}</h2>
                    <p class="locked-description">
                        This chapter is classified. You must first complete the required ${isCaseReq ? 'investigation in the <strong>Case Investigation Terminal</strong>' : 'preceding chapter in the <strong>Novel Reader</strong>'}.
                    </p>

                    <div class="locked-case-card">
                        <div class="locked-case-header">
                            <span>📋 ${isCaseReq ? 'PREREQUISITE CASE INVESTIGATION' : 'PREREQUISITE NOVEL CHAPTER'}</span>
                            <span class="locked-status-tag">STATUS: LOCKED</span>
                        </div>
                        <div class="locked-case-title">${req?.title || (isCaseReq ? 'Case Investigation' : 'Previous Chapter')}</div>
                        <div class="locked-case-teaser">“${req?.teaser || (isCaseReq ? 'Reconstruct the investigation timeline to unlock.' : 'Read the previous chapter to unlock.')}”</div>
                        <a href="${actionUrl}" class="locked-case-action-btn">
                            <span>${isCaseReq ? '🚀 Launch Case Investigation' : '📖 Read Required Chapter'}</span>
                            <span>↵</span>
                        </a>
                    </div>

                    <div class="locked-screen-corner-override">
                        <button type="button" class="security-override-btn" id="override-unlock-chapter-btn" title="Emergency Protocol: Force unlock this chapter">
                            <span class="override-btn-icon">⚠️</span>
                            <span>[ OVERRIDE SECURITY // UNLOCK CHAPTER ]</span>
                        </button>
                    </div>
                </div>
            `;
            bodyContainer.classList.remove('transition-exit');

            const overrideChapterBtn = document.getElementById('override-unlock-chapter-btn');
            if (overrideChapterBtn) {
                overrideChapterBtn.addEventListener('click', () => {
                    const chapterName = activeDoc ? activeDoc.title : 'this chapter';
                    const confirmed = confirm(`⚠️ SECURITY CLEARANCE OVERRIDE\n\nYou are about to bypass KGB/MVD protocol and forcibly unlock "${chapterName}" without completing the required prerequisite.\n\nDo you want to proceed and unlock this chapter?`);
                    if (confirmed) {
                        clearTimeout(saveScrollTimeout);
                        VnMode.rememberProgress(0);
                        localStorage.removeItem('chronos_bookmark_ratio');
                        const wrapper = document.getElementById('document-wrapper');
                        if (wrapper) wrapper.scrollTop = 0;

                        if (typeof LogosProgression !== "undefined") {
                            LogosProgression.unlockChapter(path);
                        } else {
                            const cleanPath = path.replace(/^[./]+/, '').replace(/^\.\.\//, '');
                            const rawPath = cleanPath.replace(/^content\//, '');
                            localStorage.setItem(`chapter_unlocked_${path}`, "true");
                            localStorage.setItem(`chapter_unlocked_${cleanPath}`, "true");
                            localStorage.setItem(`chapter_unlocked_${rawPath}`, "true");
                            localStorage.setItem(`chapter_unlocked_content/${rawPath}`, "true");
                        }
                        renderNavigation();
                        loadDocument(path);
                    }
                });
            }

            setupPrevNextButtons();
            VnMode.destroy();
            setTimeout(() => { isLoadingDocument = false; }, 100);
            return;
        }

        // 1. Add fade-out transition class
        bodyContainer.classList.add('transition-exit');
        
        // 2. Start fetching in parallel
        let fetchError = null;
        let combinedHtml = '';
        
        const fetchPromise = (async () => {
            // Reset document metadata state
            chapterMetadata = {
                povs: new Set(),
                focuses: new Set(),
                characters: new Set(),
                mentions: new Set(),
                tags: new Set()
            };
            footnoteMap = {};
            encounteredFootnotes = [];

            try {
                // Find if this document has sub-scenes
                const docNode = docList.find(d => d.path === path);
                if (docNode && docNode.children && docNode.children.length > 0) {
                    // Fetch and parse the parent chapter container first
                    const parentRes = await fetch(`${basePath}${path}?t=${Date.now()}`);
                    if (!parentRes.ok) throw new Error('Parent container not found');
                    const parentText = await parentRes.text();
                    combinedHtml += parseNovelWriterFile(parentText, false);

                    // Fetch and parse all sub-scenes sequentially
                    for (let i = 0; i < docNode.children.length; i++) {
                        const child = docNode.children[i];
                        const childRes = await fetch(`${basePath}${child.path}?t=${Date.now()}`);
                        if (!childRes.ok) continue;
                        const childText = await childRes.text();

                        // Parse and append sub-scene content
                        combinedHtml += parseNovelWriterFile(childText, true);
                    }
                } else {
                    // Standalone document
                    const res = await fetch(`${basePath}${path}?t=${Date.now()}`);
                    if (!res.ok) throw new Error('File not found.');
                    const text = await res.text();
                    combinedHtml = parseNovelWriterFile(text, false);
                }

                // Append footnotes section once at the bottom of the consolidated HTML
                if (encounteredFootnotes.length > 0) {
                    combinedHtml += `
                        <div class="footnotes-section">
                            <h4 class="footnotes-title">Footnotes</h4>
                            <ol class="footnotes-list">
                    `;
                    encounteredFootnotes.forEach(hash => {
                        const content = footnoteMap[hash] || 'Footnote explanation not found.';
                        combinedHtml += `
                            <li id="fn-${hash}">
                                ${content}
                                <a href="#" class="footnote-back" data-hash="${hash}" title="Scroll back to text">↩</a>
                            </li>
                        `;
                    });
                    combinedHtml += `
                            </ol>
                        </div>
                    `;
                }
            } catch (err) {
                fetchError = err;
            }
        })();

        // 3. Wait for the exit transition (150ms)
        const exitDelay = new Promise(resolve => setTimeout(resolve, 150));
        await exitDelay;
        
        // 4. Check if fetch is already done. If not, show spinner
        let isFetchDone = false;
        fetchPromise.then(() => {
            isFetchDone = true;
        });
        
        // Brief sleep to yield and verify if fetch resolved instantly
        await new Promise(resolve => setTimeout(resolve, 0));
        
        if (!isFetchDone) {
            bodyContainer.innerHTML = `
                <div class="loader">
                    <div class="spinner"></div>
                    <p>Loading document content...</p>
                </div>
            `;
            // Fade loader in by temporarily removing transition-exit
            bodyContainer.classList.remove('transition-exit');
            bodyContainer.classList.add('transition-enter');
            bodyContainer.offsetHeight; // trigger reflow
            bodyContainer.classList.remove('transition-enter');
        }
        
        // 5. Wait for the fetch promise to complete
        await fetchPromise;
        
        // 6. Fade out loader if it was shown
        if (bodyContainer.querySelector('.loader')) {
            bodyContainer.classList.add('transition-exit');
            await new Promise(resolve => setTimeout(resolve, 150));
        }
        
        // 7. Inject loaded content / error
        if (fetchError) {
            console.error(fetchError);
            bodyContainer.innerHTML = `
                <div style="color:red; text-align:center; padding:40px;">
                    <h3>Failed to load document</h3>
                    <p>${fetchError.message}</p>
                </div>
            `;
        } else {
            bodyContainer.innerHTML = combinedHtml;
        }

        // 8. Render meta dossier & setups
        renderMetaDossier();
        setupFootnotesTooltips();
        setupChapterKeywords(path);
        setupPrevNextButtons();

        // 8b. Visual Novel Mode (mutually exclusive with Zen Mode)
        if (settings.vnEnabled && !isModeCapableDocument()) {
            settings.vnEnabled = false;
            localStorage.setItem('reader-vn-enabled', 'false');
        }
        if (settings.zenEnabled && !isModeCapableDocument()) {
            settings.zenEnabled = false;
            localStorage.setItem('reader-zen-enabled', 'false');
        }
        if (settings.vnEnabled) {
            settings.zenEnabled = false;
            localStorage.setItem('reader-zen-enabled', 'false');
            document.body.classList.remove('zen-mode', 'spotlight-enabled');
            // Only a real chapter change restarts at the title; a page reload of the
            // same chapter must resume the saved paragraph.
            VnMode.startAtTitle = VnMode.loadedPath !== null && VnMode.loadedPath !== path;
            VnMode.loadedPath = path;
            VnMode.init();
        } else {
            VnMode.destroy();
        }

        // 9. Restore scroll position
        // The restore scroll must not overwrite the cross-mode paragraph bookmark.
        VnMode.suppressScrollSync = true;
        setTimeout(() => { VnMode.suppressScrollSync = false; }, 600);
        const savedPath = localStorage.getItem('chronos_bookmark_path');
        let restored = false;
        
        const savedParaIdx = VnMode.recallProgress();
        if (!isResettingProgression && !window.isProgressionResetting && savedPath === path && savedParaIdx >= 0) {
            // Paragraph bookmark wins over the legacy scroll ratio: it is the same
            // anchor every mode uses, so modes can never disagree.
            setTimeout(() => {
                if (isResettingProgression || window.isProgressionResetting || !wrapper) return;
                scrollBlockToReadingLine(savedParaIdx);
                showResumeToast();
                triggerSpotlightUpdate();
            }, 100);
            restored = true;
        }

        // Legacy scroll-ratio bookmarks are intentionally ignored: the paragraph
        // index is the only bookmark, so modes can never disagree.

        if (!restored && wrapper) {
            wrapper.scrollTop = 0;
            requestAnimationFrame(() => {
                if (wrapper && !restored) wrapper.scrollTop = 0;
                triggerSpotlightUpdate();
            });
            setTimeout(() => {
                if (wrapper && !restored) wrapper.scrollTop = 0;
            }, 50);
        }

        if (settings.autoScrollEnabled || settings.vnAutoEnabled) {
            setTimeout(() => { if (AutoMode.enabled()) AutoMode.start(); }, 700);
        }

        // 10. Reveal the new content with Electro-Cellulose E-Paper Magnetic Refresh
        bodyContainer.classList.remove('transition-exit');
        if (settings.epaperTransition) {
            triggerEpaperRefresh();
        } else {
            bodyContainer.classList.add('transition-enter');
            bodyContainer.offsetHeight; // trigger reflow
            bodyContainer.classList.remove('transition-enter');
        }

        setTimeout(() => {
            isLoadingDocument = false;
        }, 300);
    }

    let epaperTimeout = null;
    function triggerEpaperRefresh() {
        const bodyContainer = document.getElementById('document-body');
        if (!bodyContainer) return;

        if (epaperTimeout) {
            clearTimeout(epaperTimeout);
            epaperTimeout = null;
        }

        bodyContainer.classList.remove('epaper-assembling');
        void bodyContainer.offsetWidth; // force reflow
        bodyContainer.classList.add('epaper-assembling');

        if (window.sfx && typeof window.sfx.playPaperRustle === 'function') {
            window.sfx.playPaperRustle();
        }

        const durationSec = typeof settings.epaperDuration === 'number' ? settings.epaperDuration : 0.50;
        const totalDurationMs = Math.max(500, Math.round(durationSec * 1600));

        epaperTimeout = setTimeout(() => {
            bodyContainer.classList.remove('epaper-assembling');
            epaperTimeout = null;
        }, totalDurationMs);
    }

    // Core Headless Parser
    function parseNovelWriterFile(rawText, isScene = false) {
        const lines = rawText.split('\n');
        let html = '';
        let isTitlePage = false;
        let inFrontmatter = false;
        
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed) return;

            // 1. Metadata Block (novelWriter 26.3+ TOML frontmatter, legacy %%~ headers)
            if (trimmed === '+++') {
                inFrontmatter = !inFrontmatter;
                return;
            }
            if (inFrontmatter) {
                if (/^name\s*=/.test(trimmed)) {
                    const docName = trimmed.replace(/^name\s*=\s*/, '').replace(/^"|"$/g, '').trim().toLowerCase();
                    if (docName.includes('title page')) {
                        isTitlePage = true;
                    }
                }
                return;
            }
            if (trimmed.startsWith('%%~')) {
                if (trimmed.startsWith('%%~name:')) {
                    const docName = trimmed.substring(8).trim().toLowerCase();
                    if (docName.includes('title page')) {
                        isTitlePage = true;
                    }
                }
                return; // Discard metadata header lines
            }

            // 2. Reference tags
            if (trimmed.startsWith('@pov:')) {
                trimmed.substring(5).split(',').forEach(c => chapterMetadata.povs.add(c.trim()));
                return;
            }
            if (trimmed.startsWith('@focus:')) {
                trimmed.substring(7).split(',').forEach(c => chapterMetadata.focuses.add(c.trim()));
                return;
            }
            if (trimmed.startsWith('@char:')) {
                trimmed.substring(6).split(',').forEach(c => chapterMetadata.characters.add(c.trim()));
                return;
            }
            if (trimmed.startsWith('@mention:')) {
                trimmed.substring(9).split(',').forEach(m => chapterMetadata.mentions.add(m.trim()));
                return;
            }
            if (trimmed.startsWith('@tag:')) {
                trimmed.substring(5).split(',').forEach(c => chapterMetadata.tags.add(c.trim()));
                return;
            }

            // 3. Footnote definitions: %Footnote.hash: content
            const fnMatch = trimmed.match(/^%Footnote\.(\w+):\s*(.*)$/);
            if (fnMatch) {
                footnoteMap[fnMatch[1]] = applyInlineFormatting(fnMatch[2]);
                return;
            }

            // 0. Spacing and Fields preprocessing
            let lineText = trimmed;
            
            // Replace [br]
            lineText = lineText.replace(/\[br\]/g, '<br>');
            
            // Replace [field:textWords]
            const formattedWords = Number(totalNovelWords || 0).toLocaleString();
            lineText = lineText.replace(/\[field:textWords\]/g, formattedWords);

            // Replace [vspace:N] or [vspace]
            const vspaceMatch = lineText.match(/^\[vspace:?(\d+)?\]$/);
            if (vspaceMatch) {
                const multiplier = vspaceMatch[1] ? parseInt(vspaceMatch[1]) : 1;
                html += `<div class="vspace" style="height: ${multiplier * 1.5}em;"></div>`;
                return;
            }

            // 4. Headings
            if (lineText.startsWith('#')) {
                const hashMatch = lineText.match(/^(#+)/);
                if (hashMatch) {
                    const level = hashMatch[1].length;
                    const rest = lineText.substring(level).trim();
                    
                    const hasBang = lineText.startsWith('#'.repeat(level) + '!');
                    const isDisplayHeader = !isScene || hasBang;
                    
                    if (isDisplayHeader) {
                        let cleanHeading = rest;
                        if (cleanHeading.startsWith('!')) {
                            cleanHeading = cleanHeading.substring(1).trim();
                        }
                        
                        html += `<h${level}>${cleanHeading}</h${level}>`;
                    }
                    return;
                }
            }

            // 5. Alignment check
            let alignClass = '';
            let isTransition = false;
            
            if (lineText.startsWith('>>') && lineText.endsWith('<<')) {
                lineText = lineText.substring(2, lineText.length - 2).trim();
                // Heuristic: If it's not the title page, is short, and has no formatting tags, treat as scene-divider (transition)
                if (!isTitlePage && lineText.length < 50 && !lineText.includes('**') && !lineText.includes('_') && !lineText.includes('*')) {
                    isTransition = true;
                } else {
                    alignClass = 'align-center';
                }
            } else if (lineText.startsWith('>>')) {
                lineText = lineText.substring(2).trim();
                alignClass = 'align-right';
            } else if (lineText.endsWith('<<')) {
                lineText = lineText.substring(0, lineText.length - 2).trim();
                alignClass = 'align-left';
            }

            if (isTransition) {
                html += `<div class="scene-divider"><span>${lineText}</span></div>`;
                return;
            }

            // 6. Regular Paragraph Body
            // Run speech parser first on raw text before HTML tag attributes are generated
            let parsedLine = parseParagraphSpeech(lineText);

            // Apply inline formatting and collectible [Keywords]
            parsedLine = applyInlineFormatting(parsedLine);

            // Parse Footnote references [footnote:hash]
            parsedLine = parsedLine.replace(/\[footnote:(\w+)\]/g, (match, hash) => {
                let fnIndex = encounteredFootnotes.indexOf(hash);
                if (fnIndex === -1) {
                    encounteredFootnotes.push(hash);
                    fnIndex = encounteredFootnotes.length;
                } else {
                    fnIndex = fnIndex + 1; // 1-indexed
                }
                return `<sup><button class='footnote-ref' data-hash='${hash}'>[${fnIndex}]</button></sup>`;
            });

            // Wrap in paragraph tag
            if (parsedLine.includes('class="has-speech"')) {
                if (alignClass) {
                    parsedLine = parsedLine.replace('class="has-speech"', `class="has-speech ${alignClass}"`);
                }
                html += parsedLine; // Already wrapped in <p class="has-speech">
            } else {
                const classAttr = alignClass ? ` class="${alignClass}"` : '';
                html += `<p${classAttr}>${parsedLine}</p>`;
            }
        });

        return html;
    }

    function applyInlineFormatting(text) {
        if (!text) return '';
        let res = text;

        // 1. Parse Russian Cyrillic + IPA phonetic pronunciation buttons: e.g. (Валенки [IPA_ru:ˈvalʲɪnkʲɪ])
        res = res.replace(/([А-Яа-яЁё\-]+(?:\s+[А-Яа-яЁё\-]+)*)\s*\[IPA[_-]ru:([^\]]+)\]/g, (match, word, ipa) => {
            const cleanWord = word.trim();
            const cleanIpa = ipa.trim();
            return `${cleanWord} <button type="button" class="pronounce-btn" data-speak="${cleanWord}" data-lang="ru-RU" title="Click to hear Russian pronunciation: ${cleanWord}">🔊 &#91;${cleanIpa}&#93;</button>`;
        });

        // 2. Parse Chinese Hanzi + Pinyin + IPA pronunciation buttons: e.g. (东北 / _Dōngběi_ [IPA_zh:tʊ́ŋ.pèi])
        res = res.replace(/([一-龥]+)\s*\/\s*(?:_|\*)*([A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ\s\-]+)(?:_|\*)*\s*\[IPA[_-]zh:([^\]]+)\]/g, (match, hanzi, pinyin, ipa) => {
            const cleanHanzi = hanzi.trim();
            const cleanPinyin = pinyin.trim();
            const cleanIpa = ipa.trim();
            return `${cleanHanzi} / <em>${cleanPinyin}</em> <button type="button" class="pronounce-btn" data-speak="${cleanHanzi}" data-lang="zh-CN" title="Click to hear Chinese pronunciation: ${cleanHanzi} (${cleanPinyin})">🔊 &#91;${cleanIpa}&#93;</button>`;
        });

        // 3. Parse Chinese Hanzi + IPA without pinyin: e.g. (东北 [IPA_zh:tʊ́ŋ.pèi])
        res = res.replace(/([一-龥]+)\s*\[IPA[_-]zh:([^\]]+)\]/g, (match, hanzi, ipa) => {
            const cleanHanzi = hanzi.trim();
            const cleanIpa = ipa.trim();
            return `${cleanHanzi} <button type="button" class="pronounce-btn" data-speak="${cleanHanzi}" data-lang="zh-CN" title="Click to hear Chinese pronunciation: ${cleanHanzi}">🔊 &#91;${cleanIpa}&#93;</button>`;
        });

        // 4. Generic fallback for any [IPA_lang:ipa] tags
        res = res.replace(/\[IPA[_-]([a-zA-Z0-9\-_]+):([^\]]+)\]/g, (match, lang, ipa) => {
            const cleanIpa = ipa.trim();
            return `<span class="ipa-text">&#91;${cleanIpa}&#93;</span>`;
        });

        // 5. Standard Markdown inline styles
        res = res
            .replace(/\*\*([^\s\*](?:[^\*]*?[^\s\*])?)\*\*/g, '<strong>$1</strong>')
            .replace(/__([^\s_](?:[^_]*?[^\s_])?)__/g, '<strong>$1</strong>')
            .replace(/\[b\](.*?)\[\/b\]/g, '<strong>$1</strong>')
            .replace(/_([^\s_](?:[^_]*?[^\s_])?)_/g, '<em>$1</em>')
            .replace(/\*([^\s\*](?:[^\*]*?[^\s\*])?)\*/g, '<em>$1</em>')
            .replace(/\[i\](.*?)\[\/i\]/g, '<em>$1</em>')
            .replace(/~~(.*?)~~/g, '<del>$1</del>')
            .replace(/==(.*?)==/g, '<mark>$1</mark>');

        // 6. Parse collectible [Keywords] (avoiding system tags like [br], [vspace], [field:], [footnote:], [img:], [b], [/b], [i], [/i], [IPA_...:])
        res = res.replace(/\[\[([^\]]+)\]\]/g, '<span class="reader-kw" data-word="$1" tabindex="0" role="button" title="Click to collect keyword for case investigations">$1</span>');
        res = res.replace(/\[(?!br\b|vspace\b|field:|footnote:|img:|b\b|\/b\b|i\b|\/i\b|IPA[_-][a-zA-Z0-9\-_]+:|slot:|num:)([^\]]+)\]/g, '<span class="reader-kw" data-word="$1" tabindex="0" role="button" title="Click to collect keyword for case investigations">$1</span>');

        return res;
    }

    function setupChapterKeywords(path) {
        if (!path) return;
        const kwEls = document.querySelectorAll('.reader-kw');
        if (kwEls.length === 0) return;

        let saved = [];
        try {
            const raw = localStorage.getItem(`chapter_keywords_${path}`);
            if (raw) saved = JSON.parse(raw);
        } catch (e) {}

        const collectedSet = new Set(Array.isArray(saved) ? saved : []);

        kwEls.forEach(el => {
            const word = el.dataset.word || el.innerText.trim();
            if (collectedSet.has(word)) {
                el.classList.add('collected');
            }

            el.addEventListener('click', (e) => {
                e.stopPropagation();
                collectedSet.add(word);
                el.classList.add('collected');
                localStorage.setItem(`chapter_keywords_${path}`, JSON.stringify(Array.from(collectedSet)));
                showUnlockToast(`Keyword Discovered: "${word}"`, `${basePath}game/`, 'case');
            });

            el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    el.click();
                }
            });
        });
    }

    function autoCollectAllChapterKeywords(path) {
        if (!path) return;
        const kwEls = document.querySelectorAll('.reader-kw');
        if (kwEls.length === 0) return;

        let saved = [];
        try {
            const raw = localStorage.getItem(`chapter_keywords_${path}`);
            if (raw) saved = JSON.parse(raw);
        } catch (e) {}

        const collectedSet = new Set(Array.isArray(saved) ? saved : []);
        kwEls.forEach(el => {
            const word = el.dataset.word || el.innerText.trim();
            if (word) {
                collectedSet.add(word);
                el.classList.add('collected');
            }
        });
        localStorage.setItem(`chapter_keywords_${path}`, JSON.stringify(Array.from(collectedSet)));
    }

    // Speech tagging heuristics
    function parseParagraphSpeech(paragraph) {
        // Matches text inside typographer quotes “...” or standard quotes "..."
        const speechRegex = /[“"]([^”"]+)[”"]/g;
        if (!paragraph.match(speechRegex)) return paragraph;

        // Wrap the quotes inside spans
        const styledParagraph = paragraph.replace(speechRegex, (match, speechContent) => {
            return `<span class="speech-quote">“${speechContent}”</span>`;
        });

        return `<p class="has-speech">${styledParagraph}</p>`;
    }

    function buildDynamicAliases() {
        dynamicAliases = {};
        
        // Initialize for all docs
        for (const doc of docList) {
            dynamicAliases[doc.hash] = new Set();
            
            // Add lowercase title
            const cleanTitle = doc.title.toLowerCase().trim();
            dynamicAliases[doc.hash].add(cleanTitle);
            
            // Generate split-word aliases
            const words = cleanTitle.split(/[\s'’]+/);
            const commonTitles = new Set(["commander", "coordinator", "general", "minor", "member", "members", "the", "and", "notes", "codex", "project", "interlude", "intermission"]);
            for (const word of words) {
                const cleanWord = word.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase().trim();
                if (cleanWord.length > 2 && !commonTitles.has(cleanWord)) {
                    dynamicAliases[doc.hash].add(cleanWord);
                }
            }
        }
        
        // Add all tags pointing to the same handle from tagsIndex
        for (const [tag, tagInfo] of Object.entries(tagsIndex)) {
            const handle = tagInfo.handle;
            if (handle && dynamicAliases[handle]) {
                dynamicAliases[handle].add(tag.toLowerCase().trim());
            }
        }
        
        // Special case: If a character note represents "Commander Eisenhardt" (our main POV),
        // we can map "you" to it if it isn't already.
        const eisenhardtDoc = docList.find(d => d.title.includes("Eisenhardt"));
        if (eisenhardtDoc) {
            dynamicAliases[eisenhardtDoc.hash].add("you");
        }
    }

    // Autocomplete font selection helpers
    async function scanLocalFonts() {
        if ('queryLocalFonts' in window) {
            try {
                const fonts = await window.queryLocalFonts();
                const families = Array.from(new Set(fonts.map(f => f.family))).sort();
                if (families.length > 0) {
                    localFontsList = families;
                    availableFonts["Installed Local Fonts"] = localFontsList;
                    renderFontSuggestions();
                    
                    const scanBtn = document.getElementById('scan-local-fonts-btn');
                    if (scanBtn) {
                        scanBtn.innerHTML = '✅';
                        scanBtn.title = `Found ${families.length} system fonts!`;
                    }
                }
            } catch (e) {
                console.warn("Failed scanning local fonts:", e);
                alert("Permission was denied or local fonts scan failed.");
            }
        } else {
            alert("Your browser does not support the Local Font Access API. Chrome, Edge, or Opera is recommended.");
        }
    }

    function renderFontSuggestions(query = "") {
        const resultsContainer = document.getElementById('font-search-results');
        if (!resultsContainer) return;
        
        resultsContainer.innerHTML = "";
        const cleanQuery = query.toLowerCase().trim();
        let hasMatches = false;
        
        for (const [groupName, fontList] of Object.entries(availableFonts)) {
            const filtered = fontList.filter(font => font.toLowerCase().includes(cleanQuery));
            if (filtered.length === 0) continue;
            
            hasMatches = true;
            
            const header = document.createElement('div');
            header.className = 'font-search-header';
            header.innerText = groupName;
            resultsContainer.appendChild(header);
            
            filtered.forEach(font => {
                const item = document.createElement('div');
                item.className = 'font-search-item';
                item.innerText = font;
                item.style.fontFamily = font === 'System Default' ? 'system-ui' : font;
                
                item.addEventListener('click', () => {
                    selectFont(font);
                });
                resultsContainer.appendChild(item);
            });
        }
        
        if (cleanQuery && !hasMatches) {
            const header = document.createElement('div');
            header.className = 'font-search-header';
            header.innerText = "Custom Font Option";
            resultsContainer.appendChild(header);

            const item = document.createElement('div');
            item.className = 'font-search-item';
            item.innerText = `Use "${query}"...`;
            item.addEventListener('click', () => {
                selectFont(query);
            });
            resultsContainer.appendChild(item);
        }
    }

    function selectFont(fontName) {
        settings.fontFamily = fontName;
        applySettings();
        saveSettings();
        
        const dropdown = document.getElementById('font-search-results');
        if (dropdown) dropdown.classList.remove('open');
    }

    function findLoreDocument(name) {
        const cleanName = name.toLowerCase().trim();
        
        // 1. Direct match on dynamicAliases (which includes title, tagsIndex, split words, and special aliases)
        for (const [handle, aliases] of Object.entries(dynamicAliases)) {
            if (aliases.has(cleanName)) {
                const doc = docList.find(d => d.hash === handle);
                if (doc) return doc;
            }
        }
        
        // 2. Fallback to direct match on title substring
        let match = docList.find(d => d.title.toLowerCase().trim() === cleanName);
        if (match) return match;
        
        // 3. Fallback to substring matching on name (e.g. "Hadiya al-Kuwari" if search is "Hadiya")
        match = docList.find(d => d.title.toLowerCase().includes(cleanName));
        if (match) return match;

        return null;
    }

    function renderBadgeWithLink(name, extraClass = '', extraStyle = '') {
        const doc = findLoreDocument(name);
        const styleAttr = extraStyle ? ` style="${extraStyle}"` : '';
        if (doc) {
            return `<button class="badge badge-link ${extraClass}" data-path="${doc.path}"${styleAttr} title="Click to view Lore Codex for ${name}">${name}</button>`;
        }
        return `<span class="badge ${extraClass}"${styleAttr}>${name}</span>`;
    }

    // 9. Render Meta Dossier Card
    function renderMetaDossier() {
        const dossier = document.getElementById('metadata-dossier');
        dossier.innerHTML = '';

        const activeDoc = docList.find(d => d.path === activeDocPath);
        const isTitlePage = activeDoc && activeDoc.title.toLowerCase().includes('title page');

        if (isTitlePage) {
            dossier.style.display = 'none';
            return;
        }

        const bodyContainer = document.getElementById('document-body');
        const plainText = bodyContainer ? (bodyContainer.textContent || "") : "";
        const words = plainText.trim().split(/\s+/).filter(w => {
            if (!w) return false;
            if (/^\[\d+\]$/.test(w)) return false; // exclude footnote markers like [1]
            return true;
        });
        const wordCount = words.length;
        const readingTime = Math.max(1, Math.round(wordCount / 200));
        
        let hasData = false;

        // Stats Row (Reading Time and Word Count)
        if (wordCount > 0) {
            const row = document.createElement('div');
            row.className = 'dossier-row';
            row.innerHTML = `
                <div class="dossier-label">Stats</div>
                <div class="dossier-values" style="align-items: center; color: var(--text-secondary); font-weight: 500;">
                    <span>⏱️ ${readingTime} min read &nbsp;•&nbsp; ${wordCount.toLocaleString()} words</span>
                </div>
            `;
            dossier.appendChild(row);
            hasData = true;
        }

        // POV
        if (chapterMetadata.povs.size > 0) {
            const row = document.createElement('div');
            row.className = 'dossier-row';
            row.innerHTML = `
                <div class="dossier-label">POV</div>
                <div class="dossier-values">
                    ${Array.from(chapterMetadata.povs).map(p => renderBadgeWithLink(p, 'badge-pov')).join('')}
                </div>
            `;
            dossier.appendChild(row);
            hasData = true;
        }

        // Focus
        if (chapterMetadata.focuses.size > 0) {
            const row = document.createElement('div');
            row.className = 'dossier-row';
            row.innerHTML = `
                <div class="dossier-label">Focus</div>
                <div class="dossier-values">
                    ${Array.from(chapterMetadata.focuses).map(f => renderBadgeWithLink(f, 'badge-focus')).join('')}
                </div>
            `;
            dossier.appendChild(row);
            hasData = true;
        }

        // Characters Present
        if (chapterMetadata.characters.size > 0) {
            const row = document.createElement('div');
            row.className = 'dossier-row';
            row.innerHTML = `
                <div class="dossier-label">Characters</div>
                <div class="dossier-values">
                    ${Array.from(chapterMetadata.characters).map(c => renderBadgeWithLink(c)).join('')}
                </div>
            `;
            dossier.appendChild(row);
            hasData = true;
        }

        // Mentions
        if (chapterMetadata.mentions.size > 0) {
            const row = document.createElement('div');
            row.className = 'dossier-row';
            row.innerHTML = `
                <div class="dossier-label">Mentions</div>
                <div class="dossier-values">
                    ${Array.from(chapterMetadata.mentions).map(m => renderBadgeWithLink(m, '', 'font-style:italic;')).join('')}
                </div>
            `;
            dossier.appendChild(row);
            hasData = true;
        }

        if (hasData) {
            dossier.style.display = 'flex';
        } else {
            dossier.style.display = 'none';
        }
    }

    // 10. Interactive Footnote Tooltips
    // Character spans in VN mode sit above superscripts, so handle their clicks in capture phase.
    function setupVnFootnoteDelegation() {
        document.addEventListener('click', (e) => {
            const ref = e.target.closest ? e.target.closest('.footnote-ref') : null;
            if (!ref) return;
            e.stopPropagation();
            e.preventDefault();
            const tooltip = document.getElementById('footnote-tooltip');
            if (!tooltip) return;
            const wasOpen = ref.classList.contains('is-open');
            document.querySelectorAll('.footnote-ref.is-open').forEach(r => r.classList.remove('is-open'));
            ref.classList.toggle('is-open', !wasOpen);
            if (ref.classList.contains('is-open')) {
                const content = footnoteMap[ref.dataset.hash] || 'Footnote definition not found.';
                const tipContent = tooltip.querySelector('.tooltip-content');
                if (tipContent) tipContent.innerHTML = content;
                positionFootnoteCard(tooltip, ref.getBoundingClientRect());
            } else if (!document.querySelector('.footnote-ref.is-open')) {
                tooltip.classList.remove('visible');
                tooltip.classList.add('hidden');
            }
        }, true);
    }

    function setupFootnotesTooltips() {
        const tooltip = document.getElementById('footnote-tooltip');
        const tooltipContent = tooltip.querySelector('.tooltip-content');
        const tooltipClose = tooltip.querySelector('.tooltip-close');

        // Close tooltip event
        tooltipClose.addEventListener('click', hideTooltip);

        // Position and show tooltip
        document.querySelectorAll('.footnote-ref').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const hash = btn.dataset.hash;
                const content = footnoteMap[hash] || 'Footnote definition not found.';
                
                tooltipContent.innerHTML = content;
                tooltip.classList.remove('hidden');

                // Positioning logic
                const rect = btn.getBoundingClientRect();
                const tooltipWidth = 300;
                
                let topPosition = rect.bottom + window.scrollY + 8;
                let leftPosition = rect.left + window.scrollX - (tooltipWidth / 2) + (rect.width / 2);

                // Boundary collision checking
                if (leftPosition < 10) leftPosition = 10;
                if (leftPosition + tooltipWidth > window.innerWidth - 10) {
                    leftPosition = window.innerWidth - tooltipWidth - 10;
                }

                tooltip.style.top = `${topPosition}px`;
                tooltip.style.left = `${leftPosition}px`;
                tooltip.classList.add('visible');
            });
        });

        // Setup Footnote Backlink clicks to scroll to reference
        document.querySelectorAll('.footnote-back').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const hash = link.dataset.hash;
                const ref = document.querySelector(`.footnote-ref[data-hash="${hash}"]`);
                if (ref) {
                    ref.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    // Visual highlight animation
                    ref.style.backgroundColor = 'var(--accent-glow)';
                    ref.style.boxShadow = '0 0 8px var(--accent)';
                    setTimeout(() => {
                        ref.style.backgroundColor = '';
                        ref.style.boxShadow = '';
                    }, 2000);
                }
            });
        });

        // Close tooltip when clicking outside
        document.addEventListener('click', (e) => {
            if (!tooltip.contains(e.target)) {
                hideTooltip();
            }
        });

        function hideTooltip() {
            tooltip.classList.remove('visible');
            setTimeout(() => {
                if (!tooltip.classList.contains('visible')) {
                    tooltip.classList.add('hidden');
                }
            }, 150);
        }
    }

    // 11. Multilingual Pronunciation Player (Russian & Chinese: Auto-Indexed Audio Files + Slugs + Web Speech Fallback)
    const CYRILLIC_TO_LATIN = {
        'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'yo',
        'ж': 'zh', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
        'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
        'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch',
        'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya'
    };

    function cyrillicToSlug(text) {
        return String(text || '').toLowerCase().split('').map(c => {
            if (CYRILLIC_TO_LATIN[c] !== undefined) return CYRILLIC_TO_LATIN[c];
            if (/[a-z0-9\-_]/.test(c)) return c;
            return '';
        }).join('');
    }

    function pinyinToSlug(text) {
        if (!text) return '';
        const normalized = text.normalize ? text.normalize("NFKD") : text;
        return normalized.replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
    }

    let pronunciationIndex = {};
    fetch(`${basePath}audio/pronunciations/index.json`)
        .then(r => r.ok ? r.json() : {})
        .then(data => { pronunciationIndex = data || {}; })
        .catch(() => {});

    let currentPronounceAudio = null;

    function fallbackSpeech(text, lang) {
        if (!('speechSynthesis' in window)) return;
        try {
            window.speechSynthesis.cancel();
            window.speechSynthesis.resume();
            const cleanText = String(text).replace(/[\[\]\(\)\{\}\/_🔊]/g, '').trim();
            if (!cleanText) return;

            const isChinese = lang === 'zh-CN' || /[\u4e00-\u9fa5]/.test(cleanText);
            const targetLang = isChinese ? 'zh-CN' : 'ru-RU';

            const utterance = new SpeechSynthesisUtterance(cleanText);
            utterance.lang = targetLang;
            utterance.rate = 0.85; // Natural measured pacing for vocabulary learning
            utterance.pitch = 1.0;
            utterance.volume = 1.0;

            const voices = window.speechSynthesis.getVoices();
            if (voices && voices.length > 0) {
                const langPrefix = isChinese ? 'zh' : 'ru';
                const matchVoice = voices.find(v => v.lang && (v.lang === targetLang || v.lang.startsWith(langPrefix) || v.lang.toLowerCase().includes(langPrefix)));
                if (matchVoice) {
                    utterance.voice = matchVoice;
                }
            }

            window.speechSynthesis.speak(utterance);
        } catch (err) {
            console.warn('Speech synthesis error:', err);
        }
    }

    function speakRussian(text, lang) {
        const cleanWord = String(text)
            .replace(/[\[\]\(\)\{\}\/_🔊\.,!?:;'"]/g, '')
            .trim();
        if (!cleanWord) return;

        if (currentPronounceAudio) {
            try {
                currentPronounceAudio.pause();
                currentPronounceAudio.currentTime = 0;
            } catch (e) {}
        }

        const key = cleanWord.toLowerCase();
        const slug = cyrillicToSlug(key);
        const pSlug = pinyinToSlug(key);
        const prefix = basePath;

        let audioSrc = null;
        if (pronunciationIndex && pronunciationIndex[key]) {
            const raw = pronunciationIndex[key];
            audioSrc = (raw.startsWith('http') || raw.startsWith('/')) ? raw : prefix + raw.replace(/^\.\.\//, '');
        } else if (pronunciationIndex && pronunciationIndex[cleanWord]) {
            const raw = pronunciationIndex[cleanWord];
            audioSrc = (raw.startsWith('http') || raw.startsWith('/')) ? raw : prefix + raw.replace(/^\.\.\//, '');
        } else if (pronunciationIndex && pronunciationIndex[slug]) {
            const raw = pronunciationIndex[slug];
            audioSrc = (raw.startsWith('http') || raw.startsWith('/')) ? raw : prefix + raw.replace(/^\.\.\//, '');
        } else if (pronunciationIndex && pronunciationIndex[pSlug]) {
            const raw = pronunciationIndex[pSlug];
            audioSrc = (raw.startsWith('http') || raw.startsWith('/')) ? raw : prefix + raw.replace(/^\.\.\//, '');
        }

        if (audioSrc) {
            const audio = new Audio(audioSrc);
            audio.volume = 1.0;
            currentPronounceAudio = audio;

            let hasFallenBack = false;
            const triggerFallback = () => {
                if (!hasFallenBack) {
                    hasFallenBack = true;
                    fallbackSpeech(cleanWord, lang);
                }
            };

            audio.onerror = () => triggerFallback();

            const playPromise = audio.play();
            if (playPromise !== undefined) {
                playPromise.catch(() => triggerFallback());
            }
        } else {
            fallbackSpeech(cleanWord, lang);
        }
    }

    // Global Pronunciation Button Listener (Works in tooltips, footnote list, anywhere)
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.pronounce-btn');
        if (btn) {
            e.stopPropagation();
            const word = btn.getAttribute('data-speak') || btn.innerText;
            const lang = btn.getAttribute('data-lang') || '';
            btn.classList.add('speaking');
            speakRussian(word, lang);
            setTimeout(() => {
                btn.classList.remove('speaking');
            }, 1200);
        }
    });



    // 12. Bottom Navigation Page Turners
    function setupPrevNextButtons() {
        const novels = docList.filter(item => item.class === 'NOVEL');
        const novelHashes = new Set(novels.map(item => item.hash));
        const rootChapters = novels.filter(item => !novelHashes.has(item.parentHash));
        const currentIndex = rootChapters.findIndex(n => n.path === activeDocPath);

        const prevBtn = document.getElementById('prev-chapter-btn');
        const nextBtn = document.getElementById('next-chapter-btn');

        if (currentIndex > 0) {
            prevBtn.disabled = false;
            const prevDoc = rootChapters[currentIndex - 1];
            document.getElementById('prev-chapter-title').innerText = prevDoc.title;
            // Clear previous events
            const newPrevBtn = prevBtn.cloneNode(true);
            prevBtn.parentNode.replaceChild(newPrevBtn, prevBtn);
            newPrevBtn.addEventListener('click', () => navigateToDocument(prevDoc.path));
        } else {
            prevBtn.disabled = true;
        }

        if (currentIndex !== -1 && currentIndex < rootChapters.length - 1) {
            nextBtn.disabled = false;
            const nextDoc = rootChapters[currentIndex + 1];
            document.getElementById('next-chapter-title').innerText = nextDoc.title;
            const newNextBtn = nextBtn.cloneNode(true);
            nextBtn.parentNode.replaceChild(newNextBtn, nextBtn);
            newNextBtn.addEventListener('click', () => {
                navigateToDocument(nextDoc.path);
            });
        } else {
            nextBtn.disabled = true;
        }
    }

    // 13. Progress Scroll Bar Indicator & Auto-Bookmark
    let saveScrollTimeout;
    function updateScrollProgress() {
        const wrapper = document.getElementById('document-wrapper');
        const progressBar = document.getElementById('progress-bar');
        
        wrapper.addEventListener('scroll', () => {
            if (isLoadingDocument) return;
            if (isResettingProgression || window.isProgressionResetting) return;
            if (!activeDocPath || !isChapterUnlocked(activeDocPath)) return;

            const scrollTop = wrapper.scrollTop;
            const scrollHeight = wrapper.scrollHeight - wrapper.clientHeight;
            const percent = scrollHeight > 0 ? (scrollTop / scrollHeight) * 100 : 0;
            progressBar.style.width = `${percent}%`;

            // Dynamically update paragraph spotlight in Zen Mode on scroll
            triggerSpotlightUpdate();

            // Auto-mark chapter as read upon completing (scrolling past 75%)
            if (percent >= 75) {
                markChapterAsRead(activeDocPath);
            }

            // Auto-Bookmark Scroll Position (Debounced) - only for unlocked readable chapters
            clearTimeout(saveScrollTimeout);
            saveScrollTimeout = setTimeout(() => {
                if (isLoadingDocument || isResettingProgression || window.isProgressionResetting) return;
                if (!isChapterUnlocked(activeDocPath)) return;
                const activeDoc = docList.find(d => d.path === activeDocPath);
                // Don't bookmark the Title Page
                const isTitlePage = activeDoc && activeDoc.title.toLowerCase().includes('title page');
                if (isTitlePage) return;

                // Paragraph bookmark is the single source of truth (no scroll ratio).
                if (!VnMode.isActive() && !VnMode.transitioning && !VnMode.suppressScrollSync) {
                    const idx = VnMode.indexAtReadingLine();
                    if (idx >= 0) {
                        VnMode.rememberProgress(idx);
                        localStorage.setItem('chronos_bookmark_path', activeDocPath);
                    }
                }
            }, 300);
        });
    }

    // 14. Popstate navigation (Back / Forward browser buttons support)
    window.addEventListener('popstate', () => {
        handleRoute();
    });

    let toastTimeout;

    function showResumeToast() {
        const toast = document.getElementById('resume-toast');
        if (!toast) return;

        toast.classList.remove('hidden');
        
        clearTimeout(toastTimeout);
        toastTimeout = setTimeout(() => {
            hideResumeToast();
        }, 6000); // Hide after 6 seconds
    }

    function hideResumeToast() {
        const toast = document.getElementById('resume-toast');
        if (toast) {
            toast.classList.add('hidden');
        }
    }

    function setupResumeToastEvents() {
        const restartBtn = document.getElementById('toast-restart-btn');
        const closeBtn = document.getElementById('toast-close-btn');
        const wrapper = document.getElementById('document-wrapper');

        if (restartBtn) {
            restartBtn.addEventListener('click', () => {
                wrapper.scrollTop = 0;
                if (activeDocPath) {
                    VnMode.rememberProgress(0);
                    localStorage.removeItem('chronos_bookmark_ratio');
                }
                hideResumeToast();
            });
        }

        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                hideResumeToast();
            });
        }
    }

    function setupUnlockToastEvents() {
        const closeBtn = document.getElementById('unlock-toast-close-btn');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                hideUnlockToast();
            });
        }
    }

    let spotlightThrottleTimeout;
    function triggerSpotlightUpdate() {
        if (!spotlightThrottleTimeout) {
            spotlightThrottleTimeout = requestAnimationFrame(() => {
                updateSpotlight();
                spotlightThrottleTimeout = null;
            });
        }
    }

    function updateSpotlight() {
        const wrapper = document.getElementById('document-wrapper');
        const container = document.getElementById('document-body');
        if (!container || !wrapper) return;
        
        const blocks = Array.from(container.querySelectorAll('p, h1, h2, h3, h4, h5, h6, .scene-divider'));
        if (blocks.length === 0) return;

        // Clean up spotlight classes if Zen/Spotlight is disabled
        if (!settings.zenEnabled || !settings.spotlightEnabled) {
            blocks.forEach(block => {
                block.classList.remove('scroll-active', 'scroll-neighbor-1', 'scroll-neighbor-2');
            });
            return;
        }

        const viewportHeight = window.innerHeight;
        const targetCenter = VnMode.readingLine();

        // Find currently closest block to targetCenter to update focusedParagraphIndex
        let closestIndex = -1;
        let minDistance = Infinity;

        blocks.forEach((block, idx) => {
            const rect = block.getBoundingClientRect();
            // Overlap check: is this element covering the target reading center line?
            if (rect.top <= targetCenter && rect.bottom >= targetCenter) {
                closestIndex = idx;
                minDistance = 0;
                return;
            }
            const blockCenter = rect.top + rect.height / 2;
            const distance = Math.abs(blockCenter - targetCenter);
            if (distance < minDistance) {
                minDistance = distance;
                closestIndex = idx;
            }
        });

        if (closestIndex !== -1) {
            focusedParagraphIndex = closestIndex;
        }

        const size = parseInt(settings.spotlightSize) || 3;
        blocks.forEach((block, idx) => {
            block.classList.remove('scroll-active', 'scroll-neighbor-1', 'scroll-neighbor-2');
            const diff = Math.abs(idx - closestIndex);
            if (diff === 0) {
                block.classList.add('scroll-active');
            } else if (size >= 3 && diff === 1) {
                block.classList.add('scroll-neighbor-1');
            } else if (size >= 5 && diff === 2) {
                block.classList.add('scroll-neighbor-2');
            }
        });
    }

    function setupZenModeEvents() {
        setupModeSettingsButton();
        setupAutoPauseEvents();
        setupAutoDrawerEvents();
        setupVnFootnoteDelegation();
        const zenModeToggle = document.getElementById('zen-mode-toggle');
        const spotlightToggle = document.getElementById('spotlight-toggle');
        const spotlightSizeSelect = document.getElementById('spotlight-size-select');
        const zenExitBtn = document.getElementById('zen-exit-btn');

        if (zenModeToggle) {
            zenModeToggle.addEventListener('change', (e) => {
                if (!setZenMode(e.target.checked)) {
                    e.target.checked = settings.zenEnabled;
                    return;
                }
                const vnToggleEl = document.getElementById('vn-mode-toggle');
                if (vnToggleEl) vnToggleEl.checked = settings.vnEnabled;
            });
        }

        const vnModeToggle = document.getElementById('vn-mode-toggle');
        if (vnModeToggle) {
            vnModeToggle.addEventListener('change', (e) => {
                if (!setVnMode(e.target.checked)) {
                    e.target.checked = settings.vnEnabled;
                    return;
                }
                const zenToggleEl = document.getElementById('zen-mode-toggle');
                if (zenToggleEl) zenToggleEl.checked = settings.zenEnabled;
            });
        }

        const vnTypeSlider = document.getElementById('vn-type-speed-slider');
        if (vnTypeSlider) {
            vnTypeSlider.addEventListener('input', (e) => {
                settings.vnTypeSpeed = parseInt(e.target.value, 10);
                const vnTypeVal = document.getElementById('vn-type-speed-val');
                if (vnTypeVal) vnTypeVal.innerText = `${settings.vnTypeSpeed}ms`;
                saveSettings();
            });
        }

        const vnBloomSlider = document.getElementById('vn-bloom-duration-slider');
        if (vnBloomSlider) {
            vnBloomSlider.addEventListener('input', (e) => {
                settings.vnBloomDuration = parseFloat(e.target.value);
                const vnBloomVal = document.getElementById('vn-bloom-duration-val');
                if (vnBloomVal) vnBloomVal.innerText = `${settings.vnBloomDuration.toFixed(2)}s`;
                saveSettings();
            });
        }

        const vnFontSlider = document.getElementById('vn-font-size-slider');
        if (vnFontSlider) {
            vnFontSlider.addEventListener('input', (e) => {
                settings.vnFontSize = parseInt(e.target.value, 10);
                const vnFontVal = document.getElementById('vn-font-size-val');
                if (vnFontVal) vnFontVal.innerText = `${settings.vnFontSize}px`;
                document.documentElement.style.setProperty('--vn-font-size', `${settings.vnFontSize}px`);
                saveSettings();
            });
        }

        const vnStepSfxToggle = document.getElementById('vn-step-sfx-toggle');
        if (vnStepSfxToggle) {
            vnStepSfxToggle.addEventListener('change', (e) => {
                settings.vnStepSfx = e.target.checked;
                saveSettings();
            });
        }

        const vnTypeSfxToggle = document.getElementById('vn-type-sfx-toggle');
        if (vnTypeSfxToggle) {
            vnTypeSfxToggle.addEventListener('change', (e) => {
                settings.vnTypeSfx = e.target.checked;
                saveSettings();
            });
        }

        const vnAutoToggle = document.getElementById('vn-auto-toggle');
        if (vnAutoToggle) {
            vnAutoToggle.addEventListener('change', (e) => {
                settings.vnAutoEnabled = e.target.checked;
                saveSettings(); applySettings();
                AutoMode.pause();
                if (settings.vnAutoEnabled) AutoMode.arm();
            });
        }
        const vnAutoWpmSlider = document.getElementById('vn-auto-wpm-slider');
        if (vnAutoWpmSlider) {
            vnAutoWpmSlider.addEventListener('input', (e) => {
                settings.vnAutoWpm = parseInt(e.target.value, 10);
                const v = document.getElementById('vn-auto-wpm-val');
                if (v) v.innerText = `${settings.vnAutoWpm} wpm`;
                saveSettings();
            });
        }
        const vnAutoBaseSlider = document.getElementById('vn-auto-base-slider');
        if (vnAutoBaseSlider) {
            vnAutoBaseSlider.addEventListener('input', (e) => {
                settings.vnAutoBase = parseFloat(e.target.value);
                const v = document.getElementById('vn-auto-base-val');
                if (v) v.innerText = `${settings.vnAutoBase.toFixed(1)}s`;
                saveSettings();
            });
        }
        const vnAutoScaleToggle = document.getElementById('vn-auto-scale-toggle');
        if (vnAutoScaleToggle) {
            vnAutoScaleToggle.addEventListener('change', (e) => {
                settings.vnAutoScale = e.target.checked;
                saveSettings();
            });
        }
        const autoScrollToggle = document.getElementById('auto-scroll-toggle');
        if (autoScrollToggle) {
            autoScrollToggle.addEventListener('change', (e) => {
                settings.autoScrollEnabled = e.target.checked;
                saveSettings(); applySettings();
                AutoMode.pause();
                if (settings.autoScrollEnabled) AutoMode.arm();
            });
        }
        const autoScrollSlider = document.getElementById('auto-scroll-speed-slider');
        if (autoScrollSlider) {
            autoScrollSlider.addEventListener('input', (e) => {
                settings.autoScrollSpeed = parseInt(e.target.value, 10);
                const v = document.getElementById('auto-scroll-speed-val');
                if (v) v.innerText = `${settings.autoScrollSpeed}s`;
                saveSettings();
            });
        }

        const vnExitBtn = document.getElementById('vn-exit-btn');
        if (vnExitBtn) {
            vnExitBtn.addEventListener('click', () => {
                setVnMode(false);
                const vnToggleEl = document.getElementById('vn-mode-toggle');
                if (vnToggleEl) vnToggleEl.checked = false;
            });
        }

        if (spotlightToggle) {
            spotlightToggle.addEventListener('change', (e) => {
                settings.spotlightEnabled = e.target.checked;
                applySettings();
                saveSettings();
            });
        }

        if (spotlightSizeSelect) {
            spotlightSizeSelect.addEventListener('change', (e) => {
                settings.spotlightSize = parseInt(e.target.value);
                applySettings();
                saveSettings();
            });
        }

        if (zenExitBtn) {
            zenExitBtn.addEventListener('click', () => {
                setZenMode(false);
                const zenToggleEl = document.getElementById('zen-mode-toggle');
                if (zenToggleEl) zenToggleEl.checked = false;
            });
        }
    }

    // Positions the footnote card next to an anchor rect, flipping above when needed
    // and clamping so even a very long footnote stays inside the viewport.
    function positionFootnoteCard(tooltip, rect) {
        tooltip.classList.remove('hidden');
        tooltip.classList.add('visible');
        const tipW = tooltip.offsetWidth || 320;
        const tipH = tooltip.offsetHeight || 160;
        let top = rect.bottom + window.scrollY + 8;
        let left = rect.left - tipW / 2 + rect.width / 2;
        left = Math.max(10, Math.min(window.innerWidth - tipW - 10, left));
        if (rect.bottom + 8 + tipH > window.innerHeight && rect.top - tipH - 8 > 0) {
            top = rect.top + window.scrollY - tipH - 8;
        }
        const viewTop = window.scrollY + 10;
        const viewBottom = window.scrollY + window.innerHeight - tipH - 10;
        top = Math.max(viewTop, Math.min(top, viewBottom));
        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;
    }

    // Opens every footnote in the current paragraph at once; second press closes them.
    function toggleActiveFootnotes() {
        const tooltip = document.getElementById('footnote-tooltip');
        if (!tooltip) return;
        const openRefs = Array.from(document.querySelectorAll('.footnote-ref.is-open'));
        if (openRefs.length > 0) {
            openRefs.forEach(r => r.classList.remove('is-open'));
            tooltip.classList.remove('visible');
            tooltip.classList.add('hidden');
            return;
        }
        let scope;
        if (VnMode.isActive()) {
            scope = document.querySelector('#document-body > *:not(.vn-hidden)');
        } else {
            // Zen / normal mode: nearest paragraph to the 35% reading line that HAS footnotes.
            const blocks = Array.from(document.querySelectorAll('#document-body p, #document-body h1, #document-body h2, #document-body h3, #document-body h4, #document-body h5, #document-body h6, #document-body .scene-divider'));
            const withRefs = blocks.filter(b => b.querySelector('.footnote-ref'));
            const target = VnMode.readingLine();
            let best = null, bestDist = Infinity;
            withRefs.forEach(b => {
                const r = b.getBoundingClientRect();
                // Prefer blocks currently on screen; fall back to the nearest overall.
                const onScreen = r.bottom > 0 && r.top < window.innerHeight;
                const d = Math.abs((r.top + r.height / 2) - target) + (onScreen ? 0 : 100000);
                if (d < bestDist) { bestDist = d; best = b; }
            });
            scope = best;
        }
        if (!scope) return;
        const refs = Array.from(scope.querySelectorAll('.footnote-ref'));
        if (refs.length === 0) return;
        refs.forEach(r => r.classList.add('is-open'));
        const first = footnoteMap[refs[0].dataset.hash] || 'Footnote definition not found.';
        const content = refs.length > 1
            ? refs.map((r, i) => `<p style="margin:0 0 8px 0;"><b>[${i + 1}]</b> ${footnoteMap[r.dataset.hash] || ''}</p>`).join('')
            : first;
        const tipContent = tooltip.querySelector('.tooltip-content');
        if (tipContent) tipContent.innerHTML = content;
        positionFootnoteCard(tooltip, refs[0].getBoundingClientRect());
    }

    // Zen and VN are reading modes for story chapters only — never the Title Page,
    // Preface, or any other non-chapter document.
    function isModeCapableDocument() {
        const doc = docList.find(d => d.path === activeDocPath);
        if (!doc) return false;
        const title = (doc.title || '').toLowerCase();
        if (title.includes('title page') || title.includes('preface')) return false;
        return true;
    }

    // The single way any mode switch restores position: put block[index]'s centre on
    // the 40% line. indexAtReadingLine() measures the same line, so the paragraph a
    // reader sees is identical across Normal / Zen / VN.
    function scrollBlockToReadingLine(index) {
        const blocks = VnMode.collect();
        const el = blocks[index];
        if (!el) return;
        VnMode.suppressScrollSync = true;
        requestAnimationFrame(() => {
            const wrapper = document.getElementById('document-wrapper');
            if (wrapper) {
                const r = el.getBoundingClientRect();
                const target = VnMode.readingLine();
                const delta = (r.top + r.height / 2) - target;
                if (Math.abs(delta) > 1) wrapper.scrollTop += delta;
            } else {
                el.scrollIntoView({ block: 'center', behavior: 'auto' });
            }
            setTimeout(() => { VnMode.suppressScrollSync = false; }, 120);
        });
    }

    function setVnMode(enabled) {
        if (enabled && !isModeCapableDocument()) return false;
        // Capture what the reader is looking at NOW: the debounced scroll handler
        // has not necessarily flushed, so stored progress can be one paragraph stale.
        const anchorIdx = VnMode.indexAtReadingLine();
        settings.vnEnabled = enabled;
        if (enabled && settings.zenEnabled) {
            settings.zenEnabled = false;
            localStorage.setItem('reader-zen-enabled', 'false');
        }
        applySettings();
        saveSettings();
        AutoMode.pause();
        if (enabled) {
            VnMode.startAtTitle = false;
            VnMode.init();
            // init() may have used a stale stored index; pin the captured anchor.
            VnMode.show(anchorIdx, true);
            VnMode.rememberProgress(anchorIdx);
        } else {
            VnMode.destroy();
            scrollBlockToReadingLine(anchorIdx);
            VnMode.rememberProgress(anchorIdx);
        }
        // A mode switch must not resurrect an auto the reader paused.
        if (AutoMode.enabled() && !AutoMode.userPaused && !AutoMode.isSuspended()) AutoMode.start();
        return true;
    }

    function setZenMode(enabled) {
        if (enabled && !isModeCapableDocument()) return false;
        // In VN the current block is authoritative; otherwise read the live line.
        const wasVn = VnMode.isActive();
        const wasZen = settings.zenEnabled && !enabled;
        const anchorIdx = wasVn ? VnMode.index : VnMode.indexAtReadingLine();
        settings.zenEnabled = enabled;
        if (enabled && settings.vnEnabled) {
            settings.vnEnabled = false;
            localStorage.setItem('reader-vn-enabled', 'false');
            VnMode.destroy();
        }
        applySettings();
        saveSettings();
        AutoMode.pause();
        if (enabled) {
            VnMode.rememberProgress(anchorIdx);
            scrollBlockToReadingLine(anchorIdx);
        } else if (wasVn || wasZen) {
            // Leaving Zen or VN changes the layout height (sidebar/header hidden or
            // shown), so the same scrollTop would show a different paragraph.
            // Re-align the anchor block on every mode exit.
            scrollBlockToReadingLine(anchorIdx);
            VnMode.rememberProgress(anchorIdx);
        }
        if (AutoMode.enabled() && !AutoMode.isSuspended()) AutoMode.start();
        return true;
    }

    // ── Auto-advance / auto-scroll ────────────────────────────────────────
    // Normal + Zen share one continuous scroll; VN uses discrete paragraph dwell.
    const AutoMode = {
        rafId: null,
        timer: null,
        lastTs: 0,
        pos: 0,
        active: false,
        // Set once the reader takes over. Auto stays off until explicitly re-armed,
        // even across mode switches, instead of silently restarting itself.
        userPaused: false,

        isVn() { return VnMode.isActive(); },
        suspended: false,
        isSuspended() { return this.suspended; },
        suspend() {
            if (!this.active) return;
            this.suspended = true;
            this.stop();
            this.active = false;   // let resume() -> start() actually restart the loop
        },
        resume() {
            if (!this.suspended) return;
            this.suspended = false;
            if (this.enabled()) this.start();
        },
        enabled() { return this.isVn() ? settings.vnAutoEnabled : settings.autoScrollEnabled; },

        // Any manual interaction hands control back to the reader.
        pause() {
            this.stop();
            this.active = false;
            this.suspended = false;
            this.userPaused = true;
            updateAutoIndicator();
        },

        // Explicit re-arm (A key or the settings toggle turning auto on).
        arm() {
            this.userPaused = false;
            this.suspended = false;
            this.start();
        },

        stop() {
            if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
            if (this.timer) { clearTimeout(this.timer); this.timer = null; }
            this.lastTs = 0;
        },

        start() {
            if (!this.enabled()) { this.pause(); return; }
            if (this.userPaused) return;
            if (this.active || this.suspended) return;
            const blocked = document.getElementById('settings-drawer')?.classList.contains('visible')
                || !document.getElementById('search-palette-modal')?.classList.contains('hidden')
                || !document.getElementById('shortcuts-modal')?.classList.contains('hidden');
            if (blocked) return;
            this.active = true;
            updateAutoIndicator();
            if (this.isVn()) this.scheduleVn(); else this.scrollLoop();
        },

        scrollLoop() {
            if (!this.active) return;
            const wrapper = document.getElementById('document-wrapper');
            if (!wrapper) { this.pause(); return; }
            // Float accumulator: at slow speeds a frame advances < 1px, and
            // rounding that to an integer would never move the page.
            this.pos = wrapper.scrollTop;
            const step = (ts) => {
                if (!this.active) return;
                if (!this.lastTs) this.lastTs = ts;
                const dt = Math.min(0.1, (ts - this.lastTs) / 1000);
                this.lastTs = ts;
                const perScreen = Math.max(4, settings.autoScrollSpeed);
                const pxPerSec = wrapper.clientHeight / perScreen;
                const atEnd = this.pos + wrapper.clientHeight >= wrapper.scrollHeight - 2;
                if (atEnd) { this.pause(); return; }
                this.pos += pxPerSec * dt;
                // #document-wrapper has scroll-behavior: smooth, which swallows
                // per-frame scrollTop writes. Force instant positioning instead.
                wrapper.scrollTo({ top: this.pos, behavior: 'instant' });
                this.rafId = requestAnimationFrame(step);
            };
            this.rafId = requestAnimationFrame(step);
        },

        scheduleVn() {
            if (!this.active || !this.isVn()) return;
            if (VnMode.typing) { this.timer = setTimeout(() => this.scheduleVn(), 120); return; }
            const el = VnMode.blocks[VnMode.index];
            if (!el) { this.pause(); return; }
            if (VnMode.index >= VnMode.blocks.length - 1) {
                // Last paragraph: dwell, then stop rather than auto-changing chapter.
                this.timer = setTimeout(() => this.pause(), this.vnDwellMs(el));
                return;
            }
            this.timer = setTimeout(() => {
                if (!this.active) return;
                VnMode.next();
                this.scheduleVn();
            }, this.vnDwellMs(el));
        },

        vnDwellMs(el) {
            const words = (el.textContent || '').trim().split(/\s+/).filter(Boolean).length;
            const base = Math.max(0, settings.vnAutoBase) * 1000;
            const wpm = Math.max(60, settings.vnAutoWpm || 200);
            const scaled = settings.vnAutoScale ? (words / wpm) * 60000 : 0;
            return Math.round(Math.max(1500, Math.min(12000, base + scaled)));
        }
    };

    function updateAutoIndicator() {
        const el = document.getElementById('auto-indicator');
        if (!el) return;
        const on = (AutoMode.active || AutoMode.suspended) && AutoMode.enabled();
        el.classList.toggle('hidden', !on);
        el.classList.toggle('vn', AutoMode.isVn());
        el.title = AutoMode.isVn() ? 'Auto-advance on — press A or interact to pause' : 'Auto-scroll on — press A or scroll to pause';
    }

    function setupAutoDrawerEvents() {
        const drawer = document.getElementById('settings-drawer');
        const backdrop = document.getElementById('settings-backdrop');
        const sync = () => {
            if (drawer?.classList.contains('visible')) AutoMode.suspend();
            else AutoMode.resume();
        };
        new MutationObserver(sync).observe(drawer, { attributes: true, attributeFilter: ['class'] });
        backdrop?.addEventListener('click', () => setTimeout(sync, 0));
        document.getElementById('settings-close-btn')?.addEventListener('click', () => setTimeout(sync, 0));
    }

    function setupAutoPauseEvents() {
        const wrapper = document.getElementById('document-wrapper');
        ['click', 'wheel', 'touchstart'].forEach(evt => {
            wrapper?.addEventListener(evt, () => { if (AutoMode.active) AutoMode.pause(); }, { passive: true });
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && AutoMode.active) AutoMode.pause();
        });
    }

    function setupModeSettingsButton() {
        document.getElementById('vn-prev-chapter')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const b = document.getElementById('prev-chapter-btn');
            if (b && !b.disabled) b.click();
        });
        document.getElementById('vn-next-chapter')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const b = document.getElementById('next-chapter-btn');
            if (b && !b.disabled) b.click();
        });

        document.getElementById('zen-settings-btn')?.addEventListener('click', () => {
            document.getElementById('settings-drawer')?.classList.add('visible');
            document.getElementById('settings-backdrop')?.classList.add('visible');
        });
    }

    function showShortcutsModal() {
        const modal = document.getElementById('shortcuts-modal');
        if (modal) {
            modal.classList.remove('hidden');
        }
    }

    function hideShortcutsModal() {
        const modal = document.getElementById('shortcuts-modal');
        if (modal) {
            modal.classList.add('hidden');
        }
    }

    function setupShortcutsModalEvents() {
        const closeBtn = document.getElementById('shortcuts-close-btn');
        const backdrop = document.querySelector('#shortcuts-modal .modal-backdrop');
        const headerToggleBtn = document.getElementById('shortcuts-toggle-btn');
        const sidebarToggleBtn = document.getElementById('sidebar-shortcuts-btn');
        const zenShortcutsBtn = document.getElementById('zen-shortcuts-btn');

        if (closeBtn) {
            closeBtn.addEventListener('click', hideShortcutsModal);
        }
        if (backdrop) {
            backdrop.addEventListener('click', hideShortcutsModal);
        }
        if (headerToggleBtn) {
            headerToggleBtn.addEventListener('click', (e) => {
                const modal = document.getElementById('shortcuts-modal');
                if (modal && !modal.classList.contains('hidden')) {
                    hideShortcutsModal();
                } else {
                    showShortcutsModal();
                }
                e.stopPropagation();
            });
        }
        if (sidebarToggleBtn) {
            sidebarToggleBtn.addEventListener('click', (e) => {
                const modal = document.getElementById('shortcuts-modal');
                if (modal && !modal.classList.contains('hidden')) {
                    hideShortcutsModal();
                } else {
                    showShortcutsModal();
                }
                e.stopPropagation();
            });
        }
        if (zenShortcutsBtn) {
            zenShortcutsBtn.addEventListener('click', (e) => {
                const modal = document.getElementById('shortcuts-modal');
                if (modal && !modal.classList.contains('hidden')) {
                    hideShortcutsModal();
                } else {
                    showShortcutsModal();
                }
                e.stopPropagation();
            });
        }
    }

    function setupKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Check for Escape and Ctrl+K BEFORE returning early for inputs!
            if (e.key === 'Escape') {
                const palette = document.getElementById('search-palette-modal');
                if (palette && !palette.classList.contains('hidden')) {
                    hideSearchPalette();
                    e.preventDefault();
                    return;
                }
            }
            if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
                const palette = document.getElementById('search-palette-modal');
                if (palette && !palette.classList.contains('hidden')) {
                    hideSearchPalette();
                } else {
                    showSearchPalette();
                }
                e.preventDefault();
                return;
            }

            const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
            if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
                return;
            }

            // 'A' toggles auto-advance / auto-scroll for the current mode
            if (e.key === 'a' || e.key === 'A') {
                // One press always resumes a paused auto mode; a second press turns it off.
                const turnOn = !AutoMode.active;
                if (AutoMode.isVn()) settings.vnAutoEnabled = turnOn;
                else settings.autoScrollEnabled = turnOn;
                saveSettings();
                AutoMode.pause();
                applySettings();
                // Explicit re-arm clears the user-paused latch.
                if (turnOn) AutoMode.arm();
                e.preventDefault();
                return;
            }

            // Any navigation key hands control back to the reader.
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
                AutoMode.pause();
            }

            // Ctrl+Left/Right always change chapter (even in VN mode)
            if ((e.ctrlKey || e.metaKey) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                const chapBtn = document.getElementById(e.key === 'ArrowLeft' ? 'prev-chapter-btn' : 'next-chapter-btn');
                if (chapBtn && !chapBtn.disabled) {
                    chapBtn.click();
                    e.preventDefault();
                }
                return;
            }

            // VN mode: plain Left/Right step paragraphs, never chapters
            if (VnMode.isActive() && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                if (e.key === 'ArrowLeft') VnMode.prev(); else VnMode.next();
                e.preventDefault();
                return;
            }

            // 'V' key toggles Visual Novel Mode (crossable with Zen in either direction)
            if (e.key === 'v' || e.key === 'V') {
                setVnMode(!settings.vnEnabled);
                e.preventDefault();
                return;
            }

            // 'S' key opens/closes the Settings drawer
            if (e.key === 's' || e.key === 'S') {
                document.getElementById('settings-drawer')?.classList.toggle('visible');
                document.getElementById('settings-backdrop')?.classList.toggle('visible');
                e.preventDefault();
                return;
            }

            // 'F' key opens/closes all footnote superscripts in the current paragraph
            if (e.key === 'f' || e.key === 'F') {
                toggleActiveFootnotes();
                e.preventDefault();
                return;
            }

            // 'Z' key toggles Zen Focus Mode (crossable with VN in either direction)
            if (e.key === 'z' || e.key === 'Z') {
                setZenMode(!settings.zenEnabled);
                e.preventDefault();
            }

            // '[' key toggles Sidebar
            if (e.key === '[') {
                document.getElementById('sidebar-toggle-btn')?.click();
                e.preventDefault();
            }

            // '+' or '=' key increases font size
            if (e.key === '+' || e.key === '=') {
                settings.fontSize = Math.min(28, settings.fontSize + 1);
                applySettings();
                saveSettings();
                e.preventDefault();
            }

            // '-' or '_' key decreases font size
            if (e.key === '-' || e.key === '_') {
                settings.fontSize = Math.max(14, settings.fontSize - 1);
                applySettings();
                saveSettings();
                e.preventDefault();
            }

            // '?' or '/' key toggles Keyboard Shortcuts Modal
            if (e.key === '?' || e.key === '/') {
                const modal = document.getElementById('shortcuts-modal');
                if (modal && !modal.classList.contains('hidden')) {
                    hideShortcutsModal();
                } else {
                    showShortcutsModal();
                }
                e.preventDefault();
            }

            // 'ArrowLeft' navigates to Previous Chapter
            if (e.key === 'ArrowLeft') {
                const prevBtn = document.getElementById('prev-chapter-btn');
                if (prevBtn && !prevBtn.disabled) {
                    prevBtn.click();
                    e.preventDefault();
                }
            }

            // 'ArrowRight' navigates to Next Chapter
            if (e.key === 'ArrowRight') {
                const nextBtn = document.getElementById('next-chapter-btn');
                if (nextBtn && !nextBtn.disabled) {
                    nextBtn.click();
                    e.preventDefault();
                }
            }

            // 'ArrowDown' or 'ArrowUp' focuses Next/Previous Paragraph (supports single taps & continuous holding)
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                const blocks = Array.from(document.querySelectorAll('#document-body p, #document-body h1, #document-body h2, #document-body h3, #document-body h4, #document-body h5, #document-body h6, #document-body .scene-divider'));
                if (blocks.length > 0) {
                    const wrapper = document.getElementById('document-wrapper');
                    const targetCenter = VnMode.readingLine();
                    
                    if (focusedParagraphIndex < 0 || focusedParagraphIndex >= blocks.length) {
                        let minDistance = Infinity;
                        blocks.forEach((block, idx) => {
                            const rect = block.getBoundingClientRect();
                            if (rect.top <= targetCenter && rect.bottom >= targetCenter) {
                                focusedParagraphIndex = idx;
                                minDistance = 0;
                                return;
                            }
                            const blockCenter = rect.top + rect.height / 2;
                            const distance = Math.abs(blockCenter - targetCenter);
                            if (distance < minDistance) {
                                minDistance = distance;
                                focusedParagraphIndex = idx;
                            }
                        });
                    }
                    
                    let targetIndex = focusedParagraphIndex;
                    if (e.key === 'ArrowDown') {
                        targetIndex = Math.min(blocks.length - 1, focusedParagraphIndex + 1);
                    } else if (e.key === 'ArrowUp') {
                        targetIndex = Math.max(0, focusedParagraphIndex - 1);
                    }
                    
                    if (targetIndex !== focusedParagraphIndex || e.repeat) {
                        focusedParagraphIndex = targetIndex;
                        const targetBlock = blocks[targetIndex];
                        const rect = targetBlock.getBoundingClientRect();
                        const wrapperRect = wrapper.getBoundingClientRect();
                        const relativeTop = rect.top - wrapperRect.top + wrapper.scrollTop;
                        const targetScrollTop = relativeTop + (rect.height / 2) - targetCenter;
                        
                        wrapper.scrollTo({
                            top: Math.max(0, targetScrollTop),
                            behavior: e.repeat ? 'auto' : 'smooth'
                        });
                        
                        updateSpotlight();
                        e.preventDefault();
                    }
                }
            }

            // 'Escape' closes modal, drawer, or exits Zen mode
            if (e.key === 'Escape') {
                const modal = document.getElementById('shortcuts-modal');
                const drawer = document.getElementById('settings-drawer');
                const backdrop = document.getElementById('settings-backdrop');
                
                if (modal && !modal.classList.contains('hidden')) {
                    hideShortcutsModal();
                    e.preventDefault();
                } else if (drawer && drawer.classList.contains('visible')) {
                    drawer.classList.remove('visible');
                    backdrop?.classList.remove('visible');
                    e.preventDefault();
                } else if (settings.zenEnabled) {
                    setZenMode(false);
                    e.preventDefault();
                } else if (VnMode.isActive()) {
                    setVnMode(false);
                    e.preventDefault();
                }
            }
        });
    }

    function setupDossierLinks() {
        const dossier = document.getElementById('metadata-dossier');
        if (dossier) {
            dossier.addEventListener('click', (e) => {
                const btn = e.target.closest('.badge-link');
                if (btn) {
                    const path = btn.getAttribute('data-path');
                    if (path) {
                        navigateToDocument(path);
                    }
                }
            });
        }
    }

    // 16. Command / Search Palette Functions
    function showSearchPalette() {
        const palette = document.getElementById('search-palette-modal');
        if (palette) {
            palette.classList.remove('hidden');
            const input = document.getElementById('search-palette-input');
            if (input) {
                input.value = '';
                input.focus();
            }
            updateSearchPaletteResults();
        }
    }

    function hideSearchPalette() {
        const palette = document.getElementById('search-palette-modal');
        if (palette) {
            palette.classList.add('hidden');
        }
    }

    function updateSearchPaletteResults() {
        const input = document.getElementById('search-palette-input');
        const container = document.getElementById('search-palette-results');
        if (!input || !container) return;

        const query = input.value.toLowerCase().trim();
        container.innerHTML = '';
        focusedResultIndex = -1;

        // Filter out sub-scenes (NOVEL items whose parent is also a NOVEL item)
        const novels = docList.filter(item => item.class === 'NOVEL');
        const novelHashes = new Set(novels.map(item => item.hash));
        const subSceneHashes = new Set(novels.filter(item => novelHashes.has(item.parentHash)).map(item => item.hash));
        const searchableDocs = docList.filter(item => !subSceneHashes.has(item.hash));

        let matches = [];
        if (query === '') {
            // By default, list all chapters first, then all notes
            matches = searchableDocs;
        } else {
            matches = searchableDocs.filter(item => {
                const titleMatch = item.title.toLowerCase().includes(query);
                const classMatch = item.class.toLowerCase().includes(query);
                const category = item.class === 'NOVEL' ? 'manuscript' : getLoreCategoryName(item).toLowerCase();
                const categoryMatch = category.includes(query);
                
                // Tag / Alias search
                let aliasMatch = false;
                const aliasSet = dynamicAliases[item.hash];
                if (aliasSet) {
                    for (const alias of aliasSet) {
                        if (alias.includes(query)) {
                            aliasMatch = true;
                            break;
                        }
                    }
                }
                
                return titleMatch || classMatch || categoryMatch || aliasMatch;
            });

            // Sort: exact matches or matches starting with query first
            matches.sort((a, b) => {
                const aTitle = a.title.toLowerCase();
                const bTitle = b.title.toLowerCase();
                const aStarts = aTitle.startsWith(query);
                const bStarts = bTitle.startsWith(query);

                if (aStarts && !bStarts) return -1;
                if (!aStarts && bStarts) return 1;

                // Prioritize chapters (NOVEL) over lore notes
                if (a.class === 'NOVEL' && b.class !== 'NOVEL') return -1;
                if (a.class !== 'NOVEL' && b.class === 'NOVEL') return 1;

                return a.title.localeCompare(b.title);
            });
        }

        const limit = 30;
        const sliced = matches.slice(0, limit);

        if (sliced.length === 0) {
            container.innerHTML = `
                <div class="nav-placeholder" style="text-align: center; padding: 30px 10px; color: var(--text-secondary);">
                    No chapters or notes match your search.
                </div>
            `;
            return;
        }

        sliced.forEach((item, idx) => {
            const div = document.createElement('div');
            div.className = 'search-result-item';
            if (idx === 0) {
                div.classList.add('focused');
                focusedResultIndex = 0;
            }
            div.setAttribute('data-path', item.path);

            const isNovel = item.class === 'NOVEL';
            
            // Find matched alias to highlight it
            let aliasSuffix = '';
            if (query !== '' && dynamicAliases[item.hash]) {
                for (const alias of dynamicAliases[item.hash]) {
                    if (alias.includes(query) && alias !== item.title.toLowerCase().trim() && !item.title.toLowerCase().includes(alias)) {
                        const displayAlias = alias.startsWith('@') ? alias : `@${alias}`;
                        aliasSuffix = ` <span class="result-alias-match">(${displayAlias})</span>`;
                        break;
                    }
                }
            }

            div.innerHTML = `
                <div class="result-left">
                    <span class="result-icon">${isNovel ? '📖' : '🧠'}</span>
                    <div class="result-details">
                        <span class="result-title">${item.title}${aliasSuffix}</span>
                        <span class="result-subtitle">${isNovel ? 'Chapter' : getLoreCategoryName(item)}</span>
                    </div>
                </div>
                <span class="result-badge">${isNovel ? 'Manuscript' : 'Lore Codex'}</span>
            `;

            div.addEventListener('mouseenter', () => {
                const items = container.querySelectorAll('.search-result-item');
                if (focusedResultIndex >= 0 && focusedResultIndex < items.length) {
                    items[focusedResultIndex].classList.remove('focused');
                }
                focusedResultIndex = idx;
                div.classList.add('focused');
            });

            div.addEventListener('click', () => {
                navigateToDocument(item.path);
                hideSearchPalette();
            });

            container.appendChild(div);
        });
    }

    function navigateSearchResults(direction) {
        const container = document.getElementById('search-palette-results');
        if (!container) return;
        const items = container.querySelectorAll('.search-result-item');
        if (items.length === 0) return;

        if (focusedResultIndex >= 0 && focusedResultIndex < items.length) {
            items[focusedResultIndex].classList.remove('focused');
        }

        focusedResultIndex += direction;
        if (focusedResultIndex >= items.length) {
            focusedResultIndex = 0;
        } else if (focusedResultIndex < 0) {
            focusedResultIndex = items.length - 1;
        }

        const newFocusedItem = items[focusedResultIndex];
        newFocusedItem.classList.add('focused');
        newFocusedItem.scrollIntoView({ block: 'nearest' });
    }

    function openFocusedSearchResult() {
        const container = document.getElementById('search-palette-results');
        if (!container) return;
        const activeItem = container.querySelector('.search-result-item.focused');
        if (activeItem) {
            const path = activeItem.getAttribute('data-path');
            if (path) {
                navigateToDocument(path);
                hideSearchPalette();
            }
        }
    }

    function setupSearchPaletteEvents() {
        const searchBtn = document.getElementById('search-palette-btn');
        const zenSearchBtn = document.getElementById('zen-search-btn');
        const closeBtn = document.getElementById('search-palette-close-btn');
        const backdrop = document.querySelector('#search-palette-modal .modal-backdrop');
        const input = document.getElementById('search-palette-input');

        if (searchBtn) {
            searchBtn.addEventListener('click', () => {
                showSearchPalette();
            });
        }
        if (zenSearchBtn) {
            zenSearchBtn.addEventListener('click', () => {
                showSearchPalette();
            });
        }
        if (closeBtn) {
            closeBtn.addEventListener('click', hideSearchPalette);
        }
        if (backdrop) {
            backdrop.addEventListener('click', hideSearchPalette);
        }
        if (input) {
            input.addEventListener('input', () => {
                updateSearchPaletteResults();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowDown') {
                    navigateSearchResults(1);
                    e.preventDefault();
                } else if (e.key === 'ArrowUp') {
                    navigateSearchResults(-1);
                    e.preventDefault();
                } else if (e.key === 'Enter') {
                    openFocusedSearchResult();
                    e.preventDefault();
                }
            });
        }
    }

    // 15. Run on Startup
    initTabs();
    initDrawer();
    applySettings();
    setupDossierLinks();
    setupResumeToastEvents();
    setupUnlockToastEvents();
    setupZenModeEvents();
    setupKeyboardShortcuts();
    setupShortcutsModalEvents();
    setupSearchPaletteEvents();
    updateScrollProgress();
    loadTableOfContents();

})();
