const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'accueil.html'), 'utf8');
const mediaSettings = fs.readFileSync(path.join(__dirname, '..', 'medias.html'), 'utf8');
const supercarOverlay = fs.readFileSync(path.join(__dirname, '..', 'overlay-supercar-remorque.html'), 'utf8');
const gryphonOverlay = fs.readFileSync(path.join(__dirname, '..', 'overlay-gryphon-agency.html'), 'utf8');
const crystalChestOverlay = fs.readFileSync(path.join(__dirname, '..', 'overlay-coffre-cristal.html'), 'utf8');
const bocalOverlay = fs.readFileSync(path.join(__dirname, '..', 'overlay-bocal.html'), 'utf8');
const overlayRenderer = fs.readFileSync(path.join(__dirname, '..', 'media-overlay.html'), 'utf8');
const arcadeEffects = fs.readFileSync(path.join(__dirname, '..', 'arcade-effects.js'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '..', 'serveur.js'), 'utf8');
const liveTtsPage = fs.readFileSync(path.join(__dirname, '..', 'live-tts.html'), 'utf8');
const voiceCatalog = require('../voices-catalog.json');
const treasureOverlayRelay = fs.readFileSync(path.join(__dirname, '..', 'arcade-treasure-overlay.html'), 'utf8');
const voiceMaskPage = fs.readFileSync(path.join(__dirname, '..', 'masques-vocaux.html'), 'utf8');
const progressPage = fs.readFileSync(path.join(__dirname, '..', 'progress-overlay.html'), 'utf8');
const faceAvatarApp = fs.readFileSync(path.join(__dirname, '..', 'avatar-face-tracker', 'app.js'), 'utf8');
const overlayPage = homepage.match(/<section id="creator-overlays"[\s\S]*?<\/section>\s*<section id="jeux"/)?.[0] || '';
const expectedStyles = [
    'bocal', 'canape', 'crystal-chest', 'diamond', 'future', 'gingerbread',
    'gryphon', 'haunted', 'jungle', 'sleigh', 'spaceship', 'supercar-remorque'
];

test('overlay gallery shows static posters and loads each animation on request', () => {
    const cards = [...overlayPage.matchAll(/<article class="creator-treasure-choice(?: is-selected)?">([\s\S]*?)<\/article>/g)];
    const styles = cards.map(([, card]) => card.match(/data-treasure-style="([^"]+)"/)?.[1]);

    assert.equal(cards.length, 12);
    assert.deepEqual(styles.sort(), expectedStyles);
    for (const [, card] of cards) {
        assert.match(card, /class="creator-treasure-preview overlay-preview" data-overlay-preview data-preview-src="[^"]+treasurePreview=1/);
        assert.match(card, /class="overlay-preview-poster"[^>]+loading="lazy"/);
        assert.match(card, /data-load-overlay-preview/);
        assert.doesNotMatch(card, /<iframe/);
        assert.match(card, /class="button button-secondary creator-treasure-choice-select"[^>]+aria-pressed=/);
        assert.match(card, /class="creator-treasure-choice-description"/);
        assert.match(card, /data-treasure-card-link="[^"]+"/);
        assert.match(card, /data-treasure-card-url type="url" readonly/);
        assert.match(card, /data-treasure-card-copy disabled/);
    }
});

test('admin-only overlay previews also remain unloaded until requested', () => {
    const adminPreviews = [...homepage.matchAll(/<div id="admin-[^"]+-preview" class="admin-exclusive-overlay-preview overlay-preview"[^>]*>[\s\S]*?<\/div>/g)];

    assert.equal(adminPreviews.length, 4);
    for (const [preview] of adminPreviews) {
        assert.match(preview, /data-preview-src=""/);
        assert.match(preview, /data-preview-title="[^"]+"/);
        assert.match(preview, /data-load-overlay-preview[^>]+disabled/);
        assert.doesNotMatch(preview, /<iframe/);
    }
    assert.match(homepage, /function loadOverlayPreview\(preview\)[\s\S]*?frame\.src = source/);
    assert.match(homepage, /function stopOverlayPreviews\(except = null\)/);
});

test('shared static overlay poster is served with an SVG content type', () => {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images-vitrine', 'overlay-preview-statique.svg')));
    assert.match(server, /\['\/images-vitrine\/overlay-preview-statique\.svg', \[path\.join\(__dirname, 'images-vitrine', 'overlay-preview-statique\.svg'\), 'image\/svg\+xml'\]\]/);
});

test('every Maison Overlay card has its own link and copy button', () => {
    const cards = [...overlayPage.matchAll(/<div class="creator-treasure-card-link" data-treasure-card-link="([^"]+)">([\s\S]*?)<\/div>/g)];
    const settings = overlayPage.match(/<details id="creator-treasure-settings" class="creator-treasure-settings">([\s\S]*?)<\/details>/)?.[0] || '';
    const linkPanels = [...settings.matchAll(/<div class="creator-url-panel" data-treasure-link-style="([^"]+)" hidden>/g)];

    assert.ok(settings);
    assert.equal(cards.length, 12);
    assert.deepEqual(cards.map(([, style]) => style).sort(), expectedStyles);
    for (const [, , card] of cards) {
        assert.match(card, /data-treasure-card-url/);
        assert.match(card, /data-treasure-card-copy disabled/);
    }
    assert.doesNotMatch(settings, /<details[^>]+open/);
    assert.equal(linkPanels.length, 12);
    assert.deepEqual(linkPanels.map(([, style]) => style).sort(), expectedStyles);
});

test('media management has its own page and the carousel is embedded below the overlay gallery', () => {
    const mainNavigation = homepage.match(/<nav class="nav wrap"[\s\S]*?<\/nav>/)?.[0] || '';

    assert.match(mainNavigation, /id="media-nav"[^>]*href="#son-media">Son et Média/);
    assert.doesNotMatch(mainNavigation, /id="carousel-nav"/);
    assert.match(homepage, /<section id="son-media"[\s\S]*?id="creator-media-editor-frame"/);
    assert.doesNotMatch(overlayPage, /creator-media-editor-frame/);
    assert.match(overlayPage, /<section id="creator-carousel-overlay-panel"[\s\S]*?iframe id="creator-carousel-overlay-frame"[^>]+src="\/overlay-carrousel\.html\?embedded=1"/);
    assert.match(homepage, /mediaSection\.hidden = !mediaPageAllowed \|\| !mediaPage;/);
    assert.match(homepage, /if \(creatorCarouselOverlayPanel\.parentElement !== overlayHost\) overlayHost\.appendChild\(creatorCarouselOverlayPanel\)/);
    assert.match(mediaSettings, /html\[data-embedded="true"\] #page-heading/);
});

test('MyInstants is linked from the media page and the overlay page with import instructions', () => {
    assert.match(homepage, /class="creator-myinstants-banner" href="https:\/\/www\.myinstants\.com\/"[^>]*>[\s\S]*?<strong>MyInstants<\/strong>/);
    assert.match(homepage, /href="\/#son-media" target="_top">Son et Média<\/a>/);
    assert.match(mediaSettings, /class="source-link myinstants-banner" href="https:\/\/www\.myinstants\.com\/"/);
    assert.match(mediaSettings, /ouvre la page d’un son précis et copie son adresse\. Colle-la dans le champ ci-dessous/);
});

test('supercar trailer appearance has its own photo, route, and secure Maison gift relay', () => {
    assert.match(overlayPage, /data-treasure-style="supercar-remorque"/);
    assert.match(overlayPage, /data-treasure-card-link="supercar-remorque"/);
    assert.match(overlayPage, /images-vitrine\/supercar-remorque\.png/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images-vitrine', 'supercar-remorque.png')));
    assert.match(server, /\['\/overlay-supercar-remorque\.html', \[path\.join\(__dirname, 'overlay-supercar-remorque\.html'\)/);
    assert.match(server, /\['\/images-vitrine\/supercar-remorque\.png'/);
    assert.match(homepage, /buildTikTokUrl\('supercar-remorque'\)/);
    assert.match(supercarOverlay, /event\.source!==window\.parent\|\|event\.origin!==location\.origin/);
    assert.match(supercarOverlay, /event\.data\?\.type==='GA_GINGERBREAD_GIFT'\)addGift\(event\.data\.gift\)/);
    assert.match(supercarOverlay, /type:'GA_GINGERBREAD_READY'/);
    assert.match(supercarOverlay, /const FL=448/);
    assert.match(supercarOverlay, /if\(p\.y>f\)/);
});

test('Gryphon Agency replacement receives secure gifts and keeps them inside the cuve', () => {
    assert.match(overlayPage, /data-treasure-style="gryphon"/);
    assert.match(treasureOverlayRelay, /houseStyle === 'gryphon'[\s\S]{0,80}\/overlay-gryphon-agency\.html/);
    assert.match(server, /\['\/overlay-gryphon-agency\.html', \[path\.join\(__dirname, 'overlay-gryphon-agency\.html'\)/);
    assert.match(gryphonOverlay, /const embedded = window\.parent !== window;/);
    assert.match(gryphonOverlay, /event\.source !== window\.parent \|\| event\.origin !== window\.parent\.location\.origin/);
    assert.match(gryphonOverlay, /event\.data\.type === "GA_GINGERBREAD_GIFT"[\s\S]*?addGift\(event\.data\.gift\)/);
    assert.match(gryphonOverlay, /event\.data\.type === "GA_GINGERBREAD_RESET"\) reset\(\)/);
    assert.match(gryphonOverlay, /type: "GA_GINGERBREAD_READY".*window\.parent\.location\.origin/);
    assert.match(gryphonOverlay, /q\.get\("treasurePreview"\) === "1"\) later\(\(\) => test\(1\), 900\)/);
    assert.match(gryphonOverlay, /const PILE = \{/);
    assert.match(gryphonOverlay, /const WELL = \{/);
    assert.match(gryphonOverlay, /if \(p\.y > floor - R\)/);
});

test('crystal chest is a Maison Overlay style connected through the secure gift relay', () => {
    assert.match(overlayPage, /data-treasure-style="crystal-chest"/);
    assert.match(overlayPage, /data-treasure-card-link="crystal-chest"/);
    assert.match(overlayPage, /overlay-coffre-cristal\.html\?treasurePreview=1/);
    assert.match(overlayPage, /images-vitrine\/overlay-coffre-cristal\.png/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images-vitrine', 'overlay-coffre-cristal.png')));
    assert.match(server, /\['\/overlay-coffre-cristal\.html', \[path\.join\(__dirname, 'overlay-coffre-cristal\.html'\)/);
    assert.match(server, /\['\/images-vitrine\/overlay-coffre-cristal\.png'/);
    assert.match(treasureOverlayRelay, /houseStyle === 'crystal-chest'[\s\S]{0,80}\/overlay-coffre-cristal\.html/);
    assert.match(crystalChestOverlay, /event\.data\?\.type === "GA_GINGERBREAD_GIFT"[\s\S]*?addGift\(event\.data\.gift\)/);
    assert.match(crystalChestOverlay, /event\.data\?\.type === "GA_GINGERBREAD_RESET"[\s\S]*?resetAll\(\)/);
    assert.match(crystalChestOverlay, /g\.imageUrl/);
    assert.match(crystalChestOverlay, /treasurePreview/);
    assert.doesNotMatch(crystalChestOverlay, /new WebSocket|addEventListener\('click'/);
});

test('bocal receives real TikTok gifts through its distinct secure Maison Overlay link', () => {
    assert.match(overlayPage, /data-treasure-style="bocal"/);
    assert.match(overlayPage, /data-treasure-card-link="bocal"/);
    assert.match(overlayPage, /overlay-bocal\.html\?treasurePreview=1/);
    assert.match(overlayPage, /images-vitrine\/overlay-bocal\.png/);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'images-vitrine', 'overlay-bocal.png')));
    assert.match(server, /\['\/overlay-bocal\.html', \[path\.join\(__dirname, 'overlay-bocal\.html'\)/);
    assert.match(server, /\['\/images-vitrine\/overlay-bocal\.png'/);
    assert.match(homepage, /buildTikTokUrl\('bocal'\)/);
    assert.match(treasureOverlayRelay, /houseStyle === 'bocal'[\s\S]{0,80}\/overlay-bocal\.html/);
    assert.match(bocalOverlay, /data\.type==='GA_GINGERBREAD_GIFT'\)addGift\(data\.gift\)/);
    assert.match(bocalOverlay, /data\.type==='GA_GINGERBREAD_RESET'\)reset\(\)/);
    assert.match(bocalOverlay, /g\.imageUrl/);
    assert.match(bocalOverlay, /preview=new URLSearchParams\(location\.search\)\.get\('treasurePreview'\)==='1'/);
    assert.doesNotMatch(bocalOverlay, /new WebSocket/);
    assert.match(arcadeEffects, /'crystal-chest', 'bocal'/);
});

test('Maison Overlay links apply the adjustable gift threshold and fireworks setting', () => {
    assert.match(homepage, /id="creator-overlay-threshold" type="number" min="1" max="100000" value="10"/);
    assert.match(homepage, /url\.searchParams\.set\('seuil', String\(threshold\)\)/);
    assert.match(homepage, /if \(!overlayCard\.fire\.checked\) url\.searchParams\.set\('feu', '0'\)/);
    assert.match(arcadeEffects, /const treasureGiftThreshold = Number\.isSafeInteger\(requestedTreasureThreshold\)[\s\S]*?: 10;/);
    assert.match(arcadeEffects, /if \(treasureOverlayPage\) config\.bigGiftCoins = treasureGiftThreshold;/);
    assert.match(arcadeEffects, /bigGiftOverlayEnabled = settings\.enabled === true;/);
    assert.match(arcadeEffects, /bigGiftFireworksEnabled = settings\.enabled === true && treasureFireworksEnabled;/);
    assert.match(arcadeEffects, /bigGiftFireworksEnabled = session\.isAdmin !== true;/);
});

test('Maison styles with large gift messages accept the full TikTok payload', () => {
    const styleList = arcadeEffects.match(/const oversizedTreasureGiftStyles = new Set\(\[([\s\S]*?)\]\);/);
    assert.ok(styleList);
    const styles = [...styleList[1].matchAll(/'([^']+)'/g)].map(([, style]) => style).sort();

    assert.deepEqual(styles, [
        'bocal', 'canape', 'crystal-chest', 'diamond', 'future', 'gryphon', 'haunted',
        'jungle', 'sleigh', 'spaceship', 'supercar-remorque'
    ]);
    assert.match(arcadeEffects, /const allowsLargeTreasureGiftMessage = treasureOverlayPage &&/);
    assert.match(arcadeEffects, /const isLargeHouseGift = allowsLargeTreasureGiftMessage &&[\s\S]*?\.test\(raw\);/);
    assert.match(arcadeEffects, /raw\.length > maxLength/);
    assert.match(arcadeEffects, /MAX_HOUSE_GIFT_MESSAGE_LENGTH = 768 \* 1024/);
});

test('gift carousel displays the global catalog and adds newly observed live gifts', () => {
    assert.match(mediaSettings, /return sortAndDeduplicateGiftCatalog\([\s\S]*state\.giftCatalogIsGlobal \? cached : mergeGiftCatalog\(cached\)/);
    assert.match(mediaSettings, /leftValue - rightValue/);
    assert.match(mediaSettings, /seenIds\.has\(id\).*seenNames\.has\(name\)/);
    assert.match(mediaSettings, /data\.type === 'gift' && data\.gift/);
    assert.match(mediaSettings, /data\.gift\.giftImageUrl/);
    assert.match(server, /dbSync\.recordTikTokGift\(messageData\.gift\)/);
    assert.match(server, /dbSync\.upsertTikTokGiftCatalog\(messageData\.gifts\)/);
    assert.match(server, /TIKTOK_GIFT_CATALOG_SYNC_INTERVAL_MS = 14 \* 24 \* 60 \* 60 \* 1000/);
});

test('live gift fireworks use the overlay renderer, with the Maison threshold set to 10 coins', () => {
    assert.match(arcadeEffects, /const config = \{ bigGiftCoins: 100,/);
    assert.match(arcadeEffects, /if \(treasureOverlayPage\) config\.bigGiftCoins = treasureGiftThreshold;/);
    assert.match(arcadeEffects, /const treasureGiftThreshold = Number\.isSafeInteger\(requestedTreasureThreshold\)[\s\S]*?\? requestedTreasureThreshold\s*: 10;/);
    assert.match(arcadeEffects, /async function loadOverlayFirework\(\)/);
    assert.match(arcadeEffects, /overlayFirework\.launch\(\{[\s\S]*?giftId: options && options\.giftId,[\s\S]*?giftName: options && options\.giftName,[\s\S]*?imageUrl: options && options\.imageUrl/);
    assert.match(arcadeEffects, /giftBurst\(\{[\s\S]*?giftId: gift\.giftId,[\s\S]*?giftName: gift\.giftName \|\| gift\.name/);
    assert.match(overlayRenderer, /window\.OverlayFirework\.launch\(/);
    assert.doesNotMatch(arcadeEffects, /fireworks\(rect\.left \+ rect\.width \/ 2/);
});

test('homepage carousel rotates through the visible game catalog and supports manual control', () => {
    assert.match(homepage, /data-hero-carousel-prev/);
    assert.match(homepage, /data-hero-carousel-next/);
    assert.match(homepage, /data-hero-carousel-toggle/);
    assert.match(homepage, /function updateHeroGameShowcase\(cards\)/);
    assert.match(homepage, /showHeroGameSlide\(heroGameSlideIndex \+ 1\);\s*\}, 6500\)/);
    assert.match(homepage, /prefers-reduced-motion: reduce/);
    assert.match(homepage, /updateHeroGameShowcase\(visibleCards\)/);
});

test('creator and live TTS can select every supplied neural voice', () => {
    const voicePanel = homepage.match(/<aside class="admin-card creator-voice-panel"[\s\S]*?<\/aside>/)?.[0] || '';

    assert.match(voicePanel, /<select id="creator-voice-select"/);
    assert.match(homepage, /fetch\('\/api\/tts\/voices'/);
    assert.match(homepage, /localStorage\.setItem\(creatorVoicePreferenceStorageKey, creatorVoiceSelect\.value\)/);
    assert.match(homepage, /voiceId: creatorVoiceSelect\.value, text: message/);
    assert.match(liveTtsPage, /<select id="voice-choice"/);
    assert.match(liveTtsPage, /JSON\.stringify\(\{ voiceId, text: message, token \}\)/);
    assert.match(server, /pathname === '\/api\/tts\/speak'/);
    assert.equal(voiceCatalog.voices.length, 20);
    assert.equal(new Set(voiceCatalog.voices.map(voice => voice.id)).size, 20);
    assert.ok(voiceCatalog.voices.some(voice => voice.id === voiceCatalog.defaultVoice));
    assert.equal(voiceCatalog.primaryAdminVoice, 'vivienne');
});

test('live widgets show static posters and keep their per-widget preview links', () => {
    const gallery = overlayPage.match(/<section id="creator-widget-gallery"[\s\S]*?<\/section>/)?.[0] || '';
    const cards = [...gallery.matchAll(/<article class="creator-widget-card" data-widget-card data-widget-mode="([^"]+)">([\s\S]*?)<\/article>/g)];
    const modes = cards.map(([, mode]) => mode);

    assert.deepEqual(modes, [
        'alerts', 'likes', 'chat', 'leaderboard', 'stats', 'timer', 'wheel', 'carousel',
        'voice-mask', 'face-avatar', 'live-goal', 'sub-goal', 'fireworks'
    ]);
    for (const [, , card] of cards) {
        assert.match(card, /class="creator-widget-preview overlay-preview" data-overlay-preview data-preview-src="[^"]+(?:overlay-preview\.html|masques-vocaux\.html|avatar-face-tracker\/index\.html|progress-overlay\.html)/);
        assert.match(card, /class="overlay-preview-poster"[^>]+loading="lazy"/);
        assert.match(card, /data-load-overlay-preview/);
        assert.doesNotMatch(card, /<iframe/);
        assert.match(card, /data-widget-url/);
        assert.match(card, /data-widget-copy/);
        assert.match(card, /data-widget-preview-link/);
    }
    assert.match(gallery, /data-widget-wheel-items/);
    assert.match(gallery, /data-widget-param="seconds"/);
    assert.match(gallery, /data-widget-param="rows"/);
    assert.match(gallery, /data-open-media-editor/);
    assert.match(gallery, /data-widget-mask/);
    assert.match(gallery, /data-open-voice-mask/);
    assert.match(gallery, /data-open-face-avatar-studio/);
    assert.match(gallery, /data-widget-mode="live-goal"[\s\S]*?goal=live/);
    assert.match(gallery, /data-widget-mode="sub-goal"[\s\S]*?goal=sub/);
    assert.doesNotMatch(gallery, /data-widget-mode="progress"/);
});

test('Live Goal and Sub Goal links display independent progress bars', () => {
    assert.match(homepage, /id="creator-progress-live-url"/);
    assert.match(homepage, /id="creator-progress-sub-url"/);
    assert.match(progressPage, /<h1 class="widget-title">Live Goal<\/h1>/);
    assert.match(progressPage, /<h2 class="widget-title">Sub Goal<\/h2>/);
    assert.match(homepage, /progressLinks:\s*\{\s*live:\s*\{/);
    assert.match(homepage, /url\.searchParams\.set\('goal', goal\)/);
    assert.match(homepage, /mode === 'live-goal' \? 'live' : 'sub'/);
    assert.match(homepage, /progress-overlay\.html\?token=\$\{encodeURIComponent\(token\)\}&goal=\$\{params\.get\('goal'\)\}&statut=0/);
    assert.doesNotMatch(homepage, /id="creator-progress-url"/);
    assert.match(progressPage, /const goalMode = \['live', 'sub'\]\.includes\(requestedGoal\) \? requestedGoal : 'all';/);
    assert.match(progressPage, /element\.hidden = !selectedGoal \|\| \(!enabled && !editMode\);/);
    assert.match(progressPage, /if \(goalMode !== 'sub'\) enqueueLikeAvatars/);
});

test('Maison Overlay cards use the same compact responsive size as widget cards', () => {
    assert.match(homepage, /\.creator-treasure-choices \{[^}]*repeat\(auto-fit,minmax\(min\(100%,260px\),1fr\)\); gap: 13px;/);
    assert.match(homepage, /\.creator-treasure-preview \{[^}]*aspect-ratio: 16 \/ 9;/);
    assert.doesNotMatch(homepage, /@media \(max-width: 760px\) \{\s*\.creator-treasure-choices \{ grid-template-columns: 1fr;/);
});

test('widget previews are public demos without a relay connection and the wheel responds to gifts', () => {
    assert.match(server, /\['\/overlay-preview\.html', \[path\.join\(__dirname, 'media-overlay\.html'\)/);
    assert.match(overlayRenderer, /const previewMode = params\.get\('preview'\) === '1'/);
    assert.match(overlayRenderer, /if \(previewMode\) return;\s*try \{/);
    assert.match(overlayRenderer, /if \(previewMode\) setStatus\('Aperçu animé · aucun direct connecté'\);\s*else connect\(\);/);
    assert.match(overlayRenderer, /showWheelOverlay && data\.type === 'gift' && data\.gift/);
    assert.match(overlayRenderer, /\.wheel-svg \{[^}]*pointer-events: none;/);
});

test('firework thumbnails are silent until enlarged and stay silent in background tabs', () => {
    const widgetPreviews = [...overlayPage.matchAll(/<div class="creator-widget-preview overlay-preview"[^>]+>/g)].map(([preview]) => preview);
    const alertPreview = widgetPreviews.find(preview => preview.includes('mode=alerts')) || '';
    const fireworkPreview = widgetPreviews.find(preview => preview.includes('mode=fireworks')) || '';

    assert.ok(alertPreview);
    assert.ok(fireworkPreview);
    assert.doesNotMatch(alertPreview, /sound=1/);
    assert.doesNotMatch(fireworkPreview, /sound=1/);
    assert.doesNotMatch(alertPreview, /&amp;amp;/);
    assert.doesNotMatch(fireworkPreview, /&amp;amp;/);
    assert.match(homepage, /if \(mode === 'alerts' \|\| mode === 'fireworks'\) previewParams\.set\('sound', '1'\)/);
    assert.match(overlayRenderer, /volume: previewMode && \(params\.get\('sound'\) !== '1' \|\| document\.visibilityState !== 'visible'\) \? 0 : undefined/);
});

test('mask, avatar, and goal previews animate sample data without private live connections', () => {
    assert.match(voiceMaskPage, /const demoMode = params\.get\('demo'\) === '1'/);
    assert.match(voiceMaskPage, /if \(demoMode\) \{[\s\S]*?setInterval\(updateDemoPose, 80\)[\s\S]*?\} else \{\s*connectSocket\(\);/);
    assert.match(progressPage, /const previewMode = params\.get\('preview'\) === '1'/);
    assert.match(progressPage, /if \(previewMode\) \{[\s\S]*?counters = \{ roomId: 'preview', likes: 23800, subs: 4 \}[\s\S]*?setInterval\([\s\S]*?\);\s*\} else \{\s*readCounters\(\);/);
    assert.match(faceAvatarApp, /const isDemoMode = query\.get\("demo"\) === "1"/);
    assert.match(faceAvatarApp, /if \(isDemoMode\) \{\s*await loadAvatar\("\.\/assets\/luffy\.vrm", "Luffy"\)/);
    assert.match(faceAvatarApp, /if \(isDemoMode && avatarModel\) \{[\s\S]*?applyFaceExpressions\(\);/);
    assert.match(server, /const previewOnly = requestUrl\.searchParams\.get\('preview'\) === '1' &&\s*!requestUrl\.searchParams\.has\('token'\) &&\s*!requestUrl\.searchParams\.has\('edit'\)/);
});

test('fireworks have a dedicated mode with an animated public demo and gift threshold', () => {
    assert.match(overlayRenderer, /'fireworks'\]\.includes\(requestedMode\)/);
    assert.match(overlayRenderer, /showFireworkOverlay && data\.type === 'gift'[\s\S]*?Number\(data\.gift\.coinCount\) >= fireworkThreshold/);
    assert.match(overlayRenderer, /\(showAlertOverlay \|\| showFireworkOverlay\) && params\.get\('test'\) === '1'/);
    assert.match(overlayRenderer, /if \(!showFireworkOverlay\) loadAlerts\(\);/);
    assert.match(server, /\['alerts', 'fireworks'\]\.includes\(requestUrl\.searchParams\.get\('mode'\)\)/);
});
