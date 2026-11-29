// reviewService.js — builds the customer review card and handles the up/down vote buttons.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags,
    SectionBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from 'discord.js';

// ============================ EDIT THESE ============================
export const REVIEW_VOTE_ID = 'review_vote';

/** Yellow side-bar color of the card (#FEDE00). */
const ACCENT_COLOR = 0xFEDE00;

/**
 * The two images of the review card. The bot first looks for these files inside src/assets/
 * (permanent, recommended). If the files are not there, it falls back to the links below.
 * Discord upload links EXPIRE after a while, so please add the files to src/assets/.
 *   banner file: src/assets/review-banner.png  (or .webp / .jpg / .gif)
 *   footer file: src/assets/review-footer-black.gif  (or .png / .webp / .jpg)
 */
const BANNER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1572073615560802426/1572540247382958210/Meraki_feedback.png?ex=6b0c957b&is=6b0b43fb&hm=1d11dfebcb111f7a07098f081392230a3a20c539cc40a5f4fdf4195e4f51b774&format=webp&quality=lossless';
const FOOTER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1571886706167119953/1572111175313920061/meraki_banner_black_2500x100.gif?ex=6b0d0020&is=6b0baea0&hm=7fc12571b7ba5f48d3ae0fc67e4436671989636d609252adc56b89e0e7adb5d3';

/**
 * Custom emoji shown before "Customer Review". It must be an emoji the bot can use:
 * either from this server, or from another server (then the bot needs the
 * "Use External Emojis" permission in the review channel).
 */
const TITLE_EMOJI = '<:user:1576625688662909060>';

/** Only members with this role can be named as the designer on a review. */
export const DESIGNER_ROLE_ID = '1572961140332560424';

/** How many designers one review can name. */
export const MAX_DESIGNERS = 4;

/** Emojis on the vote buttons. */
const UP_EMOJI = '⬆️';
const DOWN_EMOJI = '⬇️';
// =====================================================================

const ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';

// ---------- database ----------
let tablesReady = false;

export async function ensureReviewTables(pool) {
    if (tablesReady) return;

    await pool.query(`
        CREATE TABLE IF NOT EXISTS meraki_reviews (
            id BIGSERIAL PRIMARY KEY,
            guild_id VARCHAR(32) NOT NULL,
            user_id VARCHAR(32) NOT NULL,
            rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
            review TEXT NOT NULL,
            designer VARCHAR(100),
            channel_id VARCHAR(32),
            message_id VARCHAR(32),
            created_at TIMESTAMPTZ DEFAULT NOW()
        );
    `);

    await pool.query(`
        ALTER TABLE meraki_reviews
        ADD COLUMN IF NOT EXISTS designer VARCHAR(100);
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS meraki_review_votes (
            review_id BIGINT NOT NULL,
            user_id VARCHAR(32) NOT NULL,
            vote SMALLINT NOT NULL CHECK (vote IN (1, -1)),
            PRIMARY KEY (review_id, user_id)
        );
    `);

    tablesReady = true;
}

export async function getReview(pool, reviewId) {
    const result = await pool.query(
        `SELECT id, guild_id, user_id, rating, review, designer, created_at
         FROM meraki_reviews
         WHERE id = $1`,
        [reviewId],
    );
    return result.rows[0] ?? null;
}

export async function getVoteCounts(pool, reviewId) {
    const result = await pool.query(
        `SELECT vote, COUNT(*) AS total
         FROM meraki_review_votes
         WHERE review_id = $1
         GROUP BY vote`,
        [reviewId],
    );

    const counts = { up: 0, down: 0 };
    for (const row of result.rows) {
        if (Number(row.vote) === 1) counts.up = Number(row.total);
        if (Number(row.vote) === -1) counts.down = Number(row.total);
    }
    return counts;
}

/** Clicking the same button again removes your vote; clicking the other one switches it. */
export async function castVote(pool, reviewId, userId, direction) {
    const vote = direction === 'up' ? 1 : -1;

    const existing = await pool.query(
        `SELECT vote FROM meraki_review_votes WHERE review_id = $1 AND user_id = $2`,
        [reviewId, userId],
    );

    if (existing.rows.length && Number(existing.rows[0].vote) === vote) {
        await pool.query(
            `DELETE FROM meraki_review_votes WHERE review_id = $1 AND user_id = $2`,
            [reviewId, userId],
        );
        return;
    }

    await pool.query(
        `INSERT INTO meraki_review_votes (review_id, user_id, vote)
         VALUES ($1, $2, $3)
         ON CONFLICT (review_id, user_id) DO UPDATE SET vote = EXCLUDED.vote`,
        [reviewId, userId, vote],
    );
}

export async function fetchReviewer(client, userId) {
    try {
        return await client.users.fetch(userId);
    } catch {
        return null;
    }
}

// ---------- designers ----------
/** Returns the unique user ids pinged in a piece of text, in the order they appear. */
export function extractMentionIds(text) {
    const ids = [];
    for (const match of String(text ?? '').matchAll(/<@!?(\d{15,25})>/g)) {
        if (!ids.includes(match[1])) ids.push(match[1]);
    }
    return ids;
}

// ---------- images ----------
/** Uses src/assets/<name>.<ext> if it exists, otherwise the fallback link. */
function resolveImage(baseName, extensions, fallbackUrl) {
    for (const ext of extensions) {
        const fileName = `${baseName}.${ext}`;
        const filePath = path.join(ASSET_DIR, fileName);
        if (fs.existsSync(filePath)) {
            return { url: `attachment://${fileName}`, attachment: new AttachmentBuilder(filePath, { name: fileName }) };
        }
    }
    return { url: fallbackUrl, attachment: null };
}

// ---------- the review card ----------
/**
 * review: { id, user_id, rating, review, designer, created_at }
 * user:   the Discord user who wrote the review (can be null if it could not be fetched)
 * votes:  { up, down }
 */
export function buildReviewMessage({ review, user, votes = { up: 0, down: 0 } }) {
    const rating = Number(review.rating);
    const stars = '⭐'.repeat(Math.min(Math.max(rating, 1), 5));
    const createdAt = review.created_at ? new Date(review.created_at) : new Date();
    const unix = Math.floor(createdAt.getTime() / 1000);
    const avatar = user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? DEFAULT_AVATAR;
    const customerName = String(user?.globalName ?? user?.username ?? 'Unknown').slice(0, 60);

    const banner = resolveImage('review-banner', ['png', 'webp', 'jpg', 'jpeg', 'gif'], BANNER_FALLBACK_URL);
    const footer = resolveImage('review-footer-black', ['gif', 'png', 'webp', 'jpg', 'jpeg'], FOOTER_FALLBACK_URL);

    const container = new ContainerBuilder().setAccentColor(ACCENT_COLOR);

    // 1. banner on top, then a line
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );

    // 2. the review, with the customer's profile picture on the side
    const reviewText = [
        `### ${TITLE_EMOJI} Customer Review`,
        `**Designer:** ${review.designer ?? 'Unknown'}`,
        `**Rating:** ${stars} (${rating}/5)`,
        `**Review:** ${review.review}`,
    ].join('\n');

    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(reviewText))
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );

    // 3. one row under the review: "Submitted 2 hours ago" on the left, the customer on the right.
    //    (Discord has no side-by-side columns, so the customer sits in the right-hand slot as a
    //    button that opens their profile. The time is Discord's own and keeps itself up to date.)
    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`**Submitted** <t:${unix}:R>`),
            )
            .setButtonAccessory(
                new ButtonBuilder()
                    .setLabel(`Customer: ${customerName}`)
                    .setURL(`https://discord.com/users/${review.user_id}`)
                    .setStyle(ButtonStyle.Link),
            ),
    );

    // 4. up / down buttons with the vote counts
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );
    container.addActionRowComponents(
        new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${REVIEW_VOTE_ID}:up:${review.id}`)
                .setEmoji(UP_EMOJI)
                .setLabel(`• ${votes.up}`)
                .setStyle(ButtonStyle.Secondary),
            new ButtonBuilder()
                .setCustomId(`${REVIEW_VOTE_ID}:down:${review.id}`)
                .setEmoji(DOWN_EMOJI)
                .setLabel(`• ${votes.down}`)
                .setStyle(ButtonStyle.Secondary),
        ),
    );

    // 5. footer image
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(footer.url)),
    );

    const files = [banner.attachment, footer.attachment].filter(Boolean);

    return {
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }, // show the mention, but never ping anyone
        ...(files.length ? { files } : {}),
    };
}
