// ============================================================
// DESIGNREGLER — ikke endre uten å forstå konsekvensene:
//
// GRØNN BAR = kun must_view (Vis-krav) — lærestoff uten dato.
//             Filtrer ALLTID på: completion_requirement.type === 'must_view'
//             Aldri alle completion_requirement — da trekkes innleveringer inn.
//
// PRIKKER    = must_submit (innleveringer med dato) — vises under streken.
//             Bruker missing-flagg og due_at fra Canvas API.
//
// FREMTIDSPRIKKER = futureCount minus allerede leverte — aldri isStarted-sjekk.
//
// Disse reglene ble brutt 20.04.2026 og kostet en økt å rette opp.
// ============================================================

(function () {
  'use strict';

  const DEFAULTS = {
    visible: true,
    loginGreen: 3,
    loginYellow: 7,
    submissionGreen: 7,
    submissionYellow: 14,
    lessonThreshold: 50,
    rowHighlight: false,
    gradingTypes: { oppgaver: true, nqAuto: false, nqTeacher: false },
    copyLinkTypes: { oppgaver: true, nqAuto: true, nqTeacher: true },
    showFundingBadge: false,
    showVideoCount: false, // 🎬 antall videotilbakemeldinger fra lærer
    videoMinst: {}         // kurs-id -> lærerens eget minstetall (ingen elevdata)
  };

  let cfg = { ...DEFAULTS };

  // Oversetter gammelt enum-valg (both/auto/teacher) til de nye avhukingsboksene, så ingen mister
  // innstillingen sin ved oppgradering fra segmentknapp til bokser.
  function modusTilBokser(modus, fallback) {
    if (modus === 'both')    return { oppgaver: true,  nqAuto: true,  nqTeacher: true  };
    if (modus === 'auto')    return { oppgaver: false, nqAuto: true,  nqTeacher: true  };
    if (modus === 'teacher') return { oppgaver: true,  nqAuto: false, nqTeacher: false };
    return fallback;
  }

  let studentData = {};
  let overlayEl = null;
  let tooltipEl = null;
  let tooltipFontSize = null;
  // Den innloggede brukerens navn til purre-signaturen. Hentes fra API-et, IKKE
  // fra ENV: content.js kjører i isolert verden og ser ikke sidas window.ENV.
  let innloggetNavn = '';
  let lastTipEvent = null;
  let attachedViewport = null;
  let headerAttachedParent = null;
  let isUpdating = false;
  let sortActive  = false;
  let wasLoading  = false; // salutt-trigger: true medan loading pågår
  let cellCache      = new Map(); // sid -> cak-cell element
  let headerCellEl   = null;
  let countdownBarEl      = null;
  let countdownIntervalId = null;
  let loadingBarEl        = null;
  let isLoading      = false;
  let moduleCompletionCache = {}; // sid -> [{id, name, total, completed}] | false
  let freshModuleSids       = new Set(); // sids som er henta fersk frå API denne sesjonen
  let moduleDeadlineMap     = {}; // modId -> latest due_at Date | null
  let currentHoverSid = null;
  let studentNames = {}; // sid -> name
  let moduleMapGlobal = {}; // modId -> [assignments] (modul-nivå for kopieringslenker)
  // Bare de 15 FØRSTE modulene er leksjoner (L1–15 høst, 16–30 vår). Det lærerne legger NEDERST
  // (kladd/test/duplikat – ofte upublisert, og med oppgave-elementer DELT fra en ekte leksjon, så
  // Canvas teller samme oppgave i to moduler) skal ikke telles i mynt/fremdrift/kopieringslenker/batteri.
  const LEKSJON_MODUL_GRENSE = 15;
  // Oppgave-id -> «Type:content_id» for modulelementet den ligger i (20.10.2026). Kobler en oppgave
  // til elevens egne, synlige modulelementer (modules?student_id=…), slik at prikkene viser det
  // eleven faktisk er tildelt – også når difftag har gjort tag-tildelingen om til navnelister.
  let itemKeyByAssignment = {};
  // SPOR-RADEN i hovervinduet (20.10.2026): elevens differensieringstagger per område, i samme
  // ikonspråk som titlene – «Spor: 🔷👀 · 🟦📝 · 🟦📚 · 🔷💬». Hentes én gang per kurs (to kall),
  // tomt i kurs uten tagger eller ved feil. Lever bare i minnet, som resten av elevdataene.
  let sporOmrader = [];  // [{ id, ikon }] – områdene (gruppekategoriene) i opprettelsesrekkefølge
  // VIDEOTILBAKEMELDINGER (25.12.2026): sid -> { antall, siste }. null = ikke hentet ennå.
  // Bare i minnet. Teksten i kommentarene leses ikke, bare om de har video og hvem som laget dem.
  let videoPerElev = null;
  let videoFeil = false; // siste henting var ufullstendig – da skal et for lavt tall aldri vises
  let sporPerElev = {};  // sid -> { kategoriId: [tag-ikon, …] }
  let moduleNameMapGlobal = {}; // modId -> name

  // ─── Differensieringstag → geometrisk form (difftag-kurs) ───────────────────
  // Difftag stempler spor-ikonet først i oppgavetittelen og lagrer det i Canvas
  // («🔷👀 L 17 – …»). Formen leses rett fra tittelen – ingen ekstra API-kall og
  // ingen kobling til difftags interne datamodell. Vanlige kurs har ingen spor-
  // ikoner, så alt blir sirkler (uendret oppførsel).
  // VIKTIG: match kun spor-ikonene (hviteliste). Lærerens egne ikoner på felles
  // innhold (📖 o.l.) skal IKKE tolkes som spor. Difftag garanterer at spor+område
  // står først i tittelen; byggemerkene 🛠️/🚩 kommer etter.
  const SPOR_FORM = { '🔷': 'diamant', '🟦': 'firkant' };
  function sporForm(name) {
    const m = (name || '').match(/^\s*(🔷|🟦)/u);
    return m ? SPOR_FORM[m[1]] : 'sirkel';
  }

  const COPY_SVG  = '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="0.5" width="8.5" height="8.5" rx="1.3"/><rect x="0.5" y="4" width="8.5" height="8.5" rx="1.3" fill="white" stroke="currentColor"/></svg>';
  const CHECK_SVG = '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="#3b6d11" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5,7 5,10.5 11.5,2.5"/></svg>';
  const SAVE_SVG  = '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><line x1="6.5" y1="1.5" x2="6.5" y2="8.5"/><polyline points="4,6.5 6.5,9 9,6.5"/><line x1="2" y1="11.5" x2="11" y2="11.5"/></svg>';

  // Videotallene og 🎬 i tittelfeltet får SAMME faste avstand fra venstre kant (24 px brede), så de
  // alltid står midt over hverandre. I flyten ville gullmynten (24 px) dyttet tallet, den lyse (22 px) ikke.
  const VIDEO_PLASS = 38;
  function videoVenstre() { return (getColW() - 41) + 'px'; }
  function getColW() { return 130 + (cfg.showFundingBadge ? 25 : 0) + (cfg.showVideoCount ? VIDEO_PLASS : 0); }

  chrome.storage.sync.get({ ...DEFAULTS, gradingTypes: null, copyLinkTypes: null, gradingMode: null, copyLinkMode: null }, (saved) => {
    cfg = { ...DEFAULTS, ...saved };
    // Migrering: bruk lagrede bokser hvis de finnes, ellers oversett gammel enum (bevarer oppførsel),
    // ellers standard. (gradingTypes/copyLinkTypes hentes med null-default, så vi ser om de FAKTISK
    // er lagret og ikke bare arver standardobjektet.)
    cfg.gradingTypes  = saved.gradingTypes  || modusTilBokser(saved.gradingMode,  DEFAULTS.gradingTypes);
    cfg.copyLinkTypes = saved.copyLinkTypes || modusTilBokser(saved.copyLinkMode, DEFAULTS.copyLinkTypes);
    delete cfg.gradingMode; delete cfg.copyLinkMode;
    if (/\/gradebook/.test(location.pathname)) {
      waitForGradebook();
    } else {
      // Ikkje-gradebook-side — varm cachen berre om lærar har lærarrolle i kurset
      const cId = location.pathname.match(/\/courses\/(\d+)/)?.[1];
      if (cId) {
        fetch(`/api/v1/courses/${cId}?include[]=enrollments`)
          .then(r => r.ok ? r.json() : null)
          .then(course => {
            const isTeacher = course?.enrollments?.some(
              e => ['teacher', 'ta', 'designer'].includes(e.type)
            );
            if (isTeacher) fetchData(false).catch(() => {});
          })
          .catch(() => {});
      }
    }
  });

  // Hent seksjoner direkte fra Canvas API og cache i chrome.storage.local.
  (function cacheSections() {
    const courseMatch = location.pathname.match(/\/courses\/(\d+)/);
    if (!courseMatch) return;
    const cId = courseMatch[1];
    fetch(`/api/v1/courses/${cId}/sections?per_page=100`)
      .then(r => r.ok ? r.json() : [])
      .then(sections => {
        if (!Array.isArray(sections) || !sections.length) return;
        chrome.storage.local.set({
          [`cak_sections_${cId}`]: sections.map(s => ({ id: String(s.id), name: s.name }))
        });
      })
      .catch(() => {});
  })();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return; // berre brukarinnstillingar, ikkje lokal cache
    for (const key in changes) cfg[key] = changes[key].newValue;
    if (changes.showVideoCount && !cfg.showVideoCount) { videoPerElev = null; videoFeil = false; }
    invalidateCache();
    updateOverlay();
    // Slått på nå: hent med en gang i stedet for å vente på 5-minuttersoppdateringen.
    if (changes.showVideoCount && cfg.showVideoCount && /\/gradebook/.test(location.pathname)) {
      fetchData(true).then(() => { invalidateCache(); updateOverlay(); }).catch(() => {});
    }
  });

  // ─── Vent på gradebook ────────────────────────────────────────────────────
  function waitForGradebook() {
    const check = () => {
      const canvas = findFrozenCanvas();
      if (canvas && canvas.querySelectorAll('.slick-row').length > 0) {
        setTimeout(init, 800);
      } else {
        setTimeout(check, 600);
      }
    };
    check();
  }

  async function init() {
    injectStyles();
    createTooltip();
    createOverlay();
    await fetchData();
    await loadModuleCache();
    invalidateCache();
    updateOverlay();
    observeChanges();
    // Canvas fortsetter å justere grid etter init — forsinkede re-renders fanger dette
    setTimeout(updateOverlay, 1500);
    setTimeout(updateOverlay, 4000);
    // Last modulvisningsdata i bakgrunnen — fyller visningsbar etter hvert
    backgroundLoadModuleCompletion();
    // Bakgrunnsoppdatering: hent alltid ferske aktivitetsdata kort tid etter
    // den raske cache-visinga — sikrar at sirkel og firkant viser korrekt tilstand
    // utan å vente opp til 5 minutt på SOFT_REFRESH
    setTimeout(async () => {
      try {
        await fetchData(true);
        await loadModuleCache();
        invalidateCache();
        updateOverlay();
      } catch (_) {}
    }, 3000);
  }

  // ─── «Fullførte leksjoner»-mynt ─────────────────────────────────────────────
  function fundingBadgeActive() {
    // «Fullførte leksjoner»-mynt: vises heile semesteret, uavhengig av kor mange
    // leksjonar kurset har publisert (ingen ≥12-moduler-gate lenger).
    return cfg.showFundingBadge;
  }

  function getFundingBadge(godkjent) {
    if (!fundingBadgeActive() || !godkjent) return null; // 0/undefined → inga mynt
    return { antall: godkjent, naadd: godkjent >= 12 }; // gullmynt frå 12, elles dempa lys brikke
  }

  // «Mynt» med talet fullførte leksjonar: lys nøytral brikke under 12, gullmynt
  // frå 12 (statsstøtte-terskel). Delt mellom aktivitetscella og hover-teksten
  // (same injiserte CSS gjeld begge stader).
  function fundingCoinHtml(badge) {
    // 12–15: gullmynt (cak-coin-naadd). Under 12: lys nøytral brikke.
    return `<span class="cak-coin ${badge.naadd ? 'cak-coin-naadd' : 'cak-coin-under'}">${badge.antall}</span>`;
  }

  // ─── 🎬 Videotilbakemeldinger ───────────────────────────────────────────────
  // Teller videoer spilt inn i kommentarfeltet (SpeedGrader) av andre enn elever.
  function tellVideoer(enrollments, submissions) {
    const elever = new Set(enrollments.map(e => String(e.user_id)));
    const ut = {};
    elever.forEach(sid => { ut[sid] = { antall: 0, siste: null }; });
    submissions.forEach(s => {
      const sid = String(s.user_id);
      if (!ut[sid]) return;
      (s.submission_comments || []).forEach(c => {
        const fra = String(c.author_id);
        if (fra === sid || elever.has(fra)) return; // elevens egne eller medelevers videoer
        if (!/^video/.test((c.media_comment && c.media_comment.media_type) || '')) return;
        ut[sid].antall++;
        const dato = c.created_at ? new Date(c.created_at) : null;
        if (dato && (!ut[sid].siste || dato > ut[sid].siste)) ut[sid].siste = dato;
      });
    });
    return ut;
  }

  function videoMinst() {
    const n = parseInt((cfg.videoMinst || {})[getCourseId()], 10);
    return n > 0 ? n : null;
  }

  // Merket i cellen. Plassen holdes av selv om tallet mangler, så cellene ikke hopper.
  function lagVideoMerke(sid) {
    const el = document.createElement('span');
    el.className = 'cak-video';
    const v = videoPerElev && videoPerElev[sid];
    if (!v) return el;
    const minst = videoMinst();
    const nadd = minst !== null && v.antall >= minst;
    if (nadd) el.classList.add('cak-video-nadd');
    el.textContent = String(v.antall); // bare tallet: ikonet står i tittelfeltet, dempet = grensen nådd
    return el;
  }

  // Bare til hovervinduet – aldri til PNG-kortet eller purretekstene (intern oversikt for lærer).
  function videoLinje(sid) {
    if (!cfg.showVideoCount) return '';
    const v = videoPerElev && videoPerElev[sid];
    if (!v) return videoFeil || (videoPerElev && !isLoading) ? '🎬 Videotilbakemeldinger er ikke hentet' : '🎬 Teller videotilbakemeldinger …';
    const minst = videoMinst();
    const dager = v.siste ? daysSince(v.siste) : null;
    const siste = dager === null ? '' : dager <= 0 ? ', siste i dag' : `, siste for ${dager} dag${dager === 1 ? '' : 'er'} siden`;
    return `🎬 ${v.antall} videotilbakemelding${v.antall === 1 ? '' : 'er'}${siste}${minst === null ? '' : ` · minst ${minst}`}`;
  }

  // ─── Les modulcache frå persistent lagring ───────────────────────────────
  async function loadModuleCache() {
    // Modulcache (cak_mod_) persisterast IKKJE lenger — leksjonsgjennomføring er
    // elevdata og skal berre leve i minnet (moduleCompletionCache).
    // backgroundLoadModuleCompletion fyller det frå Canvas ved kvar sidelasting.
    // Behalden som no-op slik at eksisterande kallsteder ikkje treng endring.
  }

  // ─── CSS ──────────────────────────────────────────────────────────────────
  function injectStyles() {
    const existing = document.getElementById('cak-styles');
    if (existing) existing.remove();
    const s = document.createElement('style');
    s.id = 'cak-styles';
    s.textContent = `
      #cak-overlay {
        position: absolute;
        z-index: 250;
        top: 0;
        pointer-events: none;
        overflow: visible;
        border: 1px solid #c0beb5;
        border-top: none;
        border-radius: 0 0 7px 7px;
        box-shadow: 0 3px 12px rgba(0,0,0,0.14), 0 1px 4px rgba(0,0,0,0.07);
      }
      .cak-col-header {
        position: absolute;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        background: #1a1f1a;
        border: 1px solid #1a1f1a;
        border-radius: 7px 7px 0 0;
        box-shadow: 0 -3px 8px rgba(0,0,0,0.18), 0 -1px 3px rgba(0,0,0,0.10);
        box-sizing: border-box;
        font-size: 11px;
        color: #fff;
        font-family: LatoWeb, Lato, sans-serif;
        font-weight: 600;
        letter-spacing: 0.03em;
        z-index: 251;
      }
      .cak-cell {
        position: absolute;
        left: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        border-bottom: 0.5px solid #eceae2;
        box-sizing: border-box;
        width: 100%;
        cursor: default;
        pointer-events: all;
        padding: 0 5px;
      }
      .cak-cell-icons {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        padding: 2px 4px;
        border-radius: 7px;
        background: rgba(255, 255, 255, 0.58);
        border: 0.5px solid rgba(211, 209, 199, 0.7);
      }
      .cak-col-header-loading {
        overflow: hidden;
      }
      .cak-col-header-loading::after {
        content: '';
        position: absolute;
        top: 0; left: -100%;
        width: 60%; height: 100%;
        background: linear-gradient(90deg, transparent, rgba(255,255,255,0.18), transparent);
        animation: cak-shimmer 1.6s ease-in-out infinite;
        pointer-events: none;
      }
      @keyframes cak-shimmer {
        0%   { left: -60%; }
        100% { left: 160%; }
      }
      .cak-col-header-done {
        overflow: hidden;
      }
      .cak-col-header-done::after {
        content: '';
        position: absolute;
        inset: 0;
        background: rgba(255,255,255,0.25);
        animation: cak-salute 0.75s ease-out forwards;
        pointer-events: none;
      }
      @keyframes cak-salute {
        0%   { opacity: 0; }
        25%  { opacity: 1; }
        100% { opacity: 0; }
      }
      .cak-countdown-bar {
        position: absolute;
        bottom: 0; left: 0;
        height: 2px;
        background: #e8a020;
        width: 100%;
        pointer-events: none;
      }
      .cak-cell:hover {
        background: rgba(59, 109, 17, 0.08) !important;
        box-shadow: inset 3px 0 0 #3b6d11;
      }
      .cak-ring {
        display: inline-block;
        width: 18px; height: 18px;
        border-radius: 50%;
        box-sizing: border-box;
        flex-shrink: 0;
      }
      /* Fylt sirkel = nylig aktiv (innlogging el. innlevering) → tom ring = lenge siden. Redundant koding: fyllgrad + kanttykkelse */
      .cak-ring-4 { background: #639922; border: 2px solid #3b6d11; }
      .cak-ring-3 { background: conic-gradient(#639922 0deg 270deg, #dddbd3 270deg 360deg); border: 1.5px solid #b4b2a9; }
      .cak-ring-2 { background: conic-gradient(#97c459 0deg 180deg, #dddbd3 180deg 360deg); border: 1px solid #b4b2a9; }
      .cak-ring-1 { background: #dddbd3; border: 0.75px solid #b4b2a9; }
      .cak-mark {
        display: inline-block;
        width: 14px;
        height: 14px;
        border-radius: 2px;
        box-sizing: border-box;
        flex-shrink: 0;
      }
      /* Fylt firkant = nylig levert → tom firkant = lenge siden / aldri */
      .cak-v    { background: #639922; border: 1.5px solid #3b6d11; }
      .cak-dash { background: linear-gradient(90deg, #888780 50%, #e8e6de 50%); border: 1px solid #b4b2a9; }
      .cak-x    { background: rgba(198, 40, 40, 0.10); border: 1.5px solid #a32d2d; }
      .cak-loading-bar {
        position: absolute;
        top: 0;
        left: 0;
        width: 3px;
        bottom: 0;
        z-index: 10;
        overflow: hidden;
        border-radius: 1px;
      }
      .cak-loading-bar::after {
        content: '';
        position: absolute;
        top: -40%;
        left: 0;
        width: 100%;
        height: 40%;
        background: linear-gradient(180deg, transparent, #3b6d11, #639922, transparent);
        animation: cak-sweep 1.4s ease-in-out infinite;
      }
      @keyframes cak-sweep {
        0%   { top: -40%; }
        100% { top: 100%; }
      }
      #cak-tooltip {
        position: fixed;
        background: #fff;
        border: 1px solid #c8c5bc;
        border-radius: 6px;
        padding: 6px 11px 10px;
        font-size: 11px;
        color: #2d3b45;
        font-family: LatoWeb, Lato, sans-serif;
        white-space: nowrap;
        z-index: 9999;
        pointer-events: none;
        display: none;
        box-shadow: 0 2px 8px rgba(0,0,0,0.13);
        line-height: 1.8;
        min-width: 180px;
      }
      .cak-copy-btn, .cak-save-btn {
        position: absolute;
        right: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 15px;
        height: 15px;
        border-radius: 3px;
        color: #c0beb5;
        cursor: pointer;
        opacity: 0;
        transition: opacity .15s, color .15s, background .15s;
        pointer-events: all;
      }
      .cak-copy-btn { top: 3px; }
      .cak-save-btn { bottom: 3px; }
      .cak-cell:hover .cak-copy-btn,
      .cak-cell:hover .cak-save-btn { opacity: 1; }
      .cak-copy-btn:hover { color: #5f5e5a !important; background: rgba(0,0,0,0.06); }
      .cak-save-btn:hover  { color: #3b6d11  !important; background: rgba(0,0,0,0.06); }
      .cak-copy-btn.cak-copied { color: #3b6d11 !important; opacity: 1; }
      .cak-coin {
        flex-shrink: 0; box-sizing: border-box;
        width: 22px; height: 22px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        color: #fff; font-weight: 800; font-size: 11px; line-height: 1;
        position: relative; pointer-events: none;
      }
      /* 12–15: mynten BLIR en gullmynt = «penger i kassen» (skolen kan søke
         statsstøtte for elever med ≥12 leverte leksjoner). Flatt, preget gull
         med mørkt bronse-tall – roligere enn grønt-på-grønt når mange kvalifiserer. */
      .cak-coin-naadd {
        width: 24px; height: 24px;
        background: linear-gradient(#f0cd73, #d4a62a);
        color: #5a4410;
        box-shadow: inset 0 1px 1px rgba(255,255,255,.55), 0 0 0 1px #b4871a, 0 1px 2px rgba(0,0,0,.2);
      }
      .cak-coin-under {
        background: radial-gradient(circle at 35% 30%, #f5f3ec, #d3d1c7);
        color: #2c2c2a; /* mørkt tall for god kontrast på lys mynt */
        box-shadow: 0 1px 2px rgba(0,0,0,.18), inset 0 1px 1px rgba(255,255,255,.6);
      }
      .cak-video {
        position: absolute; top: 50%; width: 24px; height: 16px; margin-top: -8px;
        text-align: center; white-space: nowrap; font-size: 12px; line-height: 16px;
        font-weight: 700; color: #2c2c2a; pointer-events: none;
      }
      /* Kolonneoverskriften: 🎬 i en lys mynt (samme som .cak-coin-under), midt over tallene. */
      .cak-video-tittel {
        position: absolute; top: 50%; width: 24px; height: 24px; margin-top: -13px;
        display: flex; align-items: center; justify-content: center; border-radius: 50%;
        background: radial-gradient(circle at 35% 30%, #ffffff, #e4e1d8);
        box-shadow: 0 1px 2px rgba(0,0,0,.35), inset 0 1px 1px rgba(255,255,255,.7);
        font-size: 13px; line-height: 1; letter-spacing: 0;
      }
      .cak-video-nadd { opacity: 0.5; font-weight: 400; }
      .cak-view-bar-wrap {
        position: absolute;
        bottom: 0;
        left: 0;
        width: 100%;
        height: 2px;
        overflow: hidden;
      }
      .cak-view-bar-fill {
        height: 100%;
        background: linear-gradient(90deg, #b8d98a, #639922);
        border-radius: 0 1px 1px 0;
        transition: width 0.5s ease;
        width: 0;
      }
      .cak-view-bar-loading .cak-view-bar-fill {
        width: 100%;
        background: #d3d1c7;
        animation: cak-pulse-bar 1.8s ease-in-out infinite;
      }
      @keyframes cak-pulse-bar {
        0%, 100% { opacity: 0.4; }
        50% { opacity: 0.9; }
      }
    `;
    document.head.appendChild(s);
  }

  // ─── Tooltip ──────────────────────────────────────────────────────────────
  function createTooltip() {
    const existing = document.getElementById('cak-tooltip');
    if (existing) existing.remove(); // fjern fra forrige IIFE-kjøring
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'cak-tooltip';
    document.body.appendChild(tooltipEl);
  }
  function showTip(e, html, fontSize) {
    tooltipEl.innerHTML = html;
    if (fontSize) tooltipEl.style.fontSize = fontSize;
    tooltipEl.style.display = 'block';
    lastTipEvent = e;
    moveTip(e);
  }
  function moveTip(e) {
    const tipH  = tooltipEl.offsetHeight;
    const tipW  = tooltipEl.offsetWidth;
    const above = e.clientY - tipH - 8;
    let top     = above >= 0 ? above : e.clientY + 20;
    // Klem innenfor viewporten. Et høyt kort nær skjermbunnen fikk «above < 0»,
    // falt til «under markøren» og gikk da under skjermkanten (elev 3-feilen).
    // position: fixed → clientY/clientX er viewport-koordinater, så dette holder.
    const maxTop = window.innerHeight - tipH - 8;
    if (top > maxTop) top = maxTop;
    if (top < 8) top = 8;
    let left = (e.clientX + 14 + tipW > window.innerWidth)
      ? e.clientX - tipW - 14
      : e.clientX + 14;
    if (left < 4) left = 4;
    tooltipEl.style.left = left + 'px';
    tooltipEl.style.top  = top  + 'px';
  }
  function hideTip() { tooltipEl.style.display = 'none'; }

  // ─── Overlay ──────────────────────────────────────────────────────────────
  function createOverlay() {
    const existing = document.getElementById('cak-overlay');
    if (existing) { existing.remove(); overlayEl = null; attachedViewport = null; }
    if (headerCellEl) { headerCellEl.remove(); headerCellEl = null; headerAttachedParent = null; }
    overlayEl = document.createElement('div');
    overlayEl.id = 'cak-overlay';
    document.body.appendChild(overlayEl);
  }

  function attachOverlayToViewport(frozenCanvas) {
    const viewport = frozenCanvas.parentElement;
    if (!viewport || viewport === attachedViewport) return;
    if (getComputedStyle(viewport).position === 'static') {
      viewport.style.position = 'relative';
    }
    viewport.appendChild(overlayEl);
    attachedViewport = viewport;
  }

  // ─── Hent data fra Canvas API (med lokal cache) ───────────────────────────
  // Henter den innloggede lærerens navn til purre-signaturen. Content.js er i
  // isolert verden og kan ikke lese ENV.current_user, men kan kalle API-et med
  // cookien. Navn er valgfritt – feiler det, droppes signaturlinja stille.
  async function hentInnloggetNavn() {
    if (innloggetNavn) return;
    try {
      const resp = await fetch('/api/v1/users/self', { credentials: 'include' });
      if (resp.ok) {
        const u = await resp.json();
        innloggetNavn = u.short_name || u.name || '';
      }
    } catch (_) { /* stille */ }
  }

  async function fetchData(forceRefresh = false) {
    const courseId = getCourseId();
    if (!courseId) return;
    hentInnloggetNavn(); // fire-and-forget – klart i god tid før noen kopierer

    // Les valgt seksjon fra lagrede innstillinger
    const sectionId = await new Promise(res =>
      chrome.storage.sync.get('selectedSection', r => res(r.selectedSection || null))
    );

    // ─── Elevdata berre i minnet (ingen disk-cache) ───────────────────────────
    // studentData er personopplysningar og skal ALDRI persisterast til disk.
    // Difor inga cache-lesing/tidlegare-retur her: fetchData skrapar alltid ferskt
    // frå Canvas inn i minnet. moduleCompletionCache fyllast av
    // backgroundLoadModuleCompletion. `forceRefresh` har inga praktisk tyding lenger
    // (parameteren fanst for å hoppe over disk-cachen) — behalden for kallstedene.

    // Velg API-base avhengig av seksjon
    const enrollBase = sectionId
      ? `/api/v1/sections/${sectionId}/enrollments`
      : `/api/v1/courses/${courseId}/enrollments`;
    const subBase = sectionId
      ? `/api/v1/sections/${sectionId}/students/submissions`
      : `/api/v1/courses/${courseId}/students/submissions`;

    const medVideo = !!cfg.showVideoCount && /\/gradebook/.test(location.pathname);
    try {
      isLoading = true;
      wasLoading = true;

      // Fase 1: rask data — vis ringer med en gang
      const [enrollments, assignments, modules] = await Promise.all([
        paginate(`${enrollBase}?type[]=StudentEnrollment&include[]=last_activity_at&per_page=100`),
        paginate(`/api/v1/courses/${courseId}/assignments?per_page=100`),
        paginate(`/api/v1/courses/${courseId}/modules?include[]=items&include[]=content_details&per_page=100`)
      ]);

      enrollments.forEach((e) => {
        const sid = String(e.user_id);
        if (!studentData[sid]) studentData[sid] = {};
        studentData[sid].lastActivity = e.last_activity_at
          ? new Date(e.last_activity_at) : null;
      });
      hentSpor(courseId); // i bakgrunnen – hovervinduet viser raden når den er klar
      invalidateCache();
      updateOverlay(); // Vis ringer umiddelbart — indikator vises i hodet

      // Fase 2: innleveringer (tung) — fullfør datagrunnlaget
      // Kommentarene følger med i samme svar når læreren vil se videotallet – ingen ekstra kall.
      const submissions = await paginate(`${subBase}?student_ids[]=all&per_page=100${medVideo ? '&include[]=submission_comments' : ''}`);
      if (medVideo && cfg.showVideoCount) {
        videoFeil = !!(submissions.ufullstendig || enrollments.ufullstendig);
        if (!videoFeil) videoPerElev = tellVideoer(enrollments, submissions); // ellers står forrige tall
      }

      processStudentData(enrollments, submissions, assignments, modules);
      isLoading = false;
      invalidateCache();
      updateOverlay();

      // Elevdata persisterast IKKJE — studentData lever berre i minnet og vert
      // bygd på nytt frå Canvas ved kvar sidelasting.
      updateCacheStatus(new Date());

    } catch (err) {
      isLoading = false;
      if (medVideo) videoFeil = true;
      console.warn('[Canvas Aktivitetskolonne] Feil ved henting av data:', err);
    }
  }

  // Ledende ikon i et navn («👀 Lesing» → 👀, «🔷 Lesing» → 🔷); ellers navnet selv.
  function ledendeIkon(navn) {
    const m = (navn || '').match(/^\s*(\p{Extended_Pictographic}\uFE0F?)/u);
    return m ? m[1] : (navn || '').trim();
  }

  // Henter områdene og taggene med medlemmer (samme kilde som difftag-panelet). Feiler stille.
  async function hentSpor(courseId) {
    try {
      const [kategorier, grupper] = await Promise.all([
        paginate(`/api/v1/courses/${courseId}/group_categories?collaboration_state=non_collaborative&per_page=100`),
        paginate(`/api/v1/courses/${courseId}/groups?collaboration_state=non_collaborative&include[]=users&per_page=100`)
      ]);
      const omrader = (kategorier || []).filter(k => k && k.id)
        .sort((a, b) => a.id - b.id)
        .map(k => ({ id: String(k.id), ikon: ledendeIkon(k.name) }));
      const perElev = {};
      (grupper || []).forEach(g => {
        const kat = String(g.group_category_id);
        (g.users || []).forEach(u => {
          const sid = String(u.id);
          ((perElev[sid] = perElev[sid] || {})[kat] = perElev[sid][kat] || []).push(ledendeIkon(g.name));
        });
      });
      sporOmrader = omrader;
      sporPerElev = perElev;
    } catch (_) {
      sporOmrader = [];
      sporPerElev = {};
    }
  }

  // «Spor: 🔷👀 · 🟦📝 …» for én elev; '' når kurset ikke har tagger. Mangler eleven tag i et
  // område, vises «–»; har han to (Canvas' eget tag-panel), vises begge.
  // Rekkefølge spor-ikon FØR område-ikon – samme som i modulelementenes titler («🔷👀»).
  function sporLinje(sid) {
    if (!sporOmrader.length) return '';
    const mine = sporPerElev[String(sid)] || {};
    return 'Spor: ' + sporOmrader.map(o => `${(mine[o.id] || []).join('') || '–'}${o.ikon}`).join(' · ');
  }

  function processStudentData(enrollments, submissions, assignments, modules) {
    // Oppslag-kart: assignment-ID og discussion-ID → assignment
    const assignmentById = {};
    const discussionIdToAssignment = {};
    // FRIST BARE PÅ TILDELINGEN (20.10.2026): fjerner læreren «Alle» i «Tildel til» og beholder
    // en tag (eller navneliste) med frist, blir oppgavens egen due_at tom – fristen ligger bare på
    // tildelingen. Canvas kopierer den til hver tildelt elevs innleveringsoppføring
    // (cached_due_date). Oppgaver uten egen frist får den seneste elevfristen som reserve for
    // alt som gjelder hele leksjonen; per elev brukes elevens egen frist (fristFor nedenfor).
    const senesteElevfrist = {};
    submissions.forEach(s => {
      if (!s.cached_due_date) return;
      const aid = String(s.assignment_id);
      if (!senesteElevfrist[aid] || new Date(s.cached_due_date) > new Date(senesteElevfrist[aid])) {
        senesteElevfrist[aid] = s.cached_due_date;
      }
    });
    assignments.forEach(a => {
      if (!a.due_at && senesteElevfrist[String(a.id)]) a.due_at = senesteElevfrist[String(a.id)];
    });
    assignments.forEach(a => {
      assignmentById[String(a.id)] = a;
      if (a.discussion_topic) {
        discussionIdToAssignment[String(a.discussion_topic.id)] = a;
      }
    });

    // Hent elevnavn fra enrollment-data (Canvas inkluderer user-objekt som standard)
    enrollments.forEach((e) => {
      const sid = String(e.user_id);
      if (e.user && e.user.name && !studentNames[sid]) {
        studentNames[sid] = e.user.name;
      }
    });

    // Bygg moduleMap: modId → [assignment, ...] — inkluderer oppgaver, NQ og diskusjoner
    moduleMapGlobal = {};
    moduleNameMapGlobal = {};
    itemKeyByAssignment = {};
    const moduleAssignmentIds = new Set();
    modules.slice(0, LEKSJON_MODUL_GRENSE).forEach(mod => {
      moduleNameMapGlobal[String(mod.id)] = mod.name;
      const modAssignments = [];
      (mod.items || []).forEach(item => {
        let asgn = null;
        if (item.type === 'Assignment' || item.type === 'Quiz') {
          asgn = assignmentById[String(item.content_id)];
        } else if (item.type === 'Discussion') {
          asgn = discussionIdToAssignment[String(item.content_id)];
        } else if (item.type === 'ExternalTool' && item.content_id) {
          // New Quizzes og andre LTI-er: hent frist fra content_details direkte på item.
          // Faller tilbake på assignment hvis Canvas har laget en for dette content_id.
          const dueAt = (item.content_details && item.content_details.due_at)
                     || (assignmentById[String(item.content_id)] && assignmentById[String(item.content_id)].due_at);
          if (dueAt) {
            asgn = assignmentById[String(item.content_id)] || {
              id:                  item.content_id,
              name:                item.title || 'Ekstern oppgave',
              due_at:              dueAt,
              omit_from_final_grade: false,
              grading_type:        'points',
              submission_types:    ['external_tool']
            };
          }
        }
        if (asgn && asgn.published !== false) {
          moduleAssignmentIds.add(String(asgn.id));
          itemKeyByAssignment[String(asgn.id)] = item.type + ':' + item.content_id;
          modAssignments.push(asgn);
        }
      });
      if (modAssignments.length > 0) {
        moduleMapGlobal[String(mod.id)] = modAssignments;
      }
    });

    const hasAnyDeadlines = [...moduleAssignmentIds].some(id => assignmentById[id]?.due_at);

    // Bygg modId -> leksjonens frist, for «Nå»-linja og stiplet visning av fremtidige leksjoner.
    // MEDIAN, ikke max (25.11.2026): enkeltelementer med avvikende frist (f.eks. en semester-survey
    // «Felles tilbakemelding …» parkert i en leksjonsmodul) skal ikke kapre hele leksjonens frist og
    // dytte «Nå»-linja/framtidsvisningen feil. Median er robust mot én uteligger i begge retninger;
    // for en normal leksjon (frister ~ett minutt fra hverandre) er median ≈ max, så ingen endring.
    moduleDeadlineMap = {};
    Object.entries(moduleMapGlobal).forEach(([modId, assignments]) => {
      const ms = assignments.map(a => a.due_at ? new Date(a.due_at).getTime() : null)
        .filter(Boolean).sort((a, b) => a - b);
      moduleDeadlineMap[modId] = ms.length > 0 ? new Date(ms[Math.floor((ms.length - 1) / 2)]) : null;
    });

    enrollments.forEach((e) => {
      const sid = String(e.user_id);
      if (!studentData[sid]) studentData[sid] = {};
      studentData[sid].lastActivity = e.last_activity_at
        ? new Date(e.last_activity_at) : null;
    });

    const byStudent = {};
    submissions.forEach((s) => {
      const sid = String(s.user_id);
      if (!byStudent[sid]) byStudent[sid] = [];
      byStudent[sid].push(s);
    });

    // Bygg oppslagstabell: assignmentId → 'auto' | 'teacher'
    // pass_fail med grade='complete'/'pass' er alltid lærergradet — grader_id er upålitelig
    // (Canvas bruker grader_id=-15 når karakter settes via karakterboken i stedet for SpeedGrader)
    // Fallback: grader_id-fortegn, deretter external_tool-heuristikk
    // Bygg oppslagstabell: assignmentId → 'auto' | 'teacher'
    // pass_fail/complete_incomplete er alltid lærergradet — grader_id er upålitelig
    // (Canvas bruker grader_id=-15 ved karaktersetting via karakterboken)
    // NQ-settet bygges først, uavhengig av grader_id-logikken.
    // NQ identifiseres via external_tool_tag_attributes.url som inneholder 'quiz-lti'.
    // Klassisk quiz (online_quiz) brukes ikke på Globalskolen og ignoreres.
    const nqIds = new Set();
    Object.values(assignmentById).forEach(a => {
      if ((a.submission_types || []).includes('external_tool') &&
          a.external_tool_tag_attributes?.url?.includes('quiz-lti')) {
        nqIds.add(String(a.id));
      }
    });

    const assignmentTypeMap = {};
    Object.values(assignmentById).forEach(a => {
      const aid = String(a.id);
      if (nqIds.has(aid)) {
        assignmentTypeMap[aid] = 'nq';
      } else if (a.grading_type === 'pass_fail' || a.grading_type === 'complete_incomplete') {
        assignmentTypeMap[aid] = 'teacher';
      }
    });
    submissions.forEach(s => {
      const aid = String(s.assignment_id);
      if (assignmentTypeMap[aid]) return; // NQ og pass_fail allerede satt
      if (s.grader_id == null) return;
      assignmentTypeMap[aid] = Number(s.grader_id) < 0 ? 'auto' : 'teacher';
    });

    // NQ-undertype for kopieringslenkene: 'auto' (selvrettende) vs 'teacher' (essay/lærersvar).
    // Spørsmålstypene ligger i New Quizzes/Learnosity (bak CORS) og kan ikke leses direkte. Men en
    // NQ med essayspørsmål gir innleveringer som venter manuell retting (pending_review) eller får
    // karakter av et menneske (grader_id > 0); rent selvrettende NQ auto-rettes (grader_id < 0,
    // aldri pending_review). Utledes derfor på tvers av elevenes innleveringer. NQ ingen har levert
    // → 'teacher' (konservativt – skjuler ikke noe; i praksis har alltid noen levert, siden
    // påminnelsen går til elever langt etter).
    const nqKindMap = {};
    const RETTE_FORSINKELSE_MS = 5 * 60 * 1000; // > ~5 min mellom levering og retting = menneske, ikke auto
    submissions.forEach(s => {
      const aid = String(s.assignment_id);
      if (!nqIds.has(aid) || nqKindMap[aid] === 'teacher') return;
      // «Lærersvar» (essay) hvis innleveringa venter manuell retting, ELLER er menneske-rettet.
      // Menneske-retting kjennes på: positiv grader_id (SpeedGrader), ELLER at karakteren kom et
      // stykke ETTER levering (auto-retting skjer momentant). Karakterbok-retting gir grader_id=-15
      // (negativt), så grader_id alene fanger den ikke – derfor tidsgapet. Verifisert i 601 (des. 2026):
      // essay-NQ rettet i karakterboken hadde grader_id=-15 og timer/dager mellom levering og retting.
      const gap = (s.graded_at && s.submitted_at) ? (new Date(s.graded_at) - new Date(s.submitted_at)) : 0;
      const trengerLaerer = s.workflow_state === 'pending_review'
        || Number(s.grader_id) > 0
        || gap > RETTE_FORSINKELSE_MS;
      nqKindMap[aid] = trengerLaerer ? 'teacher' : (nqKindMap[aid] || 'auto');
    });
    nqIds.forEach(aid => { if (!nqKindMap[aid]) nqKindMap[aid] = 'teacher'; });

    // Hvilke oppgavetyper teller som godkjenningsgrunnlag – samme inndeling som kopieringslenkene:
    // Oppgaver (ikke-NQ) · NQ-selvrettende · NQ-lærersvar. Erstatter gammel gradingMode-enum, og
    // bruker SAMME predikat for både nevner (pastDueDenom) og teller (fullfort), så de alltid er
    // konsistente (gammel kode gatet dem ulikt for «Unntatt NQ»).
    const gTypes = cfg.gradingTypes || { oppgaver: true, nqAuto: false, nqTeacher: false };
    const tellerSomGrunnlag = (aid) => {
      if (assignmentTypeMap[aid] === 'nq') {
        return nqKindMap[aid] === 'teacher' ? !!gTypes.nqTeacher : !!gTypes.nqAuto;
      }
      return !!gTypes.oppgaver; // ikke-NQ: innleveringer og diskusjoner
    };

    Object.entries(byStudent).forEach(([sid, subs]) => {
      if (!studentData[sid]) studentData[sid] = {};

      // Lagre Mangler-sett for bakgrunnsoppdatering av prikker
      studentData[sid].subMissingSet = new Set(
        subs.filter(s => s.missing === true).map(s => String(s.assignment_id))
      );
      // Lagre Fritatt-sett — hindrar dobbeltelling i recalcDotsFromModules
      // Canvas set completion_requirement.completed=true for fritatte innleveringar,
      // så utan dette settet ville recalcDotsFromModules telle dei som leverte.
      studentData[sid].subExcusedSet = new Set(
        subs.filter(s => s.workflow_state === 'excused' || s.excused === true)
            .map(s => String(s.assignment_id))
      );

      // Siste innlevering — graded_at og updated_at som fallback for pass_fail/NQ
      const submitted = subs.filter(s =>
        s.submitted_at || s.graded_at ||
        (s.updated_at && (s.grade === 'complete' || s.grade === 'pass' || s.workflow_state === 'graded'))
      );
      if (submitted.length) {
        const latest = submitted.reduce((a, b) => {
          const da = new Date(a.submitted_at || a.graded_at || a.updated_at);
          const db = new Date(b.submitted_at || b.graded_at || b.updated_at);
          return da > db ? a : b;
        });
        studentData[sid].lastSubmission = new Date(latest.submitted_at || latest.graded_at || latest.updated_at);
      }

      // SIST AKTIV (B): elevens egen innlevering (submitted_at) er udiskutabel aktivitet
      // og teller med i «Sist aktiv»-linja – IKKE graded_at/updated_at (det kan være
      // lærer-retting). Grunn: Canvas' last_activity_at bumpes ikke av alle ruter
      // (New Quiz-ramme, app, direktelenke fra innboks), så en elev kan levere uten at
      // kurs-aktivitetsklokka rører seg. Vi folder submitted_at inn så linja aldri er
      // eldre enn nyeste levering.
      const egneLeveringer = subs.filter(s => s.submitted_at);
      if (egneLeveringer.length) {
        const nyeste = egneLeveringer.reduce((a, b) =>
          new Date(a.submitted_at) > new Date(b.submitted_at) ? a : b);
        studentData[sid].lastStudentSubmit = new Date(nyeste.submitted_at);
      }

      // TILDELT ELEVEN (20.10.2026, difftag-kurs): en oppgave tildelt bare noen (tag eller
      // navneliste, only_visible_to_overrides) teller bare for elever Canvas har laget
      // innleveringsoppføring for – Canvas lager dem kun for tildelte elever. Før ble det andre
      // sporets oppgaver tegnet som prikker (og ville blitt «mangler» når fristen passerte).
      const harOppforing = new Set(subs.map(s => String(s.assignment_id)));
      const erTildelt = a => !a.only_visible_to_overrides || harOppforing.has(String(a.id));
      // Elevens egen frist (tag-/navnelistefrist via cached_due_date), ellers oppgavens.
      const fristById = {};
      subs.forEach(s => { if (s.cached_due_date) fristById[String(s.assignment_id)] = s.cached_due_date; });
      const fristFor = a => fristById[String(a.id)] || a.due_at;
      studentData[sid].fristById = fristById;

      // Gruppert per modul (leksjon) — én modul = én leksjon
      const lessons = {};
      let hoppetOver = 0;
      const skippedPerMod = {};
      const missingByMod = {};
      const missingFormsPerMod = {};  // modId -> [form,...] for mangel-prikker
      const excusedFormsPerMod = {};  // modId -> [form,...] for fritatt-prikker
      Object.entries(moduleMapGlobal).forEach(([modId, modAssignments]) => {
        modAssignments.forEach(asgn => {
          if (!fristFor(asgn)) return;
          if (!erTildelt(asgn)) return;
          if (!lessons[modId]) lessons[modId] = { total: 0, delivered: 0, missing: 0, ahead: 0, fullfort: 0, fullfortPastDue: 0, venter: 0, pastDue: 0, pastDueDenom: 0 };
          lessons[modId].total++;

          const sub = subs.find(s => String(s.assignment_id) === String(asgn.id));
          const now = Date.now();
          const due = new Date(fristFor(asgn));

          if (due <= now) {
            lessons[modId].pastDue++;
            if (tellerSomGrunnlag(String(asgn.id))) lessons[modId].pastDueDenom++;
          }

          // Mangler-sjekk: sub.missing overstyrer alltid — også ved levering.
          // Lærer som manuelt setter «Mangler» etter levering gir signal om at mer må gjøres.
          // Canvas endrer automatisk fra «Mangler» til «Sen» ved levering etter frist.
          const isExcused = sub?.workflow_state === 'excused' || sub?.excused === true;
          const hasActivity = sub && (
            sub.submitted_at ||
            sub.graded_at ||
            sub.workflow_state === 'submitted' ||
            sub.workflow_state === 'graded' ||
            sub.workflow_state === 'complete' ||
            (sub.grade && sub.grade !== null)
          );
          const isMissing = !isExcused && (
            (sub && sub.missing === true) ||
            (!sub && due <= now)           // defensiv fallback: ingen sub-objekt
          );

          const isDelivered = !isMissing && hasActivity;

          // Fritatt teljast alltid uavhengig av isDelivered — Canvas set ikkje nødvendigvis
          // hasActivity=true for fritatt utan innlevering (workflow_state='excused', ingen sub).
          if (isExcused) {
            lessons[modId].excused = (lessons[modId].excused || 0) + 1;
            (excusedFormsPerMod[modId] || (excusedFormsPerMod[modId] = [])).push(sporForm(asgn.name));
          } else if (isDelivered) {
            lessons[modId].delivered++;
            // Fullført-regel A (9.12.2026): LEVERT = fullført for alle oppgavetyper. Skolen har milde
            // «bestått»-krav — en levering er jevngod med godkjent, helt til læreren eventuelt setter
            // «Mangler» på nytt (da faller den ut av «levert» og dukker opp igjen som prikk under streken).
            // Vi er alt i isDelivered-grenen, så det holder å sjekke at typen teller (tellerSomGrunnlag).
            // Selvrettende/essay-skillet (nqKindMap) brukes fortsatt til kopieringslenker og venter-prikker,
            // men styrer IKKE lenger «fullført».
            const isFullfort = tellerSomGrunnlag(String(asgn.id));
            if (isFullfort) lessons[modId].fullfort++;
            if (isFullfort && due <= now) lessons[modId].fullfortPastDue++;
            // Venter vurdering: pending_review alltid; 'submitted' berre utan karakter
            // (NQ/quiz kan bli hengande i 'submitted' etter ferdig retting).
            if (sub.workflow_state === 'pending_review' || (sub.workflow_state === 'submitted' && !sub.grade && !sub.graded_at)) lessons[modId].venter++;
            if (due > now)  lessons[modId].ahead++;
          } else if (isMissing) {
            lessons[modId].missing++;
            hoppetOver++;
            skippedPerMod[modId] = (skippedPerMod[modId] || 0) + 1;
            (missingFormsPerMod[modId] || (missingFormsPerMod[modId] = [])).push(sporForm(asgn.name));
            // Spor hvilke spesifikke oppgaver som mangler (for kopieringslenker)
            if (!missingByMod[modId]) missingByMod[modId] = [];
            missingByMod[modId].push({
              id: String(asgn.id),
              name: asgn.name,
              dueAt: fristFor(asgn),
              isNQ: assignmentTypeMap[String(asgn.id)] === 'nq',
              nqKind: nqKindMap[String(asgn.id)] || null
            });
          }
        });
      });

      let netDelta     = 0;
      let hasAnyLesson = false;
      let godkjent     = 0;
      let venterVurdering = 0;
      let totalt       = 0;
      let leksjonerMedPassertFrist = 0;
      let godkjentAvPasserte = 0;
      const threshold  = (cfg.lessonThreshold || 50) / 100;

      Object.entries(lessons).forEach(([modId, l]) => {
        if (l.total === 0) return;
        const completionFullfort = l.pastDueDenom > 0 ? l.fullfortPastDue / l.pastDueDenom : 0;

        if (l.pastDueDenom > 0) {
          leksjonerMedPassertFrist++;
          if (completionFullfort >= threshold) godkjentAvPasserte++;
        }

        if (l.delivered === 0 && l.missing === 0) return;
        hasAnyLesson = true;
        totalt++;
        const aheadAndDelivered = l.pastDue === 0 && (l.ahead || 0) > 0;
        if (completionFullfort >= threshold || aheadAndDelivered) godkjent++;
        venterVurdering += l.venter || 0;
        if (l.pastDueDenom === 0 && l.ahead > 0) {
          netDelta += 1;                     // alt levert med fremtidig frist — i forkant
        } else if (completionFullfort >= threshold) {
          if (l.ahead > 0) netDelta += 1;   // passerte frister ok + noe ekstra i forkant
        } else {
          netDelta -= 1;                     // passerte frister ikke oppfylt — på etterskudd
        }
      });

      const leksjonerEtter = leksjonerMedPassertFrist > 0
        ? Math.max(0, leksjonerMedPassertFrist - godkjentAvPasserte)
        : null;

      // Per-modul leverte oppgaver (for batteriprikker). Inkluderer også frist-løse
      // (frivillige) oppgaver eleven har LEVERT — de skal gi innleverings-prikk, men
      // aldri mangel (håndteres av lessons-løkka, som hopper over frist-løse).
      // Frist-oppgaver må fortsatt telle i karakteren (ikke omit).
      const deliveredPerMod = {};
      const deliveredFormsPerMod = {};
      Object.entries(moduleMapGlobal).forEach(([modId, modAssigns]) => {
        const relevant = modAssigns.filter(a => erTildelt(a) && (fristFor(a) ? !a.omit_from_final_grade : true));
        let count = 0;
        const forms = [];
        relevant.forEach(a => {
          const sub = subs.find(s => String(s.assignment_id) === String(a.id));
          const hasActivity = sub && (
            sub.submitted_at || sub.graded_at ||
            sub.workflow_state === 'submitted' ||
            sub.workflow_state === 'graded' ||
            sub.workflow_state === 'complete' ||
            (sub.grade && sub.grade !== null)
          );
          const isForcedMiss = !!(sub && sub.missing === true);
          const isExcused    = !!(sub?.workflow_state === 'excused' || sub?.excused === true);
          if (hasActivity && !isForcedMiss && !isExcused) { count++; forms.push(sporForm(a.name)); }
        });
        if (count > 0) { deliveredPerMod[modId] = count; deliveredFormsPerMod[modId] = forms; }
      });

      // Aktive moduler (for snitt-visning) — beholder opprinnelig logikk
      const activeMods = [];
      Object.entries(lessons).forEach(([modId, l]) => {
        if (l.delivered > 0 || l.missing > 0) activeMods.push(modId);
      });
      // Framtidsprikker per elev (20.10.2026): tildelte, ikke leverte/fritatte oppgaver med
      // frist fram i tid – hver med formen fra sin egen tittel. Erstatter modulens felles liste.
      const levertEllerFritatt = new Set(subs.filter(s =>
        s.submitted_at || s.graded_at || s.workflow_state === 'submitted' ||
        s.workflow_state === 'pending_review' || s.workflow_state === 'graded' ||
        s.workflow_state === 'complete' || s.workflow_state === 'excused' || s.excused === true
      ).map(s => String(s.assignment_id)));
      const iFramtid = Date.now();
      const futureFormsPerMod = {};
      Object.entries(moduleMapGlobal).forEach(([modId, modAssigns]) => {
        const f = modAssigns.filter(a => fristFor(a) && !a.omit_from_final_grade && erTildelt(a) &&
          new Date(fristFor(a)) > iFramtid && !levertEllerFritatt.has(String(a.id))).map(a => sporForm(a.name));
        if (f.length) futureFormsPerMod[modId] = f;
      });
      studentData[sid].levertEllerFritatt = levertEllerFritatt;
      studentData[sid].futureForms     = futureFormsPerMod;
      studentData[sid].deliveredPerMod = deliveredPerMod;
      studentData[sid].deliveredForms  = deliveredFormsPerMod;
      studentData[sid].excusedForms    = excusedFormsPerMod;
      studentData[sid].activeMods      = activeMods;
      const venterPerMod  = {};
      const excusedPerMod = {};
      Object.entries(lessons).forEach(([modId, l]) => {
        if ((l.venter  || 0) > 0) venterPerMod[modId]  = l.venter;
        if ((l.excused || 0) > 0) excusedPerMod[modId] = l.excused;
      });
      // Frist-løse (frivillige) oppgaver eleven har LEVERT og som ventar vurdering:
      // tel som venter-prikk. Lessons-løkka hoppar over frist-løse, så dei manglar her.
      Object.entries(moduleMapGlobal).forEach(([modId, modAssigns]) => {
        modAssigns.forEach(a => {
          if (fristFor(a) || !erTildelt(a)) return; // kun frist-løse, tildelte oppgaver
          const sub = subs.find(s => String(s.assignment_id) === String(a.id));
          if (!sub) return;
          const venter = sub.workflow_state === 'pending_review' ||
                         (sub.workflow_state === 'submitted' && !sub.grade && !sub.graded_at);
          if (venter) venterPerMod[modId] = (venterPerMod[modId] || 0) + 1;
        });
      });
      studentData[sid].venterPerMod  = venterPerMod;
      studentData[sid].excusedPerMod = excusedPerMod;

      // «Venter vurdering» = summen av venter-prikkene i batteriet (venterPerMod), slik at
      // TEKSTEN alltid stemmer med GRAFIKKEN. Begge bruker same per-modul-telling over
      // elevens tildelte, due-daterte oppgaver (venter-logikken står i lessons-løkka over:
      // pending_review alltid, 'submitted' berre utan karakter). Rå subs-telling tok med
      // venter-innleveringar utan frist / utanfor modul som batteriet ikkje kan vise, og
      // gav då tekst > grafikk.
      const venterVurderingDirekt = Object.values(venterPerMod).reduce((a, b) => a + b, 0);

      if (hasAnyLesson) {
        studentData[sid].deadlineDelta   = netDelta;
        studentData[sid].deadlineCount   = totalt;
        studentData[sid].godkjent        = godkjent;
        studentData[sid].leksjonerEtter  = leksjonerEtter;
        studentData[sid].venterVurdering = venterVurderingDirekt;
        studentData[sid].hoppetOver      = hoppetOver;
        studentData[sid].skippedPerMod   = skippedPerMod;
        studentData[sid].missingForms    = missingFormsPerMod;
        studentData[sid].missingByMod    = missingByMod;
        studentData[sid].totalt          = totalt;
      } else if (hasAnyDeadlines) {
        studentData[sid].deadlineDelta = null;
        studentData[sid].hasDeadlines  = true;
      }
    });
  }

  async function paginate(url) {
    let results = [];
    let next = url;
    let ufullstendig = false; // en side feilet – kalleren kan sjekke results.ufullstendig
    while (next) {
      const resp = await fetch(next, { credentials: 'include' });
      if (!resp.ok) {
        if (resp.status === 403) {
          const err = new Error('403 Forbidden');
          err.status = 403;
          throw err;
        }
        ufullstendig = true;
        break;
      }
      results = results.concat(await resp.json());
      const link = resp.headers.get('Link') || '';
      const m = link.match(/<([^>]+)>;\s*rel="next"/);
      next = m ? m[1] : null;
    }
    if (ufullstendig) results.ufullstendig = true;
    return results;
  }

  // ─── Cache-invalidering ───────────────────────────────────────────────────
  function invalidateCache() {
    for (const cell of cellCache.values()) cell.remove();
    cellCache.clear();
    if (headerCellEl) { headerCellEl.remove(); headerCellEl = null; headerAttachedParent = null; }
  }

  // ─── Tegn overlay (smart diff — gjenbruker eksisterende celler) ───────────
  function startCountdown() {
    if (!countdownBarEl) return;
    if (countdownIntervalId) { clearInterval(countdownIntervalId); countdownIntervalId = null; }
    chrome.runtime.sendMessage({ type: 'GET_ALARM_TIME' }, response => {
      if (!response || !response.scheduledTime) return;
      const endTime       = response.scheduledTime;
      const totalDuration = 5 * 60 * 1000; // 5 min i ms
      function tick() {
        if (!countdownBarEl) { clearInterval(countdownIntervalId); countdownIntervalId = null; return; }
        const rem = Math.max(0, endTime - Date.now());
        countdownBarEl.style.width = (rem / totalDuration * 100) + '%';
        if (rem <= 0) { clearInterval(countdownIntervalId); countdownIntervalId = null; }
      }
      countdownBarEl.style.transition = 'none';
      tick();
      countdownIntervalId = setInterval(tick, 1000);
    });
  }

  function stopCountdown() {
    if (countdownIntervalId) { clearInterval(countdownIntervalId); countdownIntervalId = null; }
  }

  function updateOverlay() {
    if (!overlayEl || isUpdating) return;
    isUpdating = true;

    requestAnimationFrame(() => {
      try {
        if (!cfg.visible) {
          overlayEl.style.display = 'none';
          document.querySelectorAll('.slick-row').forEach(row => {
            const firstCell = row.querySelector('.slick-cell');
            if (firstCell) firstCell.style.backgroundColor = '';
          });
          return;
        }
        overlayEl.style.display = '';

        const frozenCanvas = findFrozenCanvas();
        if (!frozenCanvas) { setTimeout(updateOverlay, 800); return; }

        const rows = frozenCanvas.querySelectorAll('.slick-row');
        if (!rows.length) { setTimeout(updateOverlay, 500); return; }

        attachOverlayToViewport(frozenCanvas);

        const firstCell = rows[0].querySelector('.slick-cell');
        if (!firstCell) return;
        const colWidth  = firstCell.offsetWidth;
        const rowHeight = rows[0].offsetHeight || 35;

        if (!tooltipFontSize) {
          const sampleNameEl =
            rows[0].querySelector('a[href*="/users/"]') ||
            rows[0].querySelector('a[href*="/grades/"]') ||
            rows[0].querySelector('.slick-cell') ||
            null;
          const cs = sampleNameEl ? getComputedStyle(sampleNameEl) : null;
          tooltipFontSize = cs && cs.fontSize ? cs.fontSize : null;
        }

        // Høyde: finn laveste faktiske rad-posisjon
        let maxBottom = 0;
        rows.forEach(r => {
          const top = parseInt(r.style.top, 10) || 0;
          const h   = r.offsetHeight || rowHeight;
          if (top + h > maxBottom) maxBottom = top + h;
        });
        overlayEl.style.left   = (colWidth - getColW() - 4) + 'px';
        overlayEl.style.width  = getColW() + 'px';
        overlayEl.style.height = maxBottom + 'px';

        // Laste-indikator: shimmer på header, salutt når ferdig
        if (headerCellEl) {
          if (isLoading) {
            wasLoading = true;
            headerCellEl.classList.add('cak-col-header-loading');
            headerCellEl.classList.remove('cak-col-header-done');
            stopCountdown();
          } else {
            headerCellEl.classList.remove('cak-col-header-loading');
            if (wasLoading) {
              wasLoading = false;
              headerCellEl.classList.add('cak-col-header-done');
              const el = headerCellEl;
              setTimeout(() => {
                el.classList.remove('cak-col-header-done');
                startCountdown();
              }, 750);
            }
          }
        }

        // Header — separat element i foreldrenoden (utanfor viewport sitt overflow)
        const canvasHeader = findFrozenHeader();
        if (canvasHeader) {
          const viewport   = frozenCanvas.parentElement;
          const parentEl   = viewport.parentElement;
          const hRect      = canvasHeader.getBoundingClientRect();
          const parentRect = parentEl.getBoundingClientRect();
          const oRect      = overlayEl.getBoundingClientRect();

          if (!headerCellEl) {
            headerCellEl = document.createElement('div');
            headerCellEl.className           = 'cak-col-header';
            headerCellEl.style.cursor        = 'default';
            headerCellEl.style.pointerEvents = 'none';
            const iconUrl = chrome.runtime.getURL('icons/icon48.png');
            headerCellEl.innerHTML =
              `<img src="${iconUrl}" style="width:20px;height:20px;border-radius:4px;flex-shrink:0;">Læringslupa<div class="cak-countdown-bar"></div>`;
            countdownBarEl = headerCellEl.querySelector('.cak-countdown-bar');
            if (cfg.showVideoCount) {
              const ikon = document.createElement('span');
              ikon.className = 'cak-video-tittel';
              ikon.textContent = '🎬';
              ikon.style.left = videoVenstre();
              headerCellEl.appendChild(ikon);
              headerCellEl.style.paddingRight = '41px'; // tittelen midtstilles i plassen til venstre for ikonet
            }
          }
          if (headerAttachedParent !== parentEl) {
            if (getComputedStyle(parentEl).position === 'static') {
              parentEl.style.position = 'relative';
            }
            parentEl.appendChild(headerCellEl);
            headerAttachedParent = parentEl;
          }

          headerCellEl.style.top    = (hRect.top - parentRect.top + parentEl.scrollTop) + 'px';
          headerCellEl.style.left   = (oRect.left - parentRect.left) + 'px';
          headerCellEl.style.width  = getColW() + 'px';
          headerCellEl.style.height = hRect.height + 'px';

          headerCellEl.title = '';
        }

        // Bygg liste over synlige rader med posisjon og student-ID
        // Ekstraher navn fra DOM som fallback dersom API-data mangler
        const rowItems = [];
        rows.forEach((row) => {
          const sid    = extractStudentId(row);
          const rowTop = parseInt(row.style.top, 10) || 0;
          if (sid && !studentNames[sid]) {
            const link = row.querySelector('a[href*="/grades/"]') || row.querySelector('a[href*="/users/"]');
            if (link) studentNames[sid] = link.textContent.trim();
          }
          rowItems.push({ sid, rowTop, row });
        });

        // Hvis sortering er aktiv: sorter etter prioritetspoeng men behold Canvas-slots
        let displayOrder = [...rowItems];
        if (sortActive) {
          const slots = rowItems.map(r => r.rowTop).sort((a, b) => a - b);
          const sorted = [...rowItems].sort((a, b) => {
            const sa = a.sid ? priorityScore(a.sid) : 99999;
            const sb = b.sid ? priorityScore(b.sid) : 99999;
            return sb - sa;
          });
          displayOrder = sorted.map((item, i) => ({
            ...item,
            rowTop: slots[i]
          }));
        }

        // Smart diff: flytt eksisterende celler, opprett nye, fjern foreldreløse
        const activeSids = new Set();

        displayOrder.forEach(({ sid, rowTop, row }) => {
          const key = sid || ('__row__' + rowTop);
          activeSids.add(key);

          // Trafikklys-tint på navnecellen — alltid oppdatert (kun repaint, ikke reflow)
          const firstRowCell = row.querySelector('.slick-cell');
          if (sid && firstRowCell) {
            const data = studentData[sid] || {};
            const tint = cfg.rowHighlight
              ? activityCellTint(data.leksjonerEtter, data.hasDeadlines)
              : null;
            firstRowCell.style.backgroundColor = tint || '';
          }

          if (cellCache.has(key)) {
            // Bare oppdater posisjon — ingen ny DOM-bygging
            const cached = cellCache.get(key);
            cached.style.top    = rowTop + 'px';
            cached.style.height = rowHeight + 'px';
          } else {
            // Bygg ny celle
            const cell       = document.createElement('div');
            cell.className   = 'cak-cell';
            cell.style.top   = rowTop + 'px';
            cell.style.height = rowHeight + 'px';
            cell.style.background = 'transparent';

            if (sid) {
              const data      = studentData[sid] || {};
              const loginDays = daysSince(sistAktivDato(data));
              const subDays   = daysSince(data.lastSubmission);
              const delta     = data.deadlineDelta;

              const ring     = document.createElement('span');
              ring.className = 'cak-ring ' + ringClass(loginDays);

              const mark     = document.createElement('span');
              mark.className = 'cak-mark ' + markClass(subDays);

              const tlWrap = document.createElement('div');
              tlWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;background:#f5f4ee;border:0.5px solid #d3d1c7;border-radius:5px;padding:2px 4px;height:22px;flex-shrink:0';
              tlWrap.appendChild(makeTimelineSvg(delta, data.hasDeadlines));

              const iconsWrap = document.createElement('div');
              iconsWrap.className = 'cak-cell-icons';
              iconsWrap.appendChild(ring);
              iconsWrap.appendChild(mark);
              iconsWrap.appendChild(tlWrap);
              cell.appendChild(iconsWrap);

              // «Fullførte leksjoner»-mynt
              const badge = getFundingBadge(data.godkjent);
              if (badge) {
                const tmp = document.createElement('span');
                tmp.innerHTML = fundingCoinHtml(badge);
                const coin = tmp.firstElementChild;
                coin.style.marginLeft = 'auto'; // skyv til høgre i cella
                coin.title = `${badge.antall} fullførte leksjoner`;
                cell.appendChild(coin);
              }

              // 🎬 Videotilbakemeldinger – eget merke helt til høyre, atskilt fra mynten
              if (cfg.showVideoCount) {
                const video = lagVideoMerke(sid);
                video.style.left = videoVenstre();
                cell.style.paddingRight = (5 + VIDEO_PLASS) + 'px'; // resten av cella ligger som før
                // Elev uten mynt (0 fullførte): hold symbolene på linje med radene som har mynt
                if (cfg.showFundingBadge && !badge) cell.style.justifyContent = 'flex-start';
                cell.appendChild(video);
              }

              // Visningsbar — 3px grønn stripe i bunnen viser snitt visningsprosent
              const viewBarWrap = document.createElement('div');
              const viewBarFill = document.createElement('div');
              viewBarFill.className = 'cak-view-bar-fill';
              const avgPct = data.avgViewPct;
              if (avgPct !== null && avgPct !== undefined) {
                viewBarFill.style.width = avgPct + '%';
                viewBarWrap.className = 'cak-view-bar-wrap';
              } else if (avgPct === undefined) {
                viewBarWrap.className = 'cak-view-bar-wrap cak-view-bar-loading';
              } else {
                // null — lastet, men ingen must-view-sider i passerte leksjoner
                viewBarWrap.className = 'cak-view-bar-wrap';
              }
              viewBarWrap.appendChild(viewBarFill);
              cell.appendChild(viewBarWrap);

              // Kopieringsknapp — vises ved hover, absolutt posisjonert til høyre i cellen
              const copyBtn = document.createElement('span');
              copyBtn.className = 'cak-copy-btn';
              copyBtn.title = 'Kopier til utklippstavlen';
              copyBtn.innerHTML = COPY_SVG;
              copyBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                const d       = studentData[sid] || {};
                const lDays   = daysSince(sistAktivDato(d));
                const sDays   = daysSince(d.lastSubmission);
                const name    = studentNames[sid] || '';
                const batData = moduleCompletionCache.hasOwnProperty(sid)
                  ? moduleCompletionCache[sid] : null;
                const { plain, html } = buildCopyContent(
                  name, lDays, sDays, d.deadlineDelta, d.deadlineCount,
                  d.godkjent, d.venterVurdering, d.totalt, d.leksjonerEtter,
                  d.hoppetOver, d.missingByMod || {}, batData, d.skippedPerMod || {}
                );
                const clipItems = { 'text/plain': new Blob([plain], { type: 'text/plain' }) };
                if (html) clipItems['text/html'] = new Blob([html], { type: 'text/html' });
                navigator.clipboard.write([new ClipboardItem(clipItems)]).then(() => {
                  copyBtn.innerHTML = CHECK_SVG;
                  copyBtn.classList.add('cak-copied');
                  setTimeout(() => {
                    copyBtn.innerHTML = COPY_SVG;
                    copyBtn.classList.remove('cak-copied');
                  }, 1800);
                }).catch(() => {
                  // Fallback: plain text
                  navigator.clipboard.writeText(plain).catch(() => {});
                });
              });
              cell.appendChild(copyBtn);

              // Nedlastingsknapp — lager PNG-kort av elevdata
              const saveBtn = document.createElement('span');
              saveBtn.className = 'cak-save-btn';
              saveBtn.title = 'Last ned som bilde (PNG)';
              saveBtn.innerHTML = SAVE_SVG;
              saveBtn.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                saveBtn.style.color = '#ba7517';
                try {
                  // Sørg for at batteridataen er lastet
                  if (!moduleCompletionCache.hasOwnProperty(sid)) {
                    moduleCompletionCache[sid] = await fetchModuleCompletion(sid).catch(() => false);
                  }
                  await downloadStudentCard(sid);
                } catch (e) {
                  console.warn('[CAK] PNG-nedlasting feilet:', e);
                }
                saveBtn.style.color = '';
              });
              cell.appendChild(saveBtn);

              cell.addEventListener('mouseenter', async (e) => {
                currentHoverSid = sid;
                highlightRow(sid, true);
                const d         = studentData[sid] || {};
                const lDays     = daysSince(sistAktivDato(d));
                const sDays     = daysSince(d.lastSubmission);

                // Vis umiddelbart med "laster" for batteri
                const cached = moduleCompletionCache.hasOwnProperty(sid)
                  ? moduleCompletionCache[sid]
                  : null; // null = laster
                showTip(e, buildTooltip(lDays, sDays, d.deadlineDelta,
                  d.deadlineCount, d.godkjent, d.venterVurdering,
                  d.totalt, d.leksjonerEtter, cached, d.hoppetOver, d.skippedPerMod,
                  d.deliveredPerMod, d.activeMods, d.venterPerMod, d.excusedPerMod,
                  { delivered: d.deliveredForms, missing: d.missingForms, excused: d.excusedForms, future: d.futureForms, spor: sporLinje(sid), video: videoLinje(sid) }), tooltipFontSize);

                // Hent moduldata hvis ikke cachet
                if (!moduleCompletionCache.hasOwnProperty(sid)) {
                  try {
                    moduleCompletionCache[sid] = await fetchModuleCompletion(sid);
                  } catch (err) {
                    moduleCompletionCache[sid] = false;
                  }
                  // Sett avgViewPct og oppdater baren nå som data er lastet
                  if (studentData[sid]) {
                    studentData[sid].avgViewPct = calcAvgViewPct(moduleCompletionCache[sid], studentData[sid]?.activeMods);
                    updateViewBar(sid);
                  }
                  if (currentHoverSid === sid && tooltipEl.style.display !== 'none') {
                    tooltipEl.innerHTML = buildTooltip(lDays, sDays, d.deadlineDelta,
                      d.deadlineCount, d.godkjent, d.venterVurdering,
                      d.totalt, d.leksjonerEtter, moduleCompletionCache[sid], d.hoppetOver, d.skippedPerMod,
                      d.deliveredPerMod, d.activeMods, d.venterPerMod, d.excusedPerMod,
                      { delivered: d.deliveredForms, missing: d.missingForms, excused: d.excusedForms, future: d.futureForms, spor: sporLinje(sid), video: videoLinje(sid) });
                    if (lastTipEvent) moveTip(lastTipEvent);
                  }
                }
              });
              cell.addEventListener('mousemove',  moveTip);
              cell.addEventListener('mouseleave', () => { currentHoverSid = null; highlightRow(sid, false); hideTip(); });
            }

            cellCache.set(key, cell);
            overlayEl.appendChild(cell);
            // Den grønne streken viser lærestoffvisning og hører til symbolene, ikke til mynten og
            // videotallet. Er cella utvidet, slutter 100 % ved rammen rundt symbolene.
            const strek = cell.querySelector('.cak-view-bar-wrap');
            const ramme = cell.querySelector('.cak-cell-icons');
            if (strek && ramme && (cfg.showFundingBadge || cfg.showVideoCount)) {
              strek.style.width = (ramme.offsetLeft + ramme.offsetWidth) + 'px';
            }
          }
        });

        // Fjern celler som ikke lenger er synlige
        for (const [key, cell] of cellCache) {
          if (!activeSids.has(key)) {
            cell.remove();
            cellCache.delete(key);
          }
        }

      } finally {
        setTimeout(() => { isUpdating = false; }, 0);
      }
    });
  }

  // ─── Tidslinje SVG ────────────────────────────────────────────────────────
  function makeTimelineSvg(delta, hasDeadlines) {
    const W = 56, H = 16, mid = W / 2;
    const barH = 3, barY = (H - barH) / 2;
    const margin = 3;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.style.flexShrink = '0';

    // Gradientdefinisjoner
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');

    const gGreen = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    gGreen.setAttribute('id', 'cak-bar-green');
    gGreen.setAttribute('x1', '0%'); gGreen.setAttribute('x2', '100%');
    gGreen.setAttribute('y1', '0%'); gGreen.setAttribute('y2', '0%');
    [['0%', '#97c459'], ['100%', '#3b6d11']].forEach(([offset, color]) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      s.setAttribute('offset', offset); s.setAttribute('stop-color', color);
      gGreen.appendChild(s);
    });

    const gRed = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    gRed.setAttribute('id', 'cak-bar-red');
    gRed.setAttribute('x1', '100%'); gRed.setAttribute('x2', '0%');
    gRed.setAttribute('y1', '0%');   gRed.setAttribute('y2', '0%');
    [['0%', '#e57373'], ['100%', '#a32d2d']].forEach(([offset, color]) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      s.setAttribute('offset', offset); s.setAttribute('stop-color', color);
      gRed.appendChild(s);
    });

    defs.appendChild(gGreen);
    defs.appendChild(gRed);
    svg.appendChild(defs);

    // Horisontal linje
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', String(margin));
    line.setAttribute('y1', '8');
    line.setAttribute('x2', String(W - margin));
    line.setAttribute('y2', '8');
    line.setAttribute('stroke', '#d3d1c7');
    line.setAttribute('stroke-width', '1.5');
    svg.appendChild(line);

    // Loddrett midtstrek
    const tick = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    tick.setAttribute('x', String(mid - 1.2));
    tick.setAttribute('y', '2');
    tick.setAttribute('width', '2.4');
    tick.setAttribute('height', '12');
    tick.setAttribute('rx', '1');
    tick.setAttribute('fill', (delta === undefined && !hasDeadlines) ? '#e0dfd8' : '#888780');
    svg.appendChild(tick);

    if (delta === undefined && !hasDeadlines) {
      // Ingen frister — stiplet sirkel
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('cx', String(mid));
      c.setAttribute('cy', '8');
      c.setAttribute('r', '4.5');
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke', '#c8c6be');
      c.setAttribute('stroke-width', '1.5');
      c.setAttribute('stroke-dasharray', '2.5,2');
      svg.appendChild(c);
      return svg;
    }

    if (delta === null) {
      // Har frister men ikke levert — full rød bar til venstre
      const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bar.setAttribute('x', String(margin));
      bar.setAttribute('y', String(barY));
      bar.setAttribute('width', String(mid - margin - 1));
      bar.setAttribute('height', String(barH));
      bar.setAttribute('rx', '1.5');
      bar.setAttribute('fill', 'url(#cak-bar-red)');
      svg.appendChild(bar);
      return svg;
    }

    // Delta = 0 → bare midtstreken, ingen bar
    if (delta === 0) return svg;

    const clamped   = Math.max(-5, Math.min(5, delta));
    const halfRange = mid - margin - 2;
    const barLen    = Math.max(4, (Math.abs(clamped) / 5) * halfRange);

    const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bar.setAttribute('y', String(barY));
    bar.setAttribute('height', String(barH));
    bar.setAttribute('rx', '1.5');

    if (delta > 0) {
      bar.setAttribute('x', String(mid + 2));
      bar.setAttribute('width', String(barLen));
      bar.setAttribute('fill', 'url(#cak-bar-green)');
    } else {
      bar.setAttribute('x', String(mid - barLen - 2));
      bar.setAttribute('width', String(barLen));
      bar.setAttribute('fill', 'url(#cak-bar-red)');
    }

    svg.appendChild(bar);
    return svg;
  }

  function dotColor(delta) {
    if (delta === null || delta === undefined) return '#a32d2d';
    if (delta >= 1)  return '#3b6d11'; // foran — minst én leksjon foran
    if (delta === 0) return '#639922'; // i rute
    if (delta >= -2) return '#ba7517'; // litt etter
    return '#a32d2d';                  // klart etter
  }

  function activityCellTint(leksjonerEtter, hasDeadlines) {
    // «Leksjoner etter» finnes bare når en frist er passert. Både null (eleven har
    // levert noe, men ingen frist er passert) og undefined (eleven har ikke levert
    // noe ennå) betyr «ingen er etter» → ingen trafikklys-farge. Rød skal kun komme
    // av et faktisk positivt etterslep, aldri av manglende/ukjent grunnlag.
    if (leksjonerEtter == null) return null;

    // 0-1 etter → ingen farge, 2 → grønn, 3 → gul, 4+ → rød
    if (leksjonerEtter <= 1)  return null;
    if (leksjonerEtter === 2) return 'rgba(46, 125, 50, 0.18)';
    if (leksjonerEtter === 3) return 'rgba(251, 192, 45, 0.20)';
    return 'rgba(198, 40, 40, 0.23)';
  }

  // ─── DOM-selektorer ───────────────────────────────────────────────────────
  function findFrozenCanvas() {
    const candidates = [
      '.slick-viewport.slick-viewport-bottom.slick-viewport-left .grid-canvas',
      '.slick-viewport.slick-viewport-top.slick-viewport-left .grid-canvas',
      '.container_0 .slick-viewport .grid-canvas',
      '.grid-canvas-left',
      '.grid-canvas'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && el.querySelector('.slick-row')) return el;
    }
    return null;
  }

  function findFrozenHeader() {
    const candidates = [
      '.slick-header.slick-header-left',
      '.container_0 .slick-header',
      '.slick-header-left',
      '.slick-header'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function extractStudentId(row) {
    const gradesLink = row.querySelector('a[href*="/grades/"]');
    if (gradesLink) {
      const m = gradesLink.href.match(/\/grades\/(\d+)/);
      if (m) return m[1];
    }
    const usersLink = row.querySelector('a[href*="/users/"]');
    if (usersLink) {
      const m = usersLink.href.match(/\/users\/(\d+)/);
      if (m) return m[1];
    }
    return row.getAttribute('data-student-id') || null;
  }

  // ─── Hjelpere ─────────────────────────────────────────────────────────────
  function daysSince(date) {
    if (!date) return null;
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  }

  // «Sist aktiv» (B): nyeste av kurs-aktivitet (last_activity_at) og elevens egen
  // innlevering (submitted_at). Før Fase 2 er lastStudentSubmit ikke satt ennå – da
  // faller vi tilbake til lastActivity alene.
  function sistAktivDato(d) {
    if (!d) return null;
    const a = d.lastActivity, s = d.lastStudentSubmit;
    if (a && s) return a > s ? a : s;
    return a || s || null;
  }

  function ringClass(days) {
    if (days === null)           return 'cak-ring-1';
    if (days <= cfg.loginGreen)  return 'cak-ring-4';
    if (days <= cfg.loginYellow) return 'cak-ring-3';
    if (days <= 15)              return 'cak-ring-2';
    return 'cak-ring-1';
  }

  function markClass(days) {
    if (days === null)                return 'cak-x';
    if (days <= cfg.submissionGreen)  return 'cak-v';
    if (days <= cfg.submissionYellow) return 'cak-dash';
    return 'cak-x';
  }

  function markChar(days) {
    if (days === null)                return '✗';
    if (days <= cfg.submissionGreen)  return '✓';
    if (days <= cfg.submissionYellow) return '–';
    return '✗';
  }

  function highlightRow(sid, on) {
    const frozenCanvas = findFrozenCanvas();
    if (!frozenCanvas) return;
    for (const row of frozenCanvas.querySelectorAll('.slick-row')) {
      if (extractStudentId(row) === sid) {
        const cells = row.querySelectorAll('.slick-cell');
        cells.forEach((cell, idx) => {
          if (on) {
            cell.style.backgroundColor = 'rgba(59, 109, 17, 0.07)';
          } else {
            // Gjenopprett trafikklys-farge på første celle hvis rowHighlight er aktiv
            if (idx === 0 && cfg.rowHighlight) {
              const data = studentData[sid] || {};
              cell.style.backgroundColor = activityCellTint(data.leksjonerEtter, data.hasDeadlines) || '';
            } else {
              cell.style.backgroundColor = '';
            }
          }
        });
        break;
      }
    }
  }

  // ─── Bakgrunnslasting av modulvisningsdata ────────────────────────────────
  // Hentar alltid fersk data frå Canvas API for alle elevar.
  // cak_mod_ brukast berre til rask startvisning — ikkje til å hoppe over henting.
  // freshModuleSids hindrar dobbelhenting innanfor same sideinnlasting.
  async function backgroundLoadModuleCompletion() {
    const sids = Object.keys(studentData);
    for (const sid of sids) {
      if (freshModuleSids.has(sid)) continue; // allereie henta fersk denne sesjonen
      try {
        moduleCompletionCache[sid] = await fetchModuleCompletion(sid);
        freshModuleSids.add(sid);
      } catch (e) {
        moduleCompletionCache[sid] = false;
        freshModuleSids.add(sid);
        if (e.status === 403) break; // Canvas har blokkert student_id-tilgang — avbryt heile løkka
      }
      const pct = calcAvgViewPct(moduleCompletionCache[sid], studentData[sid]?.activeMods);
      if (studentData[sid]) {
        studentData[sid].avgViewPct = pct;
        // Oppdater prikke-logikk med completion_requirement.completed per elev —
        // samme signal som elevvisningen bruker
        if (Array.isArray(moduleCompletionCache[sid])) {
          recalcDotsFromModules(sid, moduleCompletionCache[sid]);
        }
      }
      updateViewBar(sid);
    }
    // Modulcache lever berre i minnet (moduleCompletionCache) — inga disk-skriving.
  }

  function calcAvgViewPct(modules, _activeMods) {
    if (!modules || !Array.isArray(modules)) return null;
    // Snitt visning: sum(fullført must_view-sider) / sum(totalt must_view-sider)
    // over leksjonar eleven har BYRJA PÅ. Byrja = anten opna lærestoff (completed > 0)
    // ELLER levert ei oppgåve i modulen (eit oppfylt must_submit-krav i dotItems).
    // Ein modul der eleven berre har levert, men ikkje opna lærestoff, tel med som
    // 0 % visning (0 fullførte / alle must_view-sider) og dreg snittet ned — det er
    // ønskeleg. Reine uleste/ikkje-påbyrja leksjonar inngår framleis ikkje i nemnaren.
    const started = modules.filter(m =>
      m.total > 0 && (m.completed > 0 || (m.dotItems || []).some(di => di.completed))
    );
    if (started.length === 0) return null;
    const totalItems     = started.reduce((acc, m) => acc + m.total, 0);
    const completedItems = started.reduce((acc, m) => acc + m.completed, 0);
    return Math.round(completedItems / totalItems * 100);
  }

  function updateViewBar(sid) {
    const cell = cellCache.get(sid);
    if (!cell) return;
    const wrap = cell.querySelector('.cak-view-bar-wrap');
    if (!wrap) return;
    const fill = wrap.querySelector('.cak-view-bar-fill');
    const pct  = studentData[sid]?.avgViewPct;
    wrap.classList.remove('cak-view-bar-loading');
    if (pct !== null && pct !== undefined) {
      fill.style.width = pct + '%';
    } else {
      fill.style.width = '0';
    }
  }

  async function fetchModuleCompletion(sid) {
    const courseId = getCourseId();
    const modules  = await paginate(
      `/api/v1/courses/${courseId}/modules?include[]=items&student_id=${sid}&per_page=100`
    );
    return modules.slice(0, LEKSJON_MODUL_GRENSE).map(mod => {
      const viewItems = (mod.items || []).filter(i => i.completion_requirement && i.completion_requirement.type === 'must_view');
      const completed = viewItems.filter(i => i.completion_requirement.completed).length;
      // Prikke-items: krav som ikke er must_view (levering, bidrag, poeng)
      // must_mark_done er ikke i bruk på skolen og utelates
      const dotItems  = (mod.items || []).filter(i =>
        i.content_id &&
        i.completion_requirement &&
        i.completion_requirement.type !== 'must_view' &&
        i.completion_requirement.type !== 'must_mark_done'
      ).map(i => ({
        contentId: String(i.content_id),
        title:     i.title,
        completed: !!i.completion_requirement.completed
      }));
      // Alle elementene eleven ser i modulen (Canvas har regnet ut tag + navnelister + «alle»)
      const visibleKeys = (mod.items || []).filter(i => i.content_id).map(i => i.type + ':' + i.content_id);
      return { id: String(mod.id), name: mod.name, total: viewItems.length, completed, dotItems, visibleKeys };
    });
  }

  // Oppdater deliveredPerMod/skippedPerMod med completion_requirement.completed per elev.
  // Kjøres etter bakgrunnshentering av moduldata med student_id — gir samme signal som elevvisningen.
  function recalcDotsFromModules(sid, modules) {
    const raw = studentData[sid]?.subMissingSet;
    const missingSet = raw instanceof Set ? raw : new Set(Object.keys(raw || {}));
    const raw2 = studentData[sid]?.subExcusedSet;
    const excusedSet = raw2 instanceof Set ? raw2 : new Set(Object.keys(raw2 || {}));
    const now = new Date();
    // Bygg due_at-oppslagstabell fra moduleMapGlobal
    const dueDateById = {};
    Object.values(moduleMapGlobal).forEach(assignments => {
      assignments.forEach(a => { dueDateById[String(a.id)] = a.due_at; });
    });
    // Elevens egen frist (cached_due_date) går foran oppgavens (20.10.2026)
    Object.assign(dueDateById, studentData[sid]?.fristById || {});
    const newDelivered = {};
    const newSkipped   = {};
    const newExcused   = {};
    const newDeliveredForms = {};  // modId -> [form,...] parallelt med tellingene
    const newMissingForms   = {};
    const newExcusedForms   = {};
    modules.forEach(mod => {
      let delivered = 0, missing = 0, excused = 0;
      const dForms = [], mForms = [], eForms = [];
      (mod.dotItems || []).forEach(di => {
        const isForcedMiss = missingSet.has(di.contentId);
        const isExcused    = excusedSet.has(di.contentId);
        const dueAt        = dueDateById[di.contentId];
        const form         = sporForm(di.title);
        if (!dueAt) {
          // Frist-løs (frivillig) oppgave: berre LEVERT (eller fritatt) gjev prikk,
          // aldri mangel — det finst inga frist å bomme på.
          if (isExcused) { excused++; eForms.push(form); }
          else if (di.completed && !isForcedMiss) { delivered++; dForms.push(form); }
          return;
        }
        const due          = new Date(dueAt);
        const isPastDue    = due <= now;
        if (isExcused) {
          excused++; eForms.push(form);
        } else if (di.completed && !isForcedMiss) {
          delivered++; dForms.push(form);
        } else if (isForcedMiss || isPastDue) {
          missing++; mForms.push(form);
        }
      });
      if (delivered > 0) { newDelivered[mod.id] = delivered; newDeliveredForms[mod.id] = dForms; }
      if (missing > 0)   { newSkipped[mod.id]   = missing;   newMissingForms[mod.id]   = mForms; }
      if (excused > 0)   { newExcused[mod.id]   = excused;   newExcusedForms[mod.id]   = eForms; }
    });
    studentData[sid].deliveredPerMod = newDelivered;
    studentData[sid].skippedPerMod   = newSkipped;
    studentData[sid].excusedPerMod   = newExcused;
    studentData[sid].deliveredForms  = newDeliveredForms;
    studentData[sid].missingForms    = newMissingForms;
    studentData[sid].excusedForms    = newExcusedForms;
    // Framtidsprikker fra det eleven faktisk ser i modulen (20.10.2026). Moduler uten
    // visibleKeys (eldre cache) beholder verdien fra første visning.
    const levert = studentData[sid].levertEllerFritatt instanceof Set ? studentData[sid].levertEllerFritatt : new Set();
    const futureForms = Object.assign({}, studentData[sid].futureForms || {});
    modules.forEach(mod => {
      if (!Array.isArray(mod.visibleKeys)) return;
      const synlig = new Set(mod.visibleKeys);
      const f = (moduleMapGlobal[mod.id] || []).filter(a => dueDateById[String(a.id)] && !a.omit_from_final_grade &&
        new Date(dueDateById[String(a.id)]) > now && synlig.has(itemKeyByAssignment[String(a.id)]) &&
        !levert.has(String(a.id))).map(a => sporForm(a.name));
      if (f.length) futureForms[mod.id] = f; else delete futureForms[mod.id];
    });
    studentData[sid].futureForms = futureForms;
    studentData[sid].hoppetOver      = Object.values(newSkipped).reduce((a, b) => a + b, 0);
  }

  function detectSemesterOffset() {
    const text = [
      document.title,
      document.querySelector('#breadcrumbs')?.textContent,
      document.querySelector('.context_title')?.textContent,
    ].filter(Boolean).join(' ').toLowerCase();
    return /vår|vaar/.test(text) ? 15 : 0;
  }

  function parseLessonNum(name) {
    const m = (name || '').match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  // Tegn en innleveringsprikk i gitt spor-form (sirkel/diamant/firkant) med lik
  // opplevd flate som sirkelen. Status-styling (fill/kant/kantbredde) er identisk
  // uansett form — farge = status, form = tag. Ukjent form faller til sirkel.
  function tegnPrikk(cx, cy, r, form, fill, stroke, strokeWidth) {
    const st = `fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"`;
    if (form === 'diamant') {
      const h = r * 1.2533;  // halvdiagonal gir lik flate som sirkel radius r
      const top = (cy - h).toFixed(2), bot = (cy + h).toFixed(2);
      const left = (cx - h).toFixed(2), right = (cx + h).toFixed(2);
      return `<polygon points="${cx},${top} ${right},${cy} ${cx},${bot} ${left},${cy}" ${st}/>`;
    }
    if (form === 'firkant') {
      const half = r * 0.886;  // halv side gir lik flate som sirkel radius r
      const s = (half * 2).toFixed(2);
      return `<rect x="${(cx - half).toFixed(2)}" y="${(cy - half).toFixed(2)}" width="${s}" height="${s}" rx="0.8" ${st}/>`;
    }
    return `<circle cx="${cx}" cy="${cy}" r="${r}" ${st}/>`;
  }

  function makeBatterySvg(modules, skippedPerMod = {}, deliveredPerMod = {}, lessonOffset = 0, venterPerMod = {}, excusedPerMod = {}, forms = {}) {
    const labelH = 16;  // plass til leksjonsnummer øverst (45°-rotert tekst)
    // Større prikker (20.10.2026): radius 4 i stedet for 3, så sirkel/diamant/firkant kan skilles.
    // Høyden følger med, så det fortsatt er plass til 6 prikker per leksjon.
    const upH = 66, downH = 66;
    const totalH = labelH + upH + downH;
    const midY   = labelH + upH;
    const barW = 12, gap = 10;
    const now  = new Date();
    const n    = modules.length;
    const W    = n * (barW + gap) - gap;

    const defs = `<defs>
      <linearGradient id="cak-v-green" x1="0" x2="0" y1="${midY}" y2="${labelH}" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#97c459"/>
        <stop offset="100%" stop-color="#3b6d11"/>
      </linearGradient>
      <pattern id="cak-hatch" patternUnits="userSpaceOnUse" width="4" height="4" patternTransform="rotate(45 0 0)">
        <line x1="0" y1="0" x2="0" y2="4" stroke="#9e9c96" stroke-width="0.8"/>
      </pattern>
    </defs>`;

    let bars = '';

    // 100%-markering øverst (svak stiplet linje)
    bars += `<line x1="0" y1="${labelH + 1}" x2="${W}" y2="${labelH + 1}" stroke="#d3d1c7" stroke-width="0.5" stroke-dasharray="2,3"/>`;
    // Midtlinje / nullpunkt
    bars += `<line x1="0" y1="${midY}" x2="${W}" y2="${midY}" stroke="#888780" stroke-width="1"/>`;

    // Finn posisjon for nå-linje — mellom siste passerte og første fremtidige leksjon
    let nowLineX = null;
    for (let i = 0; i < modules.length - 1; i++) {
      const dueA = moduleDeadlineMap[modules[i].id] || null;
      const dueB = moduleDeadlineMap[modules[i + 1].id] || null;
      if (dueA && dueA <= now && (!dueB || dueB > now)) {
        nowLineX = (i + 1) * (barW + gap) - gap / 2;
        break;
      }
    }
    if (nowLineX !== null) {
      bars += `<line x1="${nowLineX}" y1="-12" x2="${nowLineX}" y2="${totalH}" stroke="#888780" stroke-width="0.8" stroke-dasharray="3,2" opacity="0.7"/>`;
      bars += `<text x="${nowLineX}" y="-14" font-size="6.5" fill="#888780" text-anchor="middle" dominant-baseline="auto">Nå</text>`;
    }

    // Barer
    modules.forEach((mod, i) => {
      const x   = i * (barW + gap);
      const cx  = x + barW / 2;
      const num = parseLessonNum(mod.name) ?? (i + 1 + lessonOffset);
      const due       = moduleDeadlineMap[mod.id] || null;
      const isPastDue = due && due <= now;
      const isStarted = mod.total > 0 && mod.completed > 0;

      // Leksjonsnummer — rotert loddrett i labelH-sonen over søylen
      bars += `<text transform="rotate(-45,${cx},${labelH / 2})" x="${cx}" y="${labelH / 2}" font-size="9" fill="#444441" text-anchor="middle" dominant-baseline="central">${num}</text>`;

      if (isStarted) {
        // Grønn bar vokser oppover — intensitet øker mot 100%
        const pct   = mod.completed / mod.total;
        const fillH = Math.max(2, Math.round(pct * upH));
        bars += `<rect x="${x}" y="${midY - fillH}" width="${barW}" height="${fillH}" rx="2" fill="url(#cak-v-green)"/>`;
      } else if (isPastDue) {
        // Passert frist, ikke påbegynt — grå med svak skravering (nøytral)
        bars += `<rect x="${x}" y="${midY}" width="${barW}" height="${downH}" rx="2" fill="#d3d1c7"/>`;
        bars += `<rect x="${x}" y="${midY}" width="${barW}" height="${downH}" rx="2" fill="url(#cak-hatch)"/>`;
      } else {
        // Fremtidig / ikke påbegynt — stiplet grå kontur ned
        bars += `<rect x="${x}" y="${midY}" width="${barW}" height="${downH}" rx="2" fill="none" stroke="#c8c6be" stroke-width="1" stroke-dasharray="3,2"/>`;
      }
    });

    // Pålitelig reserve for prikk-form: modulenes egne spor-former (lest direkte frå
    // oppgavetitlane). Brukast når dei forhåndsbygde listene ikkje er klare enno
    // (t.d. ved cache-snarvei før processStudentData har køyrt). Kvar modul har éin
    // peikar som dei fire prikk-løkkene deler, så same oppgåve ikkje gjev to prikkar
    // med same form. moduleMapGlobal er alltid fylt ved teikning (same som future).
    const poolByMod = {};
    const cursorByMod = {};
    modules.forEach(mod => {
      poolByMod[mod.id] = (moduleMapGlobal[mod.id] || [])
        .filter(a => a.due_at && !a.omit_from_final_grade)
        .map(a => sporForm(a.name));
      cursorByMod[mod.id] = 0;
    });
    const prikkForm = (modId, arr, k) => {
      if (arr && k < arr.length) return arr[k];           // forhåndsbygd = nøyaktig
      const pool = poolByMod[modId] || [];
      const c = cursorByMod[modId] || 0;
      cursorByMod[modId] = c + 1;
      return pool[c] || 'sirkel';
    };

    // Prikker over midtlinjen — leverte oppgaver (oransje kant = venter vurdering, grønn kant = vurdert)
    // og fritatte oppgaver (gul/oransje kant). Returnerer berre om begge er 0.
    modules.forEach((mod, i) => {
      const total  = (deliveredPerMod || {})[mod.id] || 0;
      const excusedCheck = (excusedPerMod || {})[mod.id] || 0;
      if (total === 0 && excusedCheck === 0) return;
      const venter  = (venterPerMod || {})[mod.id] || 0;
      const vurdert = Math.max(0, total - venter);
      const cx      = i * (barW + gap) + barW / 2;
      const r = 4, dotGap = 2;
      const maxDots = Math.floor(upH / (r * 2 + dotGap));
      // Spor-former: venter+vurdert deler samme leverte-liste; venter tegnes først.
      const dForms = (forms.delivered || {})[mod.id] || [];
      const eForms = (forms.excused   || {})[mod.id] || [];
      let d = 0;
      for (let v = 0; v < Math.min(venter, maxDots); v++, d++) {
        const cy = midY - r - 2 - d * (r * 2 + dotGap);
        bars += tegnPrikk(cx, cy, r, prikkForm(mod.id, dForms, v), 'white', '#e65100', 1.8);
      }
      // Vurdert-prikkar: grøn kant, full størrelse, like etter venter.
      for (let g = 0; g < Math.min(vurdert, maxDots - d); g++, d++) {
        const cy = midY - r - 2 - d * (r * 2 + dotGap);
        bars += tegnPrikk(cx, cy, r, prikkForm(mod.id, dForms, venter + g), 'white', '#3b6d11', 1.2);
      }
      // Fritatt-prikkar (25.11.2026): lavprioritert status (ofte auto-satt av difftag ved tag-bytte,
      // eller manuelt ved klassebytte). Tegnes TIL SLUTT som en kompakt, OVERLAPPENDE stabel øverst,
      // så den ikke skyver ut venter/vurdert og flest mulig får plass. Stabelen er ikke ment å telles
      // prikk for prikk – det eksakte tallet står i tekstlinja «N fritatt».
      const excused = (excusedPerMod || {})[mod.id] || 0;
      const fPitch = 5;               // 2r = 8, så 5 px ≈ 40 % overlapp
      const fTopp  = labelH + r + 1;  // ikke tegn over 100 %-linja
      let fy = midY - r - 2 - d * (r * 2 + dotGap);  // start der de fulle prikkene slutter
      for (let e = 0; e < excused && fy >= fTopp; e++, fy -= fPitch) {
        bars += tegnPrikk(cx, fy, r, prikkForm(mod.id, eForms, e), 'white', '#7B3FA5', 1.8);
      }
    });

    // Prikker under midtlinjen — manglende innleveringer (mørk kant)
    modules.forEach((mod, i) => {
      const count = (skippedPerMod || {})[mod.id] || 0;
      if (count === 0) return;
      const cx      = i * (barW + gap) + barW / 2;
      const r = 4, dotGap = 2;
      const maxDots = Math.floor(downH / (r * 2 + dotGap));
      const dots    = Math.min(count, maxDots);
      const mForms  = (forms.missing || {})[mod.id] || [];
      for (let d = 0; d < dots; d++) {
        const cy = midY + r + 2 + d * (r * 2 + dotGap);
        bars += tegnPrikk(cx, cy, r, prikkForm(mod.id, mForms, d), 'white', '#3a3a3a', 1.2);
      }
    });

    // Prikker under midtlinjen — fremtidige leksjoner (stiplet kant, forhåndsvisning)
    modules.forEach((mod, i) => {
      const due       = moduleDeadlineMap[mod.id] || null;
      const isPastDue = due && due <= now;
      if (isPastDue) return;
      // Per elev (20.10.2026): bare det eleven er tildelt og ikke har levert, med formen fra
      // hvert elements egen tittel. Uten per-elev-data (forms.future mangler) brukes modulens liste.
      const perElev          = forms.future ? (forms.future[mod.id] || []) : null;
      const futureAssigns    = (moduleMapGlobal[mod.id] || []).filter(a => a.due_at && !a.omit_from_final_grade);
      const alreadyDelivered = (deliveredPerMod || {})[mod.id] || 0;
      const remaining        = perElev ? perElev.length : futureAssigns.length - alreadyDelivered;
      if (remaining <= 0) return;
      const cx      = i * (barW + gap) + barW / 2;
      const r = 4, dotGap = 2;
      const maxDots = Math.floor(downH / (r * 2 + dotGap));
      // Variant 2 (25.11.2026): start framtidsprikkene UNDER eventuelle Mangler-prikker i samme
      // kolonne (begge ligger under streken), så de to typene ikke overlapper ved «Nå»-grensen.
      // Sjeldent i praksis (fristene i en leksjon er ~ett minutt fra hverandre), men ryddig når det skjer.
      const manglerHer = Math.min((skippedPerMod || {})[mod.id] || 0, maxDots);
      const dots    = Math.min(remaining, maxDots - manglerHer);
      if (dots <= 0) return;
      // Fremtidsprikkenes form følger elementenes spor-ikon (forhåndsvisning).
      const fForms  = perElev || futureAssigns.map(a => sporForm(a.name));
      for (let d = 0; d < dots; d++) {
        const cy = midY + r + 2 + (manglerHer + d) * (r * 2 + dotGap);
        bars += tegnPrikk(cx, cy, r, fForms[d] || 'sirkel', '#dedad4', '#888780', 1);
      }
    });

    return `<svg width="${W}" height="${totalH}" viewBox="0 0 ${W} ${totalH}"
      overflow="visible" style="display:block;margin-top:20px;min-width:${W}px">${defs}${bars}</svg>`;
  }

  function buildTooltip(loginDays, subDays, delta, count, godkjent, venterVurdering, totalt, leksjonerEtter, batteryModules, hoppetOver, skippedPerMod, deliveredPerMod, activeMods, venterPerMod, excusedPerMod, forms = {}) {
    const l = loginDays === null
      ? 'Ingen aktivitet ennå'
      : `Sist aktiv: ${loginDays} dag${loginDays === 1 ? '' : 'er'} siden`;
    const s = subDays === null
      ? 'Ikke levert oppgaver ennå'
      : `Innlevert: ${subDays} dag${subDays === 1 ? '' : 'er'} siden`;
    let d = 'Ingen frister i kurset';
    let venterLinje = '';  // flyttet ned til innlevering-tellerne (venter/Mangler/fritatt) – se return
    if (delta === null) {
      d = 'Har frister — ikke levert';
    } else if (delta !== undefined) {
      const terskel = cfg.lessonThreshold || 50;
      if (totalt > 0) {
        const pending = venterVurdering || 0;
        const pendingWord = pending === 1 ? 'innlevering' : 'innleveringer';
        const pendingDot = pending > 0
          ? `<svg width="11" height="11" viewBox="0 0 11 11" style="vertical-align:middle;margin-right:3px"><circle cx="5.5" cy="5.5" r="4" fill="white" stroke="#e65100" stroke-width="2.2"/></svg>`
          : '';
        const badge = getFundingBadge(godkjent);
        const leksjonStr = badge
          ? `<span style="display:inline-flex;align-items:center;gap:6px;vertical-align:middle">${fundingCoinHtml(badge)}<span style="color:#5f5e5a;font-size:12px;">leksjoner fullført · Terskel: ${terskel}%</span></span>`
          : `${godkjent} av 15 leksjoner Fullført · Terskel: ${terskel}%`;
        d = leksjonStr;
        venterLinje = `<br>${pendingDot}${pending} ${pendingWord} venter vurdering`;
        if (delta > 0) {
          const leks = delta === 1 ? '1 leksjon' : `${delta} leksjoner`;
          d += `<br>I forkant — levert i ${leks} med fremtidig frist`;
        }
        if (leksjonerEtter >= 2) {
          const leks = leksjonerEtter === 1 ? '1 leksjon' : `${leksjonerEtter} leksjoner`;
          d += `<br>På etterskudd — ${leks} etter skoleruta`;
        }
      } else {
        d = 'I rute — ingen leksjoner under terskel';
      }
    }
    let battery = '';
    let avgViewLine = '';
    if (batteryModules === null) {
      battery = '<div style="margin-top:7px;border-top:0.5px solid #e8e6de;padding-top:6px;color:#888780;font-size:11px;">Laster lærestoffvisning…</div>';
    } else if (batteryModules && batteryModules.length > 0) {
      const avgPct = calcAvgViewPct(batteryModules, activeMods);
      if (avgPct !== null) {
        const viewColor = avgPct >= 60 ? '#3b6d11' : avgPct >= 30 ? '#5f5e5a' : '#a32d2d';
        avgViewLine = `<br><span style="color:${viewColor}">Snitt visning: ${avgPct}\u00a0%</span>`;
      }
      const relevant = batteryModules.filter(m => m.total > 0);
      if (relevant.length > 0) {
        battery = '<div style="margin-top:7px;border-top:0.5px solid #e8e6de;padding-top:5px">'
          + '<div style="font-size:11px;color:#5f5e5a;margin-bottom:4px">Lærestoff sett per leksjon</div>'
          + makeBatterySvg(batteryModules, skippedPerMod || {}, deliveredPerMod || {}, detectSemesterOffset(), venterPerMod || {}, excusedPerMod || {}, forms)
          + '</div>';
      }
    }

    const skipped = hoppetOver > 0
      ? `<br><span style="color:#c62828"><svg width="11" height="11" viewBox="0 0 11 11" style="vertical-align:middle;margin-right:3px"><circle cx="5.5" cy="5.5" r="4" fill="white" stroke="#3a3a3a" stroke-width="2.2"/></svg>${hoppetOver} innlevering${hoppetOver === 1 ? '' : 'er'} med status Mangler</span>`
      : '';

    // Fritatt-linje: egen tekstlinje når eleven har fritatte innleveringer. Summen hentes fra
    // excusedPerMod (samme kilde som de lilla fritatt-prikkene i batteriet, så tekst = grafikk).
    // Lilla ring (hvit fyll) = samme markør som i batteriet; nøytral tekst (fritatt er ikke et avvik).
    const fritatt = Object.values(excusedPerMod || {}).reduce((a, b) => a + (b || 0), 0);
    const fritattLinje = fritatt > 0
      ? `<br><span style="color:#5f5e5a"><svg width="11" height="11" viewBox="0 0 11 11" style="vertical-align:middle;margin-right:3px"><circle cx="5.5" cy="5.5" r="4" fill="white" stroke="#7B3FA5" stroke-width="2.2"/></svg>${fritatt} innlevering${fritatt === 1 ? '' : 'er'} fritatt</span>`
      : '';

    const sporRad = (forms.spor ? `<br>${forms.spor}` : '') + (forms.video ? `<br>${forms.video}` : '');
    return `${l}<br>${s}<br>${d}${avgViewLine}${venterLinje}${skipped}${fritattLinje}${sporRad}${battery}`;
  }

  function updateCacheStatus(date) {
    chrome.storage.local.set({ cak_last_updated: date.getTime() });
  }

  function getCourseId() {
    const m = location.pathname.match(/\/courses\/(\d+)/);
    return m ? m[1] : null;
  }

  // ─── Sortering ────────────────────────────────────────────────────────────
  function toggleSort() {
    sortActive = !sortActive;
    updateOverlay();
  }

  function priorityScore(sid) {
    const data = studentData[sid];
    if (!data) return 99999;
    const login = daysSince(sistAktivDato(data));
    const sub   = daysSince(data.lastSubmission);
    const delta = data.deadlineDelta;
    const loginScore = (login === null ? 60 : login) * 1.0;
    const subScore   = (sub   === null ? 60 : sub)   * 1.5;
    const deadScore  = (delta === null ? 30 :
                        delta === undefined ? 0 :
                        Math.max(0, -delta)) * 2.0;
    return loginScore + subScore + deadScore;
  }

  // ─── Observer — ignorerer egne DOM-endringer ──────────────────────────────
  function observeChanges() {
    const debouncedUpdate = debounce(() => {
      if (!isUpdating) updateOverlay();
    }, 150);

    // Observer på Canvas sin grid — ikke på hele body
    const gridRoot = document.querySelector(
      '#gradebook_grid, .Gradebook__GradebookBody, #application'
    ) || document.body;

    new MutationObserver((mutations) => {
      const fromUs = mutations.every(m =>
        overlayEl && (overlayEl.contains(m.target) || m.target === overlayEl)
      );
      if (!fromUs) {
        debouncedUpdate();
      }
    }).observe(gridRoot, { childList: true, subtree: true, attributes: false });

    document.querySelectorAll('.slick-viewport').forEach((vp) => {
      vp.addEventListener('scroll', debouncedUpdate, { passive: true });
    });
    window.addEventListener('scroll', debouncedUpdate, { passive: true });
    window.addEventListener('resize', debouncedUpdate, { passive: true });

    // ResizeObserver på grid-canvas: fanger rad-tillegg og høyde-endringer
    // som MutationObserver (childList) kan misse under Canvas sin init-sekvens
    const frozenCanvas = findFrozenCanvas();
    if (frozenCanvas && window.ResizeObserver) {
      new ResizeObserver(debouncedUpdate).observe(frozenCanvas);
    }
  }

  function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  }

  // ─── PNG-kort nedlasting ──────────────────────────────────────────────────
  async function downloadStudentCard(sid) {
    const d      = studentData[sid] || {};
    const name   = studentNames[sid] || 'Ukjent elev';
    const lDays  = daysSince(sistAktivDato(d));
    const sDays  = daysSince(d.lastSubmission);
    const batData = moduleCompletionCache.hasOwnProperty(sid) ? moduleCompletionCache[sid] : null;

    const svgStr = buildStudentCardSvg(
      name, lDays, sDays, d.deadlineDelta, d.godkjent, d.totalt,
      d.leksjonerEtter, d.venterVurdering, d.hoppetOver,
      d.missingByMod || {}, batData, d.skippedPerMod || {},
      d.deliveredPerMod || {}, d.activeMods, d.venterPerMod || {}, d.excusedPerMod || {},
      { delivered: d.deliveredForms, missing: d.missingForms, excused: d.excusedForms, future: d.futureForms, spor: sporLinje(sid) }
    );

    const blob = await svgToPng(svgStr);
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = `${name.replace(/[^a-zA-ZæøåÆØÅ0-9 ]/g, '_')}.png`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function xmlEsc(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Avgjør om en manglende oppgave skal få kopieringslenke, ut fra avhukingsboksene i panelet.
  // Kategorier: vanlig oppgave/diskusjon ('oppgaver'), selvrettende NQ ('nqAuto'), essay-NQ ('nqTeacher').
  function inkluderKopiLenke(a) {
    const t = cfg.copyLinkTypes || { oppgaver: true, nqAuto: true, nqTeacher: true };
    if (a.isNQ) return a.nqKind === 'teacher' ? !!t.nqTeacher : !!t.nqAuto;
    return !!t.oppgaver;
  }

  function buildStudentCardSvg(name, lDays, sDays, delta, godkjent, totalt,
      leksjonerEtter, venterVurdering, hoppetOver, missingByMod, batData, skippedPerMod,
      deliveredPerMod, activeMods, venterPerMod, excusedPerMod, forms = {}) {
    const W      = 340;
    const pad    = 14;
    const lineH  = 17;
    const font   = 'Lato, Arial, sans-serif';
    const courseId = getCourseId();

    // Tekstlinjer
    const textLines = [];
    textLines.push({ t: lDays === null ? 'Ingen aktivitet ennå' : `Sist aktiv: ${lDays} dag${lDays===1?'':'er'} siden`, col:'#5f5e5a' });
    textLines.push({ t: sDays === null ? 'Ikke levert oppgaver ennå' : `Innlevert: ${sDays} dag${sDays===1?'':'er'} siden`, col:'#5f5e5a' });

    if (delta === undefined && !totalt) {
      textLines.push({ t: 'Ingen frister i kurset', col: '#888780' });
    } else if (delta === null) {
      textLines.push({ t: 'Har frister — ikke levert', col: '#a32d2d' });
    } else if (totalt > 0) {
      const terskel = cfg.lessonThreshold || 50;
      const pending = venterVurdering || 0;
      textLines.push({ t: `${godkjent} av 15 leksjoner fullført · Terskel: ${terskel}%`, col:'#2c2c2a' });
      if (pending > 0) textLines.push({ t: `${pending} innlevering${pending===1?'':'er'} venter vurdering`, col:'#888780' });
      if (delta > 0)  textLines.push({ t: `I forkant — ${delta} leksjon${delta===1?'':'er'} med fremtidig frist`, col:'#3b6d11' });
      if (leksjonerEtter >= 2) textLines.push({ t: `På etterskudd — ${leksjonerEtter} leksjon${leksjonerEtter===1?'':'er'} etter skoleruta`, col:'#a32d2d' });
    } else {
      textLines.push({ t: 'I rute — ingen leksjoner under terskel', col:'#3b6d11' });
    }
    if (hoppetOver > 0) textLines.push({ t: `${hoppetOver} innlevering${hoppetOver===1?'':'er'} med status Mangler`, col:'#c62828' });

    // Manglende innleveringslenker som tekst (bare for SVG — lenker vises ikke i PNG)
    const linkTextLines = [];
    if (courseId && missingByMod && Object.keys(missingByMod).length > 0) {
      Object.entries(missingByMod).forEach(([modId, asgns]) => {
        const modName = moduleNameMapGlobal[modId] || `Leksjon ${modId}`;
        asgns.forEach(a => {
          if (!inkluderKopiLenke(a)) return;
          const due = a.dueAt ? new Date(a.dueAt).toLocaleDateString('no-NO') : '';
          linkTextLines.push({ t: `${modName}: ${a.name}${due ? ' ('+due+')' : ''}`, col:'#5f5e5a', size:10 });
        });
      });
    }

    // Batteridiagram
    let batParts = null;
    if (batData && batData.length > 0 && batData.some(m => m.total > 0)) {
      const batSvg = makeBatterySvg(batData, skippedPerMod || {}, deliveredPerMod || {}, detectSemesterOffset(), venterPerMod || {}, excusedPerMod || {}, forms);
      batParts = extractSvgContent(batSvg);
    }

    // Beregn høyde
    const headerH = 36;
    const textH   = textLines.length * lineH + 10;
    const linkH   = linkTextLines.length > 0 ? linkTextLines.length * 14 + 20 : 0;
    const batH    = batParts ? batParts.height + 26 : 0;
    const totalH  = headerH + textH + linkH + batH + pad + 20;

    // Bygg SVG
    let defs = '';
    let body = '';

    // Bakgrunn
    body += `<rect width="${W}" height="${totalH}" fill="#fff" rx="7"/>`;
    body += `<rect width="${W}" height="${totalH}" fill="none" stroke="#d3d1c7" stroke-width="1" rx="7"/>`;

    // Topptekst (header)
    body += `<rect width="${W}" height="${headerH}" fill="#eeecea" rx="7"/>`;
    body += `<rect y="${headerH-12}" width="${W}" height="12" fill="#eeecea"/>`;
    body += `<line x1="0" y1="${headerH}" x2="${W}" y2="${headerH}" stroke="#c0beb5" stroke-width="0.5"/>`;
    body += `<text x="${pad}" y="22" font-size="13" font-weight="bold" font-family="${xmlEsc(font)}" fill="#2c2c2a">${xmlEsc(name)}</text>`;

    // Tekstlinjer
    let y = headerH + 14;
    textLines.forEach(line => {
      const size = line.size || 11;
      body += `<text x="${pad}" y="${y}" font-size="${size}" font-family="${xmlEsc(font)}" fill="${line.col}">${xmlEsc(line.t)}</text>`;
      y += lineH;
    });

    // Lenkeliste (bare tekst i PNG)
    if (linkTextLines.length > 0) {
      y += 6;
      body += `<line x1="${pad}" y1="${y}" x2="${W-pad}" y2="${y}" stroke="#e8e6de" stroke-width="0.5"/>`;
      y += 12;
      body += `<text x="${pad}" y="${y}" font-size="10" font-family="${xmlEsc(font)}" fill="#888780">Innleveringsoppgaver med passert frist:</text>`;
      y += 14;
      linkTextLines.forEach(line => {
        body += `<text x="${pad+4}" y="${y}" font-size="10" font-family="${xmlEsc(font)}" fill="${line.col}">${xmlEsc(line.t)}</text>`;
        y += 14;
      });
    }

    // Batteridiagram
    if (batParts) {
      y += 6;
      body += `<line x1="${pad}" y1="${y}" x2="${W-pad}" y2="${y}" stroke="#e8e6de" stroke-width="0.5"/>`;
      y += 12;
      body += `<text x="${pad}" y="${y}" font-size="10" font-family="${xmlEsc(font)}" fill="#888780">Lærestoff sett per leksjon</text>`;
      y += 8;
      defs += batParts.defs;
      body += `<g transform="translate(${pad},${y})">${batParts.inner}</g>`;
    }

    // Tidsstempel nederst
    const ts = norskTidsstempel();
    body += `<text x="${W - pad}" y="${totalH - 6}" font-size="9" font-family="${xmlEsc(font)}" fill="#b4b2a9" text-anchor="end">Hentet ${xmlEsc(ts)}</text>`;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${totalH}"><defs>${defs}</defs>${body}</svg>`;
  }

  // ─── Norsk tidsstempel ─────────────────────────────────────────────────────
  function norskTidsstempel() {
    const n  = new Date();
    const hh = String(n.getHours()).padStart(2, '0');
    const mm = String(n.getMinutes()).padStart(2, '0');
    const dd = String(n.getDate()).padStart(2, '0');
    const mo = String(n.getMonth() + 1).padStart(2, '0');
    return `Kl. ${hh}.${mm} ${dd}.${mo}.${n.getFullYear()}`;
  }

  // Trekker ut defs, inner-innhold, bredde og høyde fra en SVG-streng
  function extractSvgContent(svgStr) {
    const defsM = svgStr.match(/<defs>([\s\S]*?)<\/defs>/);
    const defs  = defsM ? defsM[1] : '';
    const inner = svgStr
      .replace(/<svg[^>]*>/,  '')
      .replace('</svg>', '')
      .replace(/<defs>[\s\S]*?<\/defs>/, '');
    const wM = svgStr.match(/width="(\d+(?:\.\d+)?)"/);
    const hM = svgStr.match(/height="(\d+(?:\.\d+)?)"/);
    return { defs, inner, width: wM ? parseFloat(wM[1]) : 200, height: hM ? parseFloat(hM[1]) : 126 };
  }

  // Konverterer SVG-streng til PNG Blob via canvas
  function svgToPng(svgStr) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svgStr], { type: 'image/svg+xml' });
      const url  = URL.createObjectURL(blob);
      const img  = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale  = window.devicePixelRatio || 1;
        canvas.width  = img.naturalWidth  * scale;
        canvas.height = img.naturalHeight * scale;
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, img.naturalWidth, img.naturalHeight);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        canvas.toBlob(resolve, 'image/png');
      };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }

  // ─── Fargekategori-klassifisering ─────────────────────────────────────────
  function colorCategory(sid) {
    const data  = studentData[sid] || {};
    const lEtter = data.leksjonerEtter;
    // «Leksjoner etter» finnes bare når en frist faktisk er passert. Er ingen frist
    // passert ennå, er lEtter null (eleven har levert noe) eller undefined (eleven
    // har ikke levert noe ennå) — begge betyr «ingen kan være etter ennå», altså
    // nøytral, ikke rød. Et reelt etterslep gir alltid et positivt tall (leksjoner
    // med passert frist minus godkjente), så null/undefined er aldri «bakpå».
    if (lEtter == null) return null; // ingen passerte frister → ingen kategori
    if (lEtter <= 1)    return null; // i rute
    if (lEtter === 2)   return 'green';
    if (lEtter === 3)   return 'yellow';
    return 'red'; // 4+
  }

  // ─── Bygg innhold for kopiering (plain text + HTML med SVG) ──────────────
  function buildCopyContent(name, loginDays, subDays, delta, count, godkjent,
      venterVurdering, totalt, leksjonerEtter, hoppetOver, missingByMod,
      batteryModules, skippedPerMod) {
    const courseId = getCourseId();

    // ─── Tekst-linjer ──
    const fornavn = name ? name.split(' ')[0] : '';
    const lines = [];
    lines.push('📌 Globalskolen: Viktig påminnelse – ønsker svar');
    lines.push('');
    lines.push(`Hei, ${fornavn} og foresatte,`);
    lines.push('');
    lines.push(`Nederst finner dere en oversikt over oppgaver som har status «Mangler» i Canvas. Det er fint om ${fornavn} kan prioritere disse nå, slik at semesteret avsluttes på en god måte.`);
    lines.push('');
    lines.push('Gi gjerne beskjed om når oppgavene blir levert, så vet jeg også at meldingen er mottatt.');
    lines.push('');
    lines.push('Ha en fin uke videre!');
    lines.push('');
    lines.push('Med vennlig hilsen');
    // Lærernavn: den innloggede brukeren (læreren som kopierer), hentet fra
    // /users/self (se hentInnloggetNavn – ENV er utilgjengelig i isolert verden).
    // Ikke elevdata, og går ingen steder eksternt – læreren sender meldingen selv.
    if (innloggetNavn) lines.push(innloggetNavn);

    // Snapshot av introteksten (brev + signatur) FØR lenke-seksjonen bygges på.
    // HTML-intro bygges fra denne, så skillestrek og lenker ikke havner i
    // intro-paragrafene (erstatter den skjøre introLineCount-aritmetikken).
    const introLines = lines.slice();

    // ─── Lenker til manglende oppgaver ──
    const linkLines = [];
    const linkHtmlItems = [];
    if (courseId && missingByMod && Object.keys(missingByMod).length > 0) {
      Object.entries(missingByMod).forEach(([modId, asgns]) => {
        const modName = moduleNameMapGlobal[modId] || `Leksjon ${modId}`;
        const modLines = [];
        const modHtml  = [];
        asgns.forEach(a => {
          if (!inkluderKopiLenke(a)) return;
          const url    = `${location.origin}/courses/${courseId}/assignments/${a.id}`;
          const due    = a.dueAt ? new Date(a.dueAt).toLocaleDateString('no-NO') : '';
          const dueStr = due ? ` (frist: ${due})` : '';
          modLines.push(`  ${a.name}${dueStr}\n  ${url}`);
          modHtml.push(`<li><a href="${url}">${a.name}</a>${due ? ' — <em>frist: ' + due + '</em>' : ''}</li>`);
        });
        if (modLines.length > 0) {
          linkLines.push(`${modName}:`);
          linkLines.push(...modLines);
          linkLines.push(''); // tom linje mellom leksjoner
          linkHtmlItems.push(`<li><strong>${modName}</strong><ul style="margin:2px 0 6px">${modHtml.join('')}</ul></li>`);
        }
      });
    }
    // Moduler-lenke: alltid først i lenke-blokka, før direktelenkene til enkeltoppgaver,
    // så elev/foresatte lett finner hele leksjonsoversikten (08.12.2026).
    const modulerUrl = courseId ? `${location.origin}/courses/${courseId}/modules` : '';
    const modulerLines = modulerUrl
      ? ['', '📚 Lenke til leksjonsoversikten (Moduler) – med alt lærestoffet og alle oppgavene:', modulerUrl]
      : [];
    // Skillestrek: markerer at brevet er slutt og at det under er praktiske
    // referanselenker. Kun når det finnes en lenkeseksjon å skille ut.
    const harLenkeseksjon = modulerLines.length > 0 || linkLines.length > 0;
    if (harLenkeseksjon) {
      lines.push('');
      lines.push('────────────────────');
    }
    if (modulerLines.length) lines.push(...modulerLines);
    if (linkLines.length > 0) {
      lines.push('');
      lines.push('Innleveringsoppgaver med passert frist:');
      lines.push(...linkLines);
    }

    const ts = norskTidsstempel();
    lines.push('');
    lines.push(`Hentet ${ts}`);

    const plainText = lines.join('\n');

    // ─── HTML-versjon ──
    // Bygges fra lines-arrayen (samme kilde som plainText) for å sikre at
    // intro-teksten er identisk enten man limer inn i Canvas, e-post eller Office 365.
    // Lenker legges til som klikkbar <ul> fra linkHtmlItems.
    let htmlBody = '';
    let currentPara = [];
    for (const line of introLines) {
      if (line === '') {
        if (currentPara.length > 0) {
          htmlBody += `<p style="font-family:sans-serif;font-size:13px;font-weight:normal;line-height:1.6;margin:0 0 10px">${currentPara.join('<br>')}</p>`;
          currentPara = [];
        }
      } else {
        currentPara.push(line);
      }
    }
    if (currentPara.length > 0) {
      htmlBody += `<p style="font-family:sans-serif;font-size:13px;font-weight:normal;line-height:1.6;margin:0 0 10px">${currentPara.join('<br>')}</p>`;
    }

    if (harLenkeseksjon) {
      htmlBody += `<hr style="border:none;border-top:1px solid #d0cdc4;margin:14px 0">`;
    }
    if (modulerUrl) {
      htmlBody += `<p style="font-family:sans-serif;font-size:13px;margin:8px 0 4px"><strong>📚 <a href="${modulerUrl}">Leksjonsoversikten (Moduler)</a></strong> – med alt lærestoffet og alle oppgavene</p>`;
    }
    if (linkHtmlItems.length > 0) {
      htmlBody += `<p style="font-family:sans-serif;font-size:13px;margin:8px 0 4px"><strong>Innleveringsoppgaver med passert frist:</strong></p>`;
      htmlBody += `<ul style="font-family:sans-serif;font-size:13px;margin:0;padding-left:20px;line-height:1.7">${linkHtmlItems.join('')}</ul>`;
    }

    htmlBody += `<p style="font-family:sans-serif;font-size:10px;color:#b4b2a9;margin:10px 0 0">Hentet ${ts}</p>`;

    const htmlContent = `<!DOCTYPE html><html><body>${htmlBody}</body></html>`;
    return { plain: plainText, html: htmlContent };
  }

  // ─── Filtrer etter maks godkjente leksjoner ───────────────────────────────
  async function filterByLessonCount(maxGodkjent) {
    const input = document.querySelector('#student-names-filter');
    if (!input) return 0;

    const targets = Object.entries(studentNames)
      .filter(([sid]) => {
        const data = studentData[sid] || {};
        // Elever uten noen leksjondata ekskluderes; de med 0 godkjente inkluderes
        const g = data.godkjent ?? (data.hasDeadlines ? 0 : undefined);
        return g !== undefined && g <= maxGodkjent;
      })
      .map(([, name]) => name.trim().toLowerCase());
    if (targets.length === 0) return 0;

    const filterWrap = input.closest('[class*="Select"]')
      || input.closest('[class*="select"]')
      || input.parentElement?.parentElement;
    if (filterWrap) {
      const removeBtns = filterWrap.querySelectorAll(
        '[class*="close"], [aria-label*="emove"], [aria-label*="jern"], [aria-label*="Clear"]'
      );
      removeBtns.forEach(b => b.click());
      if (removeBtns.length > 0) await new Promise(r => setTimeout(r, 200));
    }

    let clicked = 0;
    for (const targetName of targets) {
      input.click();
      input.focus();
      await new Promise(r => setTimeout(r, 300));
      const listboxId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
      const listbox   = (listboxId ? document.getElementById(listboxId) : null)
        || document.querySelector('[role="listbox"]');
      if (!listbox) break;
      const opt = Array.from(listbox.querySelectorAll('[role="option"]'))
        .find(o => o.textContent.trim().toLowerCase() === targetName);
      if (opt) {
        opt.click();
        await new Promise(r => setTimeout(r, 120));
        clicked++;
      }
    }
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return clicked;
  }

  // ─── Filtrer elevliste i Canvas ────────────────────────────────────────────
  async function filterByColor(category) {
    const input = document.querySelector('#student-names-filter');
    if (!input) return 0;

    const targets = Object.entries(studentNames)
      .filter(([sid]) => colorCategory(sid) === category)
      .map(([, name]) => name.trim().toLowerCase());
    if (targets.length === 0) return 0;

    // Fjern eksisterende valgte elever (klikk fjern-knapper på tags)
    const filterWrap = input.closest('[class*="Select"]')
      || input.closest('[class*="select"]')
      || input.parentElement?.parentElement;
    if (filterWrap) {
      const removeBtns = filterWrap.querySelectorAll(
        '[class*="close"], [aria-label*="emove"], [aria-label*="jern"], [aria-label*="Clear"]'
      );
      removeBtns.forEach(b => b.click());
      if (removeBtns.length > 0) await new Promise(r => setTimeout(r, 200));
    }

    // Åpne og velg én og én elev — dropdown lukker seg etter hvert klikk
    let clicked = 0;
    for (const targetName of targets) {
      input.click();
      input.focus();
      await new Promise(r => setTimeout(r, 300));

      const listboxId = input.getAttribute('aria-controls') || input.getAttribute('aria-owns');
      const listbox   = (listboxId ? document.getElementById(listboxId) : null)
        || document.querySelector('[role="listbox"]');
      if (!listbox) break;

      const opt = Array.from(listbox.querySelectorAll('[role="option"]'))
        .find(o => o.textContent.trim().toLowerCase() === targetName);
      if (opt) {
        opt.click();
        await new Promise(r => setTimeout(r, 120));
        clicked++;
      }
    }

    // Lukk nedtrekkslisten
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return clicked;
  }

  // ─── Nullstill fargefilter i Canvas ────────────────────────────────────────
  async function clearColorFilter() {
    const input = document.querySelector('#student-names-filter');
    if (!input) return 0;

    // Presis selektor for tag-fjernknapper i Instructure UI
    const SEL = '[aria-label*="emove"], [aria-label*="Fjern"], [aria-label*="jern"], [class*="dismiss"]';

    // Klatre oppover DOM-treet til vi finner containeren som har fjernknapper
    let container = input.parentElement;
    for (let up = 0; up < 8 && container && container !== document.body; up++) {
      if (container.querySelector(SEL)) break;
      container = container.parentElement;
    }

    let removed = 0;

    if (container && container.querySelector(SEL)) {
      // Klikk første fjernknapp i loop til ingen er igjen
      for (let attempt = 0; attempt < 60; attempt++) {
        const btn = container.querySelector(SEL);
        if (!btn) break;
        btn.click();
        await new Promise(r => setTimeout(r, 150));
        removed++;
      }
    } else {
      // Fallback: Backspace fjerner siste valgte tag i Instructure UI Select
      const tagCount = Object.keys(studentData).filter(sid => colorCategory(sid) !== null).length;
      if (tagCount === 0) return 0;
      input.focus();
      await new Promise(r => setTimeout(r, 100));
      for (let i = 0; i < Math.min(tagCount, 50); i++) {
        input.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Backspace', code: 'Backspace', keyCode: 8, bubbles: true
        }));
        await new Promise(r => setTimeout(r, 150));
        removed++;
      }
    }

    return removed;
  }

  // ─── Lag 3 — Sanntidssensor ───────────────────────────────────────────────
  // Mottek meldingar frå sensor.js (world: MAIN) og oppdaterer studentData
  // direkte utan full re-fetch. Gjev umiddelbar visuell respons.

  function patchStudentFromSubmission(sid, sub) {
    const student = studentData[sid];
    if (!student) return;

    // Oppdater siste innleveringstidspunkt
    const ts = sub.submitted_at || sub.graded_at;
    if (ts) {
      const d = new Date(ts);
      if (!student.lastSubmission || d > student.lastSubmission) {
        student.lastSubmission = d;
      }
    }

    // Oppdater manglande-sett (handterer både Set og JSON-deserialisert objekt)
    if (sub.assignment_id) {
      if (!(student.subMissingSet instanceof Set)) {
        student.subMissingSet = new Set(Object.keys(student.subMissingSet || {}));
      }
      if (sub.missing === true) {
        student.subMissingSet.add(sub.assignment_id);
      } else if (sub.missing === false) {
        student.subMissingSet.delete(sub.assignment_id);
      }
      // null = Canvas-responsen inneheld ikkje missing-felt — rør ikkje subMissingSet
    }

    // Levert/fritatt nå → ikke lenger framtidsprikk (20.10.2026)
    if (sub.assignment_id && (sub.submitted_at || sub.graded_at || sub.excused === true ||
        ['submitted', 'pending_review', 'graded', 'complete', 'excused'].includes(sub.workflow_state))) {
      if (!(student.levertEllerFritatt instanceof Set)) student.levertEllerFritatt = new Set();
      student.levertEllerFritatt.add(String(sub.assignment_id));
    }

    // Rekn om over/under-streken i batterigrafikken basert på oppdatert subMissingSet
    if (Array.isArray(moduleCompletionCache[sid])) {
      recalcDotsFromModules(sid, moduleCompletionCache[sid]);
    }

    // Oppdater venterVurdering — Canvas kan halde workflow_state='submitted' sjølv etter
    // vurdering (særleg NQ/quiz). Bruk grade/graded_at for å avgjere om det er vurdert.
    const erNåVurdert = !!(sub.grade || sub.graded_at);
    if (erNåVurdert && student.venterVurdering > 0) {
      student.venterVurdering--;
    }

    // Fjern cella frå cache → tvingar re-render av nettopp denne cella
    cellCache.delete(sid);
    updateOverlay();
  }

  async function patchStudentFromModuleCompletion(sid) {
    if (!studentData[sid]) return;
    try {
      const modules = await fetchModuleCompletion(sid);
      moduleCompletionCache[sid] = modules;
      studentData[sid].avgViewPct = calcAvgViewPct(modules, studentData[sid]?.activeMods);
      recalcDotsFromModules(sid, modules);

      // Oppdatert modulcache lever berre i minnet — inga disk-skriving.
    } catch (_) {}
    cellCache.delete(sid);
    updateOverlay();
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data?._cak) return;
    const { type, userId, submission } = event.data;
    if (!userId) return;
    if (type === 'submission') {
      patchStudentFromSubmission(userId, submission);
    } else if (type === 'module_completion') {
      patchStudentFromModuleCompletion(userId);
    }
  });

  // ─── Meldingslytter fra popup ──────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'GET_COLOR_STATS') {
      if (isLoading) {
        sendResponse({ loading: true, green: [], yellow: [], red: [] });
        return true;
      }
      const green = [], yellow = [], red = [];
      for (const sid of Object.keys(studentData)) {
        const cat  = colorCategory(sid);
        const name = studentNames[sid];
        if (!name || !cat) continue;
        if (cat === 'green')  green.push({ sid, name });
        if (cat === 'yellow') yellow.push({ sid, name });
        if (cat === 'red')    red.push({ sid, name });
      }
      sendResponse({ loading: false, green, yellow, red });
      return true;
    }
    if (msg.type === 'GET_SECTIONS') {
      const sections = (typeof ENV !== 'undefined' && ENV.GRADEBOOK_OPTIONS?.sections) || [];
      sendResponse({ sections: sections.map(s => ({ id: String(s.id), name: s.name })) });
      return true;
    }
    if (msg.type === 'SOFT_REFRESH') {
      fetchData(true)
        .then(() => loadModuleCache())
        .then(() => { invalidateCache(); updateOverlay(); sendResponse({ ok: true }); })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (msg.type === 'FILTER_BY_LESSON_COUNT') {
      filterByLessonCount(msg.maxGodkjent).then(count => sendResponse({ count }));
      return true;
    }
    if (msg.type === 'FILTER_BY_COLOR') {
      filterByColor(msg.category).then(count => sendResponse({ count }));
      return true;
    }
    if (msg.type === 'CLEAR_COLOR_FILTER') {
      clearColorFilter().then(removed => sendResponse({ removed }));
      return true;
    }
  });

})();
