import { EmbedBuilder, MessageFlags } from 'discord.js';
import { logger } from '../utils/logger.js';

// ===================== LOOK OF THE COUNTDOWN (edit these if you like) =====================
const COUNTDOWN_COLOR = 0xFEDE00;         // yellow  #FEDE00
const BAR_SEGMENTS = 12;                  // length of the progress bar
const BAR_FILLED = '🟨';
const BAR_HEAD = '🟧';                   // the glowing tip of the bar (alternates with the filled colour)
const BAR_EMPTY = '⬛';
const HOURGLASS_FRAMES = ['⏳', '⌛'];     // the hourglass "flips" on every update
// ==========================================================================================

// Discord error codes that mean "this countdown can never be updated again" (message/channel deleted, no access)
const FATAL_DISCORD_CODES = new Set([10003, 10008, 50001, 50013]);

function formatTime(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    const clock = [
        d > 0 || h > 0 ? h.toString().padStart(2, '0') : null,
        m.toString().padStart(2, '0'),
        s.toString().padStart(2, '0'),
    ]
        .filter(Boolean)
        .join(':');

    // Multi-day countdowns read like "2d 03:15:09"
    return d > 0 ? `${d}d ${clock}` : clock;
}

function buildProgressBar(fraction, frame) {
    const filled = Math.min(BAR_SEGMENTS, Math.max(0, Math.floor(fraction * BAR_SEGMENTS)));
    const segments = [];
    for (let i = 0; i < BAR_SEGMENTS; i++) {
        if (i < filled) {
            // the last filled square pulses, so the bar looks alive
            const isHead = i === filled - 1 && filled < BAR_SEGMENTS;
            segments.push(isHead && frame % 2 === 1 ? BAR_HEAD : BAR_FILLED);
        } else {
            segments.push(BAR_EMPTY);
        }
    }
    return segments.join('');
}

/**
 * Builds one "frame" of the animated countdown card.
 * Every update changes: the flipping hourglass, the big digits, the pulsing progress bar,
 * and (in the last 10 seconds) the flashing warning icon.
 */
function buildCountdownEmbed({ title, remainingMs, totalMs, endTime, frame = 0, finished = false }) {
    const endUnix = Math.floor(endTime / 1000);
    const remainingSeconds = finished ? 0 : Math.ceil(remainingMs / 1000);
    const fraction = finished || totalMs <= 0 ? 1 : Math.min(1, Math.max(0, 1 - remainingMs / totalMs));
    const percent = finished ? 100 : Math.floor(fraction * 100);
    const bar = buildProgressBar(fraction, frame);

    const embed = new EmbedBuilder().setColor(COUNTDOWN_COLOR);

    if (finished) {
        embed
            .setTitle(`🎉 ${title}`.slice(0, 256))
            .setDescription([
                '# 00:00',
                `${bar}  **100%**`,
                "🎉 **Time's up!**",
                `-# Ended <t:${endUnix}:R>`,
            ].join('\n'));
        return embed;
    }

    const urgent = remainingSeconds <= 10;
    const warning = urgent ? `${frame % 2 === 0 ? '🔥' : '⚠️'} ` : '';

    embed
        .setTitle(`${HOURGLASS_FRAMES[frame % HOURGLASS_FRAMES.length]} ${title}`.slice(0, 256))
        .setDescription([
            '-# TIME REMAINING',
            `# ${warning}${formatTime(remainingSeconds)}`,
            `${bar}  **${percent}%**`,
            `-# Ends <t:${endUnix}:R> • <t:${endUnix}:T>`,
        ].join('\n'));

    return embed;
}

// Short countdowns update every second. Long ones update less often so the bot does not edit the
// same message tens of thousands of times (and stays well inside Discord's rate limits).
function getUpdateStepSeconds(remainingMs) {
    if (remainingMs > 24 * 60 * 60 * 1000) return 30;
    if (remainingMs > 60 * 60 * 1000) return 10;
    return 1;
}

function cleanupCountdown(countdownId, activeCountdowns) {
    const countdownData = activeCountdowns.get(countdownId);
    if (countdownData) {
        clearInterval(countdownData.interval);
        activeCountdowns.delete(countdownId);
    }
}

function startCountdown(countdownId, countdownData, activeCountdowns) {
    if (countdownData.interval) {
        clearInterval(countdownData.interval);
        countdownData.interval = null;
    }

    logger.info(`Countdown started: ${countdownData.title} (${Math.round((countdownData.endTime - Date.now()) / 1000)}s remaining)`);

    countdownData.frame = countdownData.frame ?? 0;
    countdownData.editing = false;
    countdownData.lastRenderedSecond = countdownData.lastRenderedSecond
        ?? Math.ceil((countdownData.endTime - Date.now()) / 1000);

    // Checks 4x per second so every second is shown on time, but only edits when the display changes.
    countdownData.interval = setInterval(async () => {
        if (countdownData.editing) return; // previous edit still running (e.g. rate limited)

        try {
            const remaining = Math.max(0, countdownData.endTime - Date.now());
            countdownData.remainingTime = remaining;

            // ---- finished ----
            if (remaining <= 0) {
                countdownData.editing = true;
                clearInterval(countdownData.interval);

                await countdownData.message.edit({
                    embeds: [buildCountdownEmbed({
                        title: countdownData.title,
                        remainingMs: 0,
                        totalMs: countdownData.totalTime,
                        endTime: countdownData.endTime,
                        finished: true,
                    })],
                });

                cleanupCountdown(countdownId, activeCountdowns);
                return;
            }

            // ---- normal tick ----
            const displaySeconds = Math.ceil(remaining / 1000);
            const step = getUpdateStepSeconds(remaining);
            if (countdownData.lastRenderedSecond - displaySeconds < step) return;

            countdownData.editing = true;
            countdownData.lastRenderedSecond = displaySeconds;
            countdownData.frame += 1;

            await countdownData.message.edit({
                embeds: [buildCountdownEmbed({
                    title: countdownData.title,
                    remainingMs: remaining,
                    totalMs: countdownData.totalTime,
                    endTime: countdownData.endTime,
                    frame: countdownData.frame,
                })],
            });
        } catch (error) {
            if (FATAL_DISCORD_CODES.has(error?.code)) {
                logger.warn('Countdown stopped because its message can no longer be updated', { code: error.code });
                cleanupCountdown(countdownId, activeCountdowns);
            } else {
                logger.error('Countdown update error:', error);
            }
        } finally {
            countdownData.editing = false;
        }
    }, 250);
}

// Old countdown messages (from before the buttons were removed) may still show Pause/Cancel buttons.
async function countdownButtonHandler(interaction) {
    try {
        await interaction.reply({
            content: 'Countdown controls have been removed. This countdown can no longer be paused or cancelled.',
            flags: MessageFlags.Ephemeral,
        });
    } catch (error) {
        logger.error('Countdown button handler error:', error);
    }
}

export { formatTime, buildCountdownEmbed, startCountdown, cleanupCountdown, countdownButtonHandler };
export default countdownButtonHandler;
