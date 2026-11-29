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
 *   footer file: src/assets/review-footer.gif  (or .png / .webp / .jpg)
 */
const BANNER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1572073615560802426/1572540247382958210/Meraki_feedback.png?ex=6b0c957b&is=6b0b43fb&hm=1d11dfebcb111f7a07098f081392230a3a20c539cc40a5f4fdf4195e4f51b774&format=webp&quality=lossless';
const FOOTER_FALLBACK_URL = 'https://media.discordapp.net/attachments/1572073615560802426/1576621123636830371/review-footer.gif?ex=6b0d9658&is=6b0c44d8&hm=37adfaa55daf4d447adfca8296d72fe9479ebf20628f5e4d553b96daa3b47590';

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

/**
 * Turns the saved designer text (e.g. "<@123> <@456>") into names + a profile link for the card.
 * Older reviews that stored plain text instead of pings still work.
 */
export async function resolveDesignerInfo(guild, designerText) {
    const ids = extractMentionIds(designerText);

    if (ids.length === 0) {
        const plain = String(designerText ?? '').trim();
        return { ids: [], names: [plain || 'Unknown'], firstId: null };
    }

    const names = [];
    for (const id of ids) {
        let member = guild?.members?.cache?.get(id) ?? null;
        if (!member && guild?.members?.fetch) {
            member = await guild.members.fetch(id).catch(() => null);
        }
        names.push(member?.displayName ?? member?.user?.globalName ?? member?.user?.username ?? 'Unknown');
    }

    return { ids, names, firstId: ids[0] };
}

/** Button labels can only be 80 characters. */
function clip(text, max = 80) {
    const value = String(text);
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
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
 * designers: result of resolveDesignerInfo() (names + first designer id)
 */
export function buildReviewMessage({ review, user, votes = { up: 0, down: 0 }, designers = null }) {
    const rating = Number(review.rating);
    const stars = '⭐'.repeat(Math.min(Math.max(rating, 1), 5));
    const createdAt = review.created_at ? new Date(review.created_at) : new Date();
    const unix = Math.floor(createdAt.getTime() / 1000);
    const avatar = user?.displayAvatarURL?.({ extension: 'png', size: 256 }) ?? DEFAULT_AVATAR;

    const banner = resolveImage('review-banner', ['png', 'webp', 'jpg', 'jpeg', 'gif'], BANNER_FALLBACK_URL);
    const footer = resolveImage('review-footer', ['gif', 'png', 'webp', 'jpg', 'jpeg'], FOOTER_FALLBACK_URL);

    const container = new ContainerBuilder().setAccentColor(ACCENT_COLOR);

    // 1. banner on top, then a line
    container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(banner.url)),
    );
    container.addSeparatorComponents(
        new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
    );

    const designerInfo = designers ?? {
        ids: extractMentionIds(review.designer),
        names: [extractMentionIds(review.designer).length ? 'Designer' : String(review.designer ?? 'Unknown')],
        firstId: extractMentionIds(review.designer)[0] ?? null,
    };

    // 2. title, with the customer's profile picture on the right
    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`### ${TITLE_EMOJI} Customer Review`),
            )
            .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)),
    );

    // 3. two left / right rows (Discord has no true text columns, so the right-hand side
    //    is the slot next to the text: left = Customer and Review, right = Designer and Rating)
    const designerButton = new ButtonBuilder()
        .setLabel(clip(`Designer: ${designerInfo.names.join(', ')}`));
    if (designerInfo.firstId) {
        designerButton
            .setURL(`https://discord.com/users/${designerInfo.firstId}`)
            .setStyle(ButtonStyle.Link);
    } else {
        designerButton
            .setCustomId(`review_designer:${review.id}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true);
    }

    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`**Customer:** <@${review.user_id}>`),
            )
            .setButtonAccessory(designerButton),
    );

    container.addSectionComponents(
        new SectionBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`**Review:** ${review.review}`),
            )
            .setButtonAccessory(
                new ButtonBuilder()
                    .setCustomId(`review_rating:${review.id}`)
                    .setLabel(`Rating: ${stars} (${rating}/5)`)
                    .setStyle(ButtonStyle.Secondary)
                    .setDisabled(true),
            ),
    );

    // 3b. submitted time (unchanged)
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**Submitted** <t:${unix}:R>`),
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
