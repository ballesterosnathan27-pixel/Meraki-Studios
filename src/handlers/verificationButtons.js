import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
} from 'discord.js';
import { successEmbed, infoEmbed } from '../utils/embeds.js';
import { verifyUser } from '../services/verificationService.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import { handleInteractionError, replyUserError, ErrorTypes } from '../utils/errorHandler.js';
import { logger } from '../utils/logger.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { getColor } from '../config/bot.js';
import { createChallenge, checkAnswer, MAX_ATTEMPTS, CAPTCHA_TTL_MINUTES } from '../utils/captcha.js';

export const CAPTCHA_ENTER_ID = 'verify_captcha_enter';
export const CAPTCHA_NEW_ID = 'verify_captcha_new';
export const CAPTCHA_MODAL_ID = 'verify_captcha_modal';

// Captcha is ON unless an admin turned it off.
function captchaRequired(cfg) {
    return cfg?.captcha !== false;
}

function buildCaptchaMessage(imageBuffer, note = null) {
    const description = [
        'Type the characters you see in the image below to finish verifying.',
        '',
        `Press **Enter Code**, then type the code. You have **${MAX_ATTEMPTS} tries** and **${CAPTCHA_TTL_MINUTES} minutes**.`,
    ];
    if (note) description.unshift(note, '');

    const embed = new EmbedBuilder()
        .setTitle('🔐 Captcha Verification')
        .setDescription(description.join('\n'))
        .setColor(getColor('info'))
        .setImage('attachment://captcha.png');

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(CAPTCHA_ENTER_ID).setLabel('Enter Code').setStyle(ButtonStyle.Primary).setEmoji('⌨️'),
        new ButtonBuilder().setCustomId(CAPTCHA_NEW_ID).setLabel('New Image').setStyle(ButtonStyle.Secondary).setEmoji('🔄'),
    );

    return {
        embeds: [embed],
        components: [row],
        files: [new AttachmentBuilder(imageBuffer, { name: 'captcha.png' })],
    };
}

async function finishVerification(interaction, client, source, { editOriginal = false } = {}) {
    const guild = interaction.guild;
    const userId = interaction.user.id;

    const result = await verifyUser(client, guild.id, userId, { source, moderatorId: null });

    if (result.status === 'already_verified') {
        const payload = {
            embeds: [infoEmbed('Already Verified', 'You are already verified and have access to all server channels.')],
            components: [],
            ...(editOriginal ? { attachments: [] } : {}),
        };
        return await InteractionHelper.safeEditReply(interaction, payload);
    }

    logger.info('User verified', { guildId: guild.id, userId, roleName: result.roleName, source });

    const payload = {
        embeds: [successEmbed(
            '✅ Verification Successful!',
            `You have been verified and given the **${result.roleName}** role!\n\nYou now have access to all server channels and features. Welcome! 🎉`,
        )],
        components: [],
        ...(editOriginal ? { attachments: [] } : {}),
    };
    return await InteractionHelper.safeEditReply(interaction, payload);
}

/**
 * Entry point used by the panel button AND the /verify command,
 * so nobody can skip the captcha by using the slash command.
 */
export async function startVerification(interaction, client, source = 'button_click') {
    try {
        await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });

        if (!interaction.guild) {
            return await replyUserError(interaction, { type: ErrorTypes.UNKNOWN, message: 'This button can only be used in a server.' });
        }

        const guild = interaction.guild;
        const userId = interaction.user.id;

        logger.debug('User started verification', { guildId: guild.id, userId, userTag: interaction.user.tag, source });

        const guildConfig = await getGuildConfig(client, guild.id);
        const cfg = guildConfig.verification;
        const role = cfg?.roleId ? guild.roles.cache.get(cfg.roleId) : null;

        // Captcha path (falls through to verifyUser for disabled/misconfigured systems so the normal errors show)
        if (cfg?.enabled && role && captchaRequired(cfg)) {
            if (interaction._isPrefixCommand) {
                return await replyUserError(interaction, {
                    type: ErrorTypes.VALIDATION,
                    message: 'This server uses a captcha. Please use the **Verify** button in the verification channel or the `/verify` slash command.',
                });
            }

            const member = await guild.members.fetch(userId).catch(() => null);
            if (member?.roles.cache.has(role.id)) {
                return await replyUserError(interaction, { type: ErrorTypes.VALIDATION, message: 'You are already verified and have access to all server channels.' });
            }

            const image = createChallenge(guild.id, userId);
            return await InteractionHelper.safeEditReply(interaction, buildCaptchaMessage(image));
        }

        // Captcha turned off: verify immediately
        return await finishVerification(interaction, client, source);
    } catch (error) {
        logger.error('Error starting verification', {
            error: error.message,
            guildId: interaction.guild?.id,
            userId: interaction.user?.id,
        });
        await handleInteractionError(interaction, error, { command: 'verify_button', action: 'verification' });
    }
}

export async function handleVerificationButton(interaction, client) {
    return startVerification(interaction, client, 'button_click');
}

// "Enter Code" button -> opens the modal
export async function handleCaptchaEnterButton(interaction) {
    const modal = new ModalBuilder()
        .setCustomId(CAPTCHA_MODAL_ID)
        .setTitle('Enter Captcha Code')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('captcha_code')
                    .setLabel('Characters shown in the image')
                    .setStyle(TextInputStyle.Short)
                    .setMinLength(3)
                    .setMaxLength(10)
                    .setPlaceholder('Example: K7WA4')
                    .setRequired(true),
            ),
        );

    await interaction.showModal(modal);
}

// "New Image" button -> fresh captcha on the same message
export async function handleCaptchaNewButton(interaction) {
    try {
        await interaction.deferUpdate();
        const image = createChallenge(interaction.guild.id, interaction.user.id);
        await interaction.editReply({ ...buildCaptchaMessage(image, '🔄 Here is a new image.'), attachments: [] });
    } catch (error) {
        await handleInteractionError(interaction, error, { command: 'verify_button', action: 'captcha_new' });
    }
}

// Modal submit -> check the code
export async function handleCaptchaModal(interaction, client) {
    try {
        if (!interaction.guild) return;

        const fromMessage = typeof interaction.isFromMessage === 'function' && interaction.isFromMessage();
        if (fromMessage) {
            await interaction.deferUpdate();
        } else {
            await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        }

        const input = interaction.fields.getTextInputValue('captcha_code');
        const { status, attemptsLeft } = checkAnswer(interaction.guild.id, interaction.user.id, input);

        if (status === 'ok') {
            return await finishVerification(interaction, client, 'captcha', { editOriginal: fromMessage });
        }

        if (status === 'wrong') {
            // Keep the same image and buttons, just add a note
            const embed = new EmbedBuilder()
                .setTitle('🔐 Captcha Verification')
                .setDescription(`❌ That code was not correct. **${attemptsLeft}** ${attemptsLeft === 1 ? 'try' : 'tries'} left.\n\nPress **Enter Code** to try again, or **New Image** for a different one.`)
                .setColor(getColor('error'))
                .setImage('attachment://captcha.png');
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(CAPTCHA_ENTER_ID).setLabel('Enter Code').setStyle(ButtonStyle.Primary).setEmoji('⌨️'),
                new ButtonBuilder().setCustomId(CAPTCHA_NEW_ID).setLabel('New Image').setStyle(ButtonStyle.Secondary).setEmoji('🔄'),
            );
            return await InteractionHelper.safeEditReply(interaction, { embeds: [embed], components: [row] });
        }

        const message = status === 'locked'
            ? 'Too many wrong tries. Press the **Verify** button on the verification panel again to get a new captcha.'
            : 'That captcha expired. Press the **Verify** button on the verification panel again to get a new one.';

        return await InteractionHelper.safeEditReply(interaction, {
            embeds: [infoEmbed(status === 'locked' ? 'Captcha Failed' : 'Captcha Expired', message)],
            components: [],
            ...(fromMessage ? { attachments: [] } : {}),
        });
    } catch (error) {
        logger.error('Error in captcha modal handler', { error: error.message, guildId: interaction.guild?.id, userId: interaction.user?.id });
        await handleInteractionError(interaction, error, { command: 'verify_button', action: 'captcha_modal' });
    }
}

export default {
    customId: 'verify_user',
    execute: handleVerificationButton,
};
