// verificationPanel.js
// One shared place that builds the verification panel (embed + button).
// verification.js and the dashboard both use this, so the banner is never lost.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { botConfig, getColor } from '../config/bot.js';

export function isValidBannerUrl(value) {
    if (typeof value !== 'string') return false;
    try {
        const url = new URL(value.trim());
        return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
        return false;
    }
}

/** Returns { embeds, components } ready for channel.send() or message.edit(). */
export function buildVerificationPanel(cfg = {}) {
    const embed = new EmbedBuilder()
        .setTitle('Server Verification')
        .setDescription(cfg.message || botConfig.verification.defaultMessage)
        .setColor(getColor('success'));

    if (isValidBannerUrl(cfg.banner)) {
        embed.setImage(cfg.banner.trim());
    }

    const button = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('verify_user')
            .setLabel(cfg.buttonText || botConfig.verification.defaultButtonText)
            .setStyle(ButtonStyle.Success)
            .setEmoji('✅'),
    );

    return { embeds: [embed], components: [button] };
}
