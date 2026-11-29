// suggestionService.js — storage + Components V2 layout for /suggest

import {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    TextDisplayBuilder,
} from 'discord.js';
import { getFromDb, setInDb, deleteFromDb } from '../utils/database/wrapper.js';
import { getSuggestionKey } from '../utils/database/keys.js';
import { Mutex } from '../utils/mutex.js';

export const SUGGESTION_MAX_LENGTH = 1000;
export const SUGGEST_UP_ID = 'suggest_up';
export const SUGGEST_DOWN_ID = 'suggest_down';

export function createSuggestionId() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Builds the suggestion card:
 *   ✦ New Suggestion
 *   ─────────────
 *   What would you like to suggest?
 *   <text>
 *   Submitted <relative time>
 *   ─────────────
 *   [⬆️ • 10] [⬇️ • 6]
 */
export function buildSuggestionContainer(record) {
    const upCount = record.upvotes?.length ?? 0;
    const downCount = record.downvotes?.length ?? 0;
    const submittedAt = Math.floor((record.createdAt ?? Date.now()) / 1000);

    const upButton = new ButtonBuilder()
        .setCustomId(`${SUGGEST_UP_ID}:${record.id}`)
        .setEmoji('⬆️')
        .setLabel(`• ${upCount}`)
        .setStyle(ButtonStyle.Secondary);

    const downButton = new ButtonBuilder()
        .setCustomId(`${SUGGEST_DOWN_ID}:${record.id}`)
        .setEmoji('⬇️')
        .setLabel(`• ${downCount}`)
        .setStyle(ButtonStyle.Secondary);

    return new ContainerBuilder()
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent('## ✦ New Suggestion'),
        )
        .addSeparatorComponents(
            new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        )
        .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `**What would you like to suggest?**\n${record.content}\n-# Submitted <t:${submittedAt}:R>`,
            ),
        )
        .addSeparatorComponents(
            new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small),
        )
        .addActionRowComponents(
            new ActionRowBuilder().addComponents(upButton, downButton),
        );
}

export async function getSuggestion(guildId, suggestionId) {
    return await getFromDb(getSuggestionKey(guildId, suggestionId), null);
}

export async function saveSuggestion(record) {
    await setInDb(getSuggestionKey(record.guildId, record.id), record);
    return record;
}

export async function deleteSuggestion(guildId, suggestionId) {
    await deleteFromDb(getSuggestionKey(guildId, suggestionId));
}

/**
 * Toggles a user's vote. One vote per user:
 *  - clicking the same arrow again removes the vote
 *  - clicking the other arrow switches the vote
 * Returns the updated record, or null if the suggestion doesn't exist.
 */
export async function castVote(guildId, suggestionId, userId, direction) {
    return await Mutex.runExclusive(`suggestion:${guildId}:${suggestionId}`, async () => {
        const record = await getSuggestion(guildId, suggestionId);
        if (!record) {
            return null;
        }

        const upvotes = new Set(record.upvotes ?? []);
        const downvotes = new Set(record.downvotes ?? []);
        const mine = direction === 'up' ? upvotes : downvotes;
        const other = direction === 'up' ? downvotes : upvotes;

        if (mine.has(userId)) {
            mine.delete(userId);
        } else {
            mine.add(userId);
            other.delete(userId);
        }

        const updated = { ...record, upvotes: [...upvotes], downvotes: [...downvotes] };
        await saveSuggestion(updated);
        return updated;
    });
}
