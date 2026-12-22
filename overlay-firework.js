// Overlay feu d'artifice : portrait en fusée, explosion, cadeau reformé et nom révélé.
(function () {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:5';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const effects = [];
    const imageCache = new Map();
    const MAX_EFFECTS = 6;
    const ROCKET = 0.9, BURST_HOLD = 1.8, GATHER = 0.75, TOTAL = 6.3;
    const FIREWORK_STYLES = ['peony', 'star', 'rain', 'ring', 'palm', 'willow', 'brocade'];
    const FIREWORK_COLORS = [
        ['#ff4a68', '#42ee9b', '#ffd84d', '#fff8df'],
        ['#ffe04a', '#9cf04c', '#ff914d', '#fffbed'],
        ['#42efbd', '#48cfff', '#ff547e', '#f8fff4'],
        ['#ffb93d', '#54e68a', '#ff5d53', '#fff6d4']
    ];
    const giftFireworkStyles = new Map();
    let nextFireworkStyle = 0;

    function resize() {
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(innerWidth * ratio);
        canvas.height = Math.round(innerHeight * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    addEventListener('resize', resize);
    resize();

    function loadImage(url) {
        if (!url) return null;
        if (imageCache.has(url)) return imageCache.get(url);
        const image = new Image();
        image.referrerPolicy = 'no-referrer';
        image.onerror = () => { image.failed = true; };
        image.src = url;
        imageCache.set(url, image);
        if (imageCache.size > 60) imageCache.delete(imageCache.keys().next().value);
        return image;
    }

    const easeOut = t => 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);

    function fireworkStyleFor(giftId, giftName) {
        const key = giftId !== null && giftId !== undefined
            ? `id:${giftId}`
            : String(giftName || '').trim().toLocaleLowerCase('fr-FR');
        if (key && giftFireworkStyles.has(key)) return giftFireworkStyles.get(key);
        const styleIndex = nextFireworkStyle++ % FIREWORK_STYLES.length;
        if (key) {
            giftFireworkStyles.set(key, styleIndex);
            if (giftFireworkStyles.size > 200) {
                giftFireworkStyles.delete(giftFireworkStyles.keys().next().value);
            }
        }
        return styleIndex;
    }

    function createFirework(type, x, y, delay, scale) {
        const colors = type === 'peony'
            ? ['#ff4a68', '#42ee9b', '#42ee9b', '#fff8df']
            : type === 'star' || type === 'ring' || type === 'rain' || type === 'willow' || type === 'brocade'
                ? ['#ffe96b', '#ffd147', '#ffad3d', '#fff8dc']
                : FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)];
        const count = type === 'peony' ? 96 : type === 'star' ? 84 : type === 'rain' ? 70 : type === 'brocade' ? 68 : 58;
        const sparks = [];
        for (let i = 0; i < count; i++) {
            const ratio = i / count;
            let angle = Math.PI * 2 * Math.random();
            let reach = 0.76 + Math.random() * 0.24;
            let fall = 0.055 + Math.random() * 0.035;
            let trail = type !== 'peony';
            let sparkle = i % 8 === 0;
            let starGlyph = false;
            if (type === 'star') {
                const edgePosition = ratio * 10;
                const edge = Math.floor(edgePosition);
                const fraction = edgePosition - edge;
                const point = vertex => {
                    const radius = vertex % 2 === 0 ? 1 : 0.43;
                    const vertexAngle = -Math.PI / 2 + vertex * Math.PI / 5;
                    return [Math.cos(vertexAngle) * radius, Math.sin(vertexAngle) * radius];
                };
                const from = point(edge);
                const to = point(edge + 1);
                const targetX = from[0] + (to[0] - from[0]) * fraction + (Math.random() - 0.5) * 0.025;
                const targetY = from[1] + (to[1] - from[1]) * fraction + (Math.random() - 0.5) * 0.025;
                reach = Math.hypot(targetX, targetY);
                angle = Math.atan2(targetY, targetX);
                sparkle = i % 5 === 0;
            } else if (type === 'rain') {
                angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.15;
                reach = 0.55 + Math.random() * 0.45;
                fall = 0.2 + Math.random() * 0.13;
                sparkle = i % 5 === 0;
            } else if (type === 'ring') {
                angle = Math.PI * 2 * ratio + (Math.random() - 0.5) * 0.11;
                reach = 0.94 + Math.random() * 0.06;
                fall = 0.035 + Math.random() * 0.025;
                sparkle = i % 5 === 0;
                starGlyph = i % 10 === 0;
            } else if (type === 'peony') {
                reach = 0.12 + Math.random() * 0.88;
            } else if (type === 'willow') {
                reach = 0.56 + Math.random() * 0.44;
                fall = 0.17 + Math.random() * 0.1;
                sparkle = i % 5 === 0;
            } else if (type === 'palm') {
                angle = -Math.PI / 2 + (ratio - 0.5) * Math.PI * 1.25;
                reach = 0.78 + Math.random() * 0.22;
                fall = 0.11 + Math.random() * 0.07;
            } else if (type === 'brocade') {
                reach = 0.84 + Math.random() * 0.16;
                fall = 0.12 + Math.random() * 0.08;
                sparkle = i % 4 === 0;
            }
            const color = i % 7 === 0 ? colors[3] : colors[Math.floor(Math.random() * 3)];
            const rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16)).join(',');
            sparks.push({
                angle,
                reach,
                fall,
                trail,
                sparkle,
                starGlyph,
                tailDuration: type === 'willow' || type === 'brocade'
                    ? 0.65 + Math.random() * 0.2
                    : type === 'rain' ? 0.5 + Math.random() * 0.18
                        : type === 'palm' ? 0.32 + Math.random() * 0.18
                            : type === 'star' ? 0.18 + Math.random() * 0.12
                                : type === 'ring' ? 0.1 + Math.random() * 0.12
                                    : 0.08 + Math.random() * 0.1,
                size: Math.max(1.2, scale * (0.0038 + Math.random() * 0.0048)),
                color,
                rgb
            });
        }
        const flashColor = colors[0];
        const flashRgb = [1, 3, 5].map(index => parseInt(flashColor.slice(index, index + 2), 16)).join(',');
        return {
            type, x, y, delay, duration: BURST_HOLD + GATHER, radius: scale * 0.19, flashRgb,
            ellipseY: type === 'ring' ? 0.62 : 1,
            rotation: type === 'ring' ? Math.random() * Math.PI : 0,
            sparks,
            smoke: Array.from({ length: 10 }, () => ({
                angle: Math.random() * Math.PI * 2,
                reach: 0.18 + Math.random() * 0.62,
                size: scale * (0.008 + Math.random() * 0.012),
                delay: Math.random() * 0.16
            }))
        };
    }

    function drawFirework(burst, elapsed, gatherX, gatherY) {
        if (elapsed < 0 || elapsed > burst.duration) return;
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';

        for (const puff of burst.smoke) {
            const age = elapsed - puff.delay;
            if (age <= 0 || age >= 1.6) continue;
            const drift = burst.radius * puff.reach * (1 - Math.exp(-age * 2.4));
            const x = burst.x + Math.cos(puff.angle) * drift;
            const y = burst.y + Math.sin(puff.angle) * drift + age * age * burst.radius * 0.06;
            const radius = puff.size * (0.4 + age * 1.2);
            const opacity = 0.11 * (1 - age / 1.6);
            const cloud = ctx.createRadialGradient(x, y, 0, x, y, radius);
            cloud.addColorStop(0, `rgba(190,196,205,${opacity})`);
            cloud.addColorStop(0.55, `rgba(165,174,184,${opacity * 0.45})`);
            cloud.addColorStop(1, 'rgba(165,174,184,0)');
            ctx.fillStyle = cloud;
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.globalCompositeOperation = 'lighter';

        if (elapsed < 0.2) {
            const flashProgress = elapsed / 0.2;
            const flashRadius = burst.radius * (0.04 + flashProgress * 0.34);
            const flash = ctx.createRadialGradient(burst.x, burst.y, 0, burst.x, burst.y, flashRadius);
            flash.addColorStop(0, `rgba(255,255,239,${0.9 * (1 - flashProgress)})`);
            flash.addColorStop(0.2, `rgba(${burst.flashRgb},${0.58 * (1 - flashProgress)})`);
            flash.addColorStop(1, `rgba(${burst.flashRgb},0)`);
            ctx.fillStyle = flash;
            ctx.beginPath();
            ctx.arc(burst.x, burst.y, flashRadius, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = (1 - flashProgress) * 0.7;
            ctx.strokeStyle = `rgba(255,246,203,${1 - flashProgress})`;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(burst.x, burst.y, flashRadius * 0.82, 0, Math.PI * 2);
            ctx.stroke();
        }

        const holdAge = Math.min(elapsed, BURST_HOLD);
        const flight = 1 - Math.exp(-holdAge * 5);
        const gatherProgress = easeOut((elapsed - BURST_HOLD) / GATHER);
        const fade = elapsed <= BURST_HOLD ? 1 : 1 - gatherProgress;
        const rotationCos = Math.cos(burst.rotation);
        const rotationSin = Math.sin(burst.rotation);

        for (const spark of burst.sparks) {
            const positionAt = age => {
                const ageInBurst = Math.min(age, BURST_HOLD);
                const distance = burst.radius * spark.reach * (1 - Math.exp(-ageInBurst * 5));
                const fall = Math.max(0, age - 0.12) ** 2 * burst.radius * spark.fall * 0.45;
                const localX = Math.cos(spark.angle) * distance;
                const localY = Math.sin(spark.angle) * distance * burst.ellipseY;
                const outX = burst.x + localX * rotationCos - localY * rotationSin;
                const outY = burst.y + localX * rotationSin + localY * rotationCos + fall;
                const gather = easeOut((age - BURST_HOLD) / GATHER);
                const dx = (outX - gatherX) * (1 - gather);
                const dy = (outY - gatherY) * (1 - gather);
                const swirl = gather * (1.5 + spark.reach * 2.5);
                return {
                    x: gatherX + dx * Math.cos(swirl) - dy * Math.sin(swirl),
                    y: gatherY + dx * Math.sin(swirl) + dy * Math.cos(swirl)
                };
            };
            const point = positionAt(elapsed);
            const tailAge = Math.max(0, elapsed - spark.tailDuration);
            const tail = positionAt(tailAge);
            const flicker = 0.72 + 0.28 * Math.sin(elapsed * 23 + spark.angle * 4);
            const alpha = fade * flicker;

            if (spark.trail && elapsed > 0.025) {
                const trail = ctx.createLinearGradient(tail.x, tail.y, point.x, point.y);
                trail.addColorStop(0, `rgba(${spark.rgb},0)`);
                trail.addColorStop(1, `rgba(${spark.rgb},${0.82 * alpha})`);
                ctx.globalAlpha = 1;
                ctx.strokeStyle = trail;
                ctx.lineWidth = Math.max(0.8, spark.size * 0.8);
                ctx.shadowColor = spark.color;
                ctx.shadowBlur = spark.size * 2.5;
                ctx.beginPath();
                ctx.moveTo(tail.x, tail.y);
                ctx.lineTo(point.x, point.y);
                ctx.stroke();
            }

            ctx.globalAlpha = alpha;
            ctx.fillStyle = spark.color;
            ctx.shadowColor = spark.color;
            ctx.shadowBlur = spark.size * 3.5;
            ctx.beginPath();
            ctx.arc(point.x, point.y, spark.size, 0, Math.PI * 2);
            ctx.fill();

            if (spark.sparkle) {
                ctx.strokeStyle = '#fff8dc';
                ctx.lineWidth = Math.max(0.7, spark.size * 0.28);
                ctx.shadowColor = '#fff5c8';
                ctx.shadowBlur = spark.size * 4;
                ctx.beginPath();
                ctx.moveTo(point.x - spark.size * 1.8, point.y);
                ctx.lineTo(point.x + spark.size * 1.8, point.y);
                ctx.moveTo(point.x, point.y - spark.size * 1.8);
                ctx.lineTo(point.x, point.y + spark.size * 1.8);
                ctx.stroke();
            }
            if (spark.starGlyph) {
                drawStar(point.x, point.y, spark.size * 2.2, elapsed * 2 + spark.angle);
            }
        }
        ctx.restore();
    }

    function drawStar(x, y, size, rotation) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
            const radius = i % 2 ? size * 0.45 : size;
            const angle = Math.PI / 5 * i - Math.PI / 2;
            ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
        }
        ctx.closePath();
        ctx.fillStyle = '#ffd93b';
        ctx.shadowColor = '#ffb300';
        ctx.shadowBlur = 8;
        ctx.fill();
        ctx.restore();
    }

    function drawIcon(image, x, y, size, rotation) {
        if (image && image.complete && !image.failed && image.naturalWidth) {
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(rotation);
            ctx.drawImage(image, -size, -size, size * 2, size * 2);
            ctx.restore();
        } else {
            drawStar(x, y, size, rotation);
        }
    }

    function drawAvatar(image, x, y, size, rotation, name) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation);
        ctx.beginPath();
        ctx.arc(0, 0, size, 0, Math.PI * 2);
        ctx.clip();
        if (image && image.complete && !image.failed && image.naturalWidth) {
            ctx.drawImage(image, -size, -size, size * 2, size * 2);
        } else {
            const gradient = ctx.createLinearGradient(-size, -size, size, size);
            gradient.addColorStop(0, '#ff4f9a');
            gradient.addColorStop(1, '#7237d7');
            ctx.fillStyle = gradient;
            ctx.fillRect(-size, -size, size * 2, size * 2);
            ctx.fillStyle = '#fff';
            ctx.font = `900 ${size}px Arial,sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText((String(name || '?').replace(/^@/, '')[0] || '?').toUpperCase(), 0, 1);
        }
        ctx.restore();

        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.arc(0, 0, size, 0, Math.PI * 2);
        ctx.strokeStyle = '#fff3a6';
        ctx.lineWidth = Math.max(2, size * 0.13);
        ctx.shadowColor = '#ffdb4d';
        ctx.shadowBlur = size * 0.55;
        ctx.stroke();
        ctx.restore();
    }

    function rocketPoint(fx, progress) {
        const p = easeOut(progress);
        const inverse = 1 - p;
        return {
            x: inverse * inverse * fx.startX + 2 * inverse * p * fx.controlX + p * p * fx.x,
            y: inverse * inverse * fx.startY + 2 * inverse * p * fx.controlY + p * p * fx.y
        };
    }

    function drawRocket(fx, progress, scale, now) {
        const point = rocketPoint(fx, progress);
        const trailStart = Math.max(0, progress - 0.28);
        const gradient = ctx.createLinearGradient(
            rocketPoint(fx, trailStart).x, rocketPoint(fx, trailStart).y,
            point.x, point.y
        );
        gradient.addColorStop(0, 'rgba(255,118,32,0)');
        gradient.addColorStop(0.65, 'rgba(255,174,59,0.42)');
        gradient.addColorStop(1, 'rgba(255,246,190,0.95)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        for (let i = 0; i <= 12; i++) {
            const p = trailStart + (progress - trailStart) * i / 12;
            const sample = rocketPoint(fx, p);
            if (i === 0) ctx.moveTo(sample.x, sample.y);
            else ctx.lineTo(sample.x, sample.y);
        }
        ctx.strokeStyle = gradient;
        ctx.lineWidth = Math.max(2, scale * 0.009);
        ctx.shadowColor = '#ffb942';
        ctx.shadowBlur = scale * 0.035;
        ctx.stroke();

        for (let ember = 0; ember < 12; ember++) {
            const p = Math.max(0, progress - (ember + 1) * 0.018);
            const sample = rocketPoint(fx, p);
            const flicker = 0.25 + 0.55 * Math.abs(Math.sin(now * 0.021 + ember * 2.4 + fx.seed));
            ctx.globalAlpha = flicker;
            ctx.fillStyle = ember % 4 ? '#ff9b35' : '#fff1aa';
            ctx.beginPath();
            ctx.arc(
                sample.x + Math.sin(now * 0.014 + ember) * scale * 0.009,
                sample.y + Math.cos(now * 0.017 + ember * 1.7) * scale * 0.009,
                Math.max(1, scale * (0.002 + (11 - ember) * 0.00035)),
                0, Math.PI * 2
            );
            ctx.fill();
        }
        ctx.restore();

        const headSize = Math.max(15, scale * 0.036);
        ctx.save();
        ctx.shadowColor = '#ffb942';
        ctx.shadowBlur = scale * 0.04;
        drawAvatar(fx.avatar, point.x, point.y, headSize, 0, fx.name);
        ctx.restore();
    }

    function drawName(text, x, y, size, progress, alpha) {
        if (!text || progress <= 0 || alpha <= 0) return;
        const visibleLength = Math.min(text.length, Math.ceil(text.length * progress));
        const visibleText = text.slice(0, visibleLength);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = `700 ${size}px Arial,sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        const fullWidth = ctx.measureText(text).width;
        const startX = x - fullWidth / 2;
        let currentX = startX;
        for (let i = 0; i < visibleText.length; i++) {
            const letter = visibleText[i];
            ctx.shadowColor = '#ffdb4d';
            ctx.shadowBlur = size * 0.55;
            ctx.fillStyle = '#fff8df';
            ctx.fillText(letter, currentX, y);
            currentX += ctx.measureText(letter).width;
        }
        if (progress < 1 && visibleText) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = '#fffde7';
            ctx.shadowColor = '#fff1a6';
            ctx.shadowBlur = size;
            ctx.beginPath();
            ctx.arc(currentX, y, Math.max(2, size * 0.12), 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }

    function frame(now) {
        ctx.clearRect(0, 0, innerWidth, innerHeight);
        for (let i = effects.length - 1; i >= 0; i--) {
            const fx = effects[i];
            const t = (now - fx.start) / 1000;
            if (t >= TOTAL) { effects.splice(i, 1); continue; }
            const scale = Math.min(innerWidth, innerHeight);

            if (t < ROCKET) {
                drawRocket(fx, t / ROCKET, scale, now);
                continue;
            }

            const b = t - ROCKET;
            for (const burst of fx.bursts) drawFirework(burst, b - burst.delay, fx.x, fx.y);

            const avatarRadius = Math.max(28, scale * 0.085);
            const giftSize = Math.max(14, scale * 0.055);
            const giftProgress = easeOut((b - BURST_HOLD - 0.12) / 0.65);
            const swapProgress = easeOut((b - 3.05) / 0.82);
            const avatarProgress = easeOut((b - 3.05) / 0.82);
            const avatarAlpha = easeOut((b - 3.05) / 0.22);
            const fade = b < 4.75 ? 1 : Math.max(0, 1 - (b - 4.75) / 0.55);
            const pulseAge = Math.max(0, b - (BURST_HOLD + GATHER));
            const pulse = pulseAge < 0.72 ? 1 + 0.2 * Math.sin(Math.PI * pulseAge / 0.72) : 1;
            const giftX = fx.x + avatarRadius * 0.72 * swapProgress;
            const giftY = fx.y + avatarRadius * 0.7 * swapProgress;
            const displayedGiftSize = giftSize * (1 - 0.48 * swapProgress) *
                (giftProgress < 1 ? Math.max(0.08, giftProgress) : pulse);

            if (avatarAlpha > 0 && fade > 0) {
                const avatarScale = 0.16 + 0.84 * avatarProgress;
                const finalRadius = avatarRadius * avatarScale;
                ctx.save();
                ctx.globalAlpha = avatarAlpha * fade;
                ctx.beginPath();
                ctx.arc(fx.x, fx.y, finalRadius + 7, 0, Math.PI * 2);
                ctx.strokeStyle = '#fff2a1';
                ctx.lineWidth = 2;
                ctx.shadowColor = '#ffcf45';
                ctx.shadowBlur = 20;
                ctx.stroke();
                drawAvatar(fx.avatar, fx.x, fx.y, finalRadius, 0, fx.name);
                ctx.restore();
            }

            if (giftProgress > 0 && fade > 0) {
                ctx.save();
                ctx.globalAlpha = Math.min(1, giftProgress + 0.15) * fade;
                if (swapProgress > 0.55) {
                    ctx.beginPath();
                    ctx.arc(giftX, giftY, displayedGiftSize * 1.18, 0, Math.PI * 2);
                    ctx.fillStyle = 'rgba(16,20,29,0.88)';
                    ctx.fill();
                    ctx.strokeStyle = '#fff0a5';
                    ctx.lineWidth = Math.max(1.5, scale * 0.003);
                    ctx.stroke();
                }
                ctx.shadowColor = '#ffd95b';
                ctx.shadowBlur = displayedGiftSize * 0.8;
                drawIcon(fx.image, giftX, giftY, displayedGiftSize, 0);
                ctx.restore();
            }

            const nameProgress = Math.min(1, Math.max(0, (b - 3.92) / 0.72));
            if (nameProgress > 0) {
                drawName(fx.name, fx.x, fx.y + avatarRadius + scale * 0.065,
                    Math.max(17, scale * 0.052), nameProgress, avatarAlpha * fade);
            }
        }
        if (effects.length) requestAnimationFrame(frame);
        else running = false;
    }

    let running = false;
    let audioContext = null;
    let noiseBuffer = null;
    let audioResumeWarningShown = false;

    function getNoiseBuffer() {
        if (noiseBuffer) return noiseBuffer;
        const sampleRate = audioContext.sampleRate;
        noiseBuffer = audioContext.createBuffer(1, Math.ceil(sampleRate * 1.5), sampleRate);
        const samples = noiseBuffer.getChannelData(0);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
        return noiseBuffer;
    }

    function resumeAudioContext() {
        if (!audioContext || audioContext.state !== 'suspended') return;
        audioContext.resume().catch(error => {
            if (audioResumeWarningShown) return;
            audioResumeWarningShown = true;
            console.warn('Impossible de réactiver le son du feu d’artifice :', error);
        });
    }

    function unlockAudio() {
        try {
            audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
            audioResumeWarningShown = false;
            resumeAudioContext();
        } catch (error) {
            console.warn('Son du feu d’artifice indisponible :', error);
        }
    }

    addEventListener('pointerdown', unlockAudio, { passive: true });
    addEventListener('keydown', unlockAudio);

    function addNoiseLayer(start, output, type, fromFrequency, toFrequency, peak, duration, attack) {
        const source = audioContext.createBufferSource();
        const filter = audioContext.createBiquadFilter();
        const gain = audioContext.createGain();
        source.buffer = getNoiseBuffer();
        filter.type = type;
        filter.frequency.setValueAtTime(fromFrequency, start);
        filter.frequency.exponentialRampToValueAtTime(toFrequency, start + duration);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        source.connect(filter).connect(gain).connect(output);
        source.start(start);
        source.stop(start + duration + 0.02);
    }

    function pop(volume, intensity = 1) {
        if (!volume) return;
        try {
            audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
            if (audioContext.state !== 'running') {
                resumeAudioContext();
                return;
            }
            const start = audioContext.currentTime;
            const level = Math.min(1, Math.max(0, Number(volume) || 0)) *
                Math.min(1, Math.max(0, intensity));
            const output = audioContext.createGain();
            output.gain.setValueAtTime(level, start);
            output.connect(audioContext.destination);

            addNoiseLayer(start, output, 'highpass', 1800, 650, 0.85, 0.32, 0.004);
            addNoiseLayer(start, output, 'lowpass', 420, 90, 0.7, 0.9, 0.012);
            addNoiseLayer(start + 0.025, output, 'highpass', 5200, 1200, 0.24, 1.35, 0.035);

            const boom = audioContext.createOscillator();
            const boomGain = audioContext.createGain();
            boom.type = 'sine';
            boom.frequency.setValueAtTime(115, start);
            boom.frequency.exponentialRampToValueAtTime(38, start + 0.34);
            boomGain.gain.setValueAtTime(0.0001, start);
            boomGain.gain.exponentialRampToValueAtTime(0.68, start + 0.009);
            boomGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.82);
            boom.connect(boomGain).connect(output);
            boom.start(start);
            boom.stop(start + 0.84);
        } catch (error) {
            console.warn('Son du feu d’artifice indisponible :', error);
        }
    }

    window.OverlayFirework = {
        clear() {
            effects.length = 0;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            if (audioContext?.state === 'running') {
                audioContext.suspend().catch(error => {
                    console.warn('Impossible d’arrêter le son du feu d’artifice.', error);
                });
            }
        },
        launch({ name, giftId, giftName, imageUrl, avatarUrl, volume = 0.15 } = {}) {
            if (effects.length >= MAX_EFFECTS) return;
            const x = innerWidth * 0.5;
            const y = innerHeight * 0.5;
            const scale = Math.min(innerWidth, innerHeight);
            const radius = scale * 0.12;
            const styleIndex = fireworkStyleFor(giftId, giftName);
            const burstAngle = -Math.PI / 2 + styleIndex * Math.PI * 2 / FIREWORK_STYLES.length;
            const direction = styleIndex % 2 ? 1 : -1;
            const bursts = [createFirework(FIREWORK_STYLES[styleIndex],
                x + Math.cos(burstAngle) * radius,
                y + Math.sin(burstAngle) * radius,
                0, scale)];
            effects.push({
                start: performance.now(),
                x,
                y,
                startX: x + direction * scale * 0.24,
                startY: innerHeight + scale * 0.08,
                controlX: x + direction * scale * 0.3,
                controlY: innerHeight * 0.56,
                seed: Math.random() * Math.PI * 2,
                name: String(name || '').slice(0, 24),
                image: loadImage(imageUrl),
                avatar: loadImage(avatarUrl),
                bursts
            });
            setTimeout(() => pop(volume, 0.8), ROCKET * 1000);
            if (!running) { running = true; requestAnimationFrame(frame); }
        }
    };
})();
