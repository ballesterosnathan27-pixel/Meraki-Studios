// captcha.js
// Self-contained image captcha. No extra npm packages needed (uses only Node's built-in zlib + crypto).
import zlib from 'node:zlib';
import crypto from 'node:crypto';

// Letters/numbers that are easy to tell apart (no O/0, I/1, S/5, Z/2, G/6, B/8 mix-ups).
const CHARSET = 'ACDEFHJKLMNPRTUVWXY34679';
const CODE_LENGTH = 5;
const TTL_MS = 5 * 60 * 1000;
export const MAX_ATTEMPTS = 3;

// 5x7 pixel font
const FONT = {
    A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
    C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
    D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
    E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
    F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
    H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
    J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
    K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
    L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
    M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
    N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
    P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
    R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
    T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
    U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
    V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
    W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
    X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
    Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
    3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
    4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
    6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
    7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
    9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
};

const W = 300;
const H = 100;

const rand = (n) => crypto.randomInt(n);
const randRange = (min, max) => min + Math.random() * (max - min);

// ---------- tiny PNG encoder ----------
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(typeAndData));
    return Buffer.concat([len, typeAndData, crc]);
}

function encodePng(rgb, width, height) {
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowStart = y * (width * 3 + 1);
        raw[rowStart] = 0; // filter: none
        rgb.copy(raw, rowStart + 1, y * width * 3, (y + 1) * width * 3);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type: RGB
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

// ---------- drawing ----------
function setPixel(buf, x, y, r, g, b) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 3;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
}

function drawLine(buf, x0, y0, x1, y1, thickness, color) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let s = 0; s <= steps; s++) {
        const t = steps === 0 ? 0 : s / steps;
        const x = Math.round(x0 + (x1 - x0) * t);
        const y = Math.round(y0 + (y1 - y0) * t);
        for (let dx = 0; dx < thickness; dx++) {
            for (let dy = 0; dy < thickness; dy++) setPixel(buf, x + dx, y + dy, color[0], color[1], color[2]);
        }
    }
}

function drawGlyph(buf, ch, centerX, centerY, scale, angleRad, color) {
    const glyph = FONT[ch];
    const gw = 5, gh = 7;
    const half = Math.ceil((Math.max(gw, gh) * scale) / 2) + 6;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);

    for (let oy = -half; oy <= half; oy++) {
        for (let ox = -half; ox <= half; ox++) {
            // rotate output pixel back into glyph space
            const gx = (ox * cos + oy * sin) / scale + gw / 2;
            const gy = (-ox * sin + oy * cos) / scale + gh / 2;
            const cx = Math.floor(gx);
            const cy = Math.floor(gy);
            if (cx < 0 || cy < 0 || cx >= gw || cy >= gh) continue;
            if (glyph[cy][cx] === '#') setPixel(buf, Math.round(centerX + ox), Math.round(centerY + oy), color[0], color[1], color[2]);
        }
    }
}

function renderCaptcha(code) {
    const buf = Buffer.alloc(W * H * 3);

    // dark gradient background with grain
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const base = 28 + Math.floor((x / W) * 18) + rand(14);
            setPixel(buf, x, y, base, base + 2, base + 10);
        }
    }

    // background noise lines (behind text)
    for (let i = 0; i < 4; i++) {
        const c = [50 + rand(60), 50 + rand(60), 50 + rand(60)];
        drawLine(buf, rand(W), rand(H), rand(W), rand(H), 1, c);
    }

    // characters
    const slot = W / (code.length + 0.6);
    for (let i = 0; i < code.length; i++) {
        const scale = randRange(6.6, 7.8);
        const angle = randRange(-0.28, 0.28);
        const cx = slot * (i + 0.8) + randRange(-4, 4);
        const cy = H / 2 + randRange(-8, 8);
        const color = [200 + rand(56), 200 + rand(56), 200 + rand(56)];
        drawGlyph(buf, code[i], cx, cy, scale, angle, color);
    }

    // foreground noise lines (cross the text)
    for (let i = 0; i < 3; i++) {
        const c = [90 + rand(70), 90 + rand(70), 90 + rand(70)];
        drawLine(buf, 0, rand(H), W - 1, rand(H), 1, c);
    }

    // speckles
    for (let i = 0; i < 450; i++) {
        const v = 70 + rand(110);
        setPixel(buf, rand(W), rand(H), v, v, v);
    }

    // wave distortion
    const out = Buffer.alloc(buf.length);
    const amp = randRange(1.5, 3);
    const freq = randRange(0.04, 0.07);
    const phase = Math.random() * Math.PI * 2;
    for (let x = 0; x < W; x++) {
        const shift = Math.round(Math.sin(x * freq + phase) * amp);
        for (let y = 0; y < H; y++) {
            const sy = Math.min(H - 1, Math.max(0, y + shift));
            const si = (sy * W + x) * 3;
            const di = (y * W + x) * 3;
            out[di] = buf[si];
            out[di + 1] = buf[si + 1];
            out[di + 2] = buf[si + 2];
        }
    }

    return encodePng(out, W, H);
}

// ---------- challenge storage ----------
const pending = new Map(); // `${guildId}:${userId}` -> { code, expires, attempts }

function prune() {
    const now = Date.now();
    for (const [key, entry] of pending) {
        if (now > entry.expires) pending.delete(key);
    }
    while (pending.size > 5000) {
        pending.delete(pending.keys().next().value);
    }
}

function generateCode() {
    return Array.from({ length: CODE_LENGTH }, () => CHARSET[rand(CHARSET.length)]).join('');
}

/** Creates a fresh captcha for this user and returns the PNG image as a Buffer. */
export function createChallenge(guildId, userId) {
    prune();
    const code = generateCode();
    pending.set(`${guildId}:${userId}`, { code, expires: Date.now() + TTL_MS, attempts: 0 });
    return renderCaptcha(code);
}

/**
 * Checks what the user typed.
 * Returns { status: 'ok' | 'wrong' | 'locked' | 'expired', attemptsLeft }
 */
export function checkAnswer(guildId, userId, input) {
    const key = `${guildId}:${userId}`;
    const entry = pending.get(key);

    if (!entry || Date.now() > entry.expires) {
        pending.delete(key);
        return { status: 'expired', attemptsLeft: 0 };
    }

    const cleaned = String(input ?? '').replace(/\s+/g, '').toUpperCase();
    if (cleaned === entry.code) {
        pending.delete(key);
        return { status: 'ok', attemptsLeft: MAX_ATTEMPTS };
    }

    entry.attempts += 1;
    if (entry.attempts >= MAX_ATTEMPTS) {
        pending.delete(key);
        return { status: 'locked', attemptsLeft: 0 };
    }
    return { status: 'wrong', attemptsLeft: MAX_ATTEMPTS - entry.attempts };
}

export const CAPTCHA_TTL_MINUTES = TTL_MS / 60000;

// exposed only so the image can be previewed/tested
export const __test = { renderCaptcha, CHARSET, FONT, peekCode: (g, u) => pending.get(`${g}:${u}`)?.code };
