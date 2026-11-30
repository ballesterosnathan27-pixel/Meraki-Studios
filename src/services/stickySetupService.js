// stickySetupService.js — the multi-line box for /sticky message, plus the shared "post it" logic.
import {
    ActionRowBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import { successEmbed } from '../utils/embeds.js';
import { logEvent } from '../utils/moderation.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { replyUserError, ErrorTypes } from '../utils/errorHandler.js';
import { cleanMultilineText } from '../utils/multiline.js';
import { setSticky } from './stickyService.js';

export const STICKY_MODAL_ID = 'sticky_message_modal';
const TEXT_FIELD_ID = 'sticky_text';
const MAX_LENGTH = 2000;

/** Returns a problem description, or null if everything is fine. */
export function checkStickyPermissions(interaction, channel) {
    const memberPermissions = channel.permissionsFor(interaction.member);
    const botPermissions = channel.permissionsFor(interaction.guild.members.me);

    if (!memberPermissions?.has(PermissionFlagsBits.SendMessages)) {
        return `You do not have permission to send messages in ${channel}.`;
    }
    if (!botPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
        return `I need **View Channel**, **Send Messages** and **Embed Links** in ${channel} to post a sticky message there.`;
    }
    return null;
}

/** The pop-up box. Enter makes a new line, just like a normal message. */
export function buildStickyModal(channel, existingText = '') {
    const input = new TextInputBuilder()
        .setCustomId(TEXT_FIELD_ID)
        .setLabel('Sticky message (Enter = new line)')
        .setStyle(TextInputStyle.Paragraph)
        .setMinLength(1)
        .setMaxLength(MAX_LENGTH)
        .setPlaceholder('Type your sticky message here...')
        .setRequired(true);

    const existing = String(existingText || '').slice(0, MAX_LENGTH);
    if (existing) input.setValue(existing);

    return new ModalBuilder()
        .setCustomId(`${STICKY_MODAL_ID}:${channel.id}`)
        .setTitle('Sticky Message')
        .addComponents(new ActionRowBuilder().addComponents(input));
}

/** Posts the sticky and answers the (already deferred) interaction. */
export async function applyStickyFromInteraction(interaction, client, channel, message) {
    if (!message) {
        return replyUserError(interaction, {
            type: ErrorTypes.VALIDATION,
            message: 'Message cannot be empty.',
        });
    }

    const problem = checkStickyPermissions(interaction, channel);
    if (problem) {
        return replyUserError(interaction, { type: ErrorTypes.PERMISSION, message: problem });
    }

    const { message: sentMessage, viaWebhook } = await setSticky(client, {
        channel,
        type: 'text',
        content: message,
        createdBy: interaction.user.id,
    });

    await logEvent({
        client,
        guild: interaction.guild,
        event: {
            action: 'Sticky Message Set',
            target: `${channel} (${channel.id})`,
            executor: `${interaction.user.tag} (${interaction.user.id})`,
            reason: message.length > 200 ? `${message.slice(0, 197)}...` : message,
            metadata: {
                channelId: channel.id,
                messageId: sentMessage.id,
                moderatorId: interaction.user.id,
            },
        },
    });

    return await InteractionHelper.safeEditReply(interaction, {
        embeds: [
            successEmbed(
                'Sticky Message Set',
                `Your message is now stuck to the bottom of ${channel}. [Jump to message](${sentMessage.url})\nUse \`/sticky remove\` to unstick it.${viaWebhook ? '' : '\n💡 Give me **Manage Webhooks** in that channel and the sticky will show as its own sender, separate from my other messages.'}`,
            ),
        ],
    });
}

/** Runs when someone submits the pop-up box. */
export async function handleStickyModal(interaction, client, args = []) {
    const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
    if (!deferred) return;

    if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        return replyUserError(interaction, {
            type: ErrorTypes.PERMISSION,
            message: 'You need the **Manage Messages** permission to set a sticky message.',
        });
    }

    const channelId = args[0];
    const channel = channelId ? await interaction.guild.channels.fetch(channelId).catch(() => null) : null;
    if (!channel) {
        return replyUserError(interaction, {
            type: ErrorTypes.VALIDATION,
            message: 'That channel no longer exists. Please run `/sticky message` again.',
        });
    }

    // Modal text: keep it exactly as typed (line breaks, blank lines, spaces).
    const message = cleanMultilineText(interaction.fields.getTextInputValue(TEXT_FIELD_ID), MAX_LENGTH);
    return await applyStickyFromInteraction(interaction, client, channel, message);
}
